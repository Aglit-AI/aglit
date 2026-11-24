#!/usr/bin/env node
'use strict';

// Windows forced SSH command. The grant and handler are provisioned together;
// neither SSH routing nor possession of a device id substitutes for that grant.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const SYSTEM_ROOT = 'C:\\Windows';
const POWERSHELL = `${SYSTEM_ROOT}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
const DIAGNOSTICS = Object.freeze({
  identity: '[Environment]::MachineName',
  disk: 'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress',
  memory: 'Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory,TotalVirtualMemorySize,FreeVirtualMemory | ConvertTo-Json -Compress',
  // Exclude CommandLine: it can contain credentials.
  processes: 'Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 40 Id,ProcessName,WorkingSet64,CPU | ConvertTo-Json -Compress',
});

function repairArgv(action, grant) {
  if (grant.allowRepair !== true || grant.revoked || !action.startsWith('exec ')) {
    throw new Error('repair_not_authorized');
  }
  const argv = JSON.parse(action.slice(5));
  if (!Array.isArray(argv) || argv.length < 1 || argv.length > 64 ||
      !argv.every(arg => typeof arg === 'string' && arg.length <= 8192 && !arg.includes('\0')) ||
      !/^[A-Za-z]:\\[^\r\n]*\.exe$/i.test(argv[0]) || argv[0].includes('..')) {
    throw new Error('invalid_repair_argv');
  }
  return argv;
}

function verifyGrant(grant, readFile = fs.readFileSync) {
  if (!grant || grant.revoked || grant.platform !== 'win' ||
      !/^[a-f0-9]{16}$/.test(grant.targetDeviceId || '') ||
      !/^[a-f0-9]{16}$/.test(grant.managerDeviceId || '') ||
      grant.targetDeviceId === grant.managerDeviceId ||
      !/^[a-f0-9]{64}$/.test(grant.publicKeyFingerprint || '') ||
      !/^[A-Za-z]:\\Users\\[^\\]+\\AppData\\Roaming\\Aglit AI\\app-rsa-key\.pem$/.test(grant.runtimeKeyPath || '')) {
    throw new Error('invalid_recovery_grant');
  }
  const publicDer = crypto.createPublicKey(readFile(grant.runtimeKeyPath)).export({ type: 'spki', format: 'der' });
  const fingerprint = crypto.createHash('sha256').update(publicDer).digest('hex');
  if (fingerprint !== grant.publicKeyFingerprint) throw new Error('runtime_identity_mismatch');
}

function runBounded(argv, { spawnProcess = spawn, timeoutMs = 30000 } = {}) {
  return new Promise(resolve => {
    let child;
    try {
      child = spawnProcess(argv[0], argv.slice(1), {
        windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
        cwd: process.env.USERPROFILE,
        env: { SystemRoot: SYSTEM_ROOT, WINDIR: SYSTEM_ROOT,
          PATH: `${SYSTEM_ROOT}\\System32;${SYSTEM_ROOT}`,
          USERPROFILE: process.env.USERPROFILE, TEMP: process.env.TEMP, TMP: process.env.TMP },
      });
    } catch {
      resolve({ success: false, error: 'repair_execution_unavailable' });
      return;
    }
    let size = 0;
    let output = Buffer.alloc(0);
    let error = Buffer.alloc(0);
    let timedOut = false;
    let outputLimitExceeded = false;
    let stopping = false;
    let settled = false;
    let cleanup;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(cleanup);
      resolve(result);
    };
    const stop = () => {
      if (stopping || !child.pid) return;
      stopping = true;
      // Terminate only this command's tree. Never target an image name.
      const killer = spawnProcess(`${SYSTEM_ROOT}\\System32\\taskkill.exe`, ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, shell: false, stdio: 'ignore' });
      killer.on('error', () => child.kill());
      killer.on('close', code => { if (code !== 0) child.kill(); });
      cleanup = setTimeout(() => {
        killer.kill();
        child.kill();
        child.stdout.destroy();
        child.stderr.destroy();
        finish({ success: false, timedOut, outputLimitExceeded, error: 'repair_cleanup_unconfirmed' });
      }, 5000);
    };
    const collect = (chunk, stderr) => {
      size += chunk.length;
      if (stderr) error = Buffer.concat([error, chunk]).subarray(0, 4096);
      else output = Buffer.concat([output, chunk]).subarray(0, 32768);
      if (size > 1048576) { outputLimitExceeded = true; stop(); }
    };
    child.stdout.on('data', chunk => collect(chunk, false));
    child.stderr.on('data', chunk => collect(chunk, true));
    child.on('error', () => finish({ success: false, error: 'repair_execution_unavailable' }));
    child.on('close', exitCode => finish({ success: exitCode === 0 && !timedOut && !outputLimitExceeded,
      exitCode, timedOut, outputLimitExceeded, output: output.toString('utf8'), error: error.toString('utf8') }));
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
  });
}

async function execute(action, grant, runner = runBounded) {
  if (grant.revoked) return { success: false, error: 'grant_revoked' };
  if (action.startsWith('exec ')) {
    let argv;
    try { argv = repairArgv(action, grant); }
    catch { return { success: false, error: 'repair_action_denied' }; }
    return runner(argv);
  }
  if (action !== 'health' && !Object.hasOwn(DIAGNOSTICS, action)) {
    return { success: false, error: 'recovery_action_denied', allowedActions: ['health', ...Object.keys(DIAGNOSTICS)] };
  }
  const diagnostics = {};
  for (const name of action === 'health' ? Object.keys(DIAGNOSTICS) : [action]) {
    const encoded = Buffer.from(`$ErrorActionPreference='Stop'; ${DIAGNOSTICS[name]}`, 'utf16le').toString('base64');
    diagnostics[name] = [await runner([POWERSHELL, '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded])];
  }
  return { success: Object.values(diagnostics).every(results => results.every(result => result.success)), diagnostics };
}

async function main() {
  const action = process.env.SSH_ORIGINAL_COMMAND || '';
  let grant;
  try {
    grant = JSON.parse(fs.readFileSync(path.join(__dirname, 'grant.json'), 'utf8'));
    verifyGrant(grant);
  } catch {
    console.log(JSON.stringify({ success: false, error: 'recovery_grant_unavailable' }));
    process.exitCode = 126;
    return;
  }
  const result = await execute(action, grant);
  const audit = path.join(__dirname, 'audit.jsonl');
  if (fs.existsSync(audit) && fs.statSync(audit).size > 262144) {
    fs.renameSync(audit, `${audit}.previous`);
  }
  fs.appendFileSync(audit, JSON.stringify({ timestamp: new Date().toISOString(),
    action: action.startsWith('exec ') && grant.allowRepair ? 'repair' :
      action === 'health' || Object.hasOwn(DIAGNOSTICS, action) ? action : 'denied',
    success: result.success }) + '\n');
  console.log(JSON.stringify(result));
  process.exitCode = result.success ? 0 : 1;
}

module.exports = { repairArgv, verifyGrant, execute, runBounded };
if (require.main === module) main().catch(() => {
  console.log(JSON.stringify({ success: false, error: 'recovery_execution_unavailable' }));
  process.exitCode = 1;
});

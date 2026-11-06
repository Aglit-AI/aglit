#!/usr/bin/env node

const { spawn } = require('child_process');
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');

const separatorIndex = process.argv.indexOf('--');
const commandArgs =
  separatorIndex >= 0 ? process.argv.slice(separatorIndex + 1) : process.argv.slice(2);

if (commandArgs.length === 0) {
  console.error(
    'Usage: low-resource-run.js -- <command> [args...] (runs command at lower priority)'
  );
  process.exit(2);
}

const isWin = process.platform === 'win32';
// Keep background builds below serving processes without starving short compiler and schema
// steps indefinitely when Chrome, WindowServer, and task providers are active.
const niceLevel = parseInt(process.env.AGLIT_LOW_RESOURCE_NICE || '19', 10);
const alreadyActive = process.env.AGLIT_LOW_RESOURCE_ACTIVE === '1';
// Legacy serialization flags remain accepted, but no machine queue or CPU slot
// controls admission. Native producers still verify an actual ancestor-owned
// invocation record rather than trusting a LEASE_HELD marker.
function pidIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === 'EPERM'; }
}

function processIsAncestor(expected) {
  try {
    if (isWin) {
      const script = `$ErrorActionPreference='Stop';
$taskRows=@(Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId FROM Win32_Process' -ErrorAction Stop);
if($taskRows.Count -lt 1 -or $taskRows.Count -gt 20000){exit 1};
$taskParents=@{};
foreach($taskRow in $taskRows){
 $taskId=$taskRow.ProcessId;$taskParentId=$taskRow.ParentProcessId;
 if(($taskId -isnot [int] -and $taskId -isnot [long] -and $taskId -isnot [uint32]) -or ($taskParentId -isnot [int] -and $taskParentId -isnot [long] -and $taskParentId -isnot [uint32])){exit 1};
 $taskId=[long]$taskId;$taskParentId=[long]$taskParentId;
 if($taskId -lt 0 -or $taskId -gt 4294967295 -or $taskParentId -lt 0 -or $taskParentId -gt 4294967295 -or $taskParents.ContainsKey($taskId)){exit 1};
 $taskParents[$taskId]=$taskParentId;
};
$taskAncestorPid=[long]${process.ppid};$taskSeen=@{};
for($taskDepth=0;$taskDepth -lt 64 -and $taskAncestorPid -gt 0;$taskDepth++){
 if(!$taskParents.ContainsKey($taskAncestorPid) -or $taskSeen.ContainsKey($taskAncestorPid)){exit 1};
 if($taskAncestorPid -eq ${expected}){Write-Output 'ancestor';exit 0};
 $taskSeen[$taskAncestorPid]=$true;$taskAncestorPid=$taskParents[$taskAncestorPid];
};exit 1`;
      return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', timeout: 10000, maxBuffer: 4096, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim() === 'ancestor';
    }
    let candidate = process.ppid;
    const seen = new Set();
    for (let count = 0; count < 64 && candidate > 1 && !seen.has(candidate); count++) {
      if (candidate === expected) return true;
      seen.add(candidate);
      const parent = execFileSync('/bin/ps', ['-p', String(candidate), '-o', 'ppid='],
        { encoding: 'utf8', timeout: 5000, maxBuffer: 64, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      if (!/^[1-9]\d*$/.test(parent)) return false;
      candidate = Number(parent);
    }
  } catch { /* An unrelated record is not inherited process custody. */ }
  return false;
}

async function openWorkInvocation() {
  const inheritedRoot = process.env.AGLIT_LOW_RESOURCE_LOCK_ROOT;
  if (process.env.AGLIT_LOW_RESOURCE_LEASE_HELD === '1' && inheritedRoot) {
    const records = fs.readdirSync(inheritedRoot).filter(name => /^aglit-low-resource--?\d+-0\.lock$/.test(name));
    if (records.length !== 1) throw new Error('Original work invocation record is unavailable');
    const lockPath = path.join(inheritedRoot, records[0]);
    const ownerPath = path.join(lockPath, 'owner.json');
    const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
    if (!pidIsAlive(owner.pid) || !processIsAncestor(owner.pid)) throw new Error('Original work invocation owner is unavailable');
    return { inherited: true, lockRoot: inheritedRoot, lockPath, ownerPath };
  }
  const base = process.env.AGLIT_LOW_RESOURCE_LOCK_ROOT || os.tmpdir();
  if (!path.isAbsolute(base)) throw new Error('Work invocation root must be absolute');
  fs.mkdirSync(base, { recursive: true });
  const privateWindows = isWin
    ? require('./windows-work-invocation.cjs').createWindowsWorkInvocation(base, os.userInfo().uid)
    : null;
  const lockRoot = privateWindows?.lockRoot || fs.mkdtempSync(path.join(base, 'aglit-work-invocation-'));
  const lockPath = privateWindows?.lockPath || path.join(lockRoot, `aglit-low-resource-${os.userInfo().uid}-0.lock`);
  const ownerPath = path.join(lockPath, 'owner.json');
  if (!isWin) fs.mkdirSync(lockPath, { mode: 0o700 });
  fs.writeFileSync(ownerPath, JSON.stringify({ pid: process.pid,
    startedAt: new Date().toISOString(), command: commandArgs }), { flag: 'wx', mode: 0o600 });
  return { inherited: false, lockRoot, lockPath, ownerPath };
}

function closeWorkInvocation(lease) {
  if (!lease || lease.inherited) return;
  try {
    const owner = JSON.parse(fs.readFileSync(lease.ownerPath, 'utf8'));
    if (owner.pid !== process.pid) return;
  } catch {
    return;
  }
  fs.rmSync(lease.lockRoot, { recursive: true, force: true });
}

async function start() {
const workInvocation = await openWorkInvocation();
process.on('exit', () => closeWorkInvocation(workInvocation));
// This wrapper only lowers scheduling priority. Process-group suspension made unrelated runtime
// work appear frozen and could deadlock builds holding shared leases, so legacy throttle flags are
// intentionally ignored.
const throttleEnabled = false;
const alwaysYield = process.env.AGLIT_LOW_RESOURCE_ALWAYS_YIELD === '1';
const highRunMs = Math.max(50, parseInt(process.env.AGLIT_LOW_RESOURCE_HIGH_RUN_MS || '350', 10));
const highPauseMs = Math.max(
  50,
  parseInt(process.env.AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS || '1400', 10)
);
const extremeRunMs = Math.max(
  50,
  parseInt(process.env.AGLIT_LOW_RESOURCE_EXTREME_RUN_MS || '200', 10)
);
const extremePauseMs = Math.max(
  50,
  parseInt(process.env.AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS || '2200', 10)
);
const highLoadRatio = Math.max(
  0.1,
  Number.parseFloat(process.env.AGLIT_LOW_RESOURCE_HIGH_LOAD_RATIO || '0.75')
);
const extremeLoadRatio = Math.max(
  highLoadRatio,
  Number.parseFloat(process.env.AGLIT_LOW_RESOURCE_EXTREME_LOAD_RATIO || '1')
);
const healthUrl = String(process.env.AGLIT_LOW_RESOURCE_HEALTH_URL || '').trim();
const healthPollMs = Math.max(
  500,
  parseInt(process.env.AGLIT_LOW_RESOURCE_HEALTH_POLL_MS || '2000', 10)
);
const healthTimeoutMs = Math.max(
  250,
  parseInt(process.env.AGLIT_LOW_RESOURCE_HEALTH_TIMEOUT_MS || '1500', 10)
);
function quoteForShell(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function reniceGroup(pid, niceValue) {
  if (isWin || !pid || process.platform !== 'darwin') {
    return;
  }
  execFile('renice', [String(niceValue), '-g', String(pid)], error => {
    if (error && process.env.AGLIT_LOW_RESOURCE_DEBUG === '1') {
      console.error(
        `[low-resource-run] Failed to set absolute nice for group ${pid}: ${error.message}`
      );
    }
  });
}

function applyAbsoluteLowPriority() {
  if (isWin || alreadyActive) return;
  try {
    // nice(1) applies a relative increment. Managed runtimes may launch task providers at
    // nice=-20, so `nice -n 10` previously produced a build at nice=-10 and still starved the
    // browser. Set the wrapper itself to the absolute target before spawning; every descendant
    // (pnpm, Vite, esbuild, Xcode, git helpers) then inherits the same or a lower priority.
    os.setPriority(process.pid, niceLevel);
  } catch (error) {
    if (process.env.AGLIT_LOW_RESOURCE_DEBUG === '1') {
      console.error(
        `[low-resource-run] Failed to set absolute nice ${niceLevel}: ${error.message}`
      );
    }
  }
}

applyAbsoluteLowPriority();

let childCommand = commandArgs[0];
let childArgs = commandArgs.slice(1);

// Windows cannot execute pnpm's .cmd/.ps1 shim through spawn without a shell.
// pnpm supplies its exact CLI entrypoint to package scripts; run that entrypoint
// with Node so arguments remain separate and need no shell interpretation.
if (isWin && /^pnpm(?:\.cmd|\.ps1)?$/i.test(path.basename(childCommand))) {
  const pnpmCli = process.env.npm_execpath;
  if (pnpmCli && /^pnpm\.(?:cjs|mjs|js)$/i.test(path.basename(pnpmCli)) && fs.existsSync(pnpmCli)) {
    childCommand = process.execPath;
    childArgs = [pnpmCli, ...childArgs];
  } else {
    const { nativePackageManager } = require('../deploy/native-package-manager.cjs');
    const manager = nativePackageManager('pnpm');
    childCommand = manager.executable;
    childArgs = [...manager.args, ...childArgs];
  }
}

if (!isWin && !alreadyActive) {
  const commandLine = commandArgs.map(quoteForShell).join(' ');
  const taskPolicyAvailable = process.platform === 'darwin' && fs.existsSync('/usr/bin/taskpolicy');
  const priorityPrefix = taskPolicyAvailable
    ? `exec /usr/bin/taskpolicy -b /bin/sh -c ${quoteForShell(commandLine)}`
    : `exec /bin/sh -c ${quoteForShell(commandLine)}`;
  childCommand = '/bin/sh';
  childArgs = ['-c', priorityPrefix];
}

if (process.platform === 'darwin' && !alreadyActive && process.env.AGLIT_PACKAGE_OUTPUT_OPERATION !== undefined) {
  const owned = require('../deploy/package-output-lifecycle.cjs').groupCommand(childCommand, childArgs, 'finite');
  childCommand = owned.command;
  childArgs = owned.args;
}

const child = spawn(childCommand, childArgs, {
  stdio: 'inherit',
  detached: !isWin && !alreadyActive,
  env: {
    ...process.env,
    AGLIT_LOW_RESOURCE_ACTIVE: '1',
    AGLIT_LOW_RESOURCE_LEASE_HELD: '1',
    AGLIT_LOW_RESOURCE_LOCK_ROOT: workInvocation.lockRoot,
    NX_DAEMON: process.env.NX_DAEMON || 'false',
    // Keep Go-based build tools such as esbuild from fanning out across every
    // VM core. This preserves minification while leaving interactive runtime
    // processes responsive. Callers can explicitly raise the build-only cap.
    GOMAXPROCS: process.env.AGLIT_LOW_RESOURCE_GO_MAX_PROCS || process.env.GOMAXPROCS || '1',
    RAYON_NUM_THREADS: process.env.RAYON_NUM_THREADS || '1',
    UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || '1',
  },
});

// The workload uses its own process group so normal signals can reach every compiler/test child.
// Detached groups otherwise survive if this wrapper is killed abruptly (for example, when a tool
// session or terminal owner disappears). A separately detached watchdog binds that group to this
// exact parent process and tears it down even when this wrapper cannot run its signal handlers.
let ownerWatchdog = null;
if (!isWin && !alreadyActive && child.pid) {
  ownerWatchdog = spawn(
    process.execPath,
    [require.resolve('./process-owner-watchdog'), String(process.pid), String(child.pid)],
    { stdio: 'ignore', detached: true }
  );
  ownerWatchdog.unref();
}

if (!alreadyActive) {
  reniceGroup(child.pid, niceLevel);
}

let childExited = false;
let governorTimer = null;
let childStopped = false;
let healthBlocked = false;
let healthGuardArmed = false;
let healthProbeTimer = null;

function signalChildGroup(signal) {
  if (!child.pid) {
    return;
  }
  if (isWin || alreadyActive) {
    try {
      child.kill(signal);
    } catch (error) {
      if (error?.code !== 'ESRCH' && process.env.AGLIT_LOW_RESOURCE_DEBUG === '1') {
        console.error(`[low-resource-run] Failed to send ${signal} to child: ${error.message}`);
      }
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error?.code !== 'ESRCH' && process.env.AGLIT_LOW_RESOURCE_DEBUG === '1') {
      console.error(
        `[low-resource-run] Failed to send ${signal} to process group ${child.pid}: ${error.message}`
      );
    }
  }
}

function scheduleGovernorRun() {
  if (!throttleEnabled || childExited) {
    return;
  }
  if (healthBlocked) {
    // Degraded app health must throttle background work, never freeze it forever. The previous
    // branch left the process group in SIGSTOP until health recovered; if the health endpoint
    // depended on the pending deploy, that formed a permanent deadlock. Give the low-priority
    // group a short execution pulse, then yield again while the health guard remains blocked.
    if (childStopped) {
      signalChildGroup('SIGCONT');
      childStopped = false;
    }
    governorTimer = setTimeout(() => {
      if (childExited) {
        return;
      }
      signalChildGroup('SIGSTOP');
      childStopped = true;
      governorTimer = setTimeout(scheduleGovernorRun, extremePauseMs);
      governorTimer.unref?.();
    }, extremeRunMs);
    governorTimer.unref?.();
    return;
  }
  const cpuCount = Math.max(1, os.cpus().length);
  const loadRatio = os.loadavg()[0] / cpuCount;
  const extreme = loadRatio >= extremeLoadRatio;
  const shouldYield = alwaysYield || loadRatio >= highLoadRatio;
  if (!shouldYield) {
    if (childStopped) {
      signalChildGroup('SIGCONT');
      childStopped = false;
    }
    governorTimer = setTimeout(scheduleGovernorRun, 500);
    governorTimer.unref?.();
    return;
  }
  if (childStopped) {
    signalChildGroup('SIGCONT');
    childStopped = false;
  }
  const runMs = extreme ? extremeRunMs : highRunMs;
  const pauseMs = extreme ? extremePauseMs : highPauseMs;
  governorTimer = setTimeout(() => {
    if (childExited) {
      return;
    }
    signalChildGroup('SIGSTOP');
    childStopped = true;
    governorTimer = setTimeout(scheduleGovernorRun, pauseMs);
    governorTimer.unref?.();
  }, runMs);
  governorTimer.unref?.();
}

scheduleGovernorRun();

function scheduleHealthProbe(delayMs = healthPollMs) {
  if (!healthUrl || childExited) {
    return;
  }
  healthProbeTimer = setTimeout(() => {
    let parsed;
    try {
      parsed = new URL(healthUrl);
    } catch {
      return;
    }
    const transport = parsed.protocol === 'https:' ? https : http;
    const request = transport.get(parsed, response => {
      response.resume();
      const healthy = response.statusCode >= 200 && response.statusCode < 300;
      if (healthy) {
        healthGuardArmed = true;
        healthBlocked = false;
      } else if (healthGuardArmed) {
        healthBlocked = true;
      }
      scheduleHealthProbe();
    });
    request.setTimeout(healthTimeoutMs, () => request.destroy(new Error('health timeout')));
    request.on('error', () => {
      if (healthGuardArmed) {
        healthBlocked = true;
      }
      scheduleHealthProbe();
    });
  }, delayMs);
  healthProbeTimer.unref?.();
}

scheduleHealthProbe(0);

let shutdownSignal = null;
let forcedShutdownTimer = null;

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (shutdownSignal) {
      return;
    }
    shutdownSignal = signal;
    if (governorTimer) {
      clearTimeout(governorTimer);
    }
    if (healthProbeTimer) {
      clearTimeout(healthProbeTimer);
    }
    if (childStopped) {
      signalChildGroup('SIGCONT');
      childStopped = false;
    }
    signalChildGroup(signal);
    forcedShutdownTimer = setTimeout(() => {
      signalChildGroup('SIGKILL');
      const signalNumber = os.constants.signals?.[signal] || 1;
      process.exit(128 + signalNumber);
    }, 5_000);
  });
}

child.on('exit', (code, signal) => {
  childExited = true;
  if (forcedShutdownTimer) {
    clearTimeout(forcedShutdownTimer);
  }
  if (governorTimer) {
    clearTimeout(governorTimer);
  }
  if (healthProbeTimer) {
    clearTimeout(healthProbeTimer);
  }
  if (childStopped) {
    signalChildGroup('SIGCONT');
    childStopped = false;
  }
  if (ownerWatchdog?.pid) {
    try {
      ownerWatchdog.kill('SIGTERM');
    } catch {
      // The watchdog exits independently when the owned group disappears.
    }
  }
  const terminalSignal = shutdownSignal || signal;
  if (terminalSignal) {
    const signalNumber = os.constants.signals?.[terminalSignal] || 1;
    process.exit(128 + signalNumber);
  }
  process.exit(code ?? 1);
});

child.on('error', error => {
  console.error(`[low-resource-run] Failed to start child: ${error.message}`);
  process.exit(1);
});
}

start().catch(error => {
  console.error(`[low-resource-run] Failed to start: ${error.message}`);
  process.exit(error.exitCode || 1);
});

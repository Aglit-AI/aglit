'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// Windows ignores mkdir's POSIX mode. Create only fresh invocation directories
// with their final private DACL; never change the shared TEMP directory.
function createWindowsWorkInvocation(base, uid) {
  if (process.platform !== 'win32' || uid !== -1 || !path.win32.isAbsolute(base) ||
      path.win32.resolve(base).toLowerCase() !== base.toLowerCase() ||
      !fs.statSync(base).isDirectory()) throw Error('Canonical Windows work directory required');
  const lockRoot = path.join(base, 'aglit-work-invocation-' + crypto.randomBytes(3).toString('hex'));
  const lockPath = path.join(lockRoot, `aglit-low-resource-${uid}-0.lock`);
  const system = process.env.SystemRoot || 'C:\\Windows';
  const powershell = path.join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const env = { SystemRoot: system, WINDIR: system, PATH: path.join(system, 'System32'),
    PSModulePath: path.join(path.dirname(powershell), 'Modules'),
    AGLIT_WORK_INVOCATION_REQUEST: JSON.stringify({ base, lockRoot, lockPath, pid: process.pid }) };
  for (const key of ['TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
  const result = execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive',
    '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'windows-work-invocation.ps1')],
  { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 30000, maxBuffer: 4096 });
  if (result.trim() !== 'private-work-directories-created') throw Error('Private Windows work directory unavailable');
  return { lockRoot, lockPath };
}

module.exports = { createWindowsWorkInvocation };

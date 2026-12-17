'use strict';
// A CLI installation of Aglit Computer Use and a Host-managed mini computer cannot
// share one computer. The mini computer already refuses to start beside another
// Desktop (assertNoLegacyRuntime), but a mini computer runtime that was already running
// when the CLI installation took over kept running. It respawned a recovery runtime
// every ten minutes that failed its identity check (Production demo Iki, 2026-12-14..17).
// Once this CLI installation is running, it records that the mini computer is
// superseded and stops its runtime. The mini computer's native startup (launch agent
// or scheduled task) then exits on the record. Files and profile are kept, and the
// record is ignored once the superseding installation is gone.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');

const KIND = 'aglit-mini-computer-superseded-v1';

function miniPaths() {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return null;
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') : process.env.LOCALAPPDATA;
  if (typeof base !== 'string' || !path.isAbsolute(base)) return null;
  const parent = path.join(base, 'Aglit Customer Guest');
  return {parent, root: path.join(parent, 'cli-installation'), record: path.join(parent, 'superseded-by-cli.json')};
}

/** The live installation that superseded this mini computer, or null. */
function supersedingInstallation() {
  const paths = miniPaths();
  if (!paths) return null;
  let record;
  try { record = JSON.parse(fs.readFileSync(paths.record, 'utf8')); } catch { return null; }
  if (record?.kind !== KIND || typeof record.root !== 'string' || !path.isAbsolute(record.root) ||
      record.root === paths.parent || record.root.startsWith(paths.parent + path.sep)) return null;
  return fs.existsSync(path.join(record.root, 'installation.json')) ? record : null;
}

function runtimeProcesses(root) {
  const prefix = root + path.sep;
  if (process.platform === 'darwin') {
    const rows = execFileSync('/bin/ps', ['-axo', 'pid=,comm='], {encoding: 'utf8', timeout: 10000, maxBuffer: 4 * 1024 ** 2});
    return rows.split('\n').map(row => /^\s*(\d+)\s+(.+)$/.exec(row)).filter(Boolean)
      .filter(match => match[2].trim().startsWith(prefix)).map(match => Number(match[1]))
      .filter(pid => Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid);
  }
  const output = execFileSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop';[Console]::Write((@(Get-CimInstance Win32_Process)|Where-Object{$_.ExecutablePath}|ForEach-Object{[string]$_.ProcessId+\"`t\"+$_.ExecutablePath}) -join \"`n\")"],
    {encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 ** 2});
  return output.split('\n').map(row => row.split('\t')).filter(([, file]) => file && file.trim().toLowerCase().startsWith(prefix.toLowerCase()))
    .map(([pid]) => Number(pid)).filter(pid => Number.isSafeInteger(pid) && pid > 4 && pid !== process.pid);
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** Called by a running, non-mini CLI installation. Returns what it did, or null. */
async function retireSupersededMiniComputer(installation, state) {
  const paths = miniPaths();
  if (!paths || !state?.running || typeof installation?.root !== 'string' || !path.isAbsolute(installation.root)) return null;
  if (installation.root === paths.parent || installation.root.startsWith(paths.parent + path.sep)) return null;
  if (!fs.existsSync(path.join(paths.root, 'installation.json'))) return null;
  const existing = supersedingInstallation();
  if (existing?.root !== installation.root) {
    const temporary = paths.record + '.' + crypto.randomUUID();
    fs.writeFileSync(temporary, JSON.stringify({kind: KIND, version: 1, root: installation.root,
      deviceId: typeof state.deviceId === 'string' ? state.deviceId : null, recordedAt: new Date().toISOString()}) + '\n',
    {flag: 'wx', mode: 0o600});
    fs.renameSync(temporary, paths.record);
    process.stderr.write(`aglit: recorded that this installation supersedes the mini computer in ${paths.parent}\n`);
  }
  const pids = runtimeProcesses(paths.root);
  if (!pids.length) return {recorded: true, stopped: 0};
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch { /* Already gone. */ } }
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && pids.some(alive)) await new Promise(resolve => setTimeout(resolve, 250));
  // A supervised candidate deliberately ignores an unsignaled quit; it is superseded too.
  const remaining = runtimeProcesses(paths.root);
  for (const pid of remaining) { try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ } }
  process.stderr.write(`aglit: stopped ${pids.length} superseded mini computer process(es)` +
    (remaining.length ? ` (${remaining.length} forced)` : '') + '; its files and profile were kept\n');
  return {recorded: true, stopped: pids.length, forced: remaining.length};
}

module.exports = {supersedingInstallation, retireSupersededMiniComputer};

'use strict';
const fs = require('node:fs'), path = require('node:path');
const {execFileSync, spawn} = require('node:child_process');
const {control} = require('./control.cjs');
const installation = require('./installation.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const STARTUP_MS = 135000, LOCK_GRACE_MS = 30000, UPDATE_RECOVERY_GRACE_MS = 135000;

function processes() {
  const rows = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,uid=,lstart=,command='], {
    encoding: 'utf8', timeout: 5000, maxBuffer: 8 * 1024 ** 2, env: {...process.env, LC_ALL: 'C'},
  });
  return rows.split('\n').flatMap(line => {
    const row = /^\s*(\d+)\s+(\d+)\s+(\w+\s+\w+\s+\d+\s+\d+:\d+:\d+\s+\d+)\s+(.+)$/.exec(line);
    if (!row || Number(row[2]) !== process.getuid()) return [];
    const startedAt = Date.parse(row[3]);
    return Number.isFinite(startedAt) ? [{pid: Number(row[1]), startedAt, command: row[4]}] : [];
  });
}

function findRuntime(executable) {
  const matches = processes().filter(candidate => candidate.command === executable + ' --computer-use');
  if (matches.length > 1) throw Error('Multiple installed Desktop processes; activation remains pending');
  return matches[0];
}

function present(target) {
  return processes().some(candidate => candidate.pid === target.pid && candidate.startedAt === target.startedAt && candidate.command === target.command);
}

function report(event, target, reason) {
  process.stderr.write(JSON.stringify({component: 'desktop-startup-watchdog', at: new Date().toISOString(), event, pid: target?.pid, reason}) + '\n');
}

function canRetire(target) {
  const reason = require('./updates.cjs').guestRestartHold(
    { executable: target.command.slice(0, -' --computer-use'.length) }, target.pid);
  if (reason) report('retirement-deferred', target, reason);
  return !reason && present(target);
}

function arm(target) {
  try {
    const log = fs.openSync(path.join(installation.root, 'runtime.log'), 'a', 0o600);
    try {
      const worker = spawn(process.execPath, [__filename, String(target.pid), String(target.startedAt)], {
        detached: true, stdio: ['ignore', log, log],
      });
      worker.on('error', error => report('worker-error', target, error.code));
      worker.unref();
    } finally { fs.closeSync(log); }
  } catch (error) { report('worker-error', target, error.code); }
}

async function watch(target, executable, retry = false) {
  const updates = require('./updates.cjs');
  const config = path.join(installation.profile, 'ipc/sdk-ipc.json');
  const livenessFile = path.join(installation.root, 'runtime-liveness.json');
  const superseded = () => fs.existsSync(path.join(installation.root, 'uninstalling.json')) || installation.readInstallation().executable !== executable;
  const liveness = () => {
    try {
      const value = updates.privateJson(livenessFile);
      if (value?.kind === 'aglit-computer-use-liveness-v1' && value.pid === target.pid && Date.parse(value.at) >= target.startedAt) return value.state;
    } catch { /* Missing and stale records do not establish readiness. */ }
  };
  const status = async () => {
    try { return await control(config, 'status', {}, undefined, 2000); }
    catch { return null; }
  };
  const deadline = Math.max(Date.now(), target.startedAt + STARTUP_MS);
  const lockFile = path.join(installation.root, 'updating.lock');
  let answered = false, recordedRunning = false;
  while (!superseded() && present(target) && liveness() !== 'quit') {
    const current = await status();
    const state = liveness();
    if (superseded() || state === 'quit' || !present(target)) return;
    if (current?.running && current.pid !== target.pid) return;
    answered ||= current?.pid === target.pid;
    recordedRunning ||= state === 'running';
    if (current?.running && state === 'running') {
      if (retry) report('restart-ready', target);
      await retireOlder(target, executable, lockFile, updates);
      return;
    }
    if (Date.now() >= deadline) {
      if (answered || recordedRunning) {
        report('startup-unconfirmed', target, answered ? 'sdk-answered-without-fresh-liveness' : 'liveness-without-sdk-status');
        return;
      }
      const unlock = updates.lock(lockFile);
      if (unlock) {
        let replacement;
        try {
          if (superseded() || liveness() === 'quit' || !present(target)) return;
          const final = await status();
          if (final?.pid || liveness() || superseded() || !present(target)) return;
          report('startup-timeout', target, retry ? 'retry-exhausted' : 'no-authenticated-sdk-status');
          if (retry || !canRetire(target)) return;
          process.kill(target.pid, 'SIGKILL');
          const exitDeadline = Date.now() + 10000;
          while (present(target) && Date.now() < exitDeadline) await delay(250);
          if (present(target) || superseded()) return;
          replacement = installation.start({watchStartup: false});
          report('restart-launched', replacement);
        } finally { unlock(); }
        const occurrence = findRuntime(executable);
        if (occurrence?.pid === replacement.pid) await watch(occurrence, executable, true);
        return;
      }
      if (Date.now() >= deadline + UPDATE_RECOVERY_GRACE_MS) { report('startup-unconfirmed', target, 'update-lock-busy'); return; }
    }
    await delay(1000);
  }
}

async function retireOlder(target, executable, lockFile, updates) {
  const runtimeRoot = path.join(installation.root, 'runtimes');
  const relative = path.relative(runtimeRoot, executable).split(path.sep);
  if (relative[0] === '..' || relative[1] !== 'runtime') return;
  const suffix = path.sep + relative.slice(1).join(path.sep) + ' --computer-use';
  const older = processes().filter(candidate => {
    if (candidate.startedAt >= target.startedAt || !candidate.command.startsWith(runtimeRoot + path.sep) || !candidate.command.endsWith(suffix)) return false;
    const generation = candidate.command.slice(runtimeRoot.length + 1, -suffix.length);
    return /^[\w.-]+$/.test(generation) && !['.', '..', relative[0]].includes(generation);
  });
  if (!older.length) return;
  const deadline = Date.now() + LOCK_GRACE_MS;
  do {
    const unlock = updates.lock(lockFile);
    if (unlock) {
      try {
        const current = () => installation.readInstallation().executable === executable && present(target) && !fs.existsSync(path.join(installation.root, 'uninstalling.json'));
        const activating = () => fs.existsSync(path.join(installation.root, 'update-activation.json'));
        if (!current()) return;
        if (activating()) {
          if (!fs.existsSync(path.join(installation.root, 'update-transaction.json'))) return;
          const recovered = await updates.recoverActivation(true);
          if (!recovered.accepted || recovered.runtimePid !== target.pid || !current() || activating()) return;
        }
        for (const candidate of older) {
          if (!present(candidate) || !canRetire(candidate)) continue;
          try { process.kill(candidate.pid, 'SIGTERM'); }
          catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
        const exitDeadline = Date.now() + 5000;
        while (older.some(present) && Date.now() < exitDeadline) await delay(250);
        if (!present(target)) return;
        for (const candidate of older) {
          if (present(candidate)) {
            if (!canRetire(candidate)) continue;
            try { process.kill(candidate.pid, 'SIGKILL'); }
            catch (error) { if (error.code !== 'ESRCH') throw error; }
          }
          report('older-runtime-retired', candidate);
        }
      } finally { unlock(); }
      return;
    }
    await delay(1000);
  } while (Date.now() < deadline);
}

async function main() {
  if (process.platform !== 'darwin' || installation.miniComputer || installation.development) return;
  const pid = Number(process.argv[2]), startedAt = Number(process.argv[3]);
  const {executable} = installation.readInstallation();
  const target = findRuntime(executable);
  if (target?.pid !== pid || target.startedAt !== startedAt) return;
  const updates = require('./updates.cjs');
  const unlock = updates.lock(path.join(installation.root, 'startup-watchdog.json'));
  if (!unlock) return;
  try { await watch(target, executable); } finally { unlock(); }
}

if (require.main === module) main().catch(error => {
  report('worker-error', {pid: Number(process.argv[2])}, error.code || error.message);
  process.exitCode = 1;
});
module.exports = {arm, findRuntime};

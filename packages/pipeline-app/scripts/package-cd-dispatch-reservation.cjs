'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const storage = require('./package-cd-storage.cjs');
const root = path.resolve(__dirname, '../../..');
const coordinator = path.join(__dirname, 'package-cd.cjs');
const heavy = path.join(root, 'scripts/deploy/with-heavy-deploy-lease.js');
const globalRoot = path.join(os.homedir(), '.aglit-ai/deploy/aglit-ai/.deploy-locks');
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const supportsDispatchReservation = (platform = process.platform) => platform === 'darwin';
function privateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== directory || stat.uid !== process.getuid() || stat.mode & 0o077) throw Error('Private Package CD dispatch state required');
}
function readFile(file, maximum, privateMode = true) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid() || before.mode & (privateMode ? 0o077 : 0o022) || before.size < 1 || before.size > maximum || fs.realpathSync(file) !== file) throw Error('Original dispatch file custody unavailable');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const held = fs.fstatSync(fd), bytes = fs.readFileSync(fd), after = fs.lstatSync(file);
    if (['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(key => before[key] !== held[key] || held[key] !== after[key]) || bytes.length !== before.size) throw Error('Original dispatch file changed');
    return bytes;
  } finally { fs.closeSync(fd); }
}
function stopRequested(file) {
  try { readFile(file, 32); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function requestStop(file) {
  try { fs.writeFileSync(file, 'stop\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST' || !stopRequested(file)) throw Error('Dispatch stop marker unavailable'); }
}
function ordinaryArgs(args, reservationId) {
  if (!Array.isArray(args) || args.length > 16 || args.some(value => typeof value !== 'string' || value.length > 4096 || /[\0\r\n]/.test(value))) throw Error('Invalid Package CD dispatch arguments');
  const result = args.filter(value => value !== '--'), index = result.indexOf('--dispatch-reserved');
  if (reservationId) {
    if (!uuid.test(reservationId) || index < 0 || result[index + 1] !== reservationId || result.lastIndexOf('--dispatch-reserved') !== index) throw Error('Original dispatch occurrence required');
    result.splice(index, 2);
  } else if (index >= 0) throw Error('Reserved dispatch mode requires its original occurrence');
  return result;
}
function validateAncestor(record, stopFile) {
  const leaseRoot=process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT;
  if (typeof leaseRoot!=='string' || !path.isAbsolute(leaseRoot) || path.resolve(leaseRoot)!==leaseRoot ||
      path.dirname(leaseRoot)!==path.join(globalRoot,'build-invocations') || !uuid.test(path.basename(leaseRoot))) throw Error('Canonical independent dispatch invocation required');
  const directory=fs.lstatSync(leaseRoot);
  if (!directory.isDirectory() || directory.isSymbolicLink() || fs.realpathSync(leaseRoot)!==leaseRoot || directory.uid!==process.getuid() || directory.mode&0o022) throw Error('Owned dispatch invocation required');
  const expected = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
  if (!Number.isSafeInteger(expected) || expected < 2 || expected !== process.ppid) throw Error('Actual dispatch lease ancestor required');
  const lease = JSON.parse(readFile(path.join(leaseRoot, 'build.lease/owner.json'), 16384, false));
  if (lease.pid !== expected || lease.label !== 'package-cd-dispatch' || lease.family !== 'build' || lease.hostname !== os.hostname() || lease.cwd !== root || !Number.isFinite(Date.parse(lease.startedAt)) || Date.parse(lease.startedAt) < record.createdAt || Date.parse(lease.startedAt) > Date.now() + 120000) throw Error('Original dispatch invocation ownership required');
  process.kill(expected, 0);
  const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, maxBuffer: 32768 };
  const parent = execFileSync('/bin/ps', ['-p', String(expected), '-o', 'ppid='], options).trim();
  const command = execFileSync('/bin/ps', ['-p', String(expected), '-o', 'command='], options).trim();
  if (parent !== String(record.launcherPid) || !command.includes(heavy) || !command.includes('--label package-cd-dispatch') || !command.includes(stopFile)) throw Error('Original native dispatch wrapper required');
  return Object.freeze({ownerPid:expected,leaseRoot});
}

/** An actual ancestor retains process custody without a machine build mutex.
 * The queue owns per-package workflow exclusion and independent workers inherit
 * only this exact invocation record. */
async function dispatchReservation({ config, configPath, args, reservationId }) {
  if (!supportsDispatchReservation()) throw Error('Parallel dispatch reservation is not supported on this native platform');
  if (!config || !path.isAbsolute(config.stateDirectory || '') || !Array.isArray(config.targets) || !config.targets.length || !path.isAbsolute(configPath || '') || fs.realpathSync(configPath) !== configPath) throw Error('Canonical Package CD configuration required');
  const argumentsList = ordinaryArgs(args, reservationId), configIndex = argumentsList.indexOf('--config');
  if (configIndex < 0 || path.resolve(argumentsList[configIndex + 1] || '') !== configPath || argumentsList.includes('--plan') || argumentsList.includes('--status')) throw Error('Dispatch reservation requires an operational Package CD invocation');
  const configBytes = readFile(configPath, 1024 * 1024, false);
  if (JSON.stringify(JSON.parse(configBytes)) !== JSON.stringify(config)) throw Error('Package CD configuration changed before dispatch');
  const directory = path.join(config.stateDirectory, 'dispatch-reservations', reservationId || randomUUID());
  const requestFile = path.join(directory, 'reservation.json'), stopFile = path.join(directory, 'stop');
  if (reservationId) {
    privateDirectory(config.stateDirectory); privateDirectory(path.dirname(directory)); privateDirectory(directory);
    const record = JSON.parse(readFile(requestFile, 16384));
    const keys = ['version', 'id', 'configPath', 'configSha256', 'argumentsSha256', 'launcherPid', 'createdAt'];
    if (!record || Object.keys(record).sort().join(',') !== keys.sort().join(',') || record.version !== 1 || record.id !== reservationId || record.configPath !== configPath || record.configSha256 !== hash(configBytes) || record.argumentsSha256 !== hash(JSON.stringify(argumentsList)) || !Number.isSafeInteger(record.launcherPid) || record.launcherPid < 2 || !Number.isSafeInteger(record.createdAt) || record.createdAt > Date.now()) throw Error('Original dispatch request binding required');
    const custody = validateAncestor(record, stopFile);
    const sameCustody = () => { const current=validateAncestor(record,stopFile);return current.ownerPid===custody.ownerPid && current.leaseRoot===custody.leaseRoot; };
    let stopping = false;
    const drain = () => { stopping = true; try { requestStop(stopFile); } catch { console.error('Package CD drain marker unavailable; admission remains stopped.'); } };
    process.on('SIGTERM', drain); process.on('SIGINT', drain);
    return {
      reserved: true,
      shouldStop() {
        try { return stopping || stopRequested(stopFile) || !sameCustody(); } catch { return true; }
      },
      workerEnv(base = process.env) {
        if(!sameCustody())throw Error('Original dispatch invocation changed');
        const env = { ...base, AGLIT_HEAVY_DEPLOY_LOCK_ROOT: custody.leaseRoot, AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID: String(custody.ownerPid) };
        // iOS can release its own heavy work before external polling. It must
        // never release the ancestor that still reserves other package workers.
        delete env.AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH;
        return env;
      },
      close() { process.off('SIGTERM', drain); process.off('SIGINT', drain); },
    };
  }
  if (process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID !== undefined || process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT !== undefined && process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT !== globalRoot) throw Error('Start Package CD outside another heavy deploy owner');
  // Preserve the registered original-host capacity binding. Actual commands
  // retain their existing independent storage.run assertions and native watch.
  storage.assertCapacity(storage.configuration(config.targets[0].directory, config.stateDirectory));
  fs.mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 }); privateDirectory(config.stateDirectory);
  fs.mkdirSync(path.dirname(directory), { recursive: true, mode: 0o700 }); privateDirectory(path.dirname(directory));
  fs.mkdirSync(directory, { mode: 0o700 }); privateDirectory(directory);
  const record = { version: 1, id: path.basename(directory), configPath, configSha256: hash(configBytes), argumentsSha256: hash(JSON.stringify(argumentsList)), launcherPid: process.pid, createdAt: Date.now() };
  fs.writeFileSync(requestFile, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 });
  const drain = () => { try { requestStop(stopFile); } catch { console.error('Package CD drain marker unavailable; preserving admitted work.'); } };
  process.on('SIGTERM', drain); process.on('SIGINT', drain);
  let closedNormally = false;
  try {
    const exitCode = await new Promise((accept, reject) => {
      const child = spawn(process.execPath, [heavy, '--label', 'package-cd-dispatch', '--dispatch-stop-file', stopFile, '--', process.execPath, coordinator, ...argumentsList, '--dispatch-reserved', record.id], {
        cwd: root, stdio: 'inherit', shell: false, env: { ...process.env, AGLIT_HEAVY_DEPLOY_LOCK_ROOT: globalRoot },
      });
      child.once('error', () => reject(Error('Package CD dispatch reservation could not start')));
      child.once('close', (code, signal) => {
        if (signal) reject(Error('Package CD dispatch reservation closure was interrupted'));
        else { closedNormally = true; accept(Number.isInteger(code) ? code : 1); }
      });
    });
    return { reserved: false, exitCode };
  } finally {
    process.off('SIGTERM', drain); process.off('SIGINT', drain);
    // Only this completed launcher's exact small handoff files are disposable.
    // Changed or additional content is retained for inspection.
    try {
      privateDirectory(directory);
      if (closedNormally && JSON.stringify(JSON.parse(readFile(requestFile, 16384))) === JSON.stringify(record) && fs.readdirSync(directory).every(name => ['reservation.json', 'stop'].includes(name))) {
        if (stopRequested(stopFile)) fs.unlinkSync(stopFile);
        fs.unlinkSync(requestFile); fs.rmdirSync(directory);
      }
    } catch { /* Preserve unknown handoff state without changing release outcome. */ }
  }
}
module.exports = { dispatchReservation, supportsDispatchReservation };

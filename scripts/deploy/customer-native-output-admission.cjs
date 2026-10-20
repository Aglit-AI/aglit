'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const disk = require('./heavy-deploy-lease-disk-admission.cjs');

// Preserve one exact prior base/output while admitting one new candidate.
// Unknown/successful outputs consume slots; admission never retires a base.
// This start margin covers the observed ~1.864 GB Apps with room for packaging;
// it is not an allocation cap, concurrent reservation, or physical-host guard.
const OUTPUT_ALLOWANCE_BYTES = 4_000_000_000;
const MAX_RELEASE_ENTRIES = 256;
const MAX_OUTPUT_DIRECTORIES = 2;
const OUTPUT = /^customer-native-guest-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const RECEIPT = 'native-output-admission.json';
const fail = (reason, message) => Object.assign(Error('Native archive output admission blocked: ' + message + '; existing outputs preserved'), { capacityReason: reason });
const need = (value, reason, message) => { if (!value) throw fail(reason, message); };
const identity = value => {
  need(['dev', 'ino', 'uid', 'gid', 'mode', 'birthtimeNs'].every(key => typeof value[key] === 'bigint' && value[key] >= 0n), 'inventory', 'exact native filesystem identities unavailable');
  return [value.dev, value.ino, value.uid, value.gid, value.mode, value.birthtimeNs].map(String).join(':');
};
const stamp = value => [identity(value), value.size, value.nlink, value.mtimeNs, value.ctimeNs].map(String).join(':');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const absent = file => { try { fs.lstatSync(file); return false; } catch (error) { if (error.code === 'ENOENT') return true; throw error; } };

function directory(file) {
  const value = fs.lstatSync(file, { bigint: true });
  need(value.isDirectory() && !value.isSymbolicLink() && fs.realpathSync(file) === file &&
    value.uid === BigInt(process.getuid()) && !(value.mode & 0o022n), 'inventory', 'canonical owned output directory required');
  return value;
}
function input(value) {
  need(process.platform === 'darwin' && value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === 'output,repo,sourceCommit', 'configuration', 'exact native output inputs required');
  const { repo, output, sourceCommit } = value;
  need(typeof repo === 'string' && path.isAbsolute(repo) && path.resolve(repo) === repo && repo.length <= 4096 &&
    typeof output === 'string' && path.isAbsolute(output) && path.resolve(output) === output && output.length <= 4096 &&
    !/[\0\r\n]/.test(repo + output) && typeof sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(sourceCommit), 'configuration', 'canonical checkout, output and source required');
  const release = path.join(repo, 'release');
  need(path.dirname(output) === release && OUTPUT.test(path.basename(output)), 'configuration', 'new isolated native guest UUID output required');
  directory(repo);
  return { repo, output, sourceCommit, release };
}
function pool(release) {
  if (absent(release)) return [];
  const before = directory(release), entries = [], handle = fs.opendirSync(release);
  let count = 0;
  try {
    for (let entry; (entry = handle.readSync()) !== null;) {
      need(++count <= MAX_RELEASE_ENTRIES, 'inventory', 'release inventory exceeds 256 direct entries');
      if (!entry.name.startsWith('customer-native-guest-')) continue;
      need(OUTPUT.test(entry.name), 'inventory', 'unknown native guest output name requires inspection');
      const file = path.join(release, entry.name), value = directory(file);
      entries.push({ output: file, identity: identity(value) });
    }
  } finally { handle.closeSync(); }
  need(identity(before) === identity(directory(release)), 'inventory', 'release parent changed during inventory');
  return entries.sort((a, b) => a.output.localeCompare(b.output));
}
function capacity(value) {
  try {
    return disk.inspect({ mode: 'allocating', allowanceBytes: OUTPUT_ALLOWANCE_BYTES,
      roots: [value.output, path.join(value.repo, 'packages/desktop-app/.cache')] });
  } catch (cause) {
    if (cause.capacityReason === 'low-space') {
      const free = Math.min(...cause.admission.volumes.map(volume => volume.freeBytes));
      throw fail('low-space', 'freeBytes=' + free + ', requiredBytes=' + cause.admission.requiredBytes +
        ' (canonical reserve=' + disk.RESERVE_BYTES + ', archive start margin=' + OUTPUT_ALLOWANCE_BYTES + ')');
    }
    throw fail('inventory', 'native capacity is unavailable; keep the attempt waiting');
  }
}
function availablePool(value) {
  const entries = pool(value.release);
  need(entries.length < MAX_OUTPUT_DIRECTORIES, 'output-pool', entries.length + ' prior native guest outputs occupy the two-slot pool; preserve required delta bases and reconcile the original output lifecycle before retrying: ' + entries.map(row => path.basename(row.output)).join(', '));
  need(absent(value.output), 'output-pool', 'selected output already exists');
  return entries;
}
function inspect(value) {
  value = input(value); const prior = availablePool(value);
  return { kind: 'customer-native-output-admission-v1', state: 'ready', output: value.output,
    maxOutputDirectories: MAX_OUTPUT_DIRECTORIES, preservedPriorOutputDirectories: prior.length, capacity: capacity(value) };
}
function admit(value) {
  inspect(value); value = input(value);
  const locks = path.join(value.repo, '.build-locks');
  if (absent(locks)) { try { fs.mkdirSync(locks, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; } }
  const locksIdentity = identity(directory(locks));
  const lock = path.join(locks, 'customer-native-output-admission.lock');
  let gate, root, receipt, gateStamp;
  try {
    try { gate = fs.openSync(lock, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); }
    catch (cause) { if (cause.code === 'EEXIST') throw fail('admission-busy', 'prior admission owner requires exact reconciliation'); throw cause; }
    fs.writeFileSync(gate, JSON.stringify({ kind: 'customer-native-output-gate-v1', pid: process.pid, token: crypto.randomUUID() }));
    fs.fsyncSync(gate); gateStamp = stamp(fs.fstatSync(gate, { bigint: true }));
    need(locksIdentity === identity(directory(locks)), 'inventory', 'admission parent changed');
    const prior = availablePool(value); const admitted = capacity(value);
    if (absent(value.release)) fs.mkdirSync(value.release, { mode: 0o700 });
    const releaseIdentity = identity(directory(value.release));
    need(JSON.stringify(availablePool(value)) === JSON.stringify(prior), 'inventory', 'retained base/output identity changed before candidate claim');
    fs.mkdirSync(value.output, { mode: 0o700 });
    root = fs.openSync(value.output, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    const original = fs.fstatSync(root, { bigint: true });
    need(identity(original) === identity(directory(value.output)) && releaseIdentity === identity(directory(value.release)), 'inventory', 'new output native identity changed');
    const file = path.join(value.output, RECEIPT);
    receipt = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    const record = { kind: 'customer-native-output-owner-v1', sourceCommit: value.sourceCommit,
      output: value.output, nativeIdentity: identity(original), pid: process.pid, ppid: process.ppid,
      token: crypto.randomUUID(), admittedAt: new Date().toISOString(), reserveBytes: disk.RESERVE_BYTES,
      allowanceBytes: OUTPUT_ALLOWANCE_BYTES, preservedPriorOutputs: prior, terminalState: 'unknown' };
    // This is admission/identity evidence only. Neither process exit, afterSign
    // nor a missing PID proves terminal child closure or authorizes collection.
    const bytes = Buffer.from(JSON.stringify(record) + '\n'); fs.writeFileSync(receipt, bytes); fs.fsyncSync(receipt); fs.fsyncSync(root);
    const parent = fs.openSync(value.release, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
    const receiptStamp = stamp(fs.fstatSync(receipt, { bigint: true }));
    const heldRoot = root, heldReceipt = receipt;
    let closed = false;
    const assertCurrent = () => {
      need(!closed && identity(original) === identity(fs.fstatSync(heldRoot, { bigint: true })) &&
        identity(original) === identity(directory(value.output)), 'inventory', 'owned output inode changed');
      need(receiptStamp === stamp(fs.fstatSync(heldReceipt, { bigint: true })) &&
        receiptStamp === stamp(fs.lstatSync(file, { bigint: true })), 'inventory', 'immutable output owner receipt changed');
      const current = Buffer.alloc(bytes.length + 1), count = fs.readSync(heldReceipt, current, 0, current.length, 0);
      need(count === bytes.length && digest(current.subarray(0, count)) === digest(bytes) &&
        receiptStamp === stamp(fs.fstatSync(heldReceipt, { bigint: true })) &&
        receiptStamp === stamp(fs.lstatSync(file, { bigint: true })), 'inventory', 'immutable bounded owner receipt changed');
      const entries = pool(value.release);
      const expected = [...prior, { output: value.output, identity: identity(original) }].sort((a, b) => a.output.localeCompare(b.output));
      need(JSON.stringify(entries) === JSON.stringify(expected), 'output-pool', 'retained base/output or candidate identities changed; preserve delta bases and reconcile the original lifecycle');
    };
    assertCurrent();
    return { record, capacity: admitted, assertCurrent, close() {
      if (closed) return; closed = true; fs.closeSync(heldReceipt); fs.closeSync(heldRoot); root = undefined; receipt = undefined;
    } };
  } catch (cause) {
    if (receipt !== undefined) { fs.closeSync(receipt); receipt = undefined; }
    if (root !== undefined) { fs.closeSync(root); root = undefined; }
    if (cause.capacityReason) throw cause;
    throw fail('inventory', 'output claim could not be confirmed; inspect the preserved claim before retrying');
  } finally {
    if (gate !== undefined) {
      try {
        need(gateStamp && gateStamp === stamp(fs.fstatSync(gate, { bigint: true })) &&
          gateStamp === stamp(fs.lstatSync(lock, { bigint: true })) && locksIdentity === identity(directory(locks)), 'inventory', 'admission gate changed; preserve it for reconciliation');
        fs.unlinkSync(lock);
      } catch (cause) {
        if (receipt !== undefined) { fs.closeSync(receipt); receipt = undefined; }
        if (root !== undefined) { fs.closeSync(root); root = undefined; }
        throw cause;
      } finally { fs.closeSync(gate); }
    }
  }
}
module.exports = { inspect, admit, OUTPUT_ALLOWANCE_BYTES, MAX_RELEASE_ENTRIES, MAX_OUTPUT_DIRECTORIES };

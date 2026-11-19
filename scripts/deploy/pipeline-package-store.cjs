'use strict';
// One shared download store, serialized across native lanes and idle retirement.
// Unknown/interrupted locks are evidence. A lock whose recorded owner process no longer
// exists on this device is archived (renamed, not deleted) so it cannot block every later build.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const GiB = 1024 ** 3;
const MINIMUM_FREE_BYTES = require('./pipeline-disk-budget.cjs').RUNNING_RESERVE_BYTES;
const allocatingAdmission = require('./heavy-deploy-lease-disk-admission.cjs');
const RECOVERY_FREE_BYTES = allocatingAdmission.RESERVE_BYTES + allocatingAdmission.DEFAULT_ALLOWANCE_BYTES;
async function privateDirectory(directory,authorize) {
  if(process.platform==='win32')return require('./pipeline-windows-private.cjs').ensurePrivateDirectory(directory,authorize);
  for (let p = directory; ; p = path.dirname(p)) {
    if (fs.existsSync(p)) { const s = fs.lstatSync(p); if (!s.isDirectory() || s.isSymbolicLink()) throw Error('Unsafe Pipeline store path'); }
    if (p === path.dirname(p)) break;
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const s = fs.lstatSync(directory);
  if ((s.mode & 0o077) || process.getuid && s.uid !== process.getuid()) throw Error('Pipeline store must be owner-private');
}
function storeRoot(store) {
  if (!path.isAbsolute(store) || path.basename(store) !== 'package-store' || path.basename(path.dirname(store)) !== 'shared') throw Error('Invalid Pipeline package store');
  return path.dirname(path.dirname(store));
}
// Read-only pre-claim admission. Existing or unknown lock owners keep later
// builds queued; their PID, age or missing owner record never authorizes repair.
function storeOccupied(store) {
  storeRoot(store);
  for (let p = store; ; p = path.dirname(p)) {
    let stat;try { stat = fs.lstatSync(p); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw Error('Unsafe Pipeline store path; queued builds preserved');
    if (stat && [store, path.dirname(store)].includes(p)) {
      if(process.platform==='win32')require('./pipeline-windows-private.cjs').admitPrivateDirectory(p);
      else if((stat.mode & 0o077) || process.getuid && stat.uid !== process.getuid())throw Error('Pipeline store must be owner-private; queued builds preserved');
    }
    if (p === path.dirname(p)) break;
  }
  try { fs.lstatSync(path.join(path.dirname(store), '.package-store-lock')); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function reclaimDeadOwner(lock) {
  let owner;
  try { owner = JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8')); } catch { return false; }
  if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 1 || owner.pid === process.pid) return false;
  try { process.kill(owner.pid, 0); return false; }
  catch (error) { if (error.code !== 'ESRCH') return false; }
  const archived = lock + '.reclaimed-' + Date.now() + '-' + owner.pid;
  try { fs.renameSync(lock, archived); } catch (error) { if (error.code === 'ENOENT') return true; throw error; }
  console.error('Pipeline package store lock from exited process ' + owner.pid + ' archived at ' + archived);
  return true;
}
async function acquireStore({ store, jobId, authorize = async () => {}, stopped = () => false, wait = true }) {
  storeRoot(store); await privateDirectory(path.dirname(store),authorize); await privateDirectory(store,authorize);
  const lock = path.join(path.dirname(store), '.package-store-lock'), owner = path.join(lock, 'owner.json');
  const bytes = JSON.stringify({ version: 1, jobId, pid: process.pid, nonce: crypto.randomUUID(), startedAt: Date.now() });
  const started = Date.now();
  for (;;) {
    if (stopped()) throw Error('Pipeline store operation stopped');
    await authorize();
    try { if(process.platform==='win32')require('./pipeline-windows-private.cjs').createExclusiveDirectory(lock);else fs.mkdirSync(lock, { mode: 0o700 }); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (reclaimDeadOwner(lock)) continue;
      if (!wait || Date.now() - started > 600000) throw Error('Pipeline package store occupied; existing owner preserved');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  fs.writeFileSync(owner, bytes, { flag: 'wx', mode: 0o600 });
  let closed = false;
  return () => {
    if (closed) return;
    const current=process.platform==='win32'?require('./pipeline-windows-private.cjs').heldPrivateBytes(owner,32768).toString('utf8'):fs.readFileSync(owner,'utf8');
    if (fs.lstatSync(lock).isSymbolicLink() || fs.lstatSync(owner).isSymbolicLink() || current !== bytes) throw Error('Pipeline store owner changed; lock preserved');
    fs.unlinkSync(owner); fs.rmdirSync(lock); closed = true;
  };
}
async function allocation(directory) {
  if (process.platform === 'win32') throw Error('Pipeline allocated-byte accounting requires a native Windows adapter');
  // Native lanes can contain millions of files. A concurrent build can make
  // allocated-byte accounting exceed one minute without changing the budget.
  // A low-priority native build still needs bounded, responsive metadata I/O.
  // Scope the policy to this accounting child; retain its inherited CPU nice.
  const darwin=process.platform==='darwin';
  const executable=darwin?'/bin/sh':'/usr/bin/du';
  const args=darwin?['-c','/usr/sbin/taskpolicy -B -p "$$" && exec /usr/bin/du -sk "$1"','pipeline-allocation',directory]:['-sk',directory];
  const { stdout: output } = await execFile(executable, args, { encoding: 'utf8', timeout: darwin?300000:180000, maxBuffer: 4096 });
  const match = output.match(/^(\d+)\s/);
  if (!match || !Number.isSafeInteger(Number(match[1]) * 1024)) throw Error('Pipeline allocation unavailable');
  return Number(match[1]) * 1024;
}
function assertIdleLanes(root) {
  // Lane layout is target[/platform]/ABI. Never traverse sources or caches.
  let inspected = 0;
  function visit(directory, depth) {
    if (++inspected > 256) throw Error('Pipeline lane inventory exceeded its bound');
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === '.build-lock') throw Error('Pipeline lane occupied or uncertain; retirement deferred');
      if (entry.isSymbolicLink()) throw Error('Unknown Pipeline lane link; retirement deferred');
      if (entry.isDirectory() && depth < 3 && !['source', 'cache', 'shared', 'release-tooling', '.git'].includes(entry.name)) visit(path.join(directory, entry.name), depth + 1);
    }
  }
  visit(root, 0);
}
async function capacity(store) {
  const root = storeRoot(store);
  const rootBytes = await allocation(root), storeBytes = await allocation(store), disk = fs.statfsSync(root);
  // Deliberately separate from the stronger job-specific artifact admission floor.
  const value = { version: 1, observedAt: Date.now(), rootBytes, storeBytes, freeBytes: disk.bavail * disk.bsize,
    rootLimitBytes: 100 * GiB, storeLimitBytes: 20 * GiB, minimumFreeBytes: MINIMUM_FREE_BYTES };
  value.admitted = value.rootBytes < value.rootLimitBytes && value.storeBytes < value.storeLimitBytes && value.freeBytes >= value.minimumFreeBytes;
  return value;
}
function assertFreeSpace(store) {
  const root = storeRoot(store), disk = fs.statfsSync(root);
  const freeBytes = disk.bavail * disk.bsize;
  if (!Number.isSafeInteger(freeBytes) || freeBytes < MINIMUM_FREE_BYTES) throw Error('Pipeline disk reserve exhausted; at least 10 GB free is required, including for cache hits');
  return freeBytes;
}
async function assertCapacity(store) {
  // Job admission is a fresh native free-space query. Recursive root/store
  // allocation belongs to idle retention and must not delay a leased build.
  const value = { version: 1, observedAt: Date.now(), freeBytes: assertFreeSpace(store),
    minimumFreeBytes: MINIMUM_FREE_BYTES, admitted: true, allocationAccounting: 'idle-retention' };
  console.log(JSON.stringify({ pipelineStorageAdmission: value }));
  return value;
}
async function retireStore({ store, run, pm, capacityRecovery = false }) {
  if (typeof capacityRecovery !== 'boolean') throw Error('Invalid Pipeline capacity recovery mode');
  // Run only inside the existing idle listener's canonical machine-heavy lease.
  const receipt = path.join(path.dirname(store), 'retention.json');
  if (fs.existsSync(receipt)) {
    const stat = fs.lstatSync(receipt);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32768 || (stat.mode & 0o077)) throw Error('Unsafe store retirement receipt');
    const previous = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    if (!capacityRecovery && Number.isSafeInteger(previous.after?.observedAt) && Date.now() - previous.after.observedAt < 86400000) return;
  }
  assertIdleLanes(storeRoot(store));
  const close = await acquireStore({ store, jobId: 'idle-retention', wait: false });
  try {
    assertIdleLanes(storeRoot(store));
    const before = await capacity(store);
    // Explicit recovery must make room for the next default allocating command,
    // not stop as soon as the smaller running/store reserve is available.
    if (capacityRecovery && before.admitted && before.freeBytes >= RECOVERY_FREE_BYTES) {
      console.log(JSON.stringify({ pipelineCapacityRecovery: { state: 'not-needed', requiredFreeBytes: RECOVERY_FREE_BYTES, capacity: before } }));
      return;
    }
    assertIdleLanes(storeRoot(store));
    await run(pm.executable, [...pm.args, 'store', 'prune', '--store-dir', store], { timeout: 240000 });
    const after = await capacity(store);
    const report = { version: 1, before, after, netFreeBytes: after.freeBytes - before.freeBytes };
    const file = path.join(path.dirname(store), 'retention.json'), temporary = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(report) + '\n', { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, file);
    console.log(JSON.stringify({ pipelineStoreRetirement: report }));
    return report;
  } finally { close(); }
}
module.exports = { storeOccupied, acquireStore, capacity, assertCapacity, retireStore, assertIdleLanes, assertFreeSpace };

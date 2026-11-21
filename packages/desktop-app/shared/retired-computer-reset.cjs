'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { drivePaths } = require('../api/src/services/devices/folder-sync-storage.cjs');

const {nativeIdentityRecord, rotateRetiredComputerIdentity} = require('./native-computer-identity.cjs');

const markerName = 'confirmed-team-reset.json';
function identity(file) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory() || fs.realpathSync(file) !== file ||
      process.getuid && stat.uid !== BigInt(process.getuid())) throw Error('Original local directory required: ' + file);
  return stat.dev + ':' + stat.ino;
}

function resetRoots(profile, environment) {
  if (!['dev', 'staging', 'production'].includes(environment)) throw Error('Unknown Computer Use environment');
  const drive = drivePaths(os.homedir(), environment);
  return [drive.root, drive.privateRoot, profile];
}

// Never cross into a mounted volume or follow a project symlink during cleanup.
function eraseTree(file, volume) {
  const entry = fs.lstatSync(file, { bigint: true });
  if (entry.dev !== volume) throw Error('Unmount the volume inside the Aglit Drive before continuing');
  if (!entry.isDirectory() || entry.isSymbolicLink()) { fs.unlinkSync(file); return; }
  for (const name of fs.readdirSync(file)) eraseTree(path.join(file, name), volume);
  fs.rmdirSync(file);
}

// The native operator confirms all three exact paths. Reject a Drive with known
// projects belonging to a second account. External project aliases are unlinked.
function inspect(profile, environment, ownerId, protectedPaths) {
  const dirs = resetRoots(profile, environment);
  for (const dir of dirs) {
    if (protectedPaths.some(file => file === dir || file.startsWith(dir + path.sep)))
      throw Error('Move the running application or checkout outside the Drive before resetting');
  }
  const profileKey = createHash('sha256').update('current-employee-layout-v2\0' + profile).digest('hex');
  for (const indices of [path.join(dirs[0], 'folder-sync', '.profiles'), path.join(dirs[1], 'state', '.profiles')]) {
    if (identity(indices) && fs.readdirSync(indices).some(name =>
      name !== profileKey + '.json' && name !== profileKey + '.sync-budget.json'))
      throw Error('Another Computer Use profile uses this Drive. Preserve its projects before erasing it.');
  }
  for (const sub of ['projects', 'sources','names']) {
    const records = path.join(dirs[1],sub);
    if (!identity(records)) continue;
    for (const name of fs.readdirSync(records)) {
      const file = path.join(records,name);
      if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() ||
          JSON.parse(fs.readFileSync(file,'utf8')).owner !== ownerId)
        throw Error('The Drive contains another account’s records. Preserve those projects before erasing it.');
    }
  }
  return dirs.map(identity);
}

function prepare(root, profile, environment, ownerId, protectedPaths, expected, origin, deviceId) {
  const ids = inspect(profile, environment, ownerId, protectedPaths);
  if (JSON.stringify(ids) !== JSON.stringify(expected)) throw Error('The Drive or profile changed during reset');
  const device = nativeIdentityRecord(profile, origin).read();
  if (device.deviceId !== deviceId) throw Error('Original native device identity changed');
  const marker = { version: 2, origin: device.origin, deviceId, environment, id: randomUUID(), ids, pid: process.pid };
  const target = path.join(root, markerName);
  const temp = target + '.' + marker.id;
  fs.writeFileSync(temp, JSON.stringify(marker), { flag:'wx', mode:0o600 });
  try { fs.linkSync(temp, target); } finally { fs.unlinkSync(temp); }
}

function finish(root, profile, environment) {
  const marker = path.join(root, markerName);
  if (!fs.existsSync(marker)) return;
  const stat = fs.lstatSync(marker);
  if (!stat.isFile() || fs.realpathSync(marker) !== marker || stat.size > 2048 ||
      process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077))) throw Error('Private local reset confirmation required');
  const receipt = JSON.parse(fs.readFileSync(marker, 'utf8'));
  if (![1, 2].includes(receipt.version) || receipt.environment !== environment || !/^[a-f0-9-]{36}$/.test(receipt.id) ||
      !Array.isArray(receipt.ids) || receipt.ids.length !== 3 || !Number.isSafeInteger(receipt.pid) || receipt.pid <= 0)
    throw Error('Invalid local reset confirmation');
  try { process.kill(receipt.pid,0); throw Error('Quit the previous Computer Use process before resetting'); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
  if (receipt.version === 2) {
    const current = nativeIdentityRecord(profile, receipt.origin).read().deviceId;
    if (current !== receipt.deviceId && current !== receipt.id)
      throw Error('Original native device identity changed before reset');
  }
  const dirs = resetRoots(profile, environment);
  for (const [index,dir] of dirs.entries()) {
    const previous = receipt.ids[index], pending = dir + '.erasing-' + receipt.id;
    const original = identity(dir);
    if (original && original === previous) {
      if (identity(pending)) throw Error('Conflicting pending Drive reset');
      fs.renameSync(dir,pending);
    } else if (original && !(dir === profile && fs.readdirSync(dir).length === 0))
      throw Error('Computer Use state changed since reset confirmation');
    if (identity(pending)) {
      if (identity(pending) !== previous) throw Error('Pending reset identity changed');
      eraseTree(pending, fs.statSync(path.dirname(pending), { bigint: true }).dev);
    }
  }
  fs.mkdirSync(profile,{recursive:true,mode:0o700});
  if (receipt.version === 2) rotateRetiredComputerIdentity(profile, receipt.origin, receipt.deviceId, receipt.id);
  fs.unlinkSync(marker);
}
module.exports = { inspect, prepare, finish, resetRoots };

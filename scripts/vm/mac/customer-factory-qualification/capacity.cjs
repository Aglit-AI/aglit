'use strict';
// Physical factory preparation only. Advisory capacity never reserves bytes or admits a VM.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const c = require('./build-contract.cjs');
const RAW_FLOOR = 32 * 1024 ** 3;
// Explicit preparation-v4 policy for this fresh, unbooted restore operation;
// this is not an Apple minimum or the separate export/qualification policy.
const PREPARATION_RAW_FLOOR = 16 * 1024 ** 3;
const basis = 'volume-available-capacity-for-important-usage';
const run = (program, args, input, maximum = 65536) => execFileSync(program, args, {
  input, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C', LC_ALL: 'C' },
  stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], timeout: 15000, maxBuffer: maximum,
});
function admitForFloor(custody, helper, restoreHelper, destination, requiredImportantBytes, rawFloor) {
  c.need(Number.isSafeInteger(requiredImportantBytes) && requiredImportantBytes >= RAW_FLOOR);
  custody.directory(destination);
  const item = custody.file(helper, 1048576);
  c.need(item.size === restoreHelper.bytes && custody.hash(item) === restoreHelper.sha256);
  c.signedRestoreHelper(helper, restoreHelper); custody.stable();
  const dataPath = '/System/Volumes/Data';
  const directories = [destination, dataPath];
  const original = directories.map(file => fs.statSync(file, { bigint: true }));
  c.need(original.every(s => s.isDirectory()) && original[0].dev === original[1].dev);
  const volume = mount => {
    // Native diskutil metadata legitimately contains arrays outside the fixed
    // volume fields. The closed source-input parser intentionally does not.
    const value = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'],
      run('/usr/sbin/diskutil', ['info', '-plist', mount])).toString('utf8'));
    c.need(value && typeof value === 'object' && !Array.isArray(value) && value.MountPoint === mount && value.FilesystemType === 'apfs' && value.Internal === true && value.Bootable === true &&
      (mount !== dataPath || value.Writable === true) && typeof value.APFSVolumeGroupID === 'string' &&
      /^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/.test(value.APFSVolumeGroupID) &&
      typeof value.APFSContainerReference === 'string' && /^disk[0-9]+$/.test(value.APFSContainerReference));
    return [value.APFSVolumeGroupID, value.APFSContainerReference].join(':');
  };
  const boot = volume('/'), data = volume(dataPath); c.need(boot === data);
  const raw = () => {
    custody.stable();
    const current = directories.map(file => fs.statSync(file, { bigint: true }));
    c.need(current.every((s, i) => s.dev === original[i].dev && s.ino === original[i].ino && s.uid === original[i].uid && s.mode === original[i].mode));
    const space = fs.statfsSync(destination, { bigint: true }), bytes = space.bavail * space.bsize;
    if (bytes >= 0n && bytes <= BigInt(Number.MAX_SAFE_INTEGER) && !(bytes >= BigInt(rawFloor))) {
      throw Object.assign(c.reject(), { customerFactoryCapacityFailure: 'raw-floor', observedCapacityBytes: Number(bytes), requiredCapacityBytes: rawFloor });
    }
    c.need(bytes >= BigInt(rawFloor) && bytes <= BigInt(Number.MAX_SAFE_INTEGER)); return Number(bytes);
  };
  const observe = () => {
    raw(); c.need(volume('/') === boot && volume(dataPath) === data);
    const text = run(helper, ['--important-capacity', destination], undefined, 32).toString('utf8');
    c.need(/^(?:0|[1-9][0-9]{0,15})\n$/.test(text));
    const important = Number(text.slice(0, -1));
    if (Number.isSafeInteger(important) && important >= 0 && !(important >= requiredImportantBytes)) {
      throw Object.assign(c.reject(), { customerFactoryCapacityFailure: 'important-low', observedCapacityBytes: important, requiredCapacityBytes: requiredImportantBytes });
    }
    c.need(Number.isSafeInteger(important) && important >= requiredImportantBytes);
    const observedRawBytes = raw(); c.need(volume('/') === boot && volume(dataPath) === data); custody.stable();
    return { basis, requiredImportantBytes, rawFloorBytes: rawFloor, observedImportantBytes: important, observedRawBytes,
      restoreHelper: { ...restoreHelper } };
  };
  return Object.freeze({ raw, observe });
}
function admitCapacity(custody, helper, restoreHelper, destination, requiredImportantBytes) {
  return admitForFloor(custody, helper, restoreHelper, destination, requiredImportantBytes, RAW_FLOOR);
}
function admitPreparationCapacity(custody, helper, restoreHelper, destination, requiredImportantBytes) {
  return admitForFloor(custody, helper, restoreHelper, destination, requiredImportantBytes, PREPARATION_RAW_FLOOR);
}
module.exports = { admitCapacity, admitPreparationCapacity, RAW_FLOOR, PREPARATION_RAW_FLOOR, basis };

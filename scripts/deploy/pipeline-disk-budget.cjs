'use strict';
// Machine free space is checked before claiming work and throughout its writes.
// Retention can defer safely; low capacity must keep work queued, never bypass it.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const BUILD_HEADROOM_BYTES = 10_000_000_000;
const RUNNING_RESERVE_BYTES = BUILD_HEADROOM_BYTES;
function existingAncestor(target) {
  if (!path.isAbsolute(target)) throw Error('Absolute Pipeline storage path required');
  for (let current = target; ; current = path.dirname(current)) {
    try { if (!fs.statSync(current).isDirectory()) throw Error('Pipeline storage ancestor must be a directory'); return current; }
    catch (error) { if (error.code !== 'ENOENT' || current === path.dirname(current)) throw error; }
  }
}
function inspectGuest(config, { minimum = BUILD_HEADROOM_BYTES, statfs = fs.statfsSync } = {}) {
  const configured = config.minimumBuildFreeBytes ?? 0;
  if (!Number.isSafeInteger(configured) || configured < 0) throw Error('Invalid Pipeline disk floor');
  if (!Number.isSafeInteger(minimum) || minimum < RUNNING_RESERVE_BYTES) throw Error('Invalid running disk reserve');
  const requiredBytes = Math.max(minimum, configured);
  const roots = [config.releasePipelineDirectory || path.join(os.homedir(), 'Projects/aglit-ai-release-pipeline'),
    config.artifactDirectory || config.buildDirectory || path.join(config.stateDirectory, 'artifacts')];
  const volumes = roots.map(root => {
    const disk = statfs(existingAncestor(root));
    const freeBytes = disk.bavail * disk.bsize;
    if (!Number.isSafeInteger(freeBytes) || freeBytes < 0) throw Error('Pipeline free-space inventory unavailable');
    return { root, freeBytes };
  });
  return { admitted: volumes.every(volume => volume.freeBytes >= requiredBytes), requiredBytes, volumes };
}
function measuredBytes(value) {
  return 'guestFreeBytes=' + Math.min(...value.volumes.map(volume => volume.freeBytes)) +
    '; requiredBytes=' + value.requiredBytes +
    (value.physicalHost ? '; originalHostFreeBytes=' + value.physicalHost.freeBytes : '');
}
function inventoryError(scope, original, observed) {
  const code = typeof original?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(original.code) ? original.code : 'UNAVAILABLE';
  const error = Error('Pipeline ' + scope + ' capacity inventory unavailable [' + code + ']' +
    (observed ? '; ' + measuredBytes(observed) : ''));
  if (original?.capacityReason !== undefined) error.capacityReason = original.capacityReason;
  if (code !== 'UNAVAILABLE') error.code = code;
  return error;
}
function inspect(config, options) {
  let value, physicalHost;
  try { value = inspectGuest(config, options); }
  catch (error) { throw inventoryError('guest', error); }
  try { physicalHost = require('./pipeline-original-host-capacity.cjs').inspect(config); }
  catch (error) { throw inventoryError('original physical-host', error, value); }
  return { ...value, physicalHost, admitted: value.admitted && (!physicalHost || physicalHost.freeBytes >= value.requiredBytes) };
}
function assertBuildCapacity(config, options) {
  const value = inspect(config, options);
  if (!value.admitted) throw Object.assign(Error('Insufficient Pipeline disk headroom before starting work: ' + measuredBytes(value)),{capacityReason:'low-space'});
  return value;
}
function watch(config, onPressure, { statfs = fs.statfsSync, intervalMs = 1000, schedule = setInterval, cancel = clearInterval } = {}) {
  assertBuildCapacity(config, { statfs });
  let failed = false, closeHost = () => {};
  const trip = error => { if (failed) return; failed = true; closeHost(); onPressure(error); };
  const check = () => {
    if (failed) return;
    let value;
    try { value = inspectGuest(config, { minimum: RUNNING_RESERVE_BYTES, statfs }); }
    catch (error) {
      const unavailable = inventoryError('guest', error);
      unavailable.message += '; requiredBytes=' + RUNNING_RESERVE_BYTES + '; stopping owned build work';
      trip(Object.assign(unavailable,{capacityReason:'guest-reserve'})); return;
    }
    if (value.admitted) return;
    trip(Object.assign(Error('Pipeline guest disk reserve reached: ' + measuredBytes(value) + '; stopping owned build work'),{capacityReason:'guest-reserve'}));
  };
  const timer = schedule(check, intervalMs);
  timer.unref?.();
  try { closeHost = require('./pipeline-original-host-capacity.cjs').watch(config, trip, Math.max(RUNNING_RESERVE_BYTES, config.minimumBuildFreeBytes ?? 0)); }
  catch (error) { cancel(timer); throw error; }
  return Object.assign(() => { cancel(timer); return closeHost(); },{ready:closeHost.ready||Promise.resolve()});
}
module.exports = { inspect, assertBuildCapacity, watch, BUILD_HEADROOM_BYTES, RUNNING_RESERVE_BYTES };

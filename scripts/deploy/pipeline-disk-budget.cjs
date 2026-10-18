'use strict';
// Machine free space is checked before claiming work and throughout its writes.
// Retention can defer safely; low capacity must keep work queued, never bypass it.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const BUILD_HEADROOM_BYTES = 25_000_000_000;
const RUNNING_RESERVE_BYTES = 25_000_000_000;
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
  const requiredBytes = Math.max(minimum, minimum === BUILD_HEADROOM_BYTES ? configured : 0);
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
function inspect(config, options) {
  const value = inspectGuest(config, options);
  const physicalHost = require('./pipeline-original-host-capacity.cjs').inspect(config);
  return { ...value, physicalHost, admitted: value.admitted && (!physicalHost || physicalHost.freeBytes >= value.requiredBytes) };
}
function assertBuildCapacity(config, options) {
  const value = inspect(config, options);
  if (!value.admitted) throw Object.assign(Error('Insufficient guest or original physical-host disk headroom: Pipeline requires ' + value.requiredBytes + ' bytes (25 GB default) before starting work; outputs preserved'),{capacityReason:'low-space'});
  return value;
}
function watch(config, onPressure, { statfs = fs.statfsSync, intervalMs = 1000, schedule = setInterval, cancel = clearInterval } = {}) {
  assertBuildCapacity(config, { statfs });
  let failed = false, closeHost = () => {};
  const trip = error => { if (failed) return; failed = true; closeHost(); onPressure(error); };
  const check = () => {
    if (failed) return;
    try { if (inspectGuest(config, { minimum: RUNNING_RESERVE_BYTES, statfs }).admitted) return; } catch { /* Unknown capacity also stops writes. */ }
    trip(Object.assign(Error('Pipeline disk reserve reached or unavailable: stopping owned build work with at least 25 GB required; outputs preserved'),{capacityReason:'guest-reserve'}));
  };
  const timer = schedule(check, intervalMs);
  timer.unref?.();
  try { closeHost = require('./pipeline-original-host-capacity.cjs').watch(config, trip, RUNNING_RESERVE_BYTES); }
  catch (error) { cancel(timer); throw error; }
  return Object.assign(() => { cancel(timer); return closeHost(); },{ready:closeHost.ready||Promise.resolve()});
}
module.exports = { inspect, assertBuildCapacity, watch, BUILD_HEADROOM_BYTES, RUNNING_RESERVE_BYTES };

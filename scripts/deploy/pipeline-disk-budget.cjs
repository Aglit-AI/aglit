'use strict';
// Machine free space is checked before claiming work and throughout its writes.
// Retention can defer safely; low capacity must keep work queued, never bypass it.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const GiB = 1024 ** 3;
const BUILD_HEADROOM_BYTES = 64 * GiB;
const RUNNING_RESERVE_BYTES = 32 * GiB;
function existingAncestor(target) {
  if (!path.isAbsolute(target)) throw Error('Absolute Pipeline storage path required');
  for (let current = target; ; current = path.dirname(current)) {
    try { if (!fs.statSync(current).isDirectory()) throw Error('Pipeline storage ancestor must be a directory'); return current; }
    catch (error) { if (error.code !== 'ENOENT' || current === path.dirname(current)) throw error; }
  }
}
function inspect(config, { minimum = BUILD_HEADROOM_BYTES, statfs = fs.statfsSync } = {}) {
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
function assertBuildCapacity(config, options) {
  const value = inspect(config, options);
  if (!value.admitted) throw Error('Insufficient disk headroom: Pipeline requires 64 GiB before starting work; outputs preserved');
  return value;
}
function watch(config, onPressure, { statfs = fs.statfsSync, intervalMs = 1000, schedule = setInterval, cancel = clearInterval } = {}) {
  assertBuildCapacity(config, { statfs });
  let failed = false;
  const check = () => {
    if (failed) return;
    try { if (inspect(config, { minimum: RUNNING_RESERVE_BYTES, statfs }).admitted) return; } catch { /* Unknown capacity also stops writes. */ }
    failed = true;
    onPressure(Error('Pipeline disk reserve reached: stopping owned build work with 32 GiB reserved; outputs preserved'));
  };
  const timer = schedule(check, intervalMs);
  timer.unref?.();
  return () => cancel(timer);
}
module.exports = { inspect, assertBuildCapacity, watch, BUILD_HEADROOM_BYTES, RUNNING_RESERVE_BYTES };

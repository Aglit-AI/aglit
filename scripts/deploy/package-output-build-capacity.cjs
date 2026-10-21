'use strict';
// Packaging only: the caller retains its original ChildProcess and stops this
// observation before receipt publication, native sealing or output maintenance.
const path = require('node:path');
const disk = require('./heavy-deploy-lease-disk-admission.cjs');
const KIND = 'aglit-package-build-wrapper-capacity-v1';
const reasons = new Set(['running-reserve', 'running-inventory']);
const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...expected].sort().join(',');
function validVolumes(volumes) {
  if (!Array.isArray(volumes) || volumes.length > 19) return false;
  const devices = new Set(), roots = new Set();
  for (const row of volumes) {
    if (!keys(row, ['device', 'roots', 'freeBytes']) || typeof row.device !== 'string' ||
        !/^\d+$/.test(row.device) || devices.has(row.device) || !Number.isSafeInteger(row.freeBytes) ||
        row.freeBytes < 0 || !Array.isArray(row.roots) || !row.roots.length || row.roots.length > 19) return false;
    devices.add(row.device);
    for (const root of row.roots) {
      if (typeof root !== 'string' || root.length > 4096 || /[\0\r\n]/.test(root) ||
          !path.isAbsolute(root) || path.resolve(root) !== root || roots.has(root)) return false;
      roots.add(root);
    }
  }
  return roots.size <= 19;
}
function frame(error) {
  const value = error?.capacityObservation;
  if (!keys(value, ['kind', 'state', 'wrapperStarted', 'capacityReason', 'reserveBytes', 'volumes']) ||
      value.kind !== KIND || value.state !== 'stopping' || value.wrapperStarted !== true ||
      value.reserveBytes !== disk.RESERVE_BYTES || !reasons.has(value.capacityReason) ||
      !validVolumes(value.volumes)) return null;
  if (value.capacityReason === 'running-inventory' && value.volumes.length ||
      value.capacityReason === 'running-reserve' && (!value.volumes.length ||
        !value.volumes.some(row => row.freeBytes < disk.RESERVE_BYTES))) return null;
  return value;
}
function pressure(reason, volumes) {
  const value = { kind: KIND, state: 'stopping', wrapperStarted: true,
    capacityReason: reason, reserveBytes: disk.RESERVE_BYTES, volumes };
  const error = Object.assign(Error(JSON.stringify(value)), {
    capacityReason: reason, packageWrapperStarted: true, exitCode: 75, capacityObservation: value,
  });
  if (!frame(error)) throw Error('Invalid native package capacity observation');
  return error;
}
function watch(roots, onPressure, { inspect = disk.inspect, schedule = setInterval, cancel = clearInterval } = {}) {
  if (!Array.isArray(roots) || roots.length > 16 || typeof onPressure !== 'function')
    throw Error('Bounded original package build output roots required');
  const policy = disk.policy(['--disk-mode', 'maintenance', ...roots.flatMap(root => ['--disk-output-root', root])]);
  let closed = false, timer;
  const close = () => { if (!closed) { closed = true; if (timer !== undefined) cancel(timer); } };
  const check = () => {
    if (closed) return;
    let observed;
    try {
      observed = inspect(policy);
      // Reuse the native cwd/home/tmp/declared-volume observation, with no new
      // allowance or maintenance claim. The running floor remains ten GB.
      if (!keys(observed, ['kind', 'state', 'mode', 'reserveBytes', 'allowanceBytes', 'requiredBytes', 'volumes', 'admissionOnly']) ||
          observed.kind !== 'heavy-deploy-disk-capacity-v1' || observed.state !== 'admitted' ||
          observed.mode !== 'maintenance' || observed.reserveBytes !== disk.RESERVE_BYTES ||
          observed.allowanceBytes !== 0 || observed.requiredBytes !== 0 || observed.admissionOnly !== true ||
          !validVolumes(observed.volumes) || !observed.volumes.length)
        throw Error('Incomplete package disk observation');
      const low = observed.volumes.some(row => !Number.isSafeInteger(row.freeBytes) || row.freeBytes < 0 ||
        row.freeBytes < disk.RESERVE_BYTES);
      if (!low) return;
      observed = pressure('running-reserve', observed.volumes);
    } catch {
      observed = pressure('running-inventory', []);
    }
    close(); onPressure(observed);
  };
  timer = schedule(check, 1000);
  if (closed) cancel(timer);
  check();
  return close;
}
module.exports = { watch, frame, KIND };

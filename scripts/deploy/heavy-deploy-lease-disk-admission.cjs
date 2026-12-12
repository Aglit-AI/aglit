'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// Match pipeline-disk-budget.cjs. This generic local admission intentionally has
// no controller/physical-host dependency; those original-host guards stay active.
const RESERVE_BYTES = 10_000_000_000;
// Compatibility start margin, not a prediction/cap on an arbitrary child. A
// reviewed larger operation needs a larger allowance and every external output,
// store or cache volume declared with --disk-output-root. cwd/home/tmp are always
// checked.
// Maintenance explicitly declares no payload allocation; it is never
// inferred from the command/label or inherited environment. No post-spawn disk
// watcher kills uploads, and the short global gate makes no future reservation.
const DEFAULT_ALLOWANCE_BYTES = 2_000_000_000;
// Native intermediates and swap together consumed nearly 5 GB on the Mac
// Android runner. The launcher and competing builders use the same estimate.
const ANDROID_ALLOWANCE_BYTES = 5_000_000_000;
// A multi-ABI bundle grew the build tree by 6.03 GB. With swap and
// concurrent volume activity, the observed peak draw was 10.35 GB.
const ANDROID_BUNDLE_ALLOWANCE_BYTES = 10_500_000_000;
const MAX_ALLOWANCE_BYTES = 100_000_000_000;
const MAX_OUTPUT_ROOTS = 16;
const KIND = 'heavy-deploy-disk-capacity-v1';
const error = (message, capacityReason = 'configuration', exitCode = 2) =>
  Object.assign(Error(message), { capacityReason, packageCommandStarted: false, exitCode });

function policy(args) {
  let mode = 'allocating', allowanceBytes = DEFAULT_ALLOWANCE_BYTES, floorDisabled = false;
  const roots = [], seen = new Set();
  for (let i = 0; i < args.length; i += 1) {
    const name = args[i];
    if (!name.startsWith('--disk-')) continue;
    if (!['--disk-mode', '--disk-floor', '--disk-allowance-bytes', '--disk-output-root'].includes(name) ||
        name !== '--disk-output-root' && seen.has(name) || i + 1 >= args.length) {
      throw error('Explicit valid heavy-work disk options required');
    }
    seen.add(name);
    const value = args[++i];
    if (name === '--disk-mode') {
      if (!['allocating', 'maintenance'].includes(value)) throw error('Disk mode must be allocating or maintenance');
      mode = value;
    } else if (name === '--disk-floor') {
      if (value !== 'disabled') throw error('Explicit disk floor override must be disabled');
      floorDisabled = true;
    } else if (name === '--disk-allowance-bytes') {
      allowanceBytes = Number(value);
      if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(allowanceBytes) ||
          allowanceBytes < DEFAULT_ALLOWANCE_BYTES || allowanceBytes > MAX_ALLOWANCE_BYTES) {
        throw error('Disk allowance must be an integer from 2000000000 through 100000000000 bytes');
      }
    } else {
      if (!path.isAbsolute(value) || path.resolve(value) !== value || /[\0\r\n]/.test(value) ||
          value.length > 4096 || roots.length >= MAX_OUTPUT_ROOTS) throw error('Bounded canonical absolute disk output roots required');
      roots.push(value);
    }
  }
  if (mode === 'maintenance' && seen.has('--disk-allowance-bytes')) throw error('Maintenance declares nonallocating work, not an allocation allowance');
  if (floorDisabled && (mode !== 'allocating' || seen.has('--disk-allowance-bytes'))) throw error('Disk floor override requires allocating mode without an allowance override');
  return { mode, allowanceBytes: mode === 'maintenance' ? 0 : allowanceBytes, roots, ...(floorDisabled ? { floorDisabled: true } : {}) };
}

function ancestor(root) {
  for (let current = root; ; current = path.dirname(current)) {
    try {
      const stat = fs.lstatSync(current, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(current) !== current) throw Error('Canonical existing disk ancestor required');
      return { current, stat };
    } catch (cause) {
      if (cause.code !== 'ENOENT' || current === path.dirname(current)) throw cause;
    }
  }
}

function inspect(value) {
  try {
    const defaults = [process.cwd(), os.homedir(), os.tmpdir()].map(root => fs.realpathSync(root));
    const volumes = new Map();
    for (const root of [...new Set([...defaults, ...value.roots])]) {
      const { current, stat: before } = ancestor(root);
      const disk = fs.statfsSync(current, { bigint: true });
      if (typeof disk.bavail !== 'bigint' || typeof disk.bsize !== 'bigint' || disk.bavail < 0n || disk.bsize <= 0n) throw Error('Native disk counters unavailable');
      const bytes = disk.bavail * disk.bsize;
      if (bytes > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Native disk counters exceed exact range');
      const after = fs.lstatSync(current, { bigint: true });
      if (before.dev !== after.dev || before.ino !== after.ino || !after.isDirectory() ||
          after.isSymbolicLink() || fs.realpathSync(current) !== current) throw Error('Disk output ancestor changed');
      const device = String(before.dev), prior = volumes.get(device);
      volumes.set(device, { device, roots: [...(prior?.roots || []), root],
        freeBytes: Math.min(prior?.freeBytes ?? Number(bytes), Number(bytes)) });
    }
    // Nonallocating maintenance remains available below the build reserve.
    // The existing explicit allocating override is invocation-scoped only.
    const requiredBytes = value.mode === 'maintenance' || value.floorDisabled === true ? 0 : RESERVE_BYTES + value.allowanceBytes;
    const result = { kind: KIND, state: 'admitted', mode: value.mode,
      reserveBytes: RESERVE_BYTES, allowanceBytes: value.allowanceBytes, requiredBytes,
      volumes: [...volumes.values()], admissionOnly: true,
      ...(value.floorDisabled === true ? { floorOverride: 'disabled-by-explicit-invocation' } : {}) };
    if (result.volumes.some(volume => volume.freeBytes < requiredBytes)) {
      throw Object.assign(error('Insufficient local disk headroom before heavy work; keep work waiting and preserve outputs', 'low-space', 75), { admission: result });
    }
    return result;
  } catch (cause) {
    if (cause.capacityReason) throw cause;
    throw error('Native heavy-work disk inventory unavailable; keep work waiting and preserve outputs', 'inventory', 75);
  }
}

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
function gate(root) {
  if (!path.isAbsolute(root) || path.resolve(root) !== root) throw error('Canonical shared admission root required');
  const directory = fs.lstatSync(root, { bigint: true });
  if (!directory.isDirectory() || directory.isSymbolicLink() || fs.realpathSync(root) !== root ||
      process.platform !== 'win32' && (directory.uid !== BigInt(process.getuid()) || directory.mode & 0o022n)) {
    throw error('Owned shared admission root required');
  }
  const file = path.join(root, 'heavy-deploy-disk-admission.lock');
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try { fd = fs.openSync(file, flags, 0o600); }
  catch (cause) {
    if (cause.code !== 'EEXIST') throw error('Shared disk admission unavailable', 'inventory', 75);
    // Never unlink a stale-looking record: competing recoverers could remove a
    // replacement owner's live gate. Preserve every existing record for explicit
    // exact-owner reconciliation, including dead-PID and incomplete records.
    throw error('Existing disk admission requires exact owner inspection; keep work waiting and preserve its gate', 'admission-busy', 75);
  }
  const owner = { kind: KIND, pid: process.pid, token: crypto.randomUUID() };
  try { fs.writeFileSync(fd, JSON.stringify(owner)); }
  catch (cause) {
    try { if (sameFile(fs.fstatSync(fd, { bigint: true }), fs.lstatSync(file, { bigint: true }))) fs.unlinkSync(file); }
    catch { /* Preserve any changed or unknown entry. */ }
    finally { fs.closeSync(fd); }
    throw error('Disk admission owner publication failed', 'inventory', 75);
  }
  const before = fs.fstatSync(fd, { bigint: true });
  return () => {
    try {
      if (!sameFile(before, fs.fstatSync(fd, { bigint: true })) || !sameFile(before, fs.lstatSync(file, { bigint: true }))) throw Error('Changed gate');
      fs.unlinkSync(file);
    } finally { fs.closeSync(fd); }
  };
}

function start(value, lockRoot, spawnChild) {
  let close;
  try { close = gate(lockRoot); }
  catch (cause) {
    if (cause.capacityReason) throw cause;
    throw error('Shared disk admission inventory unavailable; keep work waiting', 'inventory', 75);
  }
  let started = false;
  try {
    // All lanes recheck their declared local volumes at this final synchronous
    // spawn boundary. This serializes checks, not future writes or reservations.
    const admission = inspect(value);
    console.error(JSON.stringify(admission));
    const child = spawnChild();
    started = Number.isSafeInteger(child?.pid) && child.pid > 0;
    return child;
  } finally {
    try { close(); }
    catch (cause) {
      if (!started) throw error('Disk admission release unconfirmed', 'inventory', 75);
      // A cleanup failure after spawn cannot safely cancel an arbitrary upload.
      // Preserve the unknown gate for inspection and keep existing child custody.
      console.error(JSON.stringify({ kind: KIND, state: 'release-unconfirmed', packageCommandStarted: true }));
    }
  }
}

function frame(cause) {
  return { ...cause.admission, kind: KIND, state: 'waiting',
    capacityReason: cause.capacityReason, packageCommandStarted: false };
}
// Validate one bounded stderr frame only. Callers still bind their exact child,
// terminal status and surrounding output; an earlier diagnostic is not authority
// to reclassify a later failure or claim an enclosing package command never ran.
function parseWaitingFrame(input) {
  if (!Buffer.isBuffer(input) && typeof input !== 'string') return null;
  if (Buffer.byteLength(input) > 128 * 1024) return null;
  let value;
  try { value = JSON.parse(input.toString()); } catch { return null; }
  const fields = (v, names) => v && typeof v === 'object' && !Array.isArray(v) &&
    Object.keys(v).sort().join(',') === names.slice().sort().join(',');
  const base = ['kind', 'state', 'capacityReason', 'packageCommandStarted'];
  if (!value || value.kind !== KIND || value.state !== 'waiting' || value.packageCommandStarted !== false) return null;
  if (['inventory', 'admission-busy'].includes(value.capacityReason)) return fields(value, base) ? value : null;
  if (value.capacityReason !== 'low-space' || !fields(value, [...base, 'mode', 'reserveBytes', 'allowanceBytes', 'requiredBytes', 'volumes', 'admissionOnly']) ||
      value.mode !== 'allocating' || value.reserveBytes !== RESERVE_BYTES || value.admissionOnly !== true ||
      !Number.isSafeInteger(value.allowanceBytes) || value.allowanceBytes < DEFAULT_ALLOWANCE_BYTES || value.allowanceBytes > MAX_ALLOWANCE_BYTES ||
      value.requiredBytes !== RESERVE_BYTES + value.allowanceBytes || !Array.isArray(value.volumes) ||
      value.volumes.length < 1 || value.volumes.length > MAX_OUTPUT_ROOTS + 3) return null;
  const devices = new Set(), roots = new Set();
  for (const volume of value.volumes) {
    if (!fields(volume, ['device', 'roots', 'freeBytes']) || typeof volume.device !== 'string' ||
        !/^(?:0|[1-9][0-9]{0,19})$/.test(volume.device) || BigInt(volume.device) > 18446744073709551615n || devices.has(volume.device) ||
        !Number.isSafeInteger(volume.freeBytes) || volume.freeBytes < 0 || !Array.isArray(volume.roots) ||
        volume.roots.length < 1 || volume.roots.length > MAX_OUTPUT_ROOTS + 3) return null;
    devices.add(volume.device);
    for (const root of volume.roots) {
      if (typeof root !== 'string' || root.length > 4096 || /[\0\r\n]/.test(root) ||
          !path.isAbsolute(root) || path.resolve(root) !== root || roots.has(root)) return null;
      roots.add(root);
    }
  }
  if (roots.size > MAX_OUTPUT_ROOTS + 3 || !value.volumes.some(volume => volume.freeBytes < value.requiredBytes)) return null;
  return value;
}
module.exports = { policy, inspect, start, frame, parseWaitingFrame, RESERVE_BYTES, DEFAULT_ALLOWANCE_BYTES, ANDROID_ALLOWANCE_BYTES, ANDROID_BUNDLE_ALLOWANCE_BYTES, MAX_ALLOWANCE_BYTES };

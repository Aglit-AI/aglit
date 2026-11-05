'use strict';
// Private receipt bytes and held artifact identities; no output retirement authority.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const windows = () => require('./pipeline-windows-private.cjs');
const need = (value, message) => { if (!value) throw Error(message); };
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const stamp = s => [s.dev, s.ino, s.size, s.mode, s.uid, s.gid, s.nlink, s.mtimeNs, s.ctimeNs].map(String).join(':');
function canonical(file) {
  need(typeof file === 'string' && path.isAbsolute(file) && path.normalize(file) === file, 'Canonical package evidence path required');
  let current = file;
  while (!fs.existsSync(current)) {
    try { fs.lstatSync(current); throw Error('Package evidence link is unavailable'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    need(current !== path.dirname(current), 'Package evidence ancestor unavailable'); current = path.dirname(current);
  }
  need(fs.realpathSync(current) === current, 'Package evidence symlink protected');
}
function directory(file, privateOnly = false) {
  canonical(file); const s = fs.lstatSync(file);
  need(s.isDirectory() && !s.isSymbolicLink() && (typeof process.getuid !== 'function' || s.uid === process.getuid()) && (process.platform === 'win32' || !(s.mode & (privateOnly ? 0o077 : 0o022))), 'Original package evidence directory required');
  if (process.platform === 'win32' && privateOnly) windows().admitPrivateDirectory(file);
}
function read(file) {
  canonical(file); let s;
  try { s = fs.lstatSync(file, { bigint: true }); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  need(s.isFile() && !s.isSymbolicLink() && s.nlink === 1n && s.size > 0n && s.size <= 1048576n && (typeof process.getuid !== 'function' || s.uid === BigInt(process.getuid())) && (process.platform === 'win32' || !(s.mode & 0o077n)), 'Private original package receipt required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    need(stamp(fs.fstatSync(fd, { bigint: true })) === stamp(s), 'Package evidence changed');
    const bytes = process.platform === 'win32' ? windows().heldPrivateBytes(file, 65536) : fs.readFileSync(fd);
    need(BigInt(bytes.length) === s.size && stamp(fs.fstatSync(fd, { bigint: true })) === stamp(s) && stamp(fs.lstatSync(file, { bigint: true })) === stamp(s), 'Package evidence changed');
    return { bytes, stamp: stamp(s), sha256: hash(bytes) };
  } finally { fs.closeSync(fd); }
}
function unchanged(file, previous) {
  const current = read(file);
  need(previous ? current && current.stamp === previous.stamp && current.bytes.equals(previous.bytes) : current === null, 'Selected package receipt changed; preserve both builds');
}
function syncDirectory(file) {
  if (process.platform === 'win32') return;
  const fd = fs.openSync(file, fs.constants.O_RDONLY); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function exclusive(file, bytes) {
  canonical(file);
  // Elevated SSH tokens otherwise create Administrators-owned receipts.
  if (process.platform === 'win32') {
    windows().writePrivateBytes(file, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
    return;
  }
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
  const created = fs.fstatSync(fd, { bigint: true });
  try {
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    syncDirectory(path.dirname(file));
  } catch (error) {
    const current = fs.lstatSync(file, { bigint: true });
    if (current.isFile() && current.dev === created.dev && current.ino === created.ino && current.uid === created.uid && current.nlink === 1n) fs.unlinkSync(file);
    throw error;
  }
}
function replace(file, bytes, previous, beforeRename = () => {}, renamed = () => {}) {
  unchanged(file, previous); const temporary = `${file}.${crypto.randomUUID()}.tmp`; let owned;
  try {
    exclusive(temporary, bytes); owned = read(temporary);
    unchanged(file, previous); beforeRename(); unchanged(file, previous);
    fs.renameSync(temporary, file); renamed(); syncDirectory(path.dirname(file));
  } finally {
    if (owned) { const remaining = read(temporary); if (remaining) { need(remaining.stamp === owned.stamp && remaining.bytes.equals(owned.bytes), 'Package evidence temporary owner changed'); fs.unlinkSync(temporary); syncDirectory(path.dirname(file)); } }
  }
}
async function privateDirectory(file, recursive = false) {
  canonical(file);
  if (process.platform === 'win32') await windows().ensurePrivateDirectory(file);
  else try { fs.mkdirSync(file, { mode: 0o700, recursive }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  directory(file, true);
}
function exclusiveDirectory(file) {
  canonical(file);
  if (process.platform === 'win32') windows().createExclusiveDirectory(file);
  else fs.mkdirSync(file, { mode: 0o700 });
  directory(file, true); syncDirectory(path.dirname(file));
}
async function holdAssets(directoryPath, names, maximumBytes) {
  directory(directoryPath); need(names.length > 0 && names.length <= 16 && new Set(names).size === names.length, 'Bounded exact package assets required');
  const held = [], rows = []; let closed = false;
  function assertUnchanged() { need(!closed, 'Package asset custody closed'); for (const item of held) need(stamp(fs.fstatSync(item.fd, { bigint: true })) === item.stamp && stamp(fs.lstatSync(item.file, { bigint: true })) === item.stamp, 'Package artifact changed'); }
  function close() { if (!closed) { closed = true; for (const item of held) fs.closeSync(item.fd); } }
  try {
    for (const name of names) {
      need(typeof name === 'string' && path.basename(name) === name && !/[\x00-\x1f\x7f]/.test(name), 'Exact package asset basename required');
      const file = path.join(directoryPath, name); canonical(file); const s = fs.lstatSync(file, { bigint: true });
      need(s.isFile() && !s.isSymbolicLink() && s.nlink === 1n && s.size > 0n && s.size <= BigInt(maximumBytes) && (typeof process.getuid !== 'function' || s.uid === BigInt(process.getuid())) && (process.platform === 'win32' || !(s.mode & 0o022n)), 'Original native package artifact required');
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)); held.push({ file, fd, stamp: stamp(s) }); assertUnchanged();
      const h = crypto.createHash('sha256'), deadline = Date.now() + 120000, buffer = Buffer.alloc(1024 * 1024); let count, chunks = 0, total = 0;
      while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) { need(Date.now() < deadline, 'Package artifact hash budget reached'); h.update(buffer.subarray(0, count)); total += count; if (++chunks % 16 === 0) await new Promise(resolve => setImmediate(resolve)); }
      need(BigInt(total) === s.size, 'Package artifact length changed'); assertUnchanged(); rows.push({ name, size: total, sha256: h.digest('hex') });
    }
    return { assets: rows, assertUnchanged, close };
  } catch (error) { close(); throw error; }
}
module.exports = { need, hash, canonical, directory, read, unchanged, syncDirectory, exclusive, replace, privateDirectory, exclusiveDirectory, holdAssets };

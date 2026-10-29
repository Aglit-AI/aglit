'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Module } = require('node:module');
const stamp = st => [st.dev, st.ino, st.uid, st.mode, st.nlink, st.size, st.mtimeMs, st.ctimeMs].join(':');

// Native supervisor supplies the admitted file record and custody assertion.
// Compile the bytes read from a held FD, never require a mutable named entry.
function readHeldCustomerGuestWorkerFile({ file, record, assertRootCurrent }) {
  if (!path.isAbsolute(file) || !record || !Number.isSafeInteger(record.bytes) || record.bytes <= 0 ||
      record.bytes > 64 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(record.sha256) || typeof assertRootCurrent !== 'function') {
    throw Error('Verified guest worker admission required');
  }
  assertRootCurrent();
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size !== record.bytes) throw Error('Guest worker file custody denied');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let closed = false;
  const held = fs.fstatSync(fd);
  const close = () => { if (!closed) {
    const current = fs.fstatSync(fd);
    if (current.dev !== held.dev || current.ino !== held.ino) throw Error('Guest worker descriptor changed before closure');
    fs.closeSync(fd); closed = true;
  } };
  const assertCurrent = () => {
    if (closed) throw Error('Guest worker lease is closed');
    assertRootCurrent();
    if (stamp(before) !== stamp(held) || stamp(fs.fstatSync(fd)) !== stamp(held) || stamp(fs.lstatSync(file)) !== stamp(held)) {
      throw Error('Guest worker named/held identity changed');
    }
  };
  try {
    assertCurrent();
    const bytes = fs.readFileSync(fd);
    assertCurrent();
    if (bytes.length !== record.bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== record.sha256) {
      throw Error('Guest worker differs from admitted release');
    }
    return { bytes, file, assertCurrent, close };
  } catch (error) { close(); throw error; }
}

function holdCustomerGuestWorkerFile(options) {
  // A child needs its held identity, not a second retained copy of its whole JS bundle.
  const { file, assertCurrent, close } = readHeldCustomerGuestWorkerFile(options);
  return { file, assertCurrent, close };
}

function loadHeldCustomerGuestWorker(options) {
  const held = readHeldCustomerGuestWorkerFile(options);
  try {
    const { file, bytes } = held;
    // A parent Module permanently retains children even without require.cache.
    // Leave this instance parentless so retiring a lease can reclaim its closure.
    const instance = new Module(file);
    instance.filename = file;
    instance.paths = Module._nodeModulePaths(path.dirname(file));
    instance._compile(bytes.toString('utf8'), file);
    held.assertCurrent();
    return { workerExports: instance.exports, assertCurrent: held.assertCurrent, close: held.close };
  } catch (error) { held.close(); throw error; }
}

module.exports = { loadHeldCustomerGuestWorker, holdCustomerGuestWorkerFile };

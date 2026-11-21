'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');

function readPrivate(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 ||
          (stat.mode & 0o077) || stat.size > 64) throw Error('Unsafe Staging ingress fence file');
    return fs.readFileSync(fd, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// The registered installer must hold deployment custody before creating this
// fence. Release it only after candidate validation or verified rollback.
// A failed wait, lost process, and partial rollback all leave ingress closed.
function openCutoverIngressFence(state, token, recover) {
  const stat = fs.lstatSync(state);
  if (!stat.isDirectory() || fs.realpathSync(state) !== state ||
      stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Error('Private Staging state required');
  if (token === undefined && !recover) token = randomUUID();
  if (typeof token !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(token)) throw Error('Original cutover token required');
  const file = path.join(state, 'ingress-maintenance');
  const ack = file + '.ready';
  const syncState = () => {
    const dir = fs.openSync(state, fs.constants.O_RDONLY);
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  };
  const assertOwner = () => {
    if (readPrivate(file) !== token) throw Error('Staging ingress fence ownership changed');
  };
  if (recover) {
    const owner = readPrivate(file);
    if (owner === null) return null;
    if (owner !== token) throw Error('Staging ingress fence ownership changed');
  } else {
    if (readPrivate(ack) === token) throw Error('Staging ingress fence token was already acknowledged');
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    try {
      fs.writeFileSync(fd, token);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    syncState();
  }
  const acknowledged = () => {
    assertOwner();
    return readPrivate(ack) === token;
  };
  return {
    async waitForDrain({timeoutMs = 30_000, signal} = {}) {
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120_000) throw Error('Invalid Staging ingress drain deadline');
      const deadline = performance.now() + timeoutMs;
      do {
        signal?.throwIfAborted();
        if (acknowledged()) return;
        await delay(Math.min(100, Math.max(0, deadline - performance.now())), undefined, {signal});
      } while (performance.now() < deadline);
      throw Error('Staging ingress did not acknowledge the write fence');
    },
    assertDrained() {
      if (!acknowledged()) throw Error('Staging ingress write fence is not acknowledged');
    },
    release() {
      assertOwner();
      // A subsequent deployment may ignore a previous acknowledgement, but
      // removing an owned acknowledgement here keeps the normal state clean.
      if (readPrivate(ack) === token) fs.unlinkSync(ack);
      fs.unlinkSync(file);
      syncState();
    },
  };
}

function createCutoverIngressFence(state, token) {
  return openCutoverIngressFence(state, token, false);
}

// Use only while recovering the same registered transaction, with the token
// persisted in its original private journal before creating the marker. An
// absent marker may mean it was never created or was already released.
function recoverCutoverIngressFence(state, token) {
  return openCutoverIngressFence(state, token, true);
}

module.exports = {createCutoverIngressFence, recoverCutoverIngressFence};

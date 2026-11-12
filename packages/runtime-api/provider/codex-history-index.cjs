'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

function createCodexHistoryIndexReader(signal) {
  let worker, nextId = 0, closed = false;
  const pending = new Map();
  const close = async () => {
    closed = true;
    signal?.removeEventListener('abort', abort);
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(Error('Native index reader closed')); }
    pending.clear();
    const owned = worker; worker = undefined;
    if (owned) await owned.terminate();
  };
  const abort = () => { void close(); };
  signal?.addEventListener('abort', abort, { once: true });
  return {
    request(home, method, input) {
      signal?.throwIfAborted();
      if (closed) return Promise.reject(Error('Native index reader closed'));
      if (!worker) {
        const compiled = path.join(__dirname, 'codex-history-index-worker.js');
        worker = new Worker(fs.existsSync(compiled) ? compiled : path.join(__dirname, 'codex-history-index-worker.cjs'));
        worker.unref();
        worker.on('message', ({ id, result, error }) => {
          const entry = pending.get(id); if (!entry) return;
          pending.delete(id); clearTimeout(entry.timer);
          if (error) entry.reject(Error(error)); else entry.resolve(result);
        });
        worker.on('error', () => { void close(); });
        worker.on('exit', () => { if (!closed) void close(); });
      }
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => { void close(); }, 10000); timer.unref();
        pending.set(id, { resolve, reject, timer });
        worker.postMessage({ id, home, method, input });
      });
    }, close,
  };
}
module.exports = { createCodexHistoryIndexReader };

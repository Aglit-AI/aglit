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
    request(home, method, input, rolloutRoots) {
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
        worker.postMessage({ id, home, method, input, rolloutRoots });
      });
    }, close,
  };
}
// Only complete, positive catalogue pages are projected. SQLite remains the
// source of truth for each private home and is reopened on a file change.
async function indexRevision(home) {
  try {
    if (await fs.promises.realpath(home) !== home) return null;
    const version = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    const read = async (suffix, optional = false) => {
      const file = path.join(home, 'state_5.sqlite' + suffix);
      try {
        const stat = await fs.promises.lstat(file, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n ||
            process.getuid && stat.uid !== BigInt(process.getuid()) ||
            await fs.promises.realpath(file) !== file) return null;
        return version(stat);
      } catch (error) {
        if (optional && error.code === 'ENOENT') return '';
        throw error;
      }
    };
    const [database, wal] = await Promise.all([read(''), read('-wal', true)]);
    return database && wal !== null ? database + '/' + wal : null;
  } catch {
    return null;
  }
}

function createCodexHistoryListProjection() {
  const entries = new Map();
  const pending = new Map();
  return async (scope, home, method, input, load, signal) => {
    if (method !== 'thread/list' || input.archived !== false ||
        input.sortKey !== 'updated_at' || input.sortDirection !== 'desc' ||
        !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50 ||
        input.searchTerm !== undefined || input.cursor !== undefined) return load();
    const revision = await indexRevision(home);
    signal?.throwIfAborted();
    if (!revision) return load();
    const key = JSON.stringify([scope, home]);
    const previous = entries.get(key);
    if (previous && previous.revision === revision && previous.page.data.length <= input.limit) {
      entries.delete(key);
      entries.set(key, previous);
      return previous.page;
    }

    if (previous && previous.revision !== revision) entries.delete(key);
    const pendingKey = JSON.stringify([key, revision, input.limit]);
    const existing = pending.get(pendingKey);
    if (existing) {
      try {
        const page = await existing;
        signal?.throwIfAborted();
        if (revision === await indexRevision(home)) return page;
      } catch {
        // A coalesced build belongs to one request. Its disconnect is not a
        // verdict on another caller that still holds the original owner.
        signal?.throwIfAborted();
      }
      signal?.throwIfAborted();
      return load();
    }
    const rebuild = (async () => {
      const page = await load();
      if (!page?.nextCursor && page?.data?.length &&
          Buffer.byteLength(JSON.stringify(page)) <= 32 * 1024 &&
          revision === await indexRevision(home)) {
        const snapshot = Object.freeze({
          data: Object.freeze(page.data.map(row => Object.freeze(row))),
          nextCursor: null,
        });
        entries.delete(key);
        entries.set(key, { revision, page: snapshot });
        if (entries.size > 512) entries.delete(entries.keys().next().value);
      }
      return page;
    })();
    pending.set(pendingKey, rebuild);
    try { return await rebuild; }
    finally { if (pending.get(pendingKey) === rebuild) pending.delete(pendingKey); }
  };
}
module.exports = { createCodexHistoryIndexReader, createCodexHistoryListProjection };

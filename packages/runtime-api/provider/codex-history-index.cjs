'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

// One long-lived worker serves every reader. Starting a worker boots a whole
// V8 isolate, so a worker per request cost far more than the SQLite read and
// kept the Computer Use main process busy when chats were refreshed often.
let shared;
function sharedIndexWorker() {
  if (shared) return shared;
  const compiled = path.join(__dirname, 'codex-history-index-worker.js');
  const worker = new Worker(fs.existsSync(compiled) ? compiled : path.join(__dirname, 'codex-history-index-worker.cjs'));
  worker.unref();
  const pending = new Map();
  let nextId = 0;
  const fail = error => {
    if (shared?.worker === worker) shared = undefined;
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    pending.clear();
  };
  worker.on('message', ({ id, result, error }) => {
    const entry = pending.get(id); if (!entry) return;
    pending.delete(id); clearTimeout(entry.timer);
    if (error) entry.reject(Error(error)); else entry.resolve(result);
  });
  worker.on('error', error => { fail(error instanceof Error ? error : Error(String(error))); void worker.terminate(); });
  worker.on('exit', () => fail(Error('Native index reader closed')));
  // A request that outlives its bound may still hold SQLite; replace the worker.
  const replace = () => { fail(Error('Native index reader closed')); void worker.terminate(); };
  shared = { worker, pending, nextId: () => ++nextId, replace };
  return shared;
}

function createCodexHistoryIndexReader(signal) {
  let closed = false;
  const own = new Set();
  const close = async () => {
    closed = true;
    signal?.removeEventListener('abort', abort);
    for (const request of own) {
      const entry = request.state.pending.get(request.id);
      if (!entry) continue;
      request.state.pending.delete(request.id); clearTimeout(entry.timer);
      entry.reject(Error('Native index reader closed'));
    }
    own.clear();
  };
  const abort = () => { void close(); };
  signal?.addEventListener('abort', abort, { once: true });
  return {
    request(home, method, input, rolloutRoots, indexHome) {
      signal?.throwIfAborted();
      if (closed) return Promise.reject(Error('Native index reader closed'));
      const state = sharedIndexWorker();
      return new Promise((resolve, reject) => {
        const id = state.nextId(), request = { state, id };
        const settle = action => value => { own.delete(request); action(value); };
        const timer = setTimeout(() => state.replace(), 10000); timer.unref();
        state.pending.set(id, { resolve: settle(resolve), reject: settle(reject), timer });
        own.add(request);
        state.worker.postMessage({ id, home, method, input, rolloutRoots, indexHome });
      });
    }, close,
  };
}
// Only complete catalogue pages are projected, including empty homes. SQLite remains the
// source of truth for each private home and is reopened on a file change.
// One Chats load asks for the same home's revision once per chat (five filesystem calls
// each). Share one check per home for half a second; a newer write is seen on the next one.
const INDEX_REVISION_REUSE_MS = 500;
const indexRevisionChecks = new Map();
function indexRevision(home) {
  const now = Date.now();
  const recent = indexRevisionChecks.get(home);
  if (recent && now - recent.at < INDEX_REVISION_REUSE_MS) return recent.revision;
  const revision = readIndexRevision(home);
  indexRevisionChecks.set(home, { at: now, revision });
  if (indexRevisionChecks.size > 512) indexRevisionChecks.delete(indexRevisionChecks.keys().next().value);
  return revision;
}
async function readIndexRevision(home) {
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
  const maxPageBytes = 32 * 1024;
  const maxCachedBytes = 16 * 1024 * 1024;
  // One chat can have both a private index and a shared writer index. A
  // separate page-count cutoff evicted the first homes on each full scan.
  // Charge keys and at least 4 KiB per entry so small pages also stay bounded.
  const minEntryBytes = 4 * 1024;
  let cachedBytes = 0;
  const remove = key => {
    const entry = entries.get(key);
    if (!entry) return;
    cachedBytes -= entry.bytes;
    entries.delete(key);
  };
  return async (scope, home, method, input, load, signal, indexHome = home) => {
    if (method !== 'thread/list' || input.archived !== false ||
        input.sortKey !== 'updated_at' || input.sortDirection !== 'desc' ||
        !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50 ||
        input.searchTerm !== undefined || input.cursor !== undefined) return load();
    const revision = await indexRevision(indexHome);
    signal?.throwIfAborted();
    if (!revision) return load();
    const key = JSON.stringify([scope, home, indexHome]);
    const previous = entries.get(key);
    if (previous && previous.revision === revision && previous.page.data.length <= input.limit) {
      entries.delete(key);
      entries.set(key, previous);
      return previous.page;
    }

    if (previous && previous.revision !== revision) remove(key);
    const pendingKey = JSON.stringify([key, revision, input.limit]);
    const existing = pending.get(pendingKey);
    if (existing) {
      try {
        const page = await existing;
        signal?.throwIfAborted();
        if (revision === await indexRevision(indexHome)) return page;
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
      const bytes = !page?.nextCursor && Array.isArray(page?.data) ? Buffer.byteLength(JSON.stringify(page)) : 0;
      if (bytes && bytes <= maxPageBytes && revision === await indexRevision(indexHome)) {
        const snapshot = Object.freeze({
          data: Object.freeze(page.data.map(row => Object.freeze(row))),
          nextCursor: null,
        });
        remove(key);
        const cost = Math.max(minEntryBytes, bytes + Buffer.byteLength(key) + Buffer.byteLength(revision));
        entries.set(key, { revision, page: snapshot, bytes: cost });
        cachedBytes += cost;
        while (cachedBytes > maxCachedBytes) {
          remove(entries.keys().next().value);
        }
      }
      return page;
    })();
    pending.set(pendingKey, rebuild);
    try { return await rebuild; }
    finally { if (pending.get(pendingKey) === rebuild) pending.delete(pendingKey); }
  };
}
module.exports = { createCodexHistoryIndexReader, createCodexHistoryListProjection };

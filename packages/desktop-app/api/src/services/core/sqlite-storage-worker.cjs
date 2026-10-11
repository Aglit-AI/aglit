'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { parentPort, workerData } = require('node:worker_threads');

const { performance } = require('node:perf_hooks');

const isBusy = error =>
  /SQLITE_(?:BUSY|LOCKED)|database(?: table| schema)? is (?:locked|busy)/i.test(
    `${error?.code || ''} ${error instanceof Error ? error.message : String(error)}`
  ) || [5, 6].includes(Number(error?.errcode) & 0xff);

function createLegacyImporter({
  readFile,
  runTransaction,
  selectMigration,
  importEntry,
  upsertMigration,
}) {
  // Retry input lives only as long as its worker request, including a failed retry budget.
  const prepared = new WeakMap();
  const commit = runTransaction((namespace, entries, legacyMtimeMs) => {
    // Another generation may finish the import while this worker reads the file. Its
    // migration marker (and any subsequent deletions) must remain authoritative.
    if (selectMigration.get(namespace)) return 0;
    for (const [key, value] of entries) {
      importEntry.run(namespace, key, value, legacyMtimeMs);
    }
    upsertMigration.run(namespace, legacyMtimeMs, Date.now());
    return entries.length;
  });
  return (namespace, legacyPath, legacyMtimeMs, request = {}) => {
    // Disk reads, parsing and serialization can stall under VM memory pressure. Do
    // them before taking SQLite's database-wide writer lock, not inside the transaction.
    let entries = prepared.get(request);
    if (!entries) {
      const parsed = JSON.parse(readFile(legacyPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') {
        throw new Error(`Legacy storage namespace ${namespace} is not a JSON object`);
      }
      const values = Array.isArray(parsed)
        ? parsed.flatMap(value => {
            const id =
              value && typeof value === 'object' && typeof value.id === 'string' ? value.id : '';
            return id ? [[`run:${id}`, value]] : [];
          })
        : Object.entries(parsed);
      entries = values.map(([key, value]) => [key, JSON.stringify(value)]);
    }
    try {
      const count = commit(namespace, entries, legacyMtimeMs);
      prepared.delete(request);
      return count;
    } catch (error) {
      // Retain only a busy attempt's prepared input so the bounded asynchronous retry
      // does not repeatedly reread a large file. Failed transactions have rolled back.
      if (isBusy(error)) prepared.set(request, entries);
      else prepared.delete(request);
      throw error;
    }
  };
}

// Keep mutations in arrival order across namespaces, and reads behind earlier requests in
// their namespace. An external writer must not strand unrelated WAL reads behind its retry.
function createStorageRequestQueue(
  execute,
  { retryWindowMs = 15_000, retryDelayMs = 25, maxRetryDelayMs = 250 } = {}
) {
  const scopes = new Map();
  let mutations = Promise.resolve();
  const retry = async message => {
    // Resolved queue dependencies otherwise drain synchronous SQLite work as one
    // microtask chain. Yield so parentPort can deliver newly arriving reads even
    // when a large mutation backlog is already queued.
    await new Promise(resolve => setImmediate(resolve));
    const deadline = performance.now() + retryWindowMs;
    let attempts = 0;
    for (;;) {
      try {
        return execute(message);
      } catch (error) {
        const remaining = deadline - performance.now();
        if (!isBusy(error) || remaining <= 0) throw error;
        // Every transactional attempt has rolled back before reaching this wait. Yield the
        // worker event loop instead of sleeping synchronously while holding up other scopes.
        const delay = Math.min(retryDelayMs * ++attempts, maxRetryDelayMs, remaining);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  };

  return message => {
    const read =
      // task-list only reads/rebuilds this connection's TEMP snapshot index. It
      // never mutates the shared database, so a locked durable writer must not
      // block board pages or a cold snapshot. Its own scope still orders pages
      // behind earlier snapshot replacements.
      ['get', 'list', 'entries', 'health', 'task-list', 'task-discovery', 'task-capacity', 'get-readonly', 'entries-readonly'].includes(message.operation) ||
      // These actions only read durable runtime tables. Keep them behind earlier
      // runtime requests, but not an unrelated namespace's blocked writer. Do not
      // include projection reads of storage_entries: those have different scopes.
      (message.operation === 'task-runtime' &&
        ['lease.available', 'follow-up.list', 'run.get', 'run.list',
          'run.list-recovery', 'run.list-capacity', 'run.list-active',
          'run.get-execution', 'run.get-active-session', 'run.get-resumable-session',
          'run.get-active-task', 'run.list-owned-providers',
          'event.get', 'event.list-recent'].includes(message.action)) ||
      (message.operation === 'email-routing' &&
        ['cursor', 'thread', 'reply', 'plans'].includes(message.action));
    const cursorWrite =
      message.operation === 'task-runtime' && message.action === 'task.advance-next-run';
    const scope = cursorWrite
      ? JSON.stringify(['storage', message.payload?.namespace || ''])
      : JSON.stringify([
          ['health', 'task-runtime', 'task-list'].includes(message.operation)
            ? message.operation
            : 'storage',
          message.namespace || '',
        ]);
    const previous = scopes.get(scope) || Promise.resolve();
    const dependency = read ? previous : Promise.all([previous, mutations]);
    const result = dependency.then(() => retry(message));
    // Failure belongs to this caller. It must not poison later reads or mutations.
    const settled = result.then(
      () => undefined,
      () => undefined
    );
    scopes.set(scope, settled);
    if (!read) mutations = settled;
    settled.then(() => {
      if (scopes.get(scope) === settled) scopes.delete(scope);
    });
    return result;
  };
}

// The queue is also exported for focused tests; requiring it does not open a runtime database.
if (!parentPort) {
  module.exports = createStorageRequestQueue;
  module.exports.createLegacyImporter = createLegacyImporter;
  return;
}

function resolveSqliteRoot(betterSqlitePath) {
  if (typeof betterSqlitePath !== 'string' || !betterSqlitePath) {
    return null;
  }
  return path.resolve(path.dirname(betterSqlitePath), '..');
}

function installBetterSqliteLookup() {
  const betterSqlitePath = workerData?.betterSqlitePath;
  const sqliteRoot = resolveSqliteRoot(betterSqlitePath);
  const unpackedNodeModules = sqliteRoot ? path.dirname(sqliteRoot) : null;

  if (unpackedNodeModules && fs.existsSync(unpackedNodeModules)) {
    const current = process.env.NODE_PATH
      ? process.env.NODE_PATH.split(path.delimiter).filter(Boolean)
      : [];
    if (!current.includes(unpackedNodeModules)) {
      process.env.NODE_PATH = [unpackedNodeModules, ...current].join(path.delimiter);
    }
    Module._initPaths();
    if (!module.paths.includes(unpackedNodeModules)) {
      module.paths.unshift(unpackedNodeModules);
    }
  }

  const nativeCandidates = [
    workerData?.betterSqliteNativePath,
    sqliteRoot && path.join(sqliteRoot, 'build', 'Release', 'better_sqlite3.node'),
    sqliteRoot && path.join(sqliteRoot, 'prebuilds', `${process.platform}-${process.arch}.node`),
    sqliteRoot && path.join(sqliteRoot, 'build', 'Debug', 'better_sqlite3.node'),
  ].filter(candidate => typeof candidate === 'string' && candidate.length > 0);
  const nativePath = nativeCandidates.find(candidate => fs.existsSync(candidate)) || null;

  let bindingsResolves = false;
  try {
    require.resolve('bindings');
    bindingsResolves = true;
  } catch {
    bindingsResolves = false;
  }

  // Older packaged better-sqlite3 still `require('bindings')`. That helper lives in
  // app.asar, which the standalone Node storage worker cannot read. Load the unpacked
  // native addon directly when `bindings` is not on disk next to better-sqlite3.
  if (!bindingsResolves && nativePath) {
    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === 'bindings') {
        return function loadNativeBinding() {
          return originalLoad.call(this, nativePath, parent, isMain);
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };
  }

  return { nativePath };
}

function openBetterSqliteDatabase() {
  const lookup = installBetterSqliteLookup();
  const Database = require(workerData.betterSqlitePath);
  const options = { timeout: 5_000, ...(workerData.readOnly ? { readonly: true, fileMustExist: true } : {}) };
  if (lookup.nativePath) {
    try {
      return new Database(workerData.databasePath, {
        ...options,
        nativeBinding: lookup.nativePath,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/nativeBinding/i.test(message)) {
        throw error;
      }
    }
  }
  return new Database(workerData.databasePath, options);
}

// The packaged API runs on the bundled Node runtime while Electron's main
// process has a different native-module ABI. Prefer Node's built-in SQLite so
// the storage worker has no native addon ABI to match. Older development and
// Electron runtimes retain better-sqlite3 as a compatibility fallback.
let database;
let runTransaction;
try {
  const { DatabaseSync } = require('node:sqlite');
  database = new DatabaseSync(workerData.databasePath, { readOnly: workerData.readOnly === true });
  runTransaction =
    fn =>
    (...args) => {
      database.exec('BEGIN IMMEDIATE');
      try {
        const result = fn(...args);
        database.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          database.exec('ROLLBACK');
        } catch {}
        throw error;
      }
    };
} catch (nodeSqliteError) {
  try {
    database = openBetterSqliteDatabase();
  } catch (error) {
    const fallback =
      nodeSqliteError instanceof Error ? nodeSqliteError.message : String(nodeSqliteError);
    const wrapped = error instanceof Error ? error : new Error(String(error));
    wrapped.message = `${wrapped.message} (node:sqlite fallback: ${fallback})`;
    throw wrapped;
  }
  runTransaction = fn => database.transaction(fn);
}

// One read-only WAL connection serves committed reads independently of bulk writes.
// It never imports legacy data, installs shared schemas, or performs durable mutations.
if (workerData.readOnly === true) {
  database.exec('PRAGMA busy_timeout = 25');
  database.exec('PRAGMA temp_store = MEMORY');
  const migrated = database.prepare('SELECT 1 FROM storage_migrations WHERE namespace = ?');
  const entry = database.prepare('SELECT value, deleted FROM storage_entries WHERE namespace = ? AND key = ?');
  const taskList = require('./sqlite-task-list-index.cjs')(database);
  const taskDiscovery = require('./sqlite-task-discovery-index.cjs')(database, { readOnly: true });
  parentPort.on('message', message => {
    const { id, operation, namespace } = message;
    try {
      if (!['get', 'list', 'entries', 'health', 'task-list', 'task-discovery'].includes(operation))
        throw new Error('Unsupported read-only storage operation');
      if (operation === 'health') {
        parentPort.postMessage({ id, result: database.prepare('SELECT 1 AS ok').get().ok === 1 });
        return;
      }
      if (operation === 'task-list') {
        parentPort.postMessage({ id, result: taskList(message) });
        return;
      }
      if (!migrated.get(namespace)) {
        // Only the primary writer owns one-time imports. Its normal namespace queue
        // also orders concurrent requests until that import has committed.
        parentPort.postMessage({ id, needsLegacyImport: true });
        return;
      }
      let result;
      if (operation === 'task-discovery') result = taskDiscovery(message);
      else if (operation === 'get') {
        const row = entry.get(namespace, message.key);
        result = !row || row.deleted ? null : row.value;
      } else {
        const columns = operation === 'list' ? 'key' : 'key, value';
        const rows = database.prepare(`SELECT ${columns} FROM storage_entries
          WHERE namespace = ? AND deleted = 0 AND key LIKE ? ESCAPE '\\' ORDER BY key`)
          .all(namespace, message.prefix ? `${escapeLike(message.prefix)}%` : '%');
        result = operation === 'list' ? rows.map(row => row.key) : rows.map(row => [row.key, row.value]);
      }
      parentPort.postMessage({ id, result });
    } catch (error) {
      parentPort.postMessage({ id, error: `${operation} failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  });
  parentPort.postMessage({ ready: true });
  return;
}

database.exec('PRAGMA busy_timeout = 5000');

const sqliteBusyWait = new Int32Array(new SharedArrayBuffer(4));

function runSqliteStartup(sql, attempts = 20) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // Atomic projection installers roll back their savepoint before a retry.
      return typeof sql === 'function' ? sql() : database.exec(sql);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/database is (?:locked|busy)/i.test(message) || attempt >= attempts) throw error;
      // Multiple API generations can open the same WAL database concurrently.
      // SQLite's busy handler is not consistently applied to schema/journal
      // initialization, so bound startup contention explicitly in this worker.
      Atomics.wait(sqliteBusyWait, 0, 0, Math.min(25 * attempt, 250));
    }
  }
}

runSqliteStartup('PRAGMA journal_mode = WAL');
database.exec('PRAGMA synchronous = NORMAL');
database.exec('PRAGMA temp_store = MEMORY');
runSqliteStartup(`
  CREATE TABLE IF NOT EXISTS storage_entries (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, key)
  );
  CREATE INDEX IF NOT EXISTS storage_entries_namespace_key
    ON storage_entries(namespace, key);
  CREATE INDEX IF NOT EXISTS storage_entries_latest_task_run
    ON storage_entries(namespace, json_extract(value, '$.startedAt') DESC, key)
    WHERE deleted = 0 AND substr(namespace, 1, 10) = 'task-runs/'
      AND substr(key, 1, 4) = 'run:';
  CREATE TABLE IF NOT EXISTS storage_migrations (
    namespace TEXT PRIMARY KEY,
    legacy_mtime_ms INTEGER NOT NULL,
    migrated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_follow_up_dispatch (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    ready INTEGER NOT NULL DEFAULT 0,
    available_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS chat_follow_up_dispatch_due
    ON chat_follow_up_dispatch(available_at, created_at, id);
  CREATE INDEX IF NOT EXISTS chat_follow_up_dispatch_session
    ON chat_follow_up_dispatch(session_id, created_at, id);
  CREATE TABLE IF NOT EXISTS task_runtime_runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    session_id TEXT,
    trigger_kind TEXT NOT NULL,
    trigger_key TEXT NOT NULL UNIQUE,
    priority INTEGER NOT NULL CHECK(priority IN (0, 1, 2)),
    state TEXT NOT NULL CHECK(state IN ('waiting', 'starting', 'running', 'paused', 'succeeded', 'failed', 'cancelled')),
    payload TEXT,
    owner_id TEXT,
    lease_expires_at INTEGER,
    provider_pid INTEGER,
    available_at INTEGER NOT NULL,
    enqueued_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    attempt INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS task_runtime_run_queue
    ON task_runtime_runs(state, priority, available_at, enqueued_at, id);
  CREATE TABLE IF NOT EXISTS task_runtime_events (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    type TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    payload TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS task_runtime_events_type_created_sequence
    ON task_runtime_events(type, created_at, sequence);
  CREATE INDEX IF NOT EXISTS task_runtime_events_run
    ON task_runtime_events(run_id, sequence);
  CREATE INDEX IF NOT EXISTS task_runtime_events_run_type_sequence
    ON task_runtime_events(run_id, type, sequence);
  CREATE TABLE IF NOT EXISTS task_runtime_leases (
    resource_key TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    run_id TEXT,
    expires_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS task_runtime_notifications (
    event_key TEXT PRIMARY KEY,
    claimed_at INTEGER NOT NULL
  );
`);

// CREATE TABLE IF NOT EXISTS does not update CHECK constraints. Generations that first shipped
// the durable store predated the explicit `starting` state, so migrate those databases in place
// before the first queue claim. Keep every column and row; only widen the state constraint.
const taskRuntimeRunsSchema = database
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'task_runtime_runs'")
  .get()?.sql;
if (taskRuntimeRunsSchema && !taskRuntimeRunsSchema.includes("'starting'")) {
  runSqliteStartup(`
    BEGIN IMMEDIATE;
    DROP INDEX IF EXISTS task_runtime_run_queue;
    ALTER TABLE task_runtime_runs RENAME TO task_runtime_runs_legacy;
    CREATE TABLE task_runtime_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      session_id TEXT,
      trigger_kind TEXT NOT NULL,
      trigger_key TEXT NOT NULL UNIQUE,
      priority INTEGER NOT NULL CHECK(priority IN (0, 1, 2)),
      state TEXT NOT NULL CHECK(state IN ('waiting', 'starting', 'running', 'paused', 'succeeded', 'failed', 'cancelled')),
      payload TEXT,
      owner_id TEXT,
      lease_expires_at INTEGER,
      provider_pid INTEGER,
      available_at INTEGER NOT NULL,
      enqueued_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER,
      attempt INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO task_runtime_runs(
      id, task_id, session_id, trigger_kind, trigger_key, priority, state, payload,
      owner_id, lease_expires_at, provider_pid, available_at, enqueued_at, started_at,
      finished_at, attempt, updated_at
    )
    SELECT
      id, task_id, session_id, trigger_kind, trigger_key, priority, state, payload,
      owner_id, lease_expires_at, provider_pid, available_at, enqueued_at, started_at,
      finished_at, attempt, updated_at
    FROM task_runtime_runs_legacy;
    DROP TABLE task_runtime_runs_legacy;
    CREATE INDEX task_runtime_run_queue
      ON task_runtime_runs(state, priority, available_at, enqueued_at, id);
    COMMIT;
  `);
}

runSqliteStartup(`
  CREATE INDEX IF NOT EXISTS task_runtime_run_active_task
    ON task_runtime_runs(task_id, state, updated_at DESC);
  CREATE INDEX IF NOT EXISTS task_runtime_run_session
    ON task_runtime_runs(session_id, enqueued_at DESC, updated_at DESC);
`);

const taskRuntimeRunColumns = new Set(
  database
    .prepare('PRAGMA table_info(task_runtime_runs)')
    .all()
    .map(column => column.name)
);
for (const [name, sqlType] of [
  ['resource_key', 'TEXT'],
  ['wait_reason', 'TEXT'],
  ['wait_condition', 'TEXT'],
]) {
  if (!taskRuntimeRunColumns.has(name)) {
    try {
      runSqliteStartup(`ALTER TABLE task_runtime_runs ADD COLUMN ${name} ${sqlType}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/duplicate column name/i.test(message)) throw error;
    }
  }
}

const selectMigration = database.prepare(
  'SELECT legacy_mtime_ms FROM storage_migrations WHERE namespace = ?'
);
const upsertMigration = database.prepare(`
  INSERT INTO storage_migrations(namespace, legacy_mtime_ms, migrated_at)
  VALUES (?, ?, ?)
  ON CONFLICT(namespace) DO UPDATE SET
    legacy_mtime_ms = excluded.legacy_mtime_ms,
    migrated_at = excluded.migrated_at
`);
const deleteNamespaceEntries = database.prepare('DELETE FROM storage_entries WHERE namespace = ?');
const resetDiscardableLegacyNamespace = runTransaction((namespace, legacyMtimeMs) => {
  deleteNamespaceEntries.run(namespace);
  upsertMigration.run(namespace, legacyMtimeMs, Date.now());
});
const discardableLegacyNamespaces = new Set(['chat-history-cache']);
const importEntry = database.prepare(`
  INSERT INTO storage_entries(namespace, key, value, deleted, updated_at)
  VALUES (?, ?, ?, 0, ?)
  ON CONFLICT(namespace, key) DO UPDATE SET
    value = excluded.value,
    deleted = 0,
    updated_at = excluded.updated_at
  WHERE excluded.updated_at > storage_entries.updated_at
`);
const importLegacy = createLegacyImporter({
  readFile: fs.readFileSync,
  runTransaction,
  selectMigration,
  importEntry,
  upsertMigration,
});

// SQLite is authoritative after the one-time legacy import. Re-statting legacy JSON on every
// request lets filesystem pressure stall the single worker and starve durable task heartbeats.
const checkedLegacyNamespaces = new Set();

function ensureLegacyImported(namespace, legacyPath, request) {
  if (checkedLegacyNamespaces.has(namespace)) return 0;
  let legacyMtimeMs = 0;
  try {
    legacyMtimeMs = Math.trunc(fs.statSync(legacyPath).mtimeMs);
  } catch (error) {
    if (error && error.code !== 'ENOENT') throw error;
  }
  const migration = selectMigration.get(namespace);
  // Cache namespaces are derived entirely from canonical session data. Importing their old JSON
  // snapshots would copy a potentially huge, obsolete whole-file cache into SQLite and delay the
  // first request. Drop the legacy cache once; current SQLite entries remain authoritative after
  // the legacy file is gone.
  if (discardableLegacyNamespaces.has(namespace) && legacyMtimeMs > 0) {
    resetDiscardableLegacyNamespace(namespace, legacyMtimeMs);
    try {
      fs.unlinkSync(legacyPath);
    } catch (error) {
      // The SQLite namespace has already been reset atomically. A concurrent draining generation
      // may briefly hold or recreate the legacy file; a later generation will retry cleanup.
      if (!error || error.code !== 'ENOENT') {
        console.warn(`[sqlite-storage-worker] Could not remove legacy cache ${legacyPath}`);
      }
    }
    checkedLegacyNamespaces.add(namespace);
    return 0;
  }
  // A namespace is imported only once. A repaired or restored legacy JSON file may have a
  // newer mtime than the original import, but SQLite deletions remain authoritative.
  // Reimporting it would resurrect tasks that users already deleted.
  if (migration) {
    checkedLegacyNamespaces.add(namespace);
    return 0;
  }
  if (legacyMtimeMs === 0) {
    upsertMigration.run(namespace, 0, Date.now());
    checkedLegacyNamespaces.add(namespace);
    return 0;
  }
  const imported = importLegacy(namespace, legacyPath, legacyMtimeMs, request);
  checkedLegacyNamespaces.add(namespace);
  return imported;
}

const selectEntry = database.prepare(`
  SELECT value, deleted FROM storage_entries
  WHERE namespace = ? AND key = ?
`);
const putEntry = database.prepare(`
  INSERT INTO storage_entries(namespace, key, value, deleted, updated_at)
  VALUES (?, ?, ?, 0, ?)
  ON CONFLICT(namespace, key) DO UPDATE SET
    value = excluded.value,
    deleted = 0,
    updated_at = excluded.updated_at
`);
const deleteEntry = database.prepare(`
  INSERT INTO storage_entries(namespace, key, value, deleted, updated_at)
  VALUES (?, ?, NULL, 1, ?)
  ON CONFLICT(namespace, key) DO UPDATE SET
    value = NULL,
    deleted = 1,
    updated_at = excluded.updated_at
`);

function escapeLike(value) {
  return value.replace(/[\\%_]/g, match => `\\${match}`);
}

const acquireRuntimeLease = runTransaction((resourceKey, ownerId, runId, now, expiresAt) => {
  const existing = database
    .prepare('SELECT owner_id, run_id, expires_at FROM task_runtime_leases WHERE resource_key = ?')
    .get(resourceKey);
  if (
    existing &&
    Number(existing.expires_at) > now &&
    (existing.owner_id !== ownerId || (existing.run_id || null) !== (runId || null))
  ) {
    return null;
  }
  database
    .prepare(
      `
      INSERT INTO task_runtime_leases(resource_key, owner_id, run_id, expires_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(resource_key) DO UPDATE SET owner_id = excluded.owner_id,
        run_id = excluded.run_id, expires_at = excluded.expires_at, updated_at = excluded.updated_at
    `
    )
    .run(resourceKey, ownerId, runId || null, expiresAt, now);
  return { resourceKey, ownerId, runId: runId || null, expiresAt };
});

// Idle scheduler ticks must not acquire the shared WAL writer lock. Probe outside a
// transaction, then repeat the selection inside BEGIN IMMEDIATE before claiming:
// another generation can claim or lease the candidate between those two reads.
const selectClaimableRun = database.prepare(`
  SELECT id FROM task_runtime_runs
  WHERE state = 'waiting' AND available_at <= ?
    AND (
      resource_key IS NULL OR NOT EXISTS (
        SELECT 1 FROM task_runtime_leases lease
        WHERE lease.resource_key = task_runtime_runs.resource_key
          AND lease.expires_at > ?
      )
    )
  ORDER BY priority ASC, available_at ASC, enqueued_at ASC, rowid ASC
  LIMIT 1
`);

const claimRuntimeRun = runTransaction((ownerId, now, expiresAt) => {
  const candidate = selectClaimableRun.get(now, now);
  if (!candidate) return null;
  const row = database.prepare('SELECT * FROM task_runtime_runs WHERE id = ?').get(candidate.id);
  if (row.resource_key) {
    database
      .prepare(
        `INSERT INTO task_runtime_leases(resource_key, owner_id, run_id, expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(resource_key) DO UPDATE SET owner_id = excluded.owner_id,
           run_id = excluded.run_id, expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`
      )
      .run(row.resource_key, ownerId, row.id, expiresAt, now);
  }
  database
    .prepare(
      `
      UPDATE task_runtime_runs SET state = 'starting', owner_id = ?, lease_expires_at = ?,
        provider_pid = NULL, started_at = COALESCE(started_at, ?),
        attempt = attempt + 1, updated_at = ?
      WHERE id = ? AND state = 'waiting'
    `
    )
    .run(ownerId, expiresAt, now, now, row.id);
  return database.prepare('SELECT * FROM task_runtime_runs WHERE id = ?').get(row.id);
});

const finishRuntimeRun = runTransaction(
  (runId, ownerId, state, eventType, eventKey, notificationKey, eventPayload, now) => {
    const row = database.prepare('SELECT * FROM task_runtime_runs WHERE id = ?').get(runId);
    if (!row) return null;
    if (['succeeded', 'failed', 'cancelled'].includes(row.state)) {
      return { changed: false, row };
    }
    if (ownerId && row.owner_id !== ownerId) return null;
    const updated = database
      .prepare(
        `
        UPDATE task_runtime_runs SET state = ?, owner_id = NULL, lease_expires_at = NULL,
          provider_pid = NULL, finished_at = ?, updated_at = ?
        WHERE id = ? AND state IN ('waiting', 'starting', 'running', 'paused')
      `
      )
      .run(state, now, now, runId);
    if (Number(updated.changes) === 0) return { changed: false, row };
    database.prepare('DELETE FROM task_runtime_leases WHERE run_id = ?').run(runId);
    database
      .prepare(
        `
        INSERT INTO task_runtime_events(run_id, type, idempotency_key, payload, created_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING
      `
      )
      .run(runId, eventType, eventKey, eventPayload, now);
    if (notificationKey) {
      database
        .prepare(
          `INSERT INTO task_runtime_notifications(event_key, claimed_at)
           VALUES (?, ?) ON CONFLICT(event_key) DO NOTHING`
        )
        .run(notificationKey, now);
    }
    return {
      changed: true,
      row: database.prepare('SELECT * FROM task_runtime_runs WHERE id = ?').get(runId),
    };
  }
);

function executeTaskRuntime(action, payload) {
  const now = Number(payload.now || Date.now());
  if (action === 'follow-up.prepare') {
    database.prepare(`INSERT INTO chat_follow_up_dispatch
      (id, session_id, payload, available_at, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING`).run(
        payload.id, payload.sessionId, JSON.stringify(payload.intent), now + 30000, now
      );
    return database.prepare('SELECT * FROM chat_follow_up_dispatch WHERE id = ?').get(payload.id);
  }
  if (action === 'follow-up.ready') {
    return database.prepare('UPDATE chat_follow_up_dispatch SET ready = 1, available_at = ? WHERE id = ?')
      .run(now, payload.id).changes === 1;
  }
  if (action === 'follow-up.list') {
    if (payload.sessionId) {
      return database.prepare(`SELECT * FROM chat_follow_up_dispatch
        WHERE session_id = ? ORDER BY created_at, id LIMIT 50`).all(payload.sessionId);
    }
    return database.prepare(`SELECT * FROM chat_follow_up_dispatch
      WHERE available_at <= ? ORDER BY available_at, created_at, id LIMIT ?`)
      .all(now, Math.max(1, Math.min(50, Number(payload.limit || 50))));
  }
  if (action === 'follow-up.defer') {
    return database.prepare('UPDATE chat_follow_up_dispatch SET available_at = ? WHERE id = ?')
      .run(now + 30000, payload.id).changes === 1;
  }
  if (action === 'follow-up.delete') {
    return database.prepare('DELETE FROM chat_follow_up_dispatch WHERE id = ?').run(payload.id).changes === 1;
  }
  if (action === 'task.advance-next-run') {
    if (!['tasks', 'managed-task-runtime'].includes(payload.namespace)) {
      throw new Error('Conditional task cursor write requires a task namespace');
    }
    // Full-record comparison closes races across hydration and every await before this write.
    // Existing revision triggers commit the namespace notification with this single statement.
    return (
      database
        .prepare(
          `
      UPDATE storage_entries SET value = ?, updated_at = ?
      WHERE namespace = ? AND key = ? AND deleted = 0 AND value = ?
    `
        )
        .run(payload.value, now, payload.namespace, payload.key, payload.expectedValue).changes ===
      1
    );
  }
  if (action === 'lease.acquire') {
    return acquireRuntimeLease(
      String(payload.resourceKey),
      String(payload.ownerId),
      payload.runId ? String(payload.runId) : null,
      now,
      Number(payload.expiresAt)
    );
  }
  if (action === 'lease.release') {
    const result = database
      .prepare('DELETE FROM task_runtime_leases WHERE resource_key = ? AND owner_id = ?')
      .run(String(payload.resourceKey), String(payload.ownerId));
    return Number(result.changes) > 0;
  }
  if (action === 'lease.available') {
    const lease = database
      .prepare('SELECT expires_at FROM task_runtime_leases WHERE resource_key = ?')
      .get(String(payload.resourceKey));
    return !lease || Number(lease.expires_at) <= now;
  }
  if (action === 'run.enqueue') {
    return runTransaction(() => {
      const taskId = String(payload.taskId);
      const sessionId = payload.sessionId ? String(payload.sessionId) : null;
      const activeTaskRun = database
        .prepare(
          `
          SELECT * FROM task_runtime_runs
          WHERE task_id = ? AND state IN ('waiting', 'starting', 'running', 'paused')
          ORDER BY enqueued_at DESC, id DESC
          LIMIT 1
        `
        )
        .get(taskId);
      if (activeTaskRun) {
        const priority = Number(payload.priority);
        if (Number.isInteger(priority) && priority >= 0 && priority <= 2) {
          database
            .prepare(
              `UPDATE task_runtime_runs SET priority = ?, updated_at = ?
               WHERE id = ? AND priority != ?`
            )
            .run(priority, now, activeTaskRun.id, priority);
        }
        return database
          .prepare('SELECT * FROM task_runtime_runs WHERE id = ?')
          .get(activeTaskRun.id);
      }
      database
        .prepare(
          `
          INSERT INTO task_runtime_runs(
            id, task_id, session_id, trigger_kind, trigger_key, priority, state, payload,
            resource_key, available_at, enqueued_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)
          ON CONFLICT(trigger_key) DO NOTHING
        `
        )
        .run(
          String(payload.id),
          taskId,
          sessionId,
          String(payload.triggerKind),
          String(payload.triggerKey),
          Number(payload.priority),
          payload.payload == null ? null : JSON.stringify(payload.payload),
          payload.resourceKey ? String(payload.resourceKey) : null,
          Number(payload.availableAt || now),
          now,
          now
        );
      // A timed continuation keeps the same deterministic trigger identity across retries. If its
      // prior attempt failed, revive that durable row instead of returning the terminal row and
      // making every scheduler tick report a successful no-op launch. Successful rows remain
      // idempotent, and user-cancelled rows are never revived here.
      database
        .prepare(
          `UPDATE task_runtime_runs SET state = 'waiting', priority = ?, payload = ?,
             resource_key = ?, owner_id = NULL, lease_expires_at = NULL, provider_pid = NULL,
             available_at = ?, enqueued_at = ?, started_at = NULL, finished_at = NULL, updated_at = ?
           WHERE trigger_key = ? AND trigger_kind = 'time' AND state = 'failed'`
        )
        .run(
          Number(payload.priority),
          payload.payload == null ? null : JSON.stringify(payload.payload),
          payload.resourceKey ? String(payload.resourceKey) : null,
          Number(payload.availableAt || now),
          now,
          now,
          String(payload.triggerKey)
        );
      return database
        .prepare('SELECT * FROM task_runtime_runs WHERE trigger_key = ?')
        .get(String(payload.triggerKey));
    })();
  }
  if (action === 'run.claim') {
    if (!selectClaimableRun.get(now, now)) return null;
    return claimRuntimeRun(String(payload.ownerId), now, Number(payload.expiresAt));
  }
  if (action === 'run.claim-id') {
    return runTransaction(() => {
      const row = database
        .prepare("SELECT * FROM task_runtime_runs WHERE id = ? AND state = 'waiting'")
        .get(String(payload.runId));
      if (!row) return null;
      if (row.resource_key) {
        const existingLease = database
          .prepare(
            'SELECT owner_id, run_id, expires_at FROM task_runtime_leases WHERE resource_key = ?'
          )
          .get(row.resource_key);
        if (
          existingLease &&
          Number(existingLease.expires_at) > now &&
          existingLease.run_id !== String(payload.runId)
        ) {
          return null;
        }
        database
          .prepare(
            `INSERT INTO task_runtime_leases(resource_key, owner_id, run_id, expires_at, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(resource_key) DO UPDATE SET owner_id = excluded.owner_id,
               run_id = excluded.run_id, expires_at = excluded.expires_at,
               updated_at = excluded.updated_at`
          )
          .run(
            row.resource_key,
            String(payload.ownerId),
            String(payload.runId),
            Number(payload.expiresAt),
            now
          );
      }
      database
        .prepare(
          `
          UPDATE task_runtime_runs SET state = 'starting', owner_id = ?, lease_expires_at = ?,
            started_at = COALESCE(started_at, ?), attempt = attempt + 1, updated_at = ?
          WHERE id = ? AND state = 'waiting'
        `
        )
        .run(String(payload.ownerId), Number(payload.expiresAt), now, now, String(payload.runId));
      return database
        .prepare('SELECT * FROM task_runtime_runs WHERE id = ?')
        .get(String(payload.runId));
    })();
  }
  if (action === 'run.wait-for-resource') {
    return runTransaction(() => {
      const runId = String(payload.runId);
      const row = database
        .prepare("SELECT * FROM task_runtime_runs WHERE id = ? AND state = 'waiting'")
        .get(runId);
      if (!row?.resource_key) return false;
      const lease = database
        .prepare('SELECT expires_at FROM task_runtime_leases WHERE resource_key = ?')
        .get(row.resource_key);
      if (!lease || Number(lease.expires_at) <= now) return false;
      const condition = JSON.stringify({
        type: 'resource_available',
        resource_key: row.resource_key,
      });
      const result = database
        .prepare(
          `UPDATE task_runtime_runs SET state = 'paused', wait_reason = ?,
             wait_condition = ?, owner_id = NULL, lease_expires_at = NULL,
             provider_pid = NULL, updated_at = ?
           WHERE id = ? AND state = 'waiting'`
        )
        .run(String(payload.reason), condition, now, runId);
      return Number(result.changes) > 0;
    })();
  }
  if (action === 'run.heartbeat') {
    return runTransaction(() => {
      const result = database
        .prepare(
          `
          UPDATE task_runtime_runs SET lease_expires_at = ?, updated_at = ?
          WHERE id = ? AND state IN ('starting', 'running') AND owner_id = ?
        `
        )
        .run(Number(payload.expiresAt), now, String(payload.runId), String(payload.ownerId));
      if (Number(result.changes) > 0) {
        database
          .prepare(
            `UPDATE task_runtime_leases SET expires_at = ?, updated_at = ?
             WHERE run_id = ? AND owner_id = ?`
          )
          .run(Number(payload.expiresAt), now, String(payload.runId), String(payload.ownerId));
      }
      return Number(result.changes) > 0;
    })();
  }
  if (action === 'run.attach-provider') {
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET provider_pid = ?, session_id = COALESCE(?, session_id),
          state = 'running', updated_at = ?
        WHERE id = ? AND state IN ('starting', 'running') AND owner_id = ?
      `
      )
      .run(
        Number(payload.providerPid),
        payload.sessionId || null,
        now,
        String(payload.runId),
        String(payload.ownerId)
      );
    return Number(result.changes) > 0;
  }
  if (action === 'run.rebind-providerless-session') {
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET session_id = ?, updated_at = ?
        WHERE id = ? AND task_id = ? AND session_id = ?
          AND provider_pid IS NULL AND state IN ('waiting', 'starting', 'running')
      `
      )
      .run(
        String(payload.sessionId),
        now,
        String(payload.runId),
        String(payload.taskId),
        String(payload.priorSessionId)
      );
    return Number(result.changes) > 0;
  }
  if (action === 'run.attach-provider-for-run') {
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET provider_pid = ?, state = 'running', updated_at = ?
        WHERE id = ? AND task_id = ? AND session_id = ?
          AND state IN ('starting', 'running') AND owner_id = ?
          AND (provider_pid IS ? OR provider_pid = ?)
      `
      )
      .run(
        Number(payload.providerPid),
        now,
        String(payload.runId),
        String(payload.taskId),
        String(payload.sessionId),
        String(payload.ownerId),
        payload.expectedProviderPid == null ? null : Number(payload.expectedProviderPid),
        Number(payload.providerPid)
      );
    return Number(result.changes) > 0;
  }
  if (action === 'run.adopt-provider-owner') {
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET owner_id = ?, lease_expires_at = ?, updated_at = ?
        WHERE id = ? AND task_id = ? AND session_id = ? AND provider_pid = ?
          AND owner_id = ? AND state = 'running'
      `
      )
      .run(
        String(payload.ownerId),
        now + Number(payload.leaseMs),
        now,
        String(payload.runId),
        String(payload.taskId),
        String(payload.sessionId),
        Number(payload.providerPid),
        String(payload.priorOwnerId)
      );
    return Number(result.changes) > 0;
  }
  if (action === 'run.takeover-stale-provider-owner') {
    return runTransaction(() => {
      const runId = String(payload.runId);
      const row = database
        .prepare(
          `SELECT * FROM task_runtime_runs
           WHERE id = ? AND task_id = ? AND session_id = ? AND owner_id = ?
             AND state IN ('starting', 'running') AND provider_pid IS ?`
        )
        .get(
          runId,
          String(payload.taskId),
          String(payload.sessionId),
          String(payload.priorOwnerId),
          payload.priorProviderPid == null ? null : Number(payload.priorProviderPid)
        );
      if (!row) return false;

      const ownerId = String(payload.ownerId);
      const expiresAt = now + Number(payload.leaseMs);
      if (row.resource_key) {
        const existingLease = database
          .prepare('SELECT run_id, expires_at FROM task_runtime_leases WHERE resource_key = ?')
          .get(row.resource_key);
        if (
          existingLease &&
          existingLease.run_id !== runId &&
          Number(existingLease.expires_at) > now
        ) {
          return false;
        }
        database
          .prepare(
            `INSERT INTO task_runtime_leases(resource_key, owner_id, run_id, expires_at, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(resource_key) DO UPDATE SET owner_id = excluded.owner_id,
               run_id = excluded.run_id, expires_at = excluded.expires_at,
               updated_at = excluded.updated_at`
          )
          .run(row.resource_key, ownerId, runId, expiresAt, now);
      }

      const result = database
        .prepare(
          `UPDATE task_runtime_runs SET state = 'starting', owner_id = ?, lease_expires_at = ?,
             provider_pid = NULL, updated_at = ?
           WHERE id = ? AND task_id = ? AND session_id = ? AND owner_id = ?
             AND state IN ('starting', 'running') AND provider_pid IS ?`
        )
        .run(
          ownerId,
          expiresAt,
          now,
          runId,
          String(payload.taskId),
          String(payload.sessionId),
          String(payload.priorOwnerId),
          payload.priorProviderPid == null ? null : Number(payload.priorProviderPid)
        );
      return Number(result.changes) > 0;
    })();
  }
  if (action === 'run.requeue-owned-provider') {
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET state = 'waiting', owner_id = NULL,
          lease_expires_at = NULL, provider_pid = NULL, available_at = ?, updated_at = ?
        WHERE id = ? AND state IN ('starting', 'running') AND owner_id = ? AND provider_pid = ?
      `
      )
      .run(now, now, String(payload.runId), String(payload.ownerId), Number(payload.providerPid));
    return Number(result.changes) > 0;
  }
  if (action === 'run.requeue-dead-provider') {
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET state = 'waiting', owner_id = NULL,
          lease_expires_at = NULL, provider_pid = NULL, available_at = ?, updated_at = ?
        WHERE id = ? AND task_id = ? AND session_id = ?
          AND state IN ('starting', 'running') AND provider_pid = ?
      `
      )
      .run(
        now,
        now,
        String(payload.runId),
        String(payload.taskId),
        String(payload.sessionId),
        Number(payload.providerPid)
      );
    return Number(result.changes) > 0;
  }
  if (action === 'run.requeue-owned-startup') {
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET state = 'waiting', owner_id = NULL,
          lease_expires_at = NULL, available_at = ?, updated_at = ?
        WHERE id = ? AND state = 'starting' AND owner_id = ? AND provider_pid IS NULL
      `
      )
      .run(now, now, String(payload.runId), String(payload.ownerId));
    return Number(result.changes) > 0;
  }
  if (action === 'run.requeue-providerless-active') {
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET state = 'waiting', owner_id = NULL,
          lease_expires_at = NULL, available_at = ?, updated_at = ?
        WHERE id = ? AND task_id = ? AND session_id = ?
          AND state IN ('starting', 'running') AND provider_pid IS NULL
      `
      )
      .run(now, now, String(payload.runId), String(payload.taskId), String(payload.sessionId));
    return Number(result.changes) > 0;
  }
  if (action === 'run.mark-running') {
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET state = 'running', updated_at = ?
        WHERE id = ? AND state = 'starting' AND owner_id = ?
      `
      )
      .run(now, String(payload.runId), String(payload.ownerId));
    return Number(result.changes) > 0;
  }
  if (action === 'run.pause-task') {
    return runTransaction(() => {
      const result = database
        .prepare(
          `UPDATE task_runtime_runs
       SET state = 'paused', owner_id = NULL, lease_expires_at = NULL,
           provider_pid = NULL,
           wait_reason = 'Paused by user', wait_condition = NULL, updated_at = ?
       WHERE task_id = ? AND state IN ('waiting', 'starting', 'running', 'paused')`
        )
        .run(now, String(payload.taskId));
      database
        .prepare(
          `DELETE FROM task_runtime_leases WHERE run_id IN
         (SELECT id FROM task_runtime_runs WHERE task_id = ? AND state = 'paused')`
        )
        .run(String(payload.taskId));
      return result.changes;
    })();
  }
  if (action === 'run.pause') {
    const result = database
      .prepare(
        `UPDATE task_runtime_runs SET state = 'paused', owner_id = NULL,
           lease_expires_at = NULL, updated_at = ?
         WHERE id = ? AND state IN ('starting', 'running') AND owner_id = ?`
      )
      .run(now, String(payload.runId), String(payload.ownerId));
    return Number(result.changes) > 0;
  }
  if (action === 'run.pause-until') {
    return runTransaction(() => {
      const runId = String(payload.runId);
      const result = database
        .prepare(
          `UPDATE task_runtime_runs SET state = 'paused', owner_id = NULL,
             lease_expires_at = NULL, provider_pid = NULL, resource_key = COALESCE(?, resource_key),
             wait_reason = ?, wait_condition = ?, updated_at = ?
           WHERE id = ? AND state IN ('waiting', 'starting', 'running') AND owner_id IS ?`
        )
        .run(
          payload.resourceKey ? String(payload.resourceKey) : null,
          String(payload.reason),
          JSON.stringify(payload.condition),
          now,
          runId,
          payload.ownerId == null ? null : String(payload.ownerId)
        );
      if (Number(result.changes) > 0) {
        database.prepare('DELETE FROM task_runtime_leases WHERE run_id = ?').run(runId);
      }
      return Number(result.changes) > 0;
    })();
  }
  if (action === 'run.resume') {
    const result = database
      .prepare(
        `UPDATE task_runtime_runs SET state = 'waiting', available_at = ?, owner_id = NULL,
          lease_expires_at = NULL, provider_pid = NULL, finished_at = NULL,
          wait_reason = NULL, wait_condition = NULL, updated_at = ?
         WHERE id = ? AND state IN ('paused', 'failed', 'cancelled')`
      )
      .run(Number(payload.availableAt || now), now, String(payload.runId));
    return Number(result.changes) > 0;
  }
  if (action === 'run.reopen-succeeded-continuation') {
    const result = database
      .prepare(
        `UPDATE task_runtime_runs SET state = 'waiting', available_at = ?, owner_id = NULL,
          lease_expires_at = NULL, provider_pid = NULL, finished_at = NULL,
          wait_reason = NULL, wait_condition = NULL, updated_at = ?
         WHERE id = ? AND state = 'succeeded'`
      )
      .run(Number(payload.availableAt || now), now, String(payload.runId));
    return Number(result.changes) > 0;
  }
  if (action === 'run.finish') {
    const state = String(payload.state);
    if (!['succeeded', 'failed', 'cancelled'].includes(state)) {
      throw new Error(`Invalid terminal task runtime state: ${state}`);
    }
    return finishRuntimeRun(
      String(payload.runId),
      payload.ownerId ? String(payload.ownerId) : null,
      state,
      String(payload.eventType || `run.${state}`),
      String(payload.eventKey || `${payload.runId}:${state}`),
      payload.notificationKey ? String(payload.notificationKey) : null,
      payload.payload == null ? null : JSON.stringify(payload.payload),
      now
    );
  }
  if (action === 'run.converge-success') {
    // A successful persisted TaskRun is the terminal source of truth. Older scheduler builds
    // could classify the paired durable row as cancelled after accepting the legacy run status
    // `completed`. Repair only terminal failure/cancellation states here: paused and live states
    // can represent an intentional clarification handoff or an active provider and must never be
    // finalized as a side effect of projection writes.
    const runId = String(payload.runId);
    const result = database
      .prepare(
        `UPDATE task_runtime_runs SET state = 'succeeded', owner_id = NULL,
          lease_expires_at = NULL, provider_pid = NULL,
          finished_at = COALESCE(finished_at, ?), updated_at = ?
         WHERE id = ? AND state IN ('failed', 'cancelled')`
      )
      .run(now, now, runId);
    if (Number(result.changes) > 0) {
      database.prepare('DELETE FROM task_runtime_leases WHERE run_id = ?').run(runId);
    }
    return Number(result.changes) > 0;
  }
  if (action === 'run.set-state') {
    const state = String(payload.state);
    const terminal = state === 'succeeded' || state === 'failed' || state === 'cancelled';
    const relinquish = terminal || state === 'paused';
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET state = ?, owner_id = CASE WHEN ? THEN NULL ELSE owner_id END,
          lease_expires_at = CASE WHEN ? THEN NULL ELSE lease_expires_at END,
          provider_pid = CASE WHEN ? THEN NULL ELSE provider_pid END,
          finished_at = CASE WHEN ? THEN ? ELSE finished_at END, updated_at = ?
        WHERE id = ? AND (? IS NULL OR owner_id = ?)
      `
      )
      .run(
        state,
        relinquish ? 1 : 0,
        relinquish ? 1 : 0,
        terminal ? 1 : 0,
        terminal ? 1 : 0,
        now,
        now,
        String(payload.runId),
        payload.ownerId || null,
        payload.ownerId || null
      );
    return Number(result.changes) > 0;
  }
  if (action === 'run.set-priority') {
    const priority = Number(payload.priority);
    if (!Number.isInteger(priority) || priority < 0 || priority > 2) {
      throw new Error(`Invalid durable task priority: ${payload.priority}`);
    }
    const result = database
      .prepare(
        `UPDATE task_runtime_runs SET priority = ?, updated_at = ?
         WHERE id = ? AND state IN ('waiting', 'starting', 'running', 'paused') AND priority != ?`
      )
      .run(priority, now, String(payload.runId), priority);
    return Number(result.changes) > 0;
  }
  if (action === 'run.recover-expired') {
    // UPDATE still takes a writer lock when it matches zero rows. Skip the idle
    // sweep using a WAL read; keep the predicate on UPDATE for cross-runtime races.
    const expired = database.prepare(`
      SELECT 1 FROM task_runtime_runs
      WHERE state IN ('starting', 'running')
        AND lease_expires_at IS NOT NULL AND lease_expires_at <= ? LIMIT 1
    `).get(now);
    if (!expired) return 0;
    const result = database
      .prepare(
        `
        UPDATE task_runtime_runs SET state = 'waiting', owner_id = NULL, lease_expires_at = NULL,
          provider_pid = NULL, available_at = ?, updated_at = ?
        WHERE state IN ('starting', 'running')
          AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?
      `
      )
      .run(now, now, now);
    return Number(result.changes);
  }
  if (action === 'run.list-recovery') {
    const limit = Math.max(1, Math.min(500, Number(payload.limit || 500)));
    const includeFailed = payload.includeFailed === true;
    return database
      .prepare(
        `SELECT * FROM task_runtime_runs
         WHERE state IN ('running', 'starting', 'waiting')
            OR (? = 1 AND state = 'failed')
         ORDER BY
           CASE state
             WHEN 'running' THEN 0
             WHEN 'starting' THEN 1
             WHEN 'waiting' THEN 2
             WHEN 'paused' THEN 3
             WHEN 'failed' THEN 4
             ELSE 5
           END ASC,
           priority ASC,
           updated_at DESC,
           enqueued_at DESC
         LIMIT ?`
      )
      .all(includeFailed ? 1 : 0, limit);
  }
  if (action === 'run.list') {
    const limit = Math.max(1, Math.min(500, Number(payload.limit || 100)));
    return database
      .prepare('SELECT * FROM task_runtime_runs ORDER BY enqueued_at DESC LIMIT ?')
      .all(limit);
  }
  if (action === 'run.list-capacity') {
    const limit = Math.max(1, Math.min(500, Number(payload.limit || 500)));
    return database
      .prepare(
        `SELECT * FROM task_runtime_runs
       WHERE state IN ('waiting', 'starting', 'running', 'paused')
       ORDER BY enqueued_at ASC, id ASC LIMIT ?`
      )
      .all(limit);
  }
  if (action === 'run.list-active') {
    const limit = Math.max(1, Math.min(500, Number(payload.limit || 100)));
    return database
      .prepare(
        `SELECT * FROM task_runtime_runs
         WHERE state IN ('starting', 'running')
         ORDER BY started_at ASC, updated_at ASC
         LIMIT ?`
      )
      .all(limit);
  }
  if (action === 'run.get-latest-summaries') {
    const taskIds = Array.isArray(payload.taskIds) ? [...new Set(payload.taskIds)] : [];
    if (taskIds.length > 100) throw new Error('Execution reads are limited to 100 exact tasks');
    const latest = database.prepare(`
      SELECT json_extract(value, '$.id') AS id,
        json_extract(value, '$.taskId') AS taskId,
        json_extract(value, '$.status') AS status,
        json_extract(value, '$.startedAt') AS startedAt,
        json_extract(value, '$.finishedAt') AS finishedAt,
        json_extract(value, '$.chatSessionId') AS chatSessionId,
        json_extract(value, '$.sessionId') AS sessionId
      FROM storage_entries
      WHERE namespace = ? AND deleted = 0 AND substr(namespace, 1, 10) = 'task-runs/'
        AND substr(key, 1, 4) = 'run:'
      ORDER BY json_extract(value, '$.startedAt') DESC, key LIMIT 1
    `);
    return taskIds.flatMap(taskId => {
      const row = latest.get(`task-runs/${String(taskId)}`);
      return row && row.taskId === taskId ? [row] : [];
    });
  }
  if (action === 'run.get-execution') {
    const runIds = Array.isArray(payload.runIds) ? [...new Set(payload.runIds)] : [];
    if (runIds.length > 100) throw new Error('Execution reads are limited to 100 exact runs');
    if (runIds.length === 0) return [];
    return database
      .prepare(
        `
      SELECT r.*, e.payload AS pause_payload, e.created_at AS pause_created_at
      FROM task_runtime_runs r
      LEFT JOIN task_runtime_events e ON e.sequence = (
        SELECT sequence FROM task_runtime_events
        WHERE run_id = r.id AND type = 'run.paused_for_input'
        ORDER BY sequence DESC LIMIT 1
      )
      WHERE r.id IN (${runIds.map(() => '?').join(',')})
    `
      )
      .all(...runIds.map(String));
  }
  if (action === 'run.get') {
    return database
      .prepare('SELECT * FROM task_runtime_runs WHERE id = ?')
      .get(String(payload.runId));
  }
  if (action === 'run.get-active-session') {
    return database
      .prepare(
        `SELECT * FROM task_runtime_runs
         WHERE session_id = ? AND state IN ('starting', 'running')
         ORDER BY started_at DESC, updated_at DESC LIMIT 1`
      )
      .get(String(payload.sessionId));
  }
  if (action === 'run.get-resumable-session') {
    return database
      .prepare(
        `SELECT * FROM task_runtime_runs
         WHERE session_id = ? AND state IN ('waiting', 'paused', 'succeeded', 'failed', 'cancelled')
         ORDER BY enqueued_at DESC, updated_at DESC LIMIT 1`
      )
      .get(String(payload.sessionId));
  }
  if (action === 'run.get-active-task') {
    return database
      .prepare(
        `SELECT * FROM task_runtime_runs
         WHERE task_id = ? AND state IN ('starting', 'running')
         ORDER BY started_at DESC, updated_at DESC LIMIT 1`
      )
      .get(String(payload.taskId));
  }
  if (action === 'run.list-owned-providers') {
    return database
      .prepare(
        `SELECT * FROM task_runtime_runs
         WHERE owner_id = ? AND state IN ('starting', 'running') AND provider_pid IS NOT NULL
         ORDER BY updated_at ASC`
      )
      .all(String(payload.ownerId));
  }
  if (action === 'event.append') {
    database
      .prepare(
        `
        INSERT INTO task_runtime_events(run_id, type, idempotency_key, payload, created_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING
      `
      )
      .run(
        String(payload.runId),
        String(payload.type),
        String(payload.idempotencyKey),
        payload.payload == null ? null : JSON.stringify(payload.payload),
        now
      );
    return database
      .prepare('SELECT * FROM task_runtime_events WHERE idempotency_key = ?')
      .get(String(payload.idempotencyKey));
  }
  if (action === 'event.list-recent') {
    return database
      .prepare(
        `SELECT * FROM task_runtime_events
       WHERE type = ? AND created_at >= ? AND sequence > ?
       ORDER BY sequence ASC LIMIT ?`
      )
      .all(
        String(payload.type),
        Number(payload.since),
        Number(payload.afterSequence ?? 0),
        Math.min(100, Math.max(1, Number(payload.limit) || 100))
      );
  }
  if (action === 'event.get') {
    return database
      .prepare('SELECT * FROM task_runtime_events WHERE idempotency_key = ?')
      .get(String(payload.idempotencyKey));
  }
  if (action === 'event.claim') {
    const result = database
      .prepare(
        `INSERT INTO task_runtime_events(run_id, type, idempotency_key, payload, created_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`
      )
      .run(
        String(payload.runId),
        String(payload.type),
        String(payload.idempotencyKey),
        payload.payload == null ? null : JSON.stringify(payload.payload),
        now
      );
    return Number(result.changes) > 0;
  }
  if (action === 'notification.claim') {
    const result = database
      .prepare(
        'INSERT INTO task_runtime_notifications(event_key, claimed_at) VALUES (?, ?) ON CONFLICT(event_key) DO NOTHING'
      )
      .run(String(payload.eventKey), now);
    return Number(result.changes) > 0;
  }
  if (action === 'progress.claim') {
    return runTransaction(() => {
      const notification = database
        .prepare(
          'INSERT INTO task_runtime_notifications(event_key, claimed_at) VALUES (?, ?) ON CONFLICT(event_key) DO NOTHING'
        )
        .run(String(payload.eventKey), now);
      if (Number(notification.changes) === 0) return false;
      database
        .prepare(
          `INSERT INTO task_runtime_events(run_id, type, idempotency_key, payload, created_at)
           VALUES (?, 'task_progress_update', ?, ?, ?)`
        )
        .run(
          String(payload.runId),
          String(payload.eventKey),
          JSON.stringify(payload.payload || {}),
          now
        );
      return true;
    })();
  }
  if (action === 'progress.release') {
    return runTransaction(() => {
      const eventKey = String(payload.eventKey);
      const nudgeEventKey = String(payload.nudgeEventKey);
      const notification = database
        .prepare('DELETE FROM task_runtime_notifications WHERE event_key = ?')
        .run(eventKey);
      const progressEvent = database
        .prepare(
          "DELETE FROM task_runtime_events WHERE idempotency_key = ? AND type = 'task_progress_update'"
        )
        .run(eventKey);
      const nudgeEvent = database
        .prepare(
          "DELETE FROM task_runtime_events WHERE idempotency_key = ? AND type = 'task.progress_nudge'"
        )
        .run(nudgeEventKey);
      return (
        Number(notification.changes) + Number(progressEvent.changes) + Number(nudgeEvent.changes) >
        0
      );
    })();
  }
  throw new Error(`Unsupported task runtime action: ${action}`);
}

const queryEmailRouting = require('./sqlite-email-routing-index.cjs')(database, runSqliteStartup);
const queryTaskList = require('./sqlite-task-list-index.cjs')(database);
const queryTaskDiscovery = runSqliteStartup(() =>
  require('./sqlite-task-discovery-index.cjs')(database)
);
const storageRevisions = require('./sqlite-storage-revisions.cjs')(
  database,
  change => parentPort.postMessage({ change }),
  runSqliteStartup
);

// Exact task aliases are indexed once; capacity never hydrates the task catalogue.
// Built-in SQL only: older overlapping workers must still be able to update these indexes.
const capacityWhitespace = String.fromCharCode(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279);
const capacityJson = field => `CASE WHEN json_type(CASE WHEN json_valid(value) THEN value ELSE '{}' END, '${field}')='text'
  THEN trim(json_extract(CASE WHEN json_valid(value) THEN value ELSE '{}' END, '${field}'), '${capacityWhitespace}') END`;
const capacityId = capacityJson('$.id');
const capacityLegacySuffix = `substr(${capacityId},instr(${capacityId},'_')+1)`;
const capacityLegacyId = `CASE WHEN lower(substr(${capacityId},1,6))='import' AND instr(${capacityId},'_')>7
  AND substr(${capacityId},7,instr(${capacityId},'_')-7) NOT GLOB '*[^0-9a-fA-F]*'
  AND length(${capacityLegacySuffix})>0
  AND instr(${capacityLegacySuffix},char(10))=0 AND instr(${capacityLegacySuffix},char(13))=0
  AND instr(${capacityLegacySuffix},char(8232))=0 AND instr(${capacityLegacySuffix},char(8233))=0
  THEN ${capacityLegacySuffix} END`;
const capacityAliases = ['$.id', '$.ticketId', '$.chatSessionId', '$.managedSource.resourceId', '$.importSource.taskId']
  .map(capacityJson).concat(capacityLegacyId);
const capacityPredicate = "namespace='tasks' AND deleted=0 AND key LIKE 'task:%'";
runSqliteStartup(() => {
  for (let index = 0; index < capacityAliases.length; index++) {
    database.exec(`CREATE INDEX IF NOT EXISTS storage_task_capacity_alias_v1_${index}
      ON storage_entries((${capacityAliases[index]}), key) WHERE ${capacityPredicate}`);
  }
});
const capacityAliasQuery = database.prepare(`
  WITH candidates AS (${capacityAliases.map(expression => `SELECT wanted.value AS requestedId,
    (SELECT key FROM storage_entries WHERE ${capacityPredicate}
      AND (${expression})=wanted.value ORDER BY key LIMIT 1) AS key
    FROM json_each(?) AS wanted`).join(' UNION ALL ')}),
  first_alias AS (SELECT requestedId, min(key) AS key FROM candidates GROUP BY requestedId)
  SELECT first_alias.requestedId, alias_entry.value AS aliasValue, canonical.value FROM first_alias
    JOIN storage_entries AS alias_entry ON alias_entry.namespace='tasks' AND alias_entry.key=first_alias.key
    LEFT JOIN storage_entries AS canonical ON canonical.namespace='tasks' AND canonical.key='task:'||
      (CASE WHEN json_valid(alias_entry.value) THEN trim(json_extract(alias_entry.value,'$.id'), '${capacityWhitespace}') END) AND canonical.deleted=0
    WHERE alias_entry.deleted=0`);
const capacityExactQuery = database.prepare(`SELECT wanted.value AS requestedId, entry.value
  FROM json_each(?) AS wanted JOIN storage_entries AS entry
    ON entry.namespace='tasks' AND entry.key='task:'||wanted.value AND entry.deleted=0`);
const capacityRuntimeQuery = database.prepare(`SELECT wanted.value AS taskId, entry.value
  FROM json_each(?) AS wanted JOIN storage_entries AS entry
    ON entry.namespace='managed-task-runtime' AND entry.key='runtime:'||wanted.value AND entry.deleted=0`);
function requireReadOnlyNamespace(namespace) {
  if (selectMigration.get(namespace)) return;
  const legacyPath = path.join(path.dirname(workerData.databasePath), `${namespace}.json`);
  try {
    fs.statSync(legacyPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  // Importing here would mutate source during a capacity query. Existing setup owns migration.
  throw new Error('Read-only capacity namespace requires completed legacy import');
}
function queryTaskCapacity(message) {
  const allowed = new Set(['id', 'operation', 'namespace', 'legacyPath', 'taskIds', 'runtimeTaskIds']);
  if (message.namespace !== 'tasks' || Object.keys(message).some(key => !allowed.has(key)))
    throw new Error('Invalid task capacity query fields');
  for (const field of ['taskIds', 'runtimeTaskIds']) {
    const ids = message[field];
    if (!Array.isArray(ids) || ids.length > 500 || ids.some(id => typeof id !== 'string' || !id || id.length > 1024) || new Set(ids).size !== ids.length)
      throw new Error('Invalid task capacity selectors');
  }
  requireReadOnlyNamespace('tasks');
  requireReadOnlyNamespace('managed-task-runtime');
  const ids = JSON.stringify(message.taskIds);
  // One SQLite read transaction binds the exact/alias/runtime projections to the same snapshot.
  database.exec('BEGIN');
  try {
    const exact = new Map(capacityExactQuery.all(ids).map(row => [row.requestedId, row.value]));
    const aliasRows = capacityAliasQuery.all(...capacityAliases.map(() => ids));
    const alias = new Map(aliasRows.map(row => [row.requestedId, row]));
    const runtimeIds = new Set(message.runtimeTaskIds);
    for (const row of aliasRows) {
      const value = JSON.parse(row.aliasValue);
      if (typeof value?.id === 'string' && value.id.trim()) runtimeIds.add(value.id.trim());
    }
    const result = {
      tasks: message.taskIds.map(requestedId => ({ requestedId, exact: exact.get(requestedId) ?? null, alias: alias.get(requestedId)?.value ?? null, aliasId: alias.has(requestedId) ? JSON.parse(alias.get(requestedId).aliasValue)?.id?.trim?.() ?? null : null })),
      runtime: capacityRuntimeQuery.all(JSON.stringify([...runtimeIds])).map(row => [row.taskId, row.value]),
    };
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function execute(message) {
  const { operation, namespace, legacyPath } = message;
  if (operation === 'watch') return storageRevisions.watch(namespace, message.enabled === true);
  if (operation === 'task-list') return queryTaskList(message);
  if (operation === 'health') {
    return database.prepare('SELECT 1 AS ok').get().ok === 1;
  }
  if (operation === 'task-runtime') {
    return executeTaskRuntime(message.action, message.payload || {});
  }
  if (operation === 'task-capacity') return queryTaskCapacity(message);
  if (operation === 'get-readonly' || operation === 'entries-readonly') {
    const selector = operation === 'get-readonly' ? message.key : message.prefix;
    const allowed = new Set(['id', 'operation', 'namespace', 'legacyPath', operation === 'get-readonly' ? 'key' : 'prefix']);
    if (!['workspaces', 'oauth'].includes(namespace) || Object.keys(message).some(key => !allowed.has(key)) ||
        typeof selector !== 'string' || !selector || selector.length > 1024 ||
        (operation === 'entries-readonly' && (namespace !== 'workspaces' || selector !== 'reference:')))
      throw new Error('Invalid read-only capacity configuration query');
    requireReadOnlyNamespace(namespace);
    if (operation === 'get-readonly') {
      const row = selectEntry.get(namespace, message.key);
      return !row || row.deleted ? null : row.value;
    }
    return database.prepare("SELECT key, value FROM storage_entries WHERE namespace=? AND deleted=0 AND key LIKE ? ESCAPE '\\' ORDER BY key")
      .all(namespace, `${escapeLike(selector)}%`).map(row => [row.key, row.value]);
  }
  ensureLegacyImported(namespace, legacyPath, message);
  if (operation === 'email-routing')
    return queryEmailRouting(message.action, message.payload || {});
  if (operation === 'task-discovery') return queryTaskDiscovery(message);
  if (operation === 'get') {
    const row = selectEntry.get(namespace, message.key);
    return !row || row.deleted ? null : row.value;
  }
  if (operation === 'put') {
    putEntry.run(namespace, message.key, message.value, message.updatedAt);
    return null;
  }
  if (operation === 'delete') {
    deleteEntry.run(namespace, message.key, message.updatedAt);
    return null;
  }
  if (operation === 'list') {
    if (!message.prefix) {
      return database
        .prepare('SELECT key FROM storage_entries WHERE namespace = ? AND deleted = 0 ORDER BY key')
        .all(namespace)
        .map(row => row.key);
    }
    return database
      .prepare(
        `
        SELECT key FROM storage_entries
        WHERE namespace = ? AND deleted = 0 AND key LIKE ? ESCAPE '\\'
        ORDER BY key
      `
      )
      .all(namespace, `${escapeLike(message.prefix)}%`)
      .map(row => row.key);
  }
  if (operation === 'entries') {
    const rows = message.prefix
      ? database
          .prepare(
            `
            SELECT key, value FROM storage_entries
            WHERE namespace = ? AND deleted = 0 AND key LIKE ? ESCAPE '\\'
            ORDER BY key
          `
          )
          .all(namespace, `${escapeLike(message.prefix)}%`)
      : database
          .prepare(
            `
            SELECT key, value FROM storage_entries
            WHERE namespace = ? AND deleted = 0
            ORDER BY key
          `
          )
          .all(namespace);
    return rows.map(row => [row.key, row.value]);
  }
  throw new Error(`Unsupported storage operation: ${operation}`);
}

// Schema startup retains its longer busy wait. Once ready, short native attempts and asynchronous
// retries preserve the same bounded write budget without blocking unrelated auth/settings reads.
database.exec('PRAGMA busy_timeout = 25');
const diagnose = require('./sqlite-storage-diagnostics.cjs')();
const enqueue = createStorageRequestQueue(diagnose(execute));
parentPort.on('message', message => {
  enqueue(message)
    .then(
      result => parentPort.postMessage({ id: message.id, result }),
      error =>
        parentPort.postMessage({
          id: message.id,
          error: `${message.operation || 'unknown'}${
            message.action ? `:${message.action}` : ''
          } failed: ${error instanceof Error ? error.message : String(error)}`,
        })
    )
    .then(() => storageRevisions.check());
});

parentPort.postMessage({ ready: true });

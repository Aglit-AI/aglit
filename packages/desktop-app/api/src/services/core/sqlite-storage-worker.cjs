'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { parentPort, workerData } = require('node:worker_threads');
// Electron worker threads may start before Node has refreshed inherited lookup paths.
if (process.env.NODE_PATH) Module._initPaths();

const { performance } = require('node:perf_hooks');
const classifyStorageRequest = require('./sqlite-storage-request-scope.cjs');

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
    const { read, scope, additionalScopes = [] } = classifyStorageRequest(message);
    const requestScopes = [scope, ...additionalScopes];
    const previous = Promise.all(requestScopes.map(key => scopes.get(key) || Promise.resolve()));
    const dependency = read ? previous : Promise.all([previous, mutations]);
    const result = dependency.then(() => retry(message));
    // Failure belongs to this caller. It must not poison later reads or mutations.
    const settled = result.then(
      () => undefined,
      () => undefined
    );
    for (const key of requestScopes) scopes.set(key, settled);
    if (!read) mutations = settled;
    settled.then(() => {
      for (const key of requestScopes) if (scopes.get(key) === settled) scopes.delete(key);
    });
    return result;
  };
}

// The queue is also exported for focused tests; requiring it does not open a runtime database.
// A scalar page over canonical history, sharing its existing namespace/order index.
// Never hydrate run payloads, import legacy files, compact history or mutate leases here.
function readTaskRunSummaryPage(database, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some(key => !['taskId', 'limit', 'cursor'].includes(key)) ||
      typeof payload.taskId !== 'string' || !payload.taskId || payload.taskId.length > 256) {
    throw new Error('An exact canonical task is required for run summaries');
  }
  const limit = payload.limit === undefined ? 10 : payload.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    throw new Error('Run summary limit must be an integer from 1 to 50');
  const taskId = payload.taskId;
  let cursor;
  if (payload.cursor !== undefined) {
    if (typeof payload.cursor !== 'string' || !/^[A-Za-z0-9_-]{1,1024}$/.test(payload.cursor))
      throw new Error('Invalid run summary cursor');
    const raw = Buffer.from(payload.cursor, 'base64url');
    if (raw.toString('base64url') !== payload.cursor)
      throw new Error('Invalid run summary cursor');
    try { cursor = JSON.parse(raw.toString('utf8')); } catch { throw new Error('Invalid run summary cursor'); }
    if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor) ||
        Object.keys(cursor).sort().join(',') !== 'key,startedAt,taskId,v' ||
        cursor.v !== 1 || cursor.taskId !== taskId ||
        typeof cursor.startedAt !== 'string' || !cursor.startedAt || cursor.startedAt.length > 64 ||
        typeof cursor.key !== 'string' || !cursor.key.startsWith('run:') || cursor.key.length <= 4 || cursor.key.length > 260)
      throw new Error('Run summary cursor does not match this task');
  }
  const namespace = `task-runs/${taskId}`;
  if (cursor) {
    const anchor = database.prepare(`SELECT json_extract(value, '$.startedAt') AS startedAt
      FROM storage_entries WHERE namespace = ? AND key = ? AND deleted = 0`).get(namespace, cursor.key);
    if (!anchor || anchor.startedAt !== cursor.startedAt)
      throw new Error('Run summary cursor no longer matches its original run; restart the list');
  }
  const after = cursor ? `AND json_extract(history.value, '$.startedAt') <= ?
    AND (json_extract(history.value, '$.startedAt') < ? OR
      (json_extract(history.value, '$.startedAt') = ? AND history.key > ?))` : '';
  const parameters = cursor
    ? [taskId, namespace, cursor.startedAt, cursor.startedAt, cursor.startedAt, cursor.key, limit + 1]
    : [taskId, namespace, limit + 1];
  const rows = database.prepare(`
    SELECT history.key, json_extract(history.value, '$.id') AS id,
      json_extract(history.value, '$.taskId') AS taskId,
      json_extract(history.value, '$.status') AS status,
      json_extract(history.value, '$.startedAt') AS startedAt,
      json_extract(history.value, '$.finishedAt') AS finishedAt,
      json_extract(history.value, '$.sessionId') AS sessionId,
      json_extract(history.value, '$.chatSessionId') AS chatSessionId,
      json_extract(history.value, '$.employeeId') AS employeeId,
      COALESCE(runtime.state, 'unknown') AS execution_state
    FROM storage_entries AS history
    LEFT JOIN task_runtime_runs AS runtime
      ON runtime.id = json_extract(history.value, '$.id') AND runtime.task_id = ?
    WHERE history.namespace = ? AND history.deleted = 0 AND substr(history.namespace, 1, 10) = 'task-runs/'
      AND substr(history.key, 1, 4) = 'run:' ${after}
    ORDER BY json_extract(history.value, '$.startedAt') DESC, history.key LIMIT ?
  `).all(...parameters);
  const hasMore = rows.length > limit;
  const selected = rows.slice(0, limit);
  const runs = selected.map(row => {
    if (typeof row.id !== 'string' || !row.id || row.id.length > 256 ||
        row.key !== `run:${row.id}` || row.taskId !== taskId ||
        !['pending', 'running', 'succeeded', 'failed', 'cancelled'].includes(row.status) ||
        typeof row.startedAt !== 'string' || !row.startedAt || row.startedAt.length > 64)
      throw new Error('Canonical run summary is unavailable; read the exact run details');
    if (!['waiting', 'starting', 'running', 'paused', 'succeeded', 'failed', 'cancelled', 'unknown'].includes(row.execution_state))
      throw new Error('Canonical run execution state is unavailable; read the exact run details');
    const summary = {
      id: row.id, taskId, status: row.status, startedAt: row.startedAt,
      execution_state: row.execution_state,
      blocked_state: ['waiting', 'paused'].includes(row.execution_state) ? 'blocked' : 'unknown',
    };
    for (const field of ['finishedAt', 'sessionId', 'chatSessionId', 'employeeId']) {
      if (row[field] === null || row[field] === undefined) continue;
      if (typeof row[field] !== 'string' || row[field].length > (field === 'finishedAt' ? 64 : 256))
        throw new Error('Canonical run summary is unavailable; read the exact run details');
      summary[field] = row[field];
    }
    return summary;
  });
  const last = selected[selected.length - 1];
  const next = hasMore ? Buffer.from(JSON.stringify({
    v: 1, taskId, startedAt: last.startedAt, key: last.key,
  })).toString('base64url') : undefined;
  if (next && next.length > 1024) throw new Error('Canonical run summary cursor exceeds its limit');
  return {
    runs, has_more: hasMore, detail_read_required: true, ...(next ? { next_cursor: next } : {}),
    legacyImportMissing: !database.prepare('SELECT 1 FROM storage_migrations WHERE namespace = ?').get(namespace),
  };
}

if (!parentPort) {
  module.exports = createStorageRequestQueue;
  module.exports.createLegacyImporter = createLegacyImporter;
  module.exports.readTaskRunSummaryPage = readTaskRunSummaryPage;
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

// Keys under `prefix` that share the newest key's first `groupLength` characters.
// Range bounds (unlike LIKE ... ESCAPE) use the (namespace, key) index, and one
// statement keeps the newest key and its ties on the same WAL snapshot.
function listLatestGroup({ namespace, prefix, groupLength }) {
  if (typeof prefix !== 'string' || !/^[\x20-\x7d]+$/.test(prefix) ||
      !Number.isInteger(groupLength) || groupLength < prefix.length)
    throw new Error('Invalid latest key group query');
  const end = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
  return database.prepare(`SELECT key FROM storage_entries
    WHERE namespace = ? AND deleted = 0 AND key < ? AND key >= (
      SELECT substr(key, 1, ?) FROM storage_entries
      WHERE namespace = ? AND deleted = 0 AND key >= ? AND key < ?
      ORDER BY key DESC LIMIT 1)
    ORDER BY key`)
    .all(namespace, end, groupLength, namespace, prefix, end)
    .map(row => row.key);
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
  const capacity = require('./sqlite-task-capacity-reader.cjs')(database, {
    readOnly: true, selectMigration: migrated, databasePath: workerData.databasePath,
  });
  parentPort.on('message', message => {
    const workerReceivedAt = performance.now();
    const { id, operation, namespace } = message;
    const reply = payload => parentPort.postMessage({ id, ...payload, workerReceivedAt, workerSentAt: performance.now() });
    try {
      if (!['get', 'list', 'list-latest-group', 'entries', 'health', 'task-list', 'task-discovery', 'pending-requests', 'task-capacity', 'task-board', 'get-readonly', 'entries-readonly'].includes(operation))
        throw new Error('Unsupported read-only storage operation');
      if (operation === 'health') {
        reply({ result: database.prepare('SELECT 1 AS ok').get().ok === 1 });
        return;
      }
      if (operation === 'task-list') {
        reply({ result: taskList(message) });
        return;
      }
      if (operation === 'task-capacity') {
        reply({ result: capacity.queryTaskCapacity(message) });
        return;
      }
      if (operation === 'get-readonly' || operation === 'entries-readonly') {
        const selector = operation === 'get-readonly' ? message.key : message.prefix;
        const allowed = new Set(['id', 'operation', 'namespace', 'legacyPath', operation === 'get-readonly' ? 'key' : 'prefix']);
        if (!['workspaces', 'oauth', 'employee-phone-attachments'].includes(namespace) || Object.keys(message).some(key => !allowed.has(key)) ||
            typeof selector !== 'string' || !selector || selector.length > 1024 ||
            (operation === 'entries-readonly' && (namespace !== 'workspaces' || selector !== 'reference:')))
          throw new Error('Invalid read-only capacity configuration query');
        capacity.requireReadOnlyNamespace(namespace);
        const row = operation === 'get-readonly' ? entry.get(namespace, message.key) : null;
        const result = operation === 'get-readonly' ? (!row || row.deleted ? null : row.value)
          : database.prepare("SELECT key, value FROM storage_entries WHERE namespace=? AND deleted=0 AND key LIKE ? ESCAPE '\\' ORDER BY key")
            .all(namespace, `${escapeLike(selector)}%`).map(row => [row.key, row.value]);
        reply({ result });
        return;
      }
      if (!migrated.get(namespace)) {
        // Only the primary writer owns one-time imports. Its normal namespace queue
        // also orders concurrent requests until that import has committed.
        reply({ needsLegacyImport: true });
        return;
      }
      let result;
      if (operation === 'task-board') result = require('./sqlite-task-list-index.cjs').queryCatalogue(database, message);
      else if (operation === 'task-discovery') result = taskDiscovery(message);
      else if (operation === 'pending-requests') result = require('./sqlite-pending-requests.cjs').query(database, message);
      else if (operation === 'get') {
        const row = entry.get(namespace, message.key);
        result = !row || row.deleted ? null : row.value;
      } else if (operation === 'list-latest-group') {
        result = listLatestGroup(message);
      } else {
        const columns = operation === 'list' ? 'key' : 'key, value';
        const rows = database.prepare(`SELECT ${columns} FROM storage_entries
          WHERE namespace = ? AND deleted = 0 AND key LIKE ? ESCAPE '\\' ORDER BY key`)
          .all(namespace, message.prefix ? `${escapeLike(message.prefix)}%` : '%');
        result = operation === 'list' ? rows.map(row => row.key) : rows.map(row => [row.key, row.value]);
      }
      reply({ result });
    } catch (error) {
      reply({ error: `${operation} failed: ${error instanceof Error ? error.message : String(error)}` });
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
  -- Task card facts look up runs per chat turn by session. Without this index each
  -- board refresh scanned every run once per turn and starved task and to-do reads.
  CREATE INDEX IF NOT EXISTS task_runtime_runs_session
    ON task_runtime_runs(session_id, started_at);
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
  CREATE TABLE IF NOT EXISTS notification_card_previews (
    employee_id TEXT NOT NULL, session_id TEXT NOT NULL, task_id TEXT NOT NULL,
    revision TEXT NOT NULL, employee_name TEXT, first_message TEXT, requester TEXT,
    model TEXT, effort TEXT, reply_json TEXT NOT NULL, saved_at INTEGER NOT NULL,
    PRIMARY KEY (employee_id, session_id, task_id)
  );
  CREATE INDEX IF NOT EXISTS notification_preview_age ON notification_card_previews(saved_at);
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
  CREATE INDEX IF NOT EXISTS task_runtime_run_owner_active
    ON task_runtime_runs(owner_id, state, lease_expires_at);
`);

const taskAdmissionFences = runSqliteStartup(() => require('./sqlite-task-admission-fence.cjs')
  .createTaskAdmissionFence(database, runTransaction));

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

runSqliteStartup(`
  CREATE INDEX IF NOT EXISTS task_runtime_run_paused_waits_by_state
    ON task_runtime_runs(state, enqueued_at DESC, id) WHERE state = 'paused' AND wait_condition IS NOT NULL;
`);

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

// Check and write under the same SQLite writer transaction across API generations.
// Existing duplicates remain editable by UUID without renumbering or rewriting
// history. Only a new/reassigned label is rejected; legacy import stays intact.
const putTaskEntry = runTransaction((namespace, key, value, updatedAt, onlyIfAbsent) => {
  const previous = selectEntry.get(namespace, key);
  const record = JSON.parse(value);
  if (onlyIfAbsent && previous) {
    if (record?.completionOf) throw Error('Follow-up already claimed');
    return null;
  }
  const ticket = typeof record?.ticketId === 'string' ? record.ticketId.trim().toUpperCase() : '';
  const oldRecord = previous && !previous.deleted ? JSON.parse(previous.value) : null;
  // The run can succeed long before its task is complete. Only the actual
  // task status transition can enqueue a successor, in this same transaction.
  const completed = task => task?.kind === 'task' && task.status === 'completed' &&
    (task.resolution == null || task.resolution === 'completed') &&
    task.delegatedExecution?.role !== 'manager';
  if (!onlyIfAbsent && oldRecord?.onCompleteTaskId && oldRecord.status !== 'completed' &&
      completed(record) && oldRecord.onCompleteTaskId === record.onCompleteTaskId &&
      record.onComplete && record.id === oldRecord.id) {
    // A consumed entry remains a tombstone even if the successor is deleted.
    database.prepare('INSERT INTO storage_entries(namespace,key,value,deleted,updated_at) VALUES(?,?,?,0,?) ON CONFLICT(namespace,key) DO NOTHING')
      .run(namespace, 'on-complete:' + record.id, JSON.stringify(record.onCompleteTaskId), updatedAt);
  }
  if (onlyIfAbsent && record?.completionOf) {
    const parent = selectEntry.get(namespace, 'task:' + record.completionOf);
    const ticketKey = 'on-complete:' + record.completionOf;
    const request = selectEntry.get(namespace, ticketKey);
    const source = parent && !parent.deleted ? JSON.parse(parent.value) : null;
    if (!completed(source) || source.onCompleteTaskId !== record.id ||
        !request || request.deleted || JSON.parse(request.value) !== record.id ||
        source.sequence?.tool?.config?.employeeId !== record.sequence?.tool?.config?.employeeId ||
        source.concurrencyTeamId !== record.concurrencyTeamId ||
        source.teamConcurrencyId !== record.teamConcurrencyId ||
        source.employeeConcurrencyId !== record.employeeConcurrencyId)
      throw Error('The original task is no longer eligible for its completion follow-up');
    deleteEntry.run(namespace, ticketKey, updatedAt);
  }
  const oldTicket = typeof oldRecord?.ticketId === 'string' ? oldRecord.ticketId.trim().toUpperCase() : '';
  if (ticket && ticket !== oldTicket) {
    const conflict = database.prepare(`
      SELECT candidate.key FROM storage_entries AS candidate
      WHERE candidate.namespace = ? AND candidate.key <> ? AND substr(candidate.key, 1, 5) = 'task:' AND candidate.deleted = 0
        AND (upper(trim(json_extract(candidate.value, '$.ticketId'))) = ?
          OR EXISTS (SELECT 1 FROM json_each(
            CASE WHEN json_type(candidate.value, '$.previousTicketIds') = 'array'
              THEN json_extract(candidate.value, '$.previousTicketIds') ELSE '[]' END
          ) AS historical WHERE historical.type = 'text' AND upper(trim(historical.value)) = ?))
      LIMIT 1
    `).get(namespace, key, ticket, ticket);
    if (conflict) throw new Error(`Task ticket "${ticket}" already belongs to ${conflict.key.slice(5)}; use a unique ticket ID`);
  }
  putEntry.run(namespace, key, value, updatedAt);
  return null;
});

function escapeLike(value) {
  return value.replace(/[\\%_]/g, match => `\\${match}`);
}

// The SQLite worker shares its process ID with the scheduler. During a Mac app
// update the previous local scheduler can exit before releasing its lease.
// Check the incumbent inside the writer transaction. Run leases and supervised
// generations must still wait for normal release or expiry.
function exitedLocalLeaseOwner(resourceKey, existing, ownerId) {
  if (existing.run_id != null) return false;
  let match;
  if (resourceKey.startsWith('chat-follow-up:')) {
    match = /^follow-up:([1-9][0-9]{0,9}):[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.exec(existing.owner_id);
  } else if (resourceKey === 'worker:scheduler' && process.platform === 'darwin' &&
             ownerId === `local:${process.pid}`) {
    match = /^local:([1-9][0-9]{0,9})$/.exec(existing.owner_id);
  } else {
    return false;
  }
  if (!match) return false;
  const pid = Number(match[1]);
  if (pid > 0x7fffffff || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error?.code === 'ESRCH';
  }
}

const acquireRuntimeLease = runTransaction((resourceKey, ownerId, runId, now, expiresAt) => {
  const existing = database
    .prepare('SELECT owner_id, run_id, expires_at FROM task_runtime_leases WHERE resource_key = ?')
    .get(resourceKey);
  if (
    existing &&
    Number(existing.expires_at) > now &&
    (existing.owner_id !== ownerId || (existing.run_id || null) !== (runId || null)) &&
    (runId != null || !exitedLocalLeaseOwner(resourceKey, existing, ownerId))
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
        wait_reason = CASE WHEN wait_reason = 'Waiting for sync' THEN NULL ELSE wait_reason END,
        provider_pid = NULL, started_at = COALESCE(started_at, ?),
        attempt = attempt + 1, updated_at = ?
      WHERE id = ? AND state = 'waiting'
    `
    )
    .run(ownerId, expiresAt, now, now, row.id);
  return database.prepare('SELECT * FROM task_runtime_runs WHERE id = ?').get(row.id);
});

function stillOwnsPausedPipelineReply(row, expected) {
  if (!expected || row.state !== 'paused' || row.owner_id !== null ||
      row.updated_at !== expected.updatedAt || !row.session_id ||
      row.wait_reason || row.wait_condition) return false;
  const workflow = JSON.parse(row.payload ?? '{}');
  if (workflow.pipelineWorkflowResultRequired !== undefined ||
      row.trigger_key !== row.task_id + ':pipeline:' + row.id ||
      workflow.pipelineOwner?.employeeId !== expected.employeeId ||
      database.prepare('SELECT 1 FROM task_runtime_events WHERE idempotency_key = ?')
        .get('pipeline-workflow-result:' + row.id)) return false;
  const pause = database.prepare(`
    SELECT created_at, payload FROM task_runtime_events
    WHERE run_id = ? AND type = 'run.paused_for_input' ORDER BY sequence DESC LIMIT 1
  `).get(row.id);
  if (!pause || pause.created_at !== expected.pauseCreatedAt || pause.created_at < row.updated_at) return false;
  const evidence = JSON.parse(pause.payload ?? '{}');
  if (evidence.terminalReason !== 'reply' || evidence.taskId !== row.task_id ||
      evidence.sessionId !== row.session_id) return false;
  const entry = selectEntry.get('tasks', 'task:' + row.task_id);
  if (!entry || entry.deleted || JSON.parse(entry.value)?.status !== 'active') return false;
  const lifecycle = database.prepare(`
    SELECT 1 FROM chat_session_lifecycle
    WHERE employee_id = ? AND session_id = ? AND turn_id = ? AND state = 'completed'
      AND updated_at BETWEEN ? AND ?
  `).get(expected.employeeId, row.session_id, expected.turnId, row.started_at, pause.created_at);
  return Boolean(lifecycle) && !hasCompetingRun(row);
}

function hasCompetingRun(row) {
  const byTask = database.prepare(`
    SELECT 1 FROM task_runtime_runs WHERE task_id = ? AND id != ?
      AND (state IN ('waiting', 'starting', 'running') OR enqueued_at >= ?) LIMIT 1
  `).get(row.task_id, row.id, row.enqueued_at);
  const bySession = database.prepare(`
    SELECT 1 FROM task_runtime_runs WHERE session_id = ? AND id != ?
      AND (state IN ('waiting', 'starting', 'running') OR enqueued_at >= ?) LIMIT 1
  `).get(row.session_id, row.id, row.enqueued_at);
  return Boolean(byTask || bySession);
}

// Finish the exact chat turn and both task projections together. Re-check in
// this transaction because a follow-up or Stop may have won during recovery.
function idleReplyProjections(row, expected, now) {
  const { taskId, sessionId, employeeId, turnId, completedAt } = expected;
  if (row.task_id !== taskId || !sessionId || row.session_id !== sessionId ||
      !['waiting', 'starting', 'running', 'paused'].includes(row.state) ||
      row.state !== expected.state || row.owner_id !== expected.ownerId ||
      row.attempt !== expected.attempt || row.updated_at !== expected.updatedAt ||
      row.provider_pid !== expected.providerPid || row.lease_expires_at !== expected.leaseExpiresAt ||
      row.wait_reason || row.wait_condition || !row.started_at || completedAt < row.started_at) return null;

  const taskEntry = selectEntry.get('tasks', 'task:' + taskId);
  const history = selectEntry.get('task-runs/' + taskId, 'run:' + row.id);
  const task = taskEntry && !taskEntry.deleted ? JSON.parse(taskEntry.value) : null;
  const run = history && !history.deleted ? JSON.parse(history.value) : null;
  const manual = row.trigger_kind === 'manual' && task?.status === 'ready_for_review' && !task.nextRunAt;
  const trigger = task?.trigger?.length === 1 ? task.trigger[0] : null;
  const hourly = row.trigger_kind === 'time' && row.owner_id &&
    (row.state === 'starting' || (row.state === 'running' && row.provider_pid)) &&
    task?.status === 'active' && task.reportHandoffPolicy === 'hourly_persistent_chat' &&
    trigger?.type === 'time' && trigger.frequency === 'hourly' &&
    Date.parse(task.nextRunAt) > row.started_at;
  const recurring = row.state === 'running' && row.owner_id && row.provider_pid &&
    row.trigger_kind === 'time' && task?.status === 'active' && !task.reportHandoffPolicy &&
    !task.reassignment && trigger?.type === 'time' && trigger.frequency !== 'once' &&
    Date.parse(task.nextRunAt) > Date.parse(run?.startedAt);
  const parked = row.state === 'paused' && !row.owner_id && !row.provider_pid &&
    !row.lease_expires_at && ['manual', 'time'].includes(row.trigger_kind) &&
    task?.status === 'active' && !task.reportHandoffPolicy && !task.reassignment &&
    trigger?.type === 'time' && trigger.frequency !== 'once' &&
    completedAt <= row.updated_at && Date.parse(run?.startedAt) <= completedAt;
  if (task?.id !== taskId || (row.state === 'paused' ? !parked : !manual && !hourly && !recurring) ||
      task.updatedAt !== expected.taskUpdatedAt || task.chatSessionId !== sessionId ||
      (task.latestRunChatSessionId ?? sessionId) !== sessionId || task.latestRunFinishedAt ||
      !['pending', 'running'].includes(task.latestRunStatus) || run?.id !== row.id ||
      run.taskId !== taskId || run.chatSessionId !== sessionId || run.finishedAt ||
      !['pending', 'running'].includes(run.status) || task.latestRunStartedAt !== run.startedAt ||
      !(Date.parse(run.startedAt) <= completedAt)) return null;

  const sameTurn = database.prepare(`
    SELECT 1 FROM chat_session_lifecycle AS turn
    JOIN chat_work_state AS work USING (employee_id, session_id)
    WHERE turn.employee_id = ? AND turn.session_id = ? AND turn.turn_id = ?
      AND turn.state = 'completed' AND turn.source = 'codex' AND turn.updated_at = ?
      AND (? = 0 OR (turn.started_at >= ? AND NOT EXISTS (
        SELECT 1 FROM chat_work_todo_writes AS pending
        WHERE pending.employee_id = turn.employee_id AND pending.session_id = turn.session_id
      )))
      AND work.open_todo_count = 0
      AND NOT EXISTS (
        SELECT 1 FROM storage_entries WHERE namespace = 'tool-approvals' AND deleted = 0
          AND json_extract(value, '$.status') = 'pending'
          AND json_extract(value, '$.employeeId') = turn.employee_id
          AND json_extract(value, '$.sessionId') = turn.session_id
      )
      AND NOT EXISTS (SELECT 1 FROM chat_session_input_waits WHERE employee_id = ? AND session_id = ?)
      AND NOT EXISTS (SELECT 1 FROM verified_chat_input WHERE employee_id = ? AND session_id = ?
        AND pending_input IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM chat_follow_up_dispatch WHERE session_id = ?)
  `).get(employeeId, sessionId, turnId, completedAt, hourly || parked || recurring ? 1 : 0,
    parked || recurring ? Date.parse(run.startedAt) : row.state === 'starting' ? Math.max(row.started_at, row.updated_at) : row.started_at,
    employeeId, sessionId, employeeId, sessionId, sessionId);
  if (!sameTurn || hasCompetingRun(row)) return null;
  const finishedAt = new Date(completedAt).toISOString();
  const summary = `Task "${task.name || task.id}" reached respond_to_user.`;
  return {
    run: { ...run, status: 'succeeded', summary, finishedAt },
    task: { ...task, latestRunStatus: 'succeeded', latestRunSummary: summary,
      latestRunFinishedAt: finishedAt, lastRunAt: finishedAt, updatedAt: new Date(now).toISOString() },
  };
}

const finishRuntimeRun = runTransaction(
  (runId, ownerId, state, eventType, eventKey, notificationKey, eventPayload, now, expectedPausedReply, idleReply) => {
    const row = database.prepare('SELECT * FROM task_runtime_runs WHERE id = ?').get(runId);
    if (!row) return null;
    if (expectedPausedReply !== undefined && !stillOwnsPausedPipelineReply(row, expectedPausedReply)) return null;
    const projections = idleReply ? idleReplyProjections(row, idleReply, now) : null;
    if (idleReply && !projections) return null;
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
    if (projections) {
      putEntry.run('task-runs/' + row.task_id, 'run:' + row.id, JSON.stringify(projections.run), now);
      putEntry.run('tasks', 'task:' + row.task_id, JSON.stringify(projections.task), now);
      return projections;
    }
    return {
      changed: true,
      row: database.prepare('SELECT * FROM task_runtime_runs WHERE id = ?').get(runId),
    };
  }
);

const executeSessionLifecycle = require('./sqlite-session-lifecycle.cjs')(database, runTransaction);
const systemUptimeSeconds = os.uptime();
if (Number.isFinite(systemUptimeSeconds) && systemUptimeSeconds > 0) {
  const previousBootCutoff = Math.floor(Date.now() - systemUptimeSeconds * 1000) - 1000;
  runTransaction(() => {
    database.prepare(`UPDATE chat_session_turn_time AS turn
      SET state = 'stopped', ended_at = MAX(turn.started_at, lifecycle.updated_at), waiting_since = NULL,
          waiting_ms = turn.waiting_ms + COALESCE(MAX(0, lifecycle.updated_at - turn.waiting_since), 0)
      FROM chat_session_lifecycle AS lifecycle
      WHERE turn.employee_id = lifecycle.employee_id AND turn.session_id = lifecycle.session_id
        AND turn.turn_id = lifecycle.turn_id AND turn.ended_at IS NULL
        AND lifecycle.state = 'running' AND lifecycle.updated_at < ?`).run(previousBootCutoff);
    database.prepare(`UPDATE chat_session_lifecycle SET state = 'stopped'
      WHERE state = 'running' AND updated_at < ?`).run(previousBootCutoff);
  })();
}
const executeChatProjectIndex = require('./sqlite-chat-project-index.cjs')(database, runTransaction);
const executeChatStars = require('./sqlite-chat-stars.cjs')(database, runTransaction);
const executeVerifiedChatInput = require('./sqlite-verified-chat-input.cjs')(database, runTransaction);

// Execution callbacks and admission maintain this index; never reconstruct it by scanning history.
database.exec(`CREATE TABLE IF NOT EXISTS chat_tool_execution_ids (
  session_path TEXT NOT NULL, execution_id TEXT NOT NULL,
  PRIMARY KEY(session_path, execution_id)
)`);
const recordToolExecutionId = database.prepare(
  'INSERT INTO chat_tool_execution_ids (session_path, execution_id) VALUES (?, ?) ON CONFLICT DO NOTHING'
);
function executeToolExecutionIndex(action, payload) {
  if (typeof payload.sessionPath !== 'string' || !path.isAbsolute(payload.sessionPath) ||
      typeof payload.toolExecutionId !== 'string' || !payload.toolExecutionId || payload.toolExecutionId.length > 4096)
    throw Error('Original session and execution identity required');
  if (action !== 'tool-execution.claim' && action !== 'tool-execution.record')
    throw Error('Unknown tool execution index operation');
  const inserted = recordToolExecutionId.run(path.normalize(payload.sessionPath), payload.toolExecutionId).changes > 0;
  return action === 'tool-execution.claim' ? inserted : true;
}

function executeTaskRuntime(action, payload) {
  if (action === 'notification.preview.read' || action === 'notification.preview.save') {
    const { employeeId, sessionId, taskId, revision } = payload;
    const key = [employeeId, sessionId, taskId, revision];
    const cutoff = Date.now() - 7 * 86400000;
    if (action === 'notification.preview.read') {
      const row = database.prepare(`SELECT employee_name, first_message, requester, model, effort, reply_json
        FROM notification_card_previews WHERE employee_id=? AND session_id=? AND task_id=?
        AND revision=? AND saved_at>?`).get(...key, cutoff);
      if (!row) return null;
      return { ...JSON.parse(row.reply_json), employeeName: row.employee_name ?? undefined,
        firstMessage: row.first_message ?? undefined, requester: row.requester ?? undefined,
        model: row.model ?? undefined, effort: row.effort ?? undefined };
    }
    const { employeeName, firstMessage, requester, model, effort, ...reply } = payload.detail;
    database.prepare('DELETE FROM notification_card_previews WHERE saved_at<=?').run(cutoff);
    database.prepare(`INSERT OR REPLACE INTO notification_card_previews
      (employee_id, session_id, task_id, revision, employee_name, first_message, requester,
       model, effort, reply_json, saved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(...key, employeeName ?? null, firstMessage ?? null, requester ?? null,
        model ?? null, effort ?? null, JSON.stringify(reply), Date.now());
    return true;
  }
  if (action.startsWith('tool-execution.')) return executeToolExecutionIndex(action, payload);
  if (action.startsWith('session.lifecycle.')) return executeSessionLifecycle(action, payload);
  if (action.startsWith('chat.project.')) return executeChatProjectIndex(action, payload);
  if (action.startsWith('chat.stars.')) return executeChatStars(action, payload);
  if (action.startsWith('chat.verified-input.')) return executeVerifiedChatInput(action, payload);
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
  if (action === 'follow-up.list-failed-turn-retries') {
    return database.prepare(`SELECT id, session_id FROM chat_follow_up_dispatch
      WHERE json_type(payload, '$.failedTurnRetry') = 'object'`).all();
  }
  if (action === 'follow-up.list') {
    if (payload.sessionId) {
      return database.prepare(`SELECT * FROM chat_follow_up_dispatch
        WHERE session_id = ? ORDER BY created_at, id LIMIT 50`).all(payload.sessionId);
    }
    return database.prepare(`SELECT * FROM chat_follow_up_dispatch
      WHERE available_at <= ? AND (ready = 1 OR COALESCE(json_extract(payload, '$.failedTurnRetry.dueAt'), 0) <= ?)
      ORDER BY available_at, created_at, id LIMIT ?`)
      .all(now, now, Math.max(1, Math.min(50, Number(payload.limit || 50))));
  }
  if (action === 'follow-up.startup-timeout') {
    // This row schedules a wake only. The original input and its native
    // acknowledgement live in the mailbox. Never consume either on timeout.
    return runTransaction(() => {
      const row = database.prepare('SELECT payload FROM chat_follow_up_dispatch WHERE id = ?').get(payload.id);
      if (!row) return 'gone';
      const intent = JSON.parse(row.payload);
      if (intent.verifiedInput || intent.failedTurnRetry) return 'unmanaged';
      if (intent.startupRetryAt && intent.startupRetryAt <= now) {
        database.prepare('DELETE FROM chat_follow_up_dispatch WHERE id = ?').run(payload.id);
        return 'exhausted';
      }
      const due = Math.max(now + 60000, intent.retryAt || 0);
      database.prepare(`UPDATE chat_follow_up_dispatch
        SET payload = json_set(payload, '$.startupRetryAt', ?, '$.retryAt', ?),
            available_at = MAX(available_at, ?) WHERE id = ?`).run(due, due, due, payload.id);
      return 'scheduled';
    });
  }
  if (action === 'follow-up.refused') {
    return runTransaction(() => {
      // Update only an existing input. An acknowledged or cancelled delivery stays gone.
      const row = database.prepare('SELECT payload FROM chat_follow_up_dispatch WHERE id = ?').get(payload.id);
      if (!row) return false;
      const intent = JSON.parse(row.payload);
      const delays = [30000, 120000, 300000, 900000];
      const index = Math.min(intent.refusalCount || 0, delays.length - 1);
      const delay = Math.max(delays[index], Math.min(payload.retryAfterMs || 0, 3600000));
      const retryAt = Math.max(intent.retryAt || 0, now + delay);
      database.prepare(`UPDATE chat_follow_up_dispatch
        SET payload = json_set(payload, '$.refusalCount', ?, '$.retryAt', ?),
            available_at = MAX(available_at, ?) WHERE id = ?`).run(index + 1, retryAt, retryAt, payload.id);
      return true;
    })();
  }
  if (action === 'follow-up.defer') {
    return database.prepare(`UPDATE chat_follow_up_dispatch
      SET available_at = MAX(?, COALESCE(json_extract(payload, '$.retryAt'), 0))
      WHERE id = ? RETURNING COALESCE(json_extract(payload, '$.retryAt'), 0) AS retry_at`)
      .get(now + 30000, payload.id) ?? null;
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
  if (action === 'run.amend-first') {
    return runTransaction(() => {
      const {task, run, chat, revision, employee, wait, brief} = payload;
      const row = database.prepare('SELECT * FROM task_runtime_runs WHERE id = ?').get(run);
      const key = 'task:' + task;
      const entry = selectEntry.get('tasks', key);
      const record = entry && !entry.deleted && JSON.parse(entry.value);
      const tool = record?.sequence?.tool;
      const args = tool?.config?.arguments;
      const matches = value => value?.type === 'concurrency_available' && value.concurrencyId === wait;
      if (!record || record.id !== task || record.status !== 'active' || record.kind !== 'task' ||
          record.reassignment || record.delegatedExecution || Date.parse(record.updatedAt) !== revision ||
          !matches(record.waitingCondition) || !row || row.task_id !== task || row.session_id !== chat ||
          row.state !== 'paused' || row.attempt !== 0 || row.started_at != null || row.finished_at != null ||
          row.owner_id != null || row.provider_pid != null || row.lease_expires_at != null ||
          !matches(JSON.parse(row.wait_condition || 'null')) || hasCompetingRun(row) ||
          Object.keys(record.sequence || {}).length !== 1 || tool?.type !== 'call-tool' ||
          tool.config?.toolId !== 'p1_chat' || tool.config.employeeId !== employee ||
          args?.action !== 'send_message' || args.message !== record.name + '\n\n' + record.description.trim() ||
          typeof brief !== 'string' || !brief.trim() || brief.length > 12000 || brief === record.description)
        throw Error('First run, objective or capacity wait changed. Read back before proceeding.');
      const stamp = Math.max(Date.now(), revision + 1);
      const backup = 'first-brief:' + run + ':' + revision;
      if (selectEntry.get('tasks',backup)) throw Error('Brief revision already consumed');
      putEntry.run('tasks',backup,entry.value,stamp);
      record.description = brief;
      args.message = record.name + '\n\n' + brief;
      record.updatedAt = new Date(stamp).toISOString();
      putEntry.run('tasks',key,JSON.stringify(record),stamp);
      return stamp;
    })();
  }
  if (action === 'run.fence-unstarted-admission') {
    return taskAdmissionFences.fence(payload);
  }
  if (action === 'run.read-admission-fence') {
    return taskAdmissionFences.read(payload);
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
            wait_reason = CASE WHEN wait_reason = 'Waiting for sync' THEN NULL ELSE wait_reason END,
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
  if (action === 'run.activate-startup-task' || action === 'run.fail-initial-persistence') {
    const allowed = ['runId', 'taskId', 'sessionId', 'ownerId',
      ...(action === 'run.activate-startup-task' ? ['definitionStatus'] : [])];
    for (const key of Object.keys(payload)) {
      if (!allowed.includes(key)) throw new Error(`Unknown startup projection field: ${key}`);
    }
    if (action === 'run.activate-startup-task' &&
        (typeof payload.definitionStatus !== 'string' || !['active', 'draft'].includes(payload.definitionStatus))) {
      throw new Error('Startup activation requires an active or draft definition');
    }
    for (const field of ['runId', 'taskId', 'sessionId', 'ownerId']) {
      if (typeof payload[field] !== 'string' || !payload[field].trim()) {
        throw new Error(`Startup projection requires ${field}`);
      }
    }
    return runTransaction(() => {
      const row = database.prepare(`SELECT * FROM task_runtime_runs
        WHERE id = ? AND task_id = ? AND session_id = ? AND owner_id = ?
          AND state = 'starting' AND provider_pid IS NULL AND lease_expires_at > ?`)
        .get(payload.runId, payload.taskId, payload.sessionId, payload.ownerId, now);
      if (!row) return false;
      const task = selectEntry.get('tasks', `task:${payload.taskId}`);
      const managed = selectEntry.get('managed-task-runtime', `runtime:${payload.taskId}`);
      const namespace = task && !task.deleted ? 'tasks' : 'managed-task-runtime';
      const key = namespace === 'tasks' ? `task:${payload.taskId}` : `runtime:${payload.taskId}`;
      const entry = namespace === 'tasks' ? task : managed;
      if (action === 'run.activate-startup-task') {
        if (!['active', 'draft'].includes(payload.definitionStatus) || !entry || entry.deleted) return false;
        const record = JSON.parse(entry.value);
        const status = record.status ?? (namespace === 'managed-task-runtime' ? payload.definitionStatus : null);
        if (!['active', 'draft'].includes(status)) return false;
        const initial = selectEntry.get(`task-runs/${payload.taskId}`, `run:${payload.runId}`);
        const initialRun = initial && !initial.deleted ? JSON.parse(initial.value) : null;
        if (!initialRun || initialRun.id !== payload.runId || initialRun.taskId !== payload.taskId ||
            initialRun.chatSessionId !== payload.sessionId || !['pending', 'running'].includes(initialRun.status) ||
            initialRun.finishedAt || record.latestRunStartedAt !== initialRun.startedAt ||
            (record.latestRunChatSessionId ?? record.chatSessionId) !== payload.sessionId) return false;
        if (database.prepare(`SELECT 1 FROM storage_entries
          WHERE namespace = ? AND deleted = 0 AND substr(key, 1, 4) = 'run:' AND key != ?
            AND json_extract(value, '$.startedAt') >= ? LIMIT 1`)
          .get(`task-runs/${payload.taskId}`, `run:${payload.runId}`, initialRun.startedAt)) return false;
        putEntry.run(namespace, key, JSON.stringify({ ...record, status: 'active',
          chatSessionId: payload.sessionId, nextRunAt: null, updatedAt: new Date(now).toISOString() }), now);
        return true;
      }
      // Finish and project failure together: neither a lease takeover nor a
      // concurrent terminal history write can be undone by failed admission.
      database.prepare(`UPDATE task_runtime_runs SET state = 'failed', owner_id = NULL,
        lease_expires_at = NULL, provider_pid = NULL, finished_at = ?, updated_at = ?
        WHERE id = ?`).run(now, now, payload.runId);
      database.prepare('DELETE FROM task_runtime_leases WHERE run_id = ?').run(payload.runId);
      database.prepare(`INSERT INTO task_runtime_events(run_id, type, idempotency_key, payload, created_at)
        VALUES (?, 'run.initial_persistence_failed', ?, ?, ?)
        ON CONFLICT(idempotency_key) DO NOTHING`).run(payload.runId,
          `${payload.runId}:initial-persistence-failed`,
          JSON.stringify({ taskId: payload.taskId, sessionId: payload.sessionId }), now);
      const historyNamespace = `task-runs/${payload.taskId}`;
      const historyKey = `run:${payload.runId}`;
      const history = selectEntry.get(historyNamespace, historyKey);
      const prior = history && !history.deleted ? JSON.parse(history.value) : null;
      if (prior && (prior.id !== payload.runId || prior.taskId !== payload.taskId ||
          prior.chatSessionId !== payload.sessionId || prior.finishedAt ||
          !['pending', 'running'].includes(prior.status))) return true;
      const record = { ...(prior ?? {}), id: payload.runId, taskId: payload.taskId,
        chatSessionId: payload.sessionId, status: 'failed',
        startedAt: prior?.startedAt ?? new Date(row.started_at ?? row.enqueued_at).toISOString(),
        finishedAt: new Date(now).toISOString(),
        errorDetails: 'Initial task persistence failed before provider launch.' };
      putEntry.run(historyNamespace, historyKey, JSON.stringify(record), now);
      const competingLatest = database.prepare(`SELECT 1 FROM storage_entries
        WHERE namespace = ? AND deleted = 0 AND substr(key, 1, 4) = 'run:' AND key != ?
          AND json_extract(value, '$.startedAt') >= ? LIMIT 1`)
        .get(historyNamespace, historyKey, record.startedAt);
      if (!competingLatest && entry && !entry.deleted) {
        const metadata = JSON.parse(entry.value);
        if (metadata.latestRunStartedAt === record.startedAt &&
            (metadata.latestRunChatSessionId ?? metadata.chatSessionId) === payload.sessionId &&
            !metadata.latestRunFinishedAt && ['pending', 'running'].includes(metadata.latestRunStatus)) {
          putEntry.run(namespace, key, JSON.stringify({ ...metadata, latestRunStatus: 'failed',
            latestRunFinishedAt: record.finishedAt, updatedAt: record.finishedAt }), now);
        }
      }
      return true;
    })();
  }
  if (action === 'run.attach-provider-for-run') {
    return runTransaction(() => {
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
      if (Number(result.changes) === 0) return false;
      // Manual chat admission also needs its history projection to advance when
      // scheduling/maintenance is disabled. Commit this with verified attachment,
      // never with a later unconditional read/write that could reopen a stopped run.
      const projected = database.prepare(`
        UPDATE storage_entries
        SET value = json_set(value, '$.status', 'running'), updated_at = ?
        WHERE namespace = ? AND key = ? AND deleted = 0
          AND json_extract(value, '$.id') = ?
          AND json_extract(value, '$.taskId') = ?
          AND json_extract(value, '$.chatSessionId') = ?
          AND json_extract(value, '$.status') = 'pending'
          AND json_extract(value, '$.finishedAt') IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM storage_entries AS other
            WHERE other.namespace = storage_entries.namespace AND other.deleted = 0
              AND substr(other.key, 1, 4) = 'run:' AND other.key != storage_entries.key
              AND json_extract(other.value, '$.startedAt') >= json_extract(storage_entries.value, '$.startedAt')
          )
      `).run(
        now, `task-runs/${String(payload.taskId)}`, `run:${String(payload.runId)}`,
        String(payload.runId), String(payload.taskId), String(payload.sessionId)
      );
      if (Number(projected.changes) > 0) {
        // Namespace revision triggers publish both changes only after commit.
        // Preserve concurrent newer/terminal metadata rather than overwriting it.
        database.prepare(`
          UPDATE storage_entries
          SET value = json_set(value, '$.latestRunStatus', 'running'), updated_at = ?
          WHERE deleted = 0
            AND ((namespace = 'tasks' AND key = ?)
              OR (namespace = 'managed-task-runtime' AND key = ?))
            AND json_extract(value, '$.latestRunStatus') = 'pending'
            AND json_extract(value, '$.latestRunFinishedAt') IS NULL
            AND json_extract(value, '$.latestRunStartedAt') = (
              SELECT json_extract(value, '$.startedAt') FROM storage_entries
              WHERE namespace = ? AND key = ? AND deleted = 0
            )
            AND COALESCE(json_extract(value, '$.latestRunChatSessionId'), json_extract(value, '$.chatSessionId')) = ?
        `).run(now, `task:${String(payload.taskId)}`, `runtime:${String(payload.taskId)}`,
          `task-runs/${String(payload.taskId)}`, `run:${String(payload.runId)}`, String(payload.sessionId));
      }
      return true;
    })();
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
    if (payload.syncAttempt !== undefined) {
      if (!payload.sessionId || !payload.ownerId || !Number.isSafeInteger(payload.syncAttempt)) return false;
      return runTransaction(() => {
        const result = database.prepare(`
          UPDATE task_runtime_runs SET state = 'waiting', owner_id = NULL, lease_expires_at = NULL,
            wait_reason = 'Waiting for sync', available_at = ?, updated_at = ?
          WHERE id = ? AND session_id = ? AND state = 'starting' AND owner_id = ? AND attempt = ?
            AND provider_pid IS NULL AND wait_condition IS NULL AND wait_reason IS NULL
        `).run(now + 15000, now, payload.runId, payload.sessionId, payload.ownerId, payload.syncAttempt);
        if (!result.changes) return false;
        database.prepare('DELETE FROM task_runtime_leases WHERE run_id = ? AND owner_id = ?')
          .run(payload.runId, payload.ownerId);
        return true;
      })();
    }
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
  if (action === 'run.finish-idle-reply') {
    return finishRuntimeRun(payload.runId, null, 'succeeded', 'run.succeeded',
      payload.runId + ':recovered-terminal-handoff', null,
      JSON.stringify({ taskId: payload.taskId, sessionId: payload.sessionId, terminalReason: 'respond_to_user' }),
      now, undefined, payload);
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
      now,
      payload.expectedPausedReply
    );
  }
  if (action === 'run.project-pipeline-execution-failure') {
    const { runId, taskId, sessionId, finishedAt } = payload;
    if (![runId, taskId, sessionId].every(value => typeof value === 'string' && value.trim()) ||
        !Number.isSafeInteger(finishedAt) || finishedAt <= 0) return false;
    return runTransaction(() => {
      // The executor recorded a failure but exited before writing its paired history.
      // Bind the repair to that exact finish and refuse an active replacement.
      const run = database.prepare(`
        SELECT payload FROM task_runtime_runs
        WHERE id = ? AND task_id = ? AND session_id = ? AND finished_at = ?
          AND state = 'failed' AND owner_id IS NULL AND provider_pid IS NULL
          AND trigger_key = ?
          AND NOT EXISTS (SELECT 1 FROM task_runtime_leases WHERE run_id = ?)
      `).get(runId, taskId, sessionId, finishedAt, taskId + ':pipeline:' + runId, runId);
      if (!run) return false;
      const outcome = database.prepare(`
        SELECT type FROM task_runtime_events
        WHERE run_id = ? AND created_at = ?
          AND ((type = 'run.failed' AND idempotency_key = ?)
            OR (type = 'pipeline.workflow_replied_without_result' AND idempotency_key = ?))
          AND json_extract(payload, '$.taskId') = ? AND json_extract(payload, '$.sessionId') = ?
      `).get(runId, finishedAt, runId + ':provider-failed', runId + ':pipeline-reply-without-result', taskId, sessionId);
      if (!outcome) return false;
      const workflow = JSON.parse(run.payload ?? '{}');
      if (!workflow?.pipelineId || !workflow.pipelineRunId || !workflow.commandId) return false;
      if (database.prepare(`
        SELECT 1 FROM task_runtime_runs
        WHERE id != ? AND session_id = ? AND state IN ('starting', 'running', 'paused') LIMIT 1
      `).get(runId, sessionId)) return false;

      const namespace = 'task-runs/' + taskId;
      const key = 'run:' + runId;
      const history = selectEntry.get(namespace, key);
      const prior = history && !history.deleted ? JSON.parse(history.value) : null;
      if (!prior || prior.id !== runId || prior.taskId !== taskId ||
          prior.chatSessionId !== sessionId || prior.finishedAt ||
          !['pending', 'running'].includes(prior.status) ||
          !Number.isFinite(Date.parse(prior.startedAt)) || Date.parse(prior.startedAt) > finishedAt) return false;
      const finished = new Date(finishedAt).toISOString();
      const failure = outcome.type === 'pipeline.workflow_replied_without_result'
        ? 'The original workflow replied without completing acceptance.'
        : 'The Pipeline execution failed before its task history was finalized.';
      putEntry.run(namespace, key, JSON.stringify({
        ...prior, status: 'failed', finishedAt: finished, summary: failure, errorDetails: failure,
      }), now);

      const taskKey = 'task:' + taskId;
      const entry = selectEntry.get('tasks', taskKey);
      const task = entry && !entry.deleted ? JSON.parse(entry.value) : null;
      if (task?.latestRunStartedAt === prior.startedAt &&
          (task.latestRunChatSessionId ?? task.chatSessionId) === sessionId &&
          !task.latestRunFinishedAt && ['pending', 'running'].includes(task.latestRunStatus) &&
          !database.prepare(`
            SELECT 1 FROM storage_entries
            WHERE namespace = ? AND deleted = 0 AND substr(key, 1, 4) = 'run:' AND key != ?
              AND json_extract(value, '$.startedAt') >= ? LIMIT 1
          `).get(namespace, key, prior.startedAt)) {
        putEntry.run('tasks', taskKey, JSON.stringify({
          ...task, latestRunStatus: 'failed', latestRunFinishedAt: finished,
          updatedAt: new Date(now).toISOString(),
        }), now);
      }
      return true;
    })();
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
  if (action === 'run.list-paused-waits') {
    return database.prepare(`
      SELECT * FROM task_runtime_runs
      WHERE state = 'paused' AND wait_condition IS NOT NULL
      ORDER BY priority ASC, enqueued_at ASC, rowid ASC
    `).all();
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
  if (action === 'run.has-live-owner') {
    if (!Number.isSafeInteger(now) || now <= 0 || typeof payload.ownerId !== 'string' || !payload.ownerId || payload.ownerId.length > 256 ||
        Object.keys(payload).some(key => !['ownerId', 'now'].includes(key))) {
      throw new Error('Exact internal task runtime owner required');
    }
    return Boolean(database.prepare(`SELECT 1 FROM task_runtime_runs
      WHERE owner_id = ? AND state IN ('starting', 'running')
        AND (lease_expires_at IS NULL OR lease_expires_at > ?)
      LIMIT 1`).get(payload.ownerId, now));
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
  if (action === 'run.list-summaries') return readTaskRunSummaryPage(database, payload);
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
  if (action === 'run.get-prerequisite-state') {
    if (typeof payload.taskId !== 'string' || !payload.taskId || payload.taskId.length > 256 ||
        Object.keys(payload).some(key => key !== 'taskId')) throw Error('Exact prerequisite task required');
    // Latest execution and unfinished/activity evidence share one SQLite snapshot.
    const row = database.prepare(`SELECT r.state, r.updated_at AS updatedAt,
      (SELECT MAX(a.updated_at) FROM task_runtime_runs a WHERE a.task_id = r.task_id) AS lastActivityAt,
      EXISTS(SELECT 1 FROM task_runtime_runs u WHERE u.task_id = r.task_id
        AND u.state IN ('waiting', 'starting', 'running', 'paused')) AS hasUnfinished
      FROM task_runtime_runs r WHERE r.task_id = ?
      ORDER BY r.enqueued_at DESC, r.id DESC LIMIT 1`).get(payload.taskId);
    return row ? { ...row, hasUnfinished: row.hasUnfinished === 1 } : null;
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
runSqliteStartup(() => require('./sqlite-task-list-index.cjs').installCatalogue(database));
runSqliteStartup(() => require('./sqlite-pending-requests.cjs').install(database));
const queryTaskList = require('./sqlite-task-list-index.cjs')(database);
const taskQueue = runSqliteStartup(() => require('./sqlite-task-queue.cjs')(database));
const queryTaskDiscovery = runSqliteStartup(() =>
  require('./sqlite-task-discovery-index.cjs')(database)
);
const storageRevisions = require('./sqlite-storage-revisions.cjs')(
  database,
  change => parentPort.postMessage({ change }),
  runSqliteStartup,
  workerData.databasePath
);

const { queryTaskCapacity, requireReadOnlyNamespace } = require('./sqlite-task-capacity-reader.cjs')(database, {
  runSqliteStartup, selectMigration, databasePath: workerData.databasePath,
});

// Event ordering is per owner/device key. File bytes are published before their digest.
function providerAccountRecord(db, action, p) {
  const valid = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!valid(p.scope)) throw Error('Invalid provider account scope');
  if (['provider-grant','provider-revoke','provider-grants'].includes(action)) {
    db.exec('CREATE TABLE IF NOT EXISTS provider_account_grants(scope TEXT NOT NULL, account TEXT NOT NULL, identity TEXT NOT NULL, PRIMARY KEY(scope,account))');
    if (action === 'provider-grants') return db.prepare('SELECT account,identity FROM provider_account_grants WHERE scope=? ORDER BY account').all(p.scope);
    if (typeof p.account !== 'string' || !/^local:[A-Za-z0-9._:-]{1,180}$/.test(p.account)) throw Error('Invalid provider account');
    if (action === 'provider-revoke') return db.prepare('DELETE FROM provider_account_grants WHERE scope=? AND account=?').run(p.scope,p.account).changes;
    if (!valid(p.identity)) throw Error('Invalid provider account identity');
    return db.prepare('INSERT INTO provider_account_grants VALUES(?,?,?) ON CONFLICT(scope,account) DO UPDATE SET identity=excluded.identity WHERE identity<>excluded.identity').run(p.scope,p.account,p.identity).changes;
  }
  db.exec('CREATE TABLE IF NOT EXISTS provider_account_receipts(scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, digest TEXT)');
  if (action === 'provider-next-revision')
    return db.prepare('INSERT INTO provider_account_receipts VALUES(?,1,NULL) ON CONFLICT(scope) DO UPDATE SET revision=revision+1 RETURNING revision').get(p.scope).revision;
  if (action === 'provider-adopt-revision') {
    if (!Number.isSafeInteger(p.revision) || p.revision < 1 || p.digest !== null && !valid(p.digest)) throw Error('Invalid provider revision');
    return db.prepare('INSERT INTO provider_account_receipts VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET revision=excluded.revision,digest=excluded.digest WHERE excluded.revision>revision').run(p.scope,p.revision,p.digest).changes > 0;
  }
  if (action === 'provider-current-revision')
    return db.prepare('SELECT revision,digest FROM provider_account_receipts WHERE scope=?').get(p.scope) ?? null;
  throw Error('Unknown provider account operation');
}

function execute(message) {
  const { operation, namespace, legacyPath } = message;
  if (operation === 'watch') return storageRevisions.watch(namespace, message.enabled === true);
  if (operation === 'task-list') return queryTaskList(message);
  if (operation === 'model-connections' && message.action.startsWith('provider-'))
    return providerAccountRecord(database, message.action, message.payload);
  if (operation === 'model-connections') return require('@aglit-ai/runtime-api/node/providers/model-connection-store').modelConnectionStore(database, message.action, message.payload, runTransaction);
  if (operation === 'health') {
    return database.prepare('SELECT 1 AS ok').get().ok === 1;
  }
  if (operation === 'task-queue') return taskQueue(message.payload);
  if (operation === 'task-runtime') {
    return executeTaskRuntime(message.action, message.payload || {});
  }
  if (operation === 'task-capacity') return queryTaskCapacity(message);
  if (operation === 'get-readonly' || operation === 'entries-readonly') {
    const selector = operation === 'get-readonly' ? message.key : message.prefix;
    const allowed = new Set(['id', 'operation', 'namespace', 'legacyPath', operation === 'get-readonly' ? 'key' : 'prefix']);
    if (!['workspaces', 'oauth', 'employee-phone-attachments'].includes(namespace) || Object.keys(message).some(key => !allowed.has(key)) ||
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
  if (operation === 'pending-requests') return require('./sqlite-pending-requests.cjs').query(database, message);
  if (operation === 'task-board') return require('./sqlite-task-list-index.cjs').queryCatalogue(database, message);
  if (operation === 'email-routing')
    return queryEmailRouting(message.action, message.payload || {});
  if (operation === 'task-discovery') return queryTaskDiscovery(message);
  if (operation === 'get') {
    const row = selectEntry.get(namespace, message.key);
    return !row || row.deleted ? null : row.value;
  }
  if ((operation === 'put' || operation === 'put-if-absent') &&
      namespace === 'tasks' && message.key.startsWith('task:')) {
    return putTaskEntry(namespace, message.key, message.value, message.updatedAt,
      operation === 'put-if-absent');
  }
  if (operation === 'put-if-absent') {
    database.prepare(`INSERT INTO storage_entries(namespace, key, value, deleted, updated_at)
      VALUES (?, ?, ?, 0, ?) ON CONFLICT(namespace, key) DO NOTHING`)
      .run(namespace, message.key, message.value, message.updatedAt);
    return null;
  }
  if (operation === 'put') {
    putEntry.run(namespace, message.key, message.value, message.updatedAt);
    return null;
  }
  if (operation === 'delete') {
    deleteEntry.run(namespace, message.key, message.updatedAt);
    return null;
  }
  if (operation === 'list-latest-group') return listLatestGroup(message);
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
// A result that cannot be structured-cloned (for example an uncalled transaction
// wrapper) must fail only its own request. Throwing here would crash the worker
// and fail every other in-flight storage request with this request's error.
const postResult = (message, result, workerReceivedAt) => {
  try {
    parentPort.postMessage({ id: message.id, workerReceivedAt, workerSentAt: performance.now(), result });
  } catch (error) {
    parentPort.postMessage({
      id: message.id, workerReceivedAt, workerSentAt: performance.now(),
      error: `${message.operation || 'unknown'}${message.action ? `:${message.action}` : ''} failed: ` +
        `result could not be returned (${error instanceof Error ? error.name : 'Error'})`,
    });
  }
};
parentPort.on('message', message => {
  const workerReceivedAt = performance.now();
  enqueue(message)
    .then(
      result => postResult(message, result, workerReceivedAt),
      error =>
        parentPort.postMessage({
          id: message.id, workerReceivedAt, workerSentAt: performance.now(),
          error: `${message.operation || 'unknown'}${
            message.action ? `:${message.action}` : ''
          } failed: ${error instanceof Error ? error.message : String(error)}`,
        })
    )
    .then(() => storageRevisions.check());
});

parentPort.postMessage({ ready: true });

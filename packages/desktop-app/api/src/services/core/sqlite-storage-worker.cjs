'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');

// The packaged API runs on the bundled Node runtime while Electron's main
// process has a different native-module ABI. Prefer Node's built-in SQLite so
// the storage worker has no native addon ABI to match. Older development and
// Electron runtimes retain better-sqlite3 as a compatibility fallback.
let database;
let runTransaction;
try {
  const { DatabaseSync } = require('node:sqlite');
  database = new DatabaseSync(workerData.databasePath);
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
} catch {
  const Database = require(workerData.betterSqlitePath);
  database = new Database(workerData.databasePath, { timeout: 5_000 });
  runTransaction = fn => database.transaction(fn);
}

database.exec('PRAGMA busy_timeout = 5000');
database.exec('PRAGMA journal_mode = WAL');
database.exec('PRAGMA synchronous = NORMAL');
database.exec('PRAGMA temp_store = MEMORY');
database.exec(`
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
  CREATE TABLE IF NOT EXISTS storage_migrations (
    namespace TEXT PRIMARY KEY,
    legacy_mtime_ms INTEGER NOT NULL,
    migrated_at INTEGER NOT NULL
  );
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
const importEntry = database.prepare(`
  INSERT INTO storage_entries(namespace, key, value, deleted, updated_at)
  VALUES (?, ?, ?, 0, ?)
  ON CONFLICT(namespace, key) DO UPDATE SET
    value = excluded.value,
    deleted = 0,
    updated_at = excluded.updated_at
  WHERE excluded.updated_at > storage_entries.updated_at
`);
const importLegacy = runTransaction((namespace, legacyPath, legacyMtimeMs) => {
  const parsed = JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Legacy storage namespace ${namespace} is not a JSON object`);
  }
  const entries = Array.isArray(parsed)
    ? parsed.flatMap(value => {
        const id = value && typeof value === 'object' && typeof value.id === 'string' ? value.id : '';
        return id ? [[`run:${id}`, value]] : [];
      })
    : Object.entries(parsed);
  for (const [key, value] of entries) {
    importEntry.run(namespace, key, JSON.stringify(value), legacyMtimeMs);
  }
  upsertMigration.run(namespace, legacyMtimeMs, Date.now());
  return entries.length;
});

function ensureLegacyImported(namespace, legacyPath) {
  let legacyMtimeMs = 0;
  try {
    legacyMtimeMs = Math.trunc(fs.statSync(legacyPath).mtimeMs);
  } catch (error) {
    if (error && error.code !== 'ENOENT') throw error;
  }
  const migration = selectMigration.get(namespace);
  if (migration && Number(migration.legacy_mtime_ms) >= legacyMtimeMs) return 0;
  if (legacyMtimeMs === 0) {
    upsertMigration.run(namespace, 0, Date.now());
    return 0;
  }
  return importLegacy(namespace, legacyPath, legacyMtimeMs);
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

function execute(message) {
  const { operation, namespace, legacyPath } = message;
  if (operation === 'health') {
    return database.prepare('SELECT 1 AS ok').get().ok === 1;
  }
  ensureLegacyImported(namespace, legacyPath);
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

parentPort.on('message', message => {
  try {
    parentPort.postMessage({ id: message.id, result: execute(message) });
  } catch (error) {
    parentPort.postMessage({
      id: message.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

parentPort.postMessage({ ready: true });

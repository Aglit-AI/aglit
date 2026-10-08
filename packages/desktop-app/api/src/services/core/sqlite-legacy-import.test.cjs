'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { createLegacyImporter } = require('./sqlite-storage-worker.cjs');

function fixture(t, readFile) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-import-lock-'));
  const file = path.join(root, 'storage.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE entries(namespace TEXT, key TEXT, value TEXT, updated_at INTEGER,
      PRIMARY KEY(namespace, key));
    CREATE TABLE migrations(namespace TEXT PRIMARY KEY, mtime INTEGER, imported_at INTEGER);`);
  const other = new DatabaseSync(file);
  other.exec('PRAGMA busy_timeout=0');
  db.exec('PRAGMA busy_timeout=0');
  t.after(() => {
    other.close();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const importEntry = db.prepare('INSERT INTO entries VALUES (?, ?, ?, ?)');
  const upsertMigration = db.prepare('INSERT INTO migrations VALUES (?, ?, ?)');
  const runTransaction = fn => (...args) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(...args);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const importer = createLegacyImporter({
    readFile: (...args) => readFile(other, ...args),
    runTransaction,
    selectMigration: db.prepare('SELECT mtime FROM migrations WHERE namespace=?'),
    importEntry,
    upsertMigration,
  });
  return { db, other, importer };
}

test('another runtime can write while legacy input is read and serialized', t => {
  const { db, importer } = fixture(t, other => {
    other.prepare('INSERT INTO entries VALUES (?, ?, ?, ?)').run('deploy', 'state', '{}', 1);
    return JSON.stringify({ old: { id: 'old' } });
  });
  assert.equal(importer('tasks', 'legacy.json', 2), 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM entries").get().n, 2);
  assert.equal(db.prepare("SELECT value FROM entries WHERE namespace='tasks'").get().value,
    '{"id":"old"}');
});

test('a concurrent completed migration and later deletion cannot be resurrected', t => {
  const { db, importer } = fixture(t, other => {
    other.exec(`BEGIN IMMEDIATE;
      INSERT INTO entries VALUES ('tasks', 'old', '{}', 1);
      INSERT INTO migrations VALUES ('tasks', 1, 1);
      DELETE FROM entries WHERE namespace='tasks';
      COMMIT;`);
    return '{"old":{"id":"old"}}';
  });
  assert.equal(importer('tasks', 'legacy.json', 2), 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM entries').get().n, 0);
  assert.equal(db.prepare('SELECT mtime FROM migrations').get().mtime, 1);
});

test('busy retry reuses prepared input and commits after the other writer releases', t => {
  let reads = 0;
  const { db, other, importer } = fixture(t, connection => {
    reads++;
    connection.exec('BEGIN IMMEDIATE');
    return '[{"id":"one"},{"ignored":true},{"id":"two"}]';
  });
  const request = {};
  assert.throws(() => importer('runs', 'legacy.json', 2, request), /locked/);
  other.exec('COMMIT');
  assert.equal(importer('runs', 'legacy.json', 2, request), 2);
  assert.equal(reads, 1);
  assert.deepEqual(db.prepare('SELECT key FROM entries ORDER BY key').all().map(row => row.key),
    ['run:one', 'run:two']);
});

test('failed import rolls back entries and marker, then rereads repaired input', t => {
  let input = '{"first":1,"second":2}';
  const { db, importer } = fixture(t, () => input);
  db.exec(`CREATE TRIGGER reject_second BEFORE INSERT ON entries
    WHEN NEW.key='second' BEGIN SELECT RAISE(ABORT, 'rejected entry'); END;`);
  assert.throws(() => importer('tasks', 'legacy.json', 2), /rejected entry/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM entries').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM migrations').get().n, 0);
  input = '{"repaired":3}';
  assert.equal(importer('tasks', 'legacy.json', 2), 1);
  assert.equal(db.prepare('SELECT key FROM entries').get().key, 'repaired');
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');

function createBackend(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-read-isolation-'));
  const filename = path.join(__dirname, 'sqlite-storage-backend.test-runtime.js');
  const javascript = ts.transpileModule(
    fs.readFileSync(path.join(__dirname, 'sqlite-storage-backend.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
  ).outputText;
  const compiled = new Module(filename, module);
  compiled.filename = filename;
  compiled.paths = Module._nodeModulePaths(__dirname);
  const originalRequire = compiled.require.bind(compiled);
  // Only runtime paths are isolated. The backend, both workers and SQLite are real.
  compiled.require = name => name === '../../utils/path-manager' ? { PathManager: {
    getCanonicalRuntimeRoot: () => null,
    getHelperLogDirectory: () => root,
  } } : originalRequire(name);
  compiled._compile(javascript, filename);
  const backend = new compiled.exports.SqliteStorageBackend(root);
  t.after(async () => {
    await backend.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { backend, root };
}

test('a cold reader preserves reads on both sides of a queued write', { timeout: 8000 }, async t => {
  const { backend } = createBackend(t);
  await backend.put('settings', 'value', 'before');
  const before = backend.get('settings', 'value');
  const write = backend.put('settings', 'value', 'after');
  const after = backend.get('settings', 'value');
  const values = await Promise.all([before, write, after]);
  assert.equal(values[0], 'before');
  assert.equal(values[2], 'after');
});

test('unrelated reads continue while a durable writer is locked', { timeout: 8000 }, async t => {
  const { backend, root } = createBackend(t);
  await backend.put('settings', 'value', 'committed');
  assert.equal(await backend.get('settings', 'value'), 'committed');
  const locker = new DatabaseSync(path.join(root, 'storage-v2.sqlite'));
  let deadline;
  let blockedWrite;
  try {
    locker.exec('BEGIN IMMEDIATE');
    blockedWrite = backend.put('unrelated', 'value', 'new');
    // Let the primary worker enter its synchronous SQLite busy wait.
    await new Promise(resolve => setTimeout(resolve, 50));
    const result = await Promise.race([
      backend.get('settings', 'value'),
      new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error('Unrelated read waited for writer')), 1500);
      }),
    ]);
    assert.equal(result, 'committed');
  } finally {
    clearTimeout(deadline);
    locker.exec('ROLLBACK');
    locker.close();
    await blockedWrite;
  }
  assert.equal(await backend.get('unrelated', 'value'), 'new');
});

test('a cold reader does not let a later unrelated mutation overtake an earlier write', { timeout: 8000 }, async t => {
  const { backend, root } = createBackend(t);
  await backend.put('settings', 'value', 'before');
  const database = new DatabaseSync(path.join(root, 'storage-v2.sqlite'));
  try {
    database.exec(`
      CREATE TABLE mutation_audit (namespace TEXT);
      CREATE TRIGGER mutation_audit_insert AFTER INSERT ON storage_entries
      WHEN NEW.key = 'ordered'
      BEGIN INSERT INTO mutation_audit(namespace) VALUES(NEW.namespace); END;
    `);
    const read = backend.get('settings', 'value');
    const first = backend.put('settings', 'ordered', 'first');
    const second = backend.put('unrelated', 'ordered', 'second');
    await Promise.all([read, first, second]);
    assert.deepEqual(database.prepare('SELECT namespace FROM mutation_audit ORDER BY rowid').all()
      .map(row => row.namespace), ['settings', 'unrelated']);
  } finally {
    database.close();
  }
});

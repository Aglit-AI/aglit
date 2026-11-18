'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createTaskAdmissionFence } = require('./sqlite-task-admission-fence.cjs');
function transaction(db) {
  return fn => (...args) => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(...args); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
}
function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-admission-fence-'));
  const db = new DatabaseSync(path.join(directory, 'runtime.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE task_runtime_runs(id TEXT PRIMARY KEY)');
  const old = new DatabaseSync(path.join(directory, 'runtime.sqlite'));
  // Prepare before installing the new trigger: a still-resident old worker
  // cannot bypass the cancellation through a cached legacy INSERT statement.
  const legacyInsert = old.prepare('INSERT INTO task_runtime_runs(id) VALUES (?)');
  const fences = createTaskAdmissionFence(db, transaction(db));
  return { db, old, fences, legacyInsert, close() { old.close(); db.close(); fs.rmSync(directory, { recursive: true, force: true }); } };
}
test('cancellation wins before late legacy enqueue, without manufacturing a run', () => {
  const f = fixture();
  try {
    const input = { runId: randomUUID(), binding: 'original source/account/device tuple' };
    assert.equal(f.fences.read(input), null);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM task_runtime_admission_fences').get().count, 0);
    const fence = f.fences.fence(input);
    assert.equal(fence.runId, input.runId);
    assert.equal(fence.binding, input.binding);
    assert.ok(fence.createdAt > 0);
    assert.throws(() => f.legacyInsert.run(input.runId), /cancelled before enqueue/);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM task_runtime_runs').get().count, 0);
    assert.deepEqual(f.fences.fence(input), fence);
    assert.deepEqual(f.fences.read(input), fence);
    assert.equal(f.fences.read({ ...input, binding: 'other owner/source' }), null);
    assert.throws(() => f.fences.fence({ ...input, binding: 'other owner/source' }), /binding differs/);
  } finally { f.close(); }
});
test('enqueue wins before cancellation; existing run is untouched', () => {
  const f = fixture();
  try {
    const runId = randomUUID();
    f.legacyInsert.run(runId);
    assert.equal(f.fences.fence({ runId, binding: 'original' }), null);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM task_runtime_admission_fences').get().count, 0);
    assert.equal(f.db.prepare('SELECT id FROM task_runtime_runs').get().id, runId);
  } finally { f.close(); }
});
test('fence survives another connection and does not block unrelated admissions', () => {
  const f = fixture();
  try {
    const runId = randomUUID();
    f.fences.fence({ runId, binding: 'original' });
    const second = createTaskAdmissionFence(f.old, transaction(f.old));
    assert.equal(second.read({ runId, binding: 'original' }).runId, runId);
    const other = randomUUID(); f.legacyInsert.run(other);
    assert.equal(f.db.prepare('SELECT id FROM task_runtime_runs').get().id, other);
    const plan = f.db.prepare('EXPLAIN QUERY PLAN SELECT 1 FROM task_runtime_admission_fences WHERE run_id = ?').all(runId);
    assert.match(plan.map(row => row.detail).join(' '), /SEARCH.*INDEX/);
  } finally { f.close(); }
});










test('release worker staging includes an executable cancellation dependency', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-fence-package-'));
  const f = fixture();
  try {
    const packageDir = path.resolve(__dirname, '../../../..');
    require(path.join(packageDir, 'scripts/utils/stage-sqlite-storage-worker.cjs')).stageSqliteStorageWorker({ packageDir, outputDirectory: directory, release: true });
    const packaged = require(path.join(directory, 'sqlite-task-admission-fence.cjs'));
    const fences = packaged.createTaskAdmissionFence(f.db, transaction(f.db));
    const runId = randomUUID();
    assert.equal(fences.fence({ runId, binding: 'packaged original' }).runId, runId);
    assert.throws(() => f.legacyInsert.run(runId), /cancelled before enqueue/);
    assert.match(fs.readFileSync(path.join(directory, 'sqlite-storage-worker.cjs'), 'utf8'), /sqlite-task-admission-fence/);
  } finally { f.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});
test('actual storage worker routes fencing and rejects late canonical enqueue', { timeout: 10000 }, async () => {
  const { Worker } = require('node:worker_threads');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-fence-worker-'));
  const worker = new Worker(path.join(__dirname, 'sqlite-storage-worker.cjs'), { workerData: { databasePath: path.join(directory, 'runtime.sqlite') } });
  const pending = new Map(); let nextId = 0;
  try {
    await new Promise((resolve, reject) => {
      worker.once('error', reject);
      worker.on('message', message => {
        if (message.ready) resolve();
        const request = pending.get(message.id);
        if (!request) return;
        pending.delete(message.id);
        if (message.error) request.reject(Error(message.error)); else request.resolve(message.result);
      });
    });
    const request = (action, payload) => new Promise((resolve, reject) => {
      const id = ++nextId; pending.set(id, { resolve, reject });
      worker.postMessage({ id, operation: 'task-runtime', action, payload });
    });
    const id = randomUUID();
    assert.equal((await request('run.fence-unstarted-admission', { runId: id, binding: 'original' })).runId, id);
    const enqueue = { id, taskId: randomUUID(), triggerKind: 'manual', triggerKey: 'pipeline:original', priority: 2 };
    await assert.rejects(request('run.enqueue', enqueue), /cancelled before enqueue/);
    assert.equal(await request('run.get', { runId: id }), undefined);
    const other = randomUUID();
    assert.equal((await request('run.enqueue', { ...enqueue, id: other, triggerKey: 'pipeline:other' })).id, other);
    assert.equal(await request('run.fence-unstarted-admission', { runId: other, binding: 'original' }), null);
  } finally { await worker.terminate(); fs.rmSync(directory, { recursive: true, force: true }); }
});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Worker } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');

async function openWorker(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-storage-contention-'));
  const databasePath = path.join(root, 'storage-v2.sqlite');
  const worker = new Worker(path.join(__dirname, 'sqlite-storage-worker.cjs'), {
    workerData: { databasePath, betterSqlitePath: '' },
  });
  const cleanup = [];
  let nextId = 0;
  const pending = new Map();
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  worker.on('message', response => {
    if (response.ready) return readyResolve();
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.error) request.reject(new Error(response.error));
    else request.resolve(response.result);
  });
  const fail = error => {
    readyReject(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  worker.on('error', fail);
  worker.on('exit', () => fail(new Error('Storage worker exited')));
  t.after(async () => {
    for (const close of cleanup) close();
    await worker.terminate();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await ready;
  return {
    databasePath,
    onClose(close) {
      cleanup.push(close);
    },
    request(operation, namespace = '', payload = {}) {
      const id = ++nextId;
      const result = new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({
          id,
          operation,
          namespace,
          legacyPath: path.join(root, `${namespace}.json`),
          ...payload,
        });
      });
      // Queued writes may fail during cleanup before the assertion reaches them.
      result.catch(() => undefined);
      return result;
    },
  };
}

async function within(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Request stalled beyond ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test('serves unrelated reads during write contention and preserves queued mutation order', async t => {
  const client = await openWorker(t);
  await client.request('put', 'auth-settings', {
    key: 'config',
    value: JSON.stringify({ enabled: true }),
    updatedAt: 1,
  });
  await client.request('put', 'tasks', {
    key: 'task:old',
    value: JSON.stringify({ status: 'before' }),
    updatedAt: 1,
  });
  const writer = new DatabaseSync(client.databasePath);
  writer.exec('BEGIN IMMEDIATE');
  let released = false;
  const release = () => {
    if (released) return;
    writer.exec('COMMIT');
    released = true;
  };
  const timer = setTimeout(release, 5_250);
  client.onClose(() => {
    clearTimeout(timer);
    release();
    writer.close();
  });

  const write = client.request('put', 'tasks', {
    key: 'task:new',
    value: JSON.stringify({ status: 'after' }),
    updatedAt: 2,
  });
  const readAfterWrite = client.request('get', 'tasks', { key: 'task:new' });
  const deletion = client.request('delete', 'tasks', { key: 'task:old', updatedAt: 3 });
  const readAfterDelete = client.request('get', 'tasks', { key: 'task:old' });
  let sameNamespaceReadFinished = false;
  readAfterWrite.then(
    () => {
      sameNamespaceReadFinished = true;
    },
    () => {}
  );

  assert.equal(
    await within(client.request('get', 'auth-settings', { key: 'config' }), 500),
    JSON.stringify({ enabled: true })
  );
  assert.equal(await within(client.request('health'), 500), true);
  assert.equal(sameNamespaceReadFinished, false);
  await write;
  assert.equal(await readAfterWrite, JSON.stringify({ status: 'after' }));
  await deletion;
  assert.equal(await readAfterDelete, null);
  assert.equal(released, true);
});

test('retries a rolled-back durable transaction without duplicating its enqueue', async t => {
  const client = await openWorker(t);
  const writer = new DatabaseSync(client.databasePath);
  writer.exec('BEGIN IMMEDIATE');
  const timer = setTimeout(() => writer.exec('ROLLBACK'), 300);
  client.onClose(() => {
    clearTimeout(timer);
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
  });
  const payload = {
    id: 'run-one',
    taskId: 'task-one',
    triggerKind: 'manual',
    triggerKey: 'manual:one',
    priority: 1,
    now: Date.now(),
  };
  const first = await client.request('task-runtime', '', { action: 'run.enqueue', payload });
  const again = await client.request('task-runtime', '', { action: 'run.enqueue', payload });
  assert.equal(first.id, 'run-one');
  assert.equal(again.id, first.id);
  const reader = new DatabaseSync(client.databasePath);
  try {
    assert.equal(reader.prepare('SELECT COUNT(*) AS count FROM task_runtime_runs').get().count, 1);
  } finally {
    reader.close();
  }
});

test('task cursor writes fence subsequent reads of the affected storage namespace', async t => {
  const client = await openWorker(t);
  await client.request('put', 'tasks', {
    key: 'task:cursor',
    value: 'before',
    updatedAt: 1,
  });
  const writer = new DatabaseSync(client.databasePath);
  writer.exec('BEGIN IMMEDIATE');
  const timer = setTimeout(() => writer.exec('ROLLBACK'), 300);
  client.onClose(() => {
    clearTimeout(timer);
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
  });
  const update = client.request('task-runtime', '', {
    action: 'task.advance-next-run',
    payload: { namespace: 'tasks', key: 'task:cursor', expectedValue: 'before', value: 'after' },
  });
  const read = client.request('get', 'tasks', { key: 'task:cursor' });
  assert.equal(await update, true);
  assert.equal(await read, 'after');
});

test('bounds persistent contention and recovers the queue after a failed write', async t => {
  const createQueue = require('./sqlite-storage-worker.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-storage-retry-budget-'));
  const databasePath = path.join(root, 'test.sqlite');
  const database = new DatabaseSync(databasePath);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 1;
    CREATE TABLE records (namespace TEXT PRIMARY KEY, value TEXT);
    INSERT INTO records VALUES ('auth-settings', 'available');
  `);
  const writer = new DatabaseSync(databasePath);
  writer.exec('BEGIN IMMEDIATE');
  t.after(() => {
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
    database.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const enqueue = createQueue(
    message => {
      if (message.operation === 'get') {
        return database
          .prepare('SELECT value FROM records WHERE namespace = ?')
          .get(message.namespace)?.value;
      }
      database
        .prepare('INSERT OR REPLACE INTO records VALUES (?, ?)')
        .run(message.namespace, message.value);
    },
    { retryWindowMs: 80, retryDelayMs: 5, maxRetryDelayMs: 10 }
  );
  const write = enqueue({ operation: 'put', namespace: 'tasks', value: 'failed' });
  const failure = assert.rejects(write, /database is locked/);
  assert.equal(await enqueue({ operation: 'get', namespace: 'auth-settings' }), 'available');
  await failure;
  writer.exec('ROLLBACK');
  await enqueue({ operation: 'put', namespace: 'tasks', value: 'recovered' });
  assert.equal(await enqueue({ operation: 'get', namespace: 'tasks' }), 'recovered');
});

test('does not retry validation errors or strand later requests in that namespace', async t => {
  const client = await openWorker(t);
  await assert.rejects(client.request('unknown', 'settings'), /Unsupported storage operation/);
  await client.request('put', 'settings', { key: 'value', value: 'valid', updatedAt: 1 });
  assert.equal(await client.request('get', 'settings', { key: 'value' }), 'valid');
});

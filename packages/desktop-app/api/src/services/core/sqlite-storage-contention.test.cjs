'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');

async function setup(sharedDatabasePath) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-storage-contention-'));
  const databasePath = sharedDatabasePath || path.join(root, 'storage.sqlite');
  const worker = new Worker(path.join(__dirname, 'sqlite-storage-worker.cjs'), {
    workerData: { databasePath },
  });
  let nextId = 0;
  const pending = new Map();
  await new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.on('message', (message) => {
      if (message.ready) resolve();
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error));
      else request.resolve(message.result);
    });
  });
  const request = (operation, namespace = '', extra = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      worker.postMessage({
        id,
        operation,
        namespace,
        legacyPath: path.join(root, namespace + '.json'),
        updatedAt: Date.now(),
        ...extra,
      });
    });
  const put = (namespace, key, value) =>
    request('put', namespace, { key, value: JSON.stringify(value) });
  const get = (namespace, key) => request('get', namespace, { key });
  const close = async () => {
    await worker.terminate();
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { request, put, get, close, databasePath };
}

async function bounded(promise, ms = 1000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Unrelated read starved behind SQLite writer')),
          ms
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test('a queued mutation burst yields to newly arriving unrelated settings reads', async () => {
  const createQueue = require('./sqlite-storage-worker.cjs');
  let writesFinished = 0;
  const enqueue = createQueue(message => {
    if (message.operation === 'put') {
      // Model synchronous SQLite work without relying on host disk speed.
      const until = performance.now() + 2;
      while (performance.now() < until) {}
      writesFinished += 1;
    }
    return writesFinished;
  });
  const writes = Array.from({ length: 200 }, () =>
    enqueue({ operation: 'put', namespace: 'deploy' })
  );
  const settingsRead = new Promise((resolve, reject) => {
    // A newly delivered worker message arrives on the next event-loop turn.
    setImmediate(() => {
      enqueue({ operation: 'get', namespace: 'system-settings' }).then(resolve, reject);
    });
  });
  const completedBeforeSettings = await settingsRead;
  await Promise.all(writes);
  assert.ok(completedBeforeSettings < 10,
    'The worker drained a mutation burst before receiving a settings read');
  assert.equal(writesFinished, 200);
});

test('task board pages and temporary snapshots remain available during an unrelated locked write', async () => {
  const store = await setup();
  let writer;
  let locked = false;
  try {
    const tasks = [
      { id: 'board-task', name: 'Visible task', status: 'active', createdAt: '2026-10-10T00:00:00Z' },
    ];
    const page = extra => store.request('task-list', '', { snapshot: 'board', query: { limit: 1 }, ...extra });
    await page({ tasks });
    await store.put('deploy', 'revision', 0);
    writer = new DatabaseSync(store.databasePath);
    writer.exec('BEGIN IMMEDIATE');
    locked = true;
    let writeFinished = false;
    const write = store.put('deploy', 'revision', 1).then(() => { writeFinished = true; });
    const cached = await bounded(page());
    assert.equal(cached.page[0].id, 'board-task');
    const missing = await bounded(page({ snapshot: 'new-board' }));
    assert.equal(missing.missingSnapshot, true);
    const fresh = await bounded(page({ snapshot: 'new-board', tasks }));
    assert.equal(fresh.page[0].name, 'Visible task');
    assert.equal(fresh.total, 1);
    assert.equal(writeFinished, false);
    writer.exec('COMMIT');
    locked = false;
    await write;
    assert.equal(JSON.parse(await store.get('deploy', 'revision')), 1);
  } finally {
    if (locked) writer.exec('ROLLBACK');
    writer?.close();
    await store.close();
  }
});

test('durable task reads bypass unrelated locked writes but observe earlier task mutations', async () => {
  const store = await setup();
  let writer;
  let locked = false;
  try {
    const runtime = (action, payload = {}) => store.request('task-runtime', '', { action, payload });
    await runtime('run.enqueue', {
      id: 'readable-run', taskId: 'readable-task', triggerKind: 'manual',
      triggerKey: 'manual:readable', priority: 1,
    });
    await store.put('deploy', 'revision', 0);
    writer = new DatabaseSync(store.databasePath);
    writer.exec('BEGIN IMMEDIATE');
    locked = true;
    const write = store.put('deploy', 'revision', 1);
    const [run, runs, available] = await bounded(Promise.all([
      runtime('run.get', { runId: 'readable-run' }),
      runtime('run.list-capacity'),
      runtime('lease.available', { resourceKey: 'unused' }),
    ]));
    assert.equal(run.priority, 1);
    assert.equal(runs[0].id, 'readable-run');
    assert.equal(available, true);
    const mutation = runtime('run.set-priority', { runId: 'readable-run', priority: 0 });
    let readFinished = false;
    const afterMutation = runtime('run.get', { runId: 'readable-run' }).then(row => {
      readFinished = true;
      return row;
    });
    await bounded(store.request('health'));
    assert.equal(readFinished, false);
    writer.exec('COMMIT');
    locked = false;
    await write;
    await mutation;
    assert.equal((await afterMutation).priority, 0);
  } finally {
    if (locked) writer.exec('ROLLBACK');
    writer?.close();
    await store.close();
  }
});

test('a locked writer does not starve settings and health; same-namespace reads preserve write order', async () => {
  const store = await setup();
  let writer;
  let locked = false;
  try {
    await store.put('settings', 'settings', { runInVirtualMachine: false });
    await store.put('deploy', 'revision', 0);
    writer = new DatabaseSync(store.databasePath);
    writer.exec('BEGIN IMMEDIATE');
    locked = true;
    const first = store.put('deploy', 'revision', 1);
    let sameNamespaceFinished = false;
    const afterFirst = store.get('deploy', 'revision').then((value) => {
      sameNamespaceFinished = true;
      return value;
    });
    const second = store.put('deploy', 'revision', 2);
    const afterSecond = store.get('deploy', 'revision');
    const [settings, healthy] = await bounded(
      Promise.all([store.get('settings', 'settings'), store.request('health')])
    );
    assert.deepEqual(JSON.parse(settings), { runInVirtualMachine: false });
    assert.equal(healthy, true);
    assert.equal(sameNamespaceFinished, false);
    writer.exec('COMMIT');
    locked = false;
    await first;
    assert.equal(JSON.parse(await afterFirst), 1);
    await second;
    assert.equal(JSON.parse(await afterSecond), 2);
  } finally {
    if (locked) writer.exec('ROLLBACK');
    writer?.close();
    await store.close();
  }
});

test('a durable task transaction retries after lock release while unrelated reads remain available', async () => {
  const store = await setup();
  let writer;
  let locked = false;
  try {
    await store.put('settings', 'settings', { enabled: true });
    writer = new DatabaseSync(store.databasePath);
    writer.exec('BEGIN IMMEDIATE');
    locked = true;
    const enqueue = store.request('task-runtime', '', {
      action: 'run.enqueue',
      payload: {
        id: 'one-run',
        taskId: 'one-task',
        sessionId: 'one-session',
        triggerKind: 'manual',
        triggerKey: 'manual:one',
        priority: 1,
        now: Date.now(),
      },
    });
    assert.deepEqual(JSON.parse(await bounded(store.get('settings', 'settings'))), {
      enabled: true,
    });
    // Outlive the previous native busy timeout: the durable transaction must
    // survive contention while the independent settings read has already finished.
    await new Promise((resolve) => setTimeout(resolve, 5200));
    writer.exec('COMMIT');
    locked = false;
    const result = await enqueue;
    assert.equal(result.id, 'one-run');
    assert.equal(result.state, 'waiting');
    const replay = await store.request('task-runtime', '', {
      action: 'run.enqueue',
      payload: {
        id: 'duplicate-run',
        taskId: 'one-task',
        triggerKind: 'manual',
        triggerKey: 'manual:one',
        priority: 1,
        now: Date.now(),
      },
    });
    assert.equal(replay.id, 'one-run');
  } finally {
    if (locked) writer.exec('ROLLBACK');
    writer?.close();
    await store.close();
  }
});

test('a permanent lock fails within the recovery budget and releases queued same-namespace readers', async () => {
  const store = await setup();
  let writer;
  let locked = false;
  try {
    await store.put('deploy', 'revision', 0);
    writer = new DatabaseSync(store.databasePath);
    writer.exec('BEGIN IMMEDIATE');
    locked = true;
    const started = Date.now();
    const write = store.put('deploy', 'revision', 1);
    const afterWrite = store.get('deploy', 'revision');
    await assert.rejects(bounded(write, 18_000), /put failed: database is (?:locked|busy)/);
    assert.ok(Date.now() - started < 18_000);
    assert.equal(JSON.parse(await bounded(afterWrite)), 0);
    writer.exec('COMMIT');
    locked = false;
    await store.put('deploy', 'revision', 2);
    assert.equal(JSON.parse(await store.get('deploy', 'revision')), 2);
  } finally {
    if (locked) writer.exec('ROLLBACK');
    writer?.close();
    await store.close();
  }
});


test('idle claim and recovery polls complete while another generation holds the writer lock', async () => {
  const store = await setup();
  let writer;
  try {
    await store.request('health');
    for (const [id, availableAt, resourceKey] of [
      ['future', 300, null], ['leased', 100, 'occupied-device'],
    ]) {
      await store.request('task-runtime', '', {
        action: 'run.enqueue', payload: {
          id, taskId: id, triggerKind: 'manual', triggerKey: 'manual:' + id,
          priority: 1, now: 100, availableAt, resourceKey,
        },
      });
    }
    await store.request('task-runtime', '', {
      action: 'lease.acquire', payload: {
        resourceKey: 'occupied-device', ownerId: 'busy-owner', now: 100, expiresAt: 200,
      },
    });
    writer = new DatabaseSync(store.databasePath);
    writer.exec('BEGIN IMMEDIATE');
    const claim = store.request('task-runtime', '', {
      action: 'run.claim', payload: { ownerId: 'idle-owner', now: 100, expiresAt: 200 },
    });
    const recovery = store.request('task-runtime', '', {
      action: 'run.recover-expired', payload: { now: 100 },
    });
    assert.deepEqual(await bounded(Promise.all([claim, recovery])), [null, 0]);
  } finally {
    writer?.exec('ROLLBACK');
    writer?.close();
    await store.close();
  }
});

test('overlapping generations still claim a waiting run exactly once after writer contention', async () => {
  const first = await setup();
  const second = await setup(first.databasePath);
  let writer;
  try {
    await first.request('task-runtime', '', {
      action: 'run.enqueue', payload: {
        id: 'contended-run', taskId: 'contended-task', triggerKind: 'manual',
        triggerKey: 'manual:contended', priority: 1, now: 100,
      },
    });
    writer = new DatabaseSync(first.databasePath);
    writer.exec('BEGIN IMMEDIATE');
    const claims = [first, second].map((store, index) => store.request('task-runtime', '', {
      action: 'run.claim', payload: { ownerId: 'owner-' + index, now: 100, expiresAt: 200 },
    }));
    await bounded(first.request('health'));
    writer.exec('COMMIT');
    const rows = await Promise.all(claims);
    assert.equal(rows.filter(Boolean).length, 1);
    assert.equal(rows.find(Boolean).id, 'contended-run');
    assert.equal(rows.find(Boolean).state, 'starting');
    assert.equal(rows.find(Boolean).attempt, 1);
    writer.exec('BEGIN IMMEDIATE');
    assert.equal(await bounded(first.request('task-runtime', '', {
      action: 'run.recover-expired', payload: { now: 150 },
    })), 0);
    writer.exec('COMMIT');
    assert.equal(await first.request('task-runtime', '', {
      action: 'run.recover-expired', payload: { now: 201 },
    }), 1);
  } finally {
    if (writer?.isTransaction) writer.exec('ROLLBACK');
    writer?.close();
    await second.close();
    await first.close();
  }
});

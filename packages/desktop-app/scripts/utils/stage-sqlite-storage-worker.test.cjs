'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Worker } = require('node:worker_threads');
const { stageSqliteStorageWorker } = require('./stage-sqlite-storage-worker.cjs');

async function workerAt(directory, databasePath) {
  const worker = new Worker(path.join(directory, 'sqlite-storage-worker.cjs'), {
    workerData: { databasePath }, env: { ...process.env, NODE_PATH: '' },
  });
  const pending = new Map(); let id = 0;
  await new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.on('message', message => {
      if (message.ready) resolve();
      const request = pending.get(message.id);
      if (request) { pending.delete(message.id); message.error ? request.reject(Error(message.error)) : request.resolve(message.result); }
    });
  });
  return { worker, request(action, payload) {
    return new Promise((resolve, reject) => { pending.set(++id, { resolve, reject });
      worker.postMessage({ id, operation: 'model-connections', action, payload }); });
  } };
}

for (const release of [false, true]) test(`staged ${release ? 'release' : 'development'} worker reads and saves owner model settings without workspace packages`, async t => {
  const testRoot = process.env.AGLIT_TEST_OUTPUT_DIR || path.join(os.homedir(), '.aglit-ai/pipelines/tests/sqlite-stage');
  fs.mkdirSync(testRoot, { recursive: true, mode: 0o700 });
  const directory = fs.mkdtempSync(path.join(testRoot, 'packaged-storage-'));
  let ownedWorker;
  t.after(async () => { await ownedWorker?.terminate(); fs.rmSync(directory, { recursive: true, force: true }); });
  stageSqliteStorageWorker({ packageDir: path.resolve(__dirname, '../..'), outputDirectory: directory, release });
  const { worker, request } = await workerAt(directory, path.join(directory, 'storage.sqlite'));
  ownedWorker = worker;
  const initial = await request('read', { ownerId: 'fixture-owner' });
  assert.equal(initial.revision, 0); assert.equal(initial.serving_enabled, false);
  const selected = await request('prefer', { ownerId: 'fixture-owner', expected_revision: 0, connection_id: 'local:codex' });
  assert.equal(selected.preferred_connection_id, 'local:codex');
  assert.equal(selected.serving_enabled, false);
  assert.equal((await request('read', { ownerId: 'other-owner' })).preferred_connection_id, null);
  await assert.rejects(request('prefer', { ownerId: 'fixture-owner', expected_revision: 0, connection_id: 'local:other' }), /changed/);
});

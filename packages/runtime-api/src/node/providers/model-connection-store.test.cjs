'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const storeModule = { exports: {} };
const source = fs.readFileSync(path.join(__dirname, 'model-connection-store.ts'), 'utf8');
vm.runInNewContext(transformSync(source, { loader: 'ts', format: 'cjs' }).code, {
  module: storeModule,
  exports: storeModule.exports,
});
const { modelConnectionStore } = storeModule.exports;

test('model pools retain one account per scheduled task run and ordinary chat', t => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  const ownerId = 'fixture-owner';
  const poolId = 'local:pool:codex';
  const firstAccount = 'local:codex:a';
  const secondAccount = 'local:codex:b';
  const call = (action, payload) => modelConnectionStore(database, action, { ownerId, ...payload }, fn => fn);
  call('save-pool', {
    expected_revision: 0,
    pool: { id: poolId, name: 'Codex', connection_ids: [firstAccount, secondAccount] },
  });

  const taskId = '403dffa3-0353-4d2f-a214-d0870b9b519d';
  const runId = '43f7c31d-8f1e-4367-a163-bd3249aac5ae';
  const secondRunId = 'c483bf03-c7de-46fb-8ff7-972aa04233f2';
  const pin = (sessionId, accountId) => call('pin-pool-account', { poolId, sessionId, accountId }).pool_account_id;

  const sessionId = 'task-' + taskId + '-' + runId;
  assert.equal(pin(sessionId, firstAccount), firstAccount);
  assert.equal(pin(sessionId, secondAccount), firstAccount);
  assert.equal(pin('task-' + taskId + '-' + secondRunId, secondAccount), secondAccount);
  assert.equal(pin(taskId, secondAccount), secondAccount);
  assert.throws(() => pin('task-' + taskId + '-invalid', firstAccount), /Invalid pool session/);
});

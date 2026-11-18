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

test('migration replaces a saved pool preference and retires owner pool storage atomically', t => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  const ownerId = 'fixture-owner';
  const previousId = 'local:pool:codex';
  const teamPoolId = 'local:team-pool:' + 'a'.repeat(32);
  const call = (action, payload) => modelConnectionStore(database, action, { ownerId, ...payload }, fn => () => {
    database.exec('BEGIN IMMEDIATE');
    try { const result = fn(); database.exec('COMMIT'); return result; }
    catch (error) { database.exec('ROLLBACK'); throw error; }
  });
  const legacy = { ...call('read', {}), revision: 3, preferred_connection_id: previousId,
    pools: [{ id: previousId, name: 'Codex', connection_ids: ['local:codex:a'] }],
    published_models: [{ connection_id: previousId, model_id: 'gpt-test' }],
  };
  database.prepare('INSERT INTO model_connection_settings VALUES (?, ?, ?)').run(ownerId, 3, JSON.stringify(legacy));
  database.exec('CREATE TABLE model_pool_sessions (owner_id TEXT)');
  assert.throws(() => call('finish-team-pool-migration', { expected_revision: 2, teamPoolId }), /changed/);
  assert.equal(call('read', {}).pools.length, 1);
  const migrated = call('finish-team-pool-migration', { expected_revision: 3, teamPoolId });
  assert.equal(migrated.preferred_connection_id, teamPoolId);
  assert.equal(migrated.pools, undefined);
  assert.equal(migrated.published_models.length, 0);
  assert.equal(database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'model_pool_sessions'").get(), undefined);
  assert.equal(call('finish-team-pool-migration', { expected_revision: 4, teamPoolId }).revision, 4);
});

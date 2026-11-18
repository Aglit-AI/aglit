'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepareNativeCodexResumeEnvironment: prepare } = require('./model-connections.cjs');
const broker = {
  AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:49281/v1',
  AGLIT_PROXY_DUMMY_TOKEN: 'fixture-only',
  AGLIT_MODEL_CONNECTION_ID: 'account:fixture',
  AGLIT_NATIVE_CODEX_OAUTH: '1', AGLIT_NATIVE_CODEX_MODEL: 'fixture-model',
  AGLIT_SESSION_ID: 'original-chat',
};

test('historical model_connection retains its exact broker and selected account without modifying the caller', () => {
  const resumed = prepare(broker, 'model_connection');
  assert.equal(resumed.AGLIT_MODEL_CONNECTION_ID, broker.AGLIT_MODEL_CONNECTION_ID);
  assert.equal(resumed.AGLIT_LOCAL_MODEL_PROXY_BASE_URL, broker.AGLIT_LOCAL_MODEL_PROXY_BASE_URL);
  assert.equal(resumed.AGLIT_PROXY_DUMMY_TOKEN, broker.AGLIT_PROXY_DUMMY_TOKEN);
  assert.equal(resumed.AGLIT_SESSION_ID, 'original-chat');
  assert.equal(resumed.AGLIT_NATIVE_CODEX_OAUTH, undefined);
  assert.equal(resumed.AGLIT_NATIVE_CODEX_MODEL, undefined);
  assert.equal(broker.AGLIT_NATIVE_CODEX_OAUTH, '1');
});

test('new and original openai threads keep their admitted native account transport', () => {
  for (const provider of [undefined, 'openai']) {
    const resumed = prepare(broker, provider);
    assert.equal(resumed.AGLIT_NATIVE_CODEX_OAUTH, '1');
    assert.equal(resumed.AGLIT_MODEL_CONNECTION_ID, broker.AGLIT_MODEL_CONNECTION_ID);
  }
});

test('historical providers cannot fall back to another account, public endpoint, or unknown alias', () => {
  for (const fields of [
    { AGLIT_MODEL_CONNECTION_ID: undefined },
    { AGLIT_PROXY_DUMMY_TOKEN: undefined },
    { AGLIT_LOCAL_MODEL_PROXY_BASE_URL: undefined },
    { AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'https://example.invalid/v1' },
  ]) assert.throws(() => prepare({ ...broker, ...fields }, 'model_connection'));
  assert.throws(() => prepare(broker, 'historical_unknown'), /Unsupported original/);
});

const { selectModelConnection } = require('./model-connections.cjs');
test('an unconfigured model selection prefers the available team pool across local and remote accounts', () => {
  const individual = { id: 'local:codex', kind: 'local', available: true, models: [{ id: 'gpt-test' }] };
  const pool = { ...individual, id: 'local:team-pool:fixture' };
  assert.equal(selectModelConnection([individual, pool]).connection_id, pool.id);
  const remotePool = { ...pool, id: 'remote:team:pool', kind: 'remote', source_connection_id: pool.id };
  assert.equal(selectModelConnection([individual, remotePool]).connection_id, remotePool.id);
  assert.equal(selectModelConnection([individual, pool], individual.id).connection_id, individual.id);
  assert.equal(selectModelConnection([individual, pool], 'remote:removed').status, 'preferred-unavailable');
});

test('the default team pool must be available and supply the requested model', () => {
  const individual = { id: 'local:codex', kind: 'local', available: true, models: [{ id: 'gpt-test' }] };
  const pool = { ...individual, id: 'local:team-pool:fixture', available: false };
  assert.equal(selectModelConnection([individual, pool], null, 'gpt-test').connection_id, individual.id);
  assert.equal(selectModelConnection([individual, { ...pool, available: true, models: [{ id: 'other' }] }], null, 'gpt-test').connection_id, individual.id);
  assert.equal(selectModelConnection([pool]).status, 'setup-required');
});

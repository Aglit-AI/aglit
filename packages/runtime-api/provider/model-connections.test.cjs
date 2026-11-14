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

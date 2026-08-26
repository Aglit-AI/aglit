import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { decodeResponsesTransportBody } from '../src/server.ts';

const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');

test('model proxy reconstructs signed response deltas and reports cache misses', () => {
  const deviceId = 'devbox';
  const promptCacheKey = 'session-cache-key';
  const cacheKey = sha256(`${deviceId}\n${promptCacheKey}`);
  const firstInput = [
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'one' }] },
  ];
  const bodyFields = {
    model: 'gpt-5.6-sol',
    prompt_cache_key: promptCacheKey,
    stream: true,
    store: false,
  };
  const firstBody = Buffer.from(JSON.stringify({ ...bodyFields, input: firstInput }));
  const runtimeState = { responsesTransportBodies: new Map() };
  const full = decodeResponsesTransportBody(
    {
      'x-aglit-responses-transport': 'full-v1',
      'x-aglit-responses-cache-key': cacheKey,
      'x-aglit-body-sha256': sha256(firstBody),
      'x-aglit-device-id': deviceId,
    },
    firstBody,
    runtimeState
  );
  assert.equal(full.ok, true);
  assert.equal(full.ok && full.mode, 'full');

  const newItem = {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: 'two' }],
  };
  const expectedBody = Buffer.from(
    JSON.stringify({ ...bodyFields, input: [...firstInput, newItem] })
  );
  const deltaBody = Buffer.from(
    JSON.stringify({
      version: 1,
      base_body_sha256: sha256(firstBody),
      input_prefix_items: firstInput.length,
      input_suffix: [newItem],
      body: bodyFields,
    })
  );
  const delta = decodeResponsesTransportBody(
    {
      'x-aglit-responses-transport': 'delta-v1',
      'x-aglit-responses-cache-key': cacheKey,
      'x-aglit-body-sha256': sha256(expectedBody),
      'x-aglit-device-id': deviceId,
    },
    deltaBody,
    runtimeState
  );
  assert.equal(delta.ok, true);
  assert.equal(delta.ok && delta.mode, 'delta');
  assert.deepEqual(
    delta.ok && JSON.parse(delta.body.toString('utf8')),
    JSON.parse(expectedBody.toString('utf8'))
  );

  const missing = decodeResponsesTransportBody(
    {
      'x-aglit-responses-transport': 'delta-v1',
      'x-aglit-responses-cache-key': 'missing',
      'x-aglit-body-sha256': sha256(expectedBody),
      'x-aglit-device-id': deviceId,
    },
    deltaBody,
    { responsesTransportBodies: new Map() }
  );
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.status, 409);
});

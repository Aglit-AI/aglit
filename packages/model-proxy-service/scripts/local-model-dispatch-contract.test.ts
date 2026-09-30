import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import {
  buildLocalModelDispatchSigningInput,
  type LocalModelSessionGrant,
} from '../src/local-model-dispatch-contract';

test('local signer input binds the body and grant to canonical v3 headers', () => {
  const body = Buffer.from('{"model":"gpt-6-astra","input":"hello"}');
  const grant: LocalModelSessionGrant = {
    ownerId: 'owner',
    sessionId: 'session',
    provider: 'codex',
    accountId: 'first',
    model: 'gpt-6-astra',
    expiresAt: Date.now() + 60_000,
  };
  const input = buildLocalModelDispatchSigningInput({
    method: 'post',
    path: '/v1/responses',
    timestamp: '2026-09-30T07:00:00.000Z',
    nonce: 'unique-nonce',
    workerId: 'local-host',
    body,
    ownerId: grant.ownerId,
    sessionId: grant.sessionId,
    grantId: 'opaque-grant',
  });
  const bodyHash = createHash('sha256').update(body).digest('hex');
  assert.equal(input.canonical, [
    'method=POST',
    'path=/v1/responses',
    'timestamp=2026-09-30T07:00:00.000Z',
    'nonce=unique-nonce',
    'workerId=local-host',
    `bodySha256=${bodyHash}`,
    'localOwnerId="owner"',
    'localPoolId="local:owner"',
    'localGrantId="opaque-grant"',
    'localSessionId="session"',
  ].join('\n'));
  assert.equal(input.headers['x-aglit-body-sha256'], bodyHash);
  assert.equal(input.headers['x-aglit-signature-version'], 'v3');
  assert.equal(input.headers['x-aglit-model-account-pool-id'], 'local:owner');
  assert.equal(input.headers['x-aglit-local-grant-id'], 'opaque-grant');
  assert.equal(input.headers['x-aglit-session-id'], 'session');
});
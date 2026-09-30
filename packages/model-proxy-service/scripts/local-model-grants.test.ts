import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LocalModelGrantStore } from '../src/local-model-grants.js';

test('grants bind authenticated principal, session, account and model', () => {
  let now = 1_000;
  let sessionOwner: string | null = 'owner-a';
  let accountAvailable = true;
  const store = new LocalModelGrantStore({
    now: () => now,
    authorize: (principal: string, sessionId: string) =>
      principal === 'authenticated-a' && sessionId === 'session-a' ? 'owner-a' : null,
    resolveSessionOwner: () => sessionOwner,
    resolveAccount: (ownerId: string, accountId: string) =>
      accountAvailable && ownerId === 'owner-a' && accountId === 'account-a'
        ? { id: accountId, provider: 'codex' as const, models: ['gpt-6-astra'] }
        : null,
  });
  assert.throws(() => store.issue('attacker', 'session-a', 'account-a', 'gpt-6-astra', 60_000));
  assert.throws(() => store.issue('authenticated-a', 'session-b', 'account-a', 'gpt-6-astra', 60_000));
  assert.throws(() => store.issue('authenticated-a', 'session-a', 'other', 'gpt-6-astra', 60_000));
  assert.throws(() => store.issue('authenticated-a', 'session-a', 'account-a', 'unknown', 60_000));
  assert.throws(() => store.issue('authenticated-a', 'session-a', 'account-a', 'gpt-6-astra', 300_001));
  const issued = store.issue('authenticated-a', 'session-a', 'account-a', 'gpt-6-astra', 60_000);
  assert.deepEqual(store.resolve(issued.id), issued.grant);
  assert.equal(store.resolve('unknown'), null);
  sessionOwner = 'owner-b';
  assert.equal(store.resolve(issued.id), null);
  sessionOwner = 'owner-a';
  assert.equal(store.resolve(issued.id), null);
  const missingAccount = store.issue('authenticated-a', 'session-a', 'account-a', 'gpt-6-astra', 60_000);
  accountAvailable = false;
  assert.equal(store.resolve(missingAccount.id), null);
  accountAvailable = true;
  const revoked = store.issue('authenticated-a', 'session-a', 'account-a', 'gpt-6-astra', 60_000);
  store.revoke(revoked.id);
  assert.equal(store.resolve(revoked.id), null);
  const expired = store.issue('authenticated-a', 'session-a', 'account-a', 'gpt-6-astra', 60_000);
  now += 60_000;
  assert.equal(store.resolve(expired.id), null);
  const sessionGrant = store.issue('authenticated-a', 'session-a', 'account-a', 'gpt-6-astra', 60_000);
  store.revokeSession('session-a');
  assert.equal(store.resolve(sessionGrant.id), null);
  for (const invalidTime of [NaN, Infinity, -Infinity]) {
    const clockGrant = store.issue('authenticated-a', 'session-a', 'account-a', 'gpt-6-astra', 60_000);
    const validTime = now;
    now = invalidTime;
    assert.equal(store.resolve(clockGrant.id), null);
    now = validTime;
    assert.equal(store.resolve(clockGrant.id), null);
  }
});
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createExpiringCredentialCache } = require('./expiring-credentials.cjs');

test('healthy tokens avoid the broker; expiry renews exactly once for concurrent callers', async () => {
  let now = 1000, calls = 0;
  const cache = createExpiringCredentialCache({ now: () => now, skewMs: 100 });
  const load = async previous => { calls++; await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(previous?.subject ?? 'account', 'account');
    return { value: { token: 'access-' + calls, subject: 'account' }, expiresAt: now + 10000 }; };
  assert.equal((await cache.read('owner/device/account/session', load)).token, 'access-1');
  await Promise.all(Array.from({length: 20}, () => cache.read('owner/device/account/session', load)));
  assert.equal(calls, 1);
  now += 10000;
  const values = await Promise.all(Array.from({length: 20}, () => cache.read('owner/device/account/session', load)));
  assert.equal(calls, 2); assert.ok(values.every(value => value.token === 'access-2'));
});

test('provider rejection renews once; failed renewal never reuses the rejected token', async () => {
  let calls = 0, failed = false;
  const cache = createExpiringCredentialCache({ skewMs: 0 });
  const load = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 5)); if (failed) throw Error('broker offline');
    return { value: { token: 'access-' + calls }, expiresAt: Date.now() + 60000 }; };
  await cache.read('binding', load);
  const renewed = await Promise.all(Array.from({length: 10}, () => cache.read('binding', load, { force: true })));
  assert.equal(calls, 2); assert.ok(renewed.every(value => value.token === 'access-2'));
  failed = true; await assert.rejects(cache.read('binding', load, { force: true }));
  await assert.rejects(cache.read('binding', load)); assert.equal(calls, 4);
});

test('owner/account boundaries and in-flight revocation do not return another binding credential', async () => {
  const cache = createExpiringCredentialCache({ skewMs: 0 }); let calls = 0;
  const load = async () => ({ value: { token: 'access-' + ++calls }, expiresAt: Date.now() + 60000 });
  assert.notEqual((await cache.read('owner-a/account', load)).token, (await cache.read('owner-b/account', load)).token);
  let resolve; const pending = cache.read('revoked', () => new Promise(done => { resolve = done; }));
  cache.invalidate('revoked'); resolve({ value: { token: 'stale' }, expiresAt: Date.now() + 60000 });
  await assert.rejects(pending, /unavailable/);
  const value = await cache.read('owner-a/account', load); value.token = 'mutated';
  assert.notEqual((await cache.read('owner-a/account', load)).token, 'mutated');
  cache.clear(); assert.equal((await cache.read('owner-a/account', load)).token, 'access-3');
});

test('expired broker responses are rejected and unknown expiry never creates an indefinite cache', async () => {
  const cache = createExpiringCredentialCache({ skewMs: 0 });
  await assert.rejects(cache.read('expired', async () => ({ value: { token: 'expired' }, expiresAt: Date.now() - 1 })));
  let calls = 0; const load = async () => ({ value: { token: 'opaque-' + ++calls }, expiresAt: null });
  await cache.read('opaque', load); await cache.read('opaque', load); assert.equal(calls, 2);
});

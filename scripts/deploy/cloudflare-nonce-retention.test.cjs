const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mergeNonceRules } = require('./cloudflare-nonce-retention.cjs');

test('adds only nonce expiration, preserves unrelated rules, and is idempotent', () => {
  const existing = [
    {
      id: 'multipart',
      enabled: true,
      conditions: {},
      abortMultipartUploadsTransition: { condition: { type: 'Age', maxAge: 604800 } },
    },
  ];
  const merged = mergeNonceRules(existing);
  assert.equal(existing.length, 1);
  assert.deepEqual(merged[0], existing[0]);
  assert.deepEqual(
    merged.slice(1).map(rule => rule.conditions.prefix),
    ['managed-model/nonces/', 'employee-delegation/nonces/']
  );
  assert.ok(merged.slice(1).every(rule => rule.deleteObjectsTransition.condition.maxAge === 86400));
  assert.deepEqual(mergeNonceRules(merged), merged);
});

test('rejects a conflicting owned rule without replacing it', () => {
  assert.throws(
    () =>
      mergeNonceRules([
        { id: 'aglit-managed-model-nonce-retention', conditions: { prefix: 'packages/' } },
      ]),
    /Conflicting/
  );
});

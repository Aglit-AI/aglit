const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveManagedHostConcurrency: resolve } = require('./managed-host-concurrency.cjs');
test('preserves default fanout and can serialize or cap a fleet', () => {
  assert.equal(resolve(6), 6);
  assert.equal(resolve(6, '1'), 1);
  assert.equal(resolve(6, ' 2 '), 2);
  assert.equal(resolve(2, '8'), 2);
});
test('rejects malformed budgets instead of starting unexpected fanout', () => {
  for (const value of ['0', '-1', '2oops', '1.5', 'Infinity', '9007199254740992']) {
    assert.throws(() => resolve(6, value), /AGLIT_MANAGED_HOST_CONCURRENCY/);
  }
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { descriptor } = require('./screen-control-identity.cjs');

test('approved Screen Control names and bundle identifiers stay environment isolated', () => {
  const rows = [
    ['production', 'Aglit Screen Control', 'ai.aglit.screen-control'],
    ['staging', 'Aglit Screen Control (Staging)', 'ai.aglit.screen-control.staging'],
    ['dev', 'Aglit Screen Control (Dev)', 'ai.aglit.screen-control.dev'],
  ];
  for (const [environment, productName, appId] of rows) {
    const identity = descriptor(environment);
    assert.deepEqual(identity, { environment, productName, appId });
    assert(Object.isFrozen(identity));
  }
  assert.equal(new Set(rows.map(([environment]) => descriptor(environment).appId)).size, 3);
});

test('missing or unknown environments never silently select production permission ownership', () => {
  for (const environment of [undefined, null, '', 'Prod', 'production ', 'development', '__proto__', 'constructor']) {
    assert.throws(() => descriptor(environment), /Explicit production, staging or dev/);
  }
});

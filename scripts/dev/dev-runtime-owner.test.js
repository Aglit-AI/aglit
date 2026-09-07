'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { acquireDevRuntimeOwner } = require('./dev-runtime-owner');

test('one owner excludes concurrent startup, and releases cleanly', async () => {
  const first = await acquireDevRuntimeOwner(0);
  assert.equal(first.acquired, true);
  try {
    const second = await acquireDevRuntimeOwner(first.port);
    assert.equal(second.acquired, false);
  } finally {
    await first.release();
  }
  const next = await acquireDevRuntimeOwner(first.port);
  try {
    assert.equal(next.acquired, true);
  } finally {
    await next.release();
  }
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createPrivateDevApiHealthPolicy} = require('./private-dev-api-health.cjs');

test('cold compilation survives the old restart window and reaches readiness', () => {
  let time = 0;
  const policy = createPrivateDevApiHealthPolicy({now: () => time});
  for (time = 30_000; time <= 300_000; time += 30_000)
    assert.equal(policy.observe(false).restart, false);
  const result = policy.observe(true);
  assert.equal(result.state, 'ready');
  assert.equal(result.recovered, true);
});

test('brief HMR outage retains the original worker and resets on recovery', () => {
  let time = 0;
  const policy = createPrivateDevApiHealthPolicy({now: () => time});
  policy.observe(true);
  for (time = 30_000; time <= 90_000; time += 30_000)
    assert.equal(policy.observe(false).restart, false);
  assert.equal(policy.observe(true).state, 'ready');
  time += 120_000;
  assert.equal(policy.observe(false).restart, false);
});

test('sustained post-ready failure restarts once after both thresholds', () => {
  let time = 0;
  const policy = createPrivateDevApiHealthPolicy({now: () => time});
  policy.observe(true);
  assert.equal(policy.observe(false).restart, false);
  time = 30_000;
  assert.equal(policy.observe(false).restart, false);
  time = 599_999;
  assert.equal(policy.observe(false).restart, false);
  time = 600_000;
  assert.equal(policy.observe(false).restart, true);
  time = 630_000;
  assert.equal(policy.observe(false).restart, false);
});

test('stuck startup remains bounded at ten minutes without an endless grace reset', () => {
  let time = 0;
  const policy = createPrivateDevApiHealthPolicy({now: () => time});
  policy.observe(false);
  time = 599_999;
  assert.equal(policy.observe(false).restart, false);
  time = 600_000;
  assert.equal(policy.observe(false).restart, true);
});

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  createDeadline,
  createKeyedOperationGate,
  isDisconnectedOutput,
} = require('./iphone-bridge-reliability');

test('deadline shares one budget across fallback attempts', () => {
  let now = 1000;
  const deadline = createDeadline(500, () => now);
  assert.equal(deadline.remaining(), 500);
  now += 325;
  assert.equal(deadline.remaining(), 175);
  now += 175;
  assert.equal(deadline.expired(), true);
  assert.equal(deadline.remaining(), 1);
});

test('operation gate serializes work for one device but not different devices', async () => {
  const gate = createKeyedOperationGate();
  const events = [];
  let releaseFirst;
  const first = gate('phone-a', async () => {
    events.push('first-start');
    await new Promise(resolve => {
      releaseFirst = resolve;
    });
    events.push('first-end');
  });
  await new Promise(resolve => setImmediate(resolve));
  const second = gate('phone-a', async () => events.push('second'));
  const other = gate('phone-b', async () => events.push('other'));
  await other;
  assert.deepEqual(events, ['first-start', 'other']);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(events, ['first-start', 'other', 'first-end', 'second']);
});

test('recognizes tunnel and physical disconnect failures', () => {
  assert.equal(isDisconnectedOutput('Device was disconnected'), true);
  assert.equal(isDisconnectedOutput('Unable to connect to Tunneld'), true);
  assert.equal(isDisconnectedOutput('DeviceLocked'), false);
});

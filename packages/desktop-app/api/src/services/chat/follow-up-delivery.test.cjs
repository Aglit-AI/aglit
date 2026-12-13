const test = require('node:test');
const assert = require('node:assert/strict');
require('tsx/cjs');
const { classifyFollowUpDelivery, requireDeliveredTaskContinuation } = require('./follow-up-delivery.ts');

const idle = { owner: false, consumingInput: false, pendingApproval: false, awaitingInput: false };
test('an approval survives provider exit and explains why a saved follow-up did not launch', () => {
  for (const wakeInBackground of [true, false]) {
    const result = classifyFollowUpDelivery({
      ownerState: idle, pendingNativeApproval: true, wakeRequested: true, wakeInBackground,
    });
    assert.equal(result.delivery, 'not_started');
    assert.throws(() => requireDeliveredTaskContinuation('session', {
      delivery: result.delivery, deliveryBlocker: result.blocker,
    }), /waiting for a tool approval/);
  }
});
test('confirmed starts and unrelated refusals retain their own outcomes', () => {
  const input = { ownerState: idle, wakeRequested: true };
  assert.match(classifyFollowUpDelivery(input).blocker, /No provider turn/);
  assert.equal(classifyFollowUpDelivery({ ...input, wakeInBackground: true }).delivery, 'background_wake');
  assert.equal(classifyFollowUpDelivery({ ...input, pendingNativeApproval: true,
    resumedInactiveSession: true }).delivery, 'provider_started');
  assert.equal(classifyFollowUpDelivery({ ...input, ownerState: { ...idle, owner: true,
    consumingInput: true, pendingApproval: true } }).delivery, 'not_started');
});

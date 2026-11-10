'use strict';
require('reflect-metadata');
require('tsx/cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { CodexNativeConversation } = require('./codex-native-invocation.ts');

function conversation(submit) {
  let pending = [{ message: 'Follow up', idempotencyKey: 'stable-user-id' }];
  const original = Object.create(CodexNativeConversation.prototype);
  Object.assign(original, { stopped: false, idle: false, threadId: 'original-thread', turnId: 'completed-turn',
    sending: false, completingTurn: false, pendingTurnCompletion: false, submitted: new Map(),
    harness: { submit }, reconcilePendingUserHistory: async () => {},
    options: { sessionId: 'original-chat', input: {}, mailbox: { peekNativeUserEntries: () => pending,
      acknowledgeNativeUserEntry: (chat, key, text) => {
        assert.deepEqual([chat, key, text], ['original-chat', 'stable-user-id', 'Follow up']); pending = [];
      } } },
    fail: error => { original.failure = error; },
  });
  return original;
}

test('desktop queue adopts the shared completed-turn rejection and starts the same input exactly once', async () => {
  const calls = [];
  const original = conversation(async input => {
    calls.push(input);
    if (input.turnId) throw Object.assign(new Error('no active turn to steer'), { code: -32600 });
    return { turn: { id: 'next-turn' } };
  });
  await original.deliverFollowUps();
  assert.equal(original.failure, undefined);
  assert.equal(original.turnId, 'next-turn');
  assert.deepEqual(calls.map(input => input.turnId), ['completed-turn', null]);
  assert.equal(calls.every(input => input.threadId === 'original-thread' && input.clientUserMessageId === 'stable-user-id'), true);
  // Enqueue acknowledgement is insufficient: the outbox survives until native history confirms exact text.
  assert.equal(original.options.mailbox.peekNativeUserEntries().length, 1);
  await original.deliverFollowUps();
  assert.equal(calls.length, 2);
  original.confirmUserItem({ type: 'userMessage', clientId: 'stable-user-id', content: [{ type: 'text', text: 'Follow up' }] });
  assert.equal(original.options.mailbox.peekNativeUserEntries().length, 0);
});

test('desktop queue retains uncertain input without starting another native turn', async () => {
  const timeout = new Error('transport timeout'); let calls = 0;
  const original = conversation(async () => { calls++; throw timeout; });
  await original.deliverFollowUps();
  assert.equal(original.failure, timeout);
  assert.equal(calls, 1);
  assert.equal(original.options.mailbox.peekNativeUserEntries().length, 1);
});

test('Stop between native rejection and continuation prevents a replacement turn', async () => {
  let calls = 0, original;
  original = conversation(async () => {
    calls++; original.stopped = true;
    throw Object.assign(new Error('no active turn to steer'), { code: -32600 });
  });
  await original.deliverFollowUps();
  assert.equal(calls, 1);
  assert.equal(original.failure, undefined);
  assert.equal(original.options.mailbox.peekNativeUserEntries().length, 1);
});

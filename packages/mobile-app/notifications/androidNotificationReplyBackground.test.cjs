const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAndroidNotificationReplyHandler: create, registerAndroidNotificationReplyTask: register,
  readAndroidReplyResponse: read, ANDROID_NOTIFICATION_REPLY_TASK: TASK } = require('./androidNotificationReplyBackground.ts');

const response = { actionIdentifier: 'reply', userText: ' hello ',
  notification: { request: { identifier: 'notice-1', content: { data: {} } } } };
const receiptId = 'a'.repeat(64);
function setup(overrides = {}, state = new Map()) {
  let sends = 0, preparations = 0;
  const reply = { receiptId, expiresAt: 2000, sessionId: 'chat-1', isCurrent: () => true,
    send: async input => { sends++; assert.deepEqual(input, { text: 'hello', receiptId }); return { success: true, sessionId: 'chat-1' }; },
    ...overrides };
  const deps = { now: () => 1000, store: {
    getItemAsync: async key => state.get(key) ?? null,
    setItemAsync: async (key, value) => { state.set(key, value); },
  }, prepare: async () => { preparations++; return reply; } };
  return { deps, state, reply, handle: create(deps), sends: () => sends, preparations: () => preparations };
}
test('only actual inline Reply responses enter delivery', async () => {
  const s = setup();
  for (const value of [null, {}, { ...response, actionIdentifier: 'expo.modules.notifications.actions.DEFAULT' },
    { ...response, userText: '  ' }, { ...response, notification: null },
    { ...response, userText: 'x'.repeat(32769) }, { notification: null, data: { actionIdentifier: 'reply' } }]) {
    assert.equal(read(value), null); assert.equal(await s.handle(value), 'ignored');
  }
  assert.equal(s.preparations(), 0);
});
test('warm/headless simultaneous responses send once', async () => {
  const s = setup();
  assert.deepEqual(await Promise.all([s.handle(response), s.handle(response)]), ['sent', 'duplicate']);
  assert.equal(s.sends(), 1);
});
test('receipt survives a cold handler recreation', async () => {
  const s = setup(); await s.handle(response);
  const cold = setup({}, s.state);
  assert.equal(await cold.handle(response), 'duplicate'); assert.equal(cold.sends(), 0);
});
test('unverified source cannot send or claim', async () => {
  const s = setup(); s.deps.prepare = async () => null;
  assert.equal(await create(s.deps)(response), 'ignored'); assert.equal(s.state.size, 0);
});
test('expired or changed account fails closed', async () => {
  for (const overrides of [{ expiresAt: 1000 }, { isCurrent: () => false }]) {
    const s = setup(overrides); await assert.rejects(s.handle(response), /scope expired/);
    assert.equal(s.sends(), 0);
  }
});
test('storage failure prevents dispatch', async () => {
  const s = setup(); s.deps.store.setItemAsync = async () => { throw Error('storage'); };
  await assert.rejects(create(s.deps)(response), /storage/); assert.equal(s.sends(), 0);
});
test('malformed persisted receipts fail closed', async () => {
  const s = setup(); s.deps.store.getItemAsync = async () => '{broken';
  await assert.rejects(create(s.deps)(response)); assert.equal(s.sends(), 0);
});
test('scope change during receipt write prevents dispatch', async () => {
  const s = setup(); const set = s.deps.store.setItemAsync;
  s.deps.store.setItemAsync = async (...args) => { await set(...args); s.reply.isCurrent = () => false; };
  await assert.rejects(create(s.deps)(response), /scope expired/); assert.equal(s.sends(), 0);
});
test('ambiguous network failure is not resent on cold redelivery', async () => {
  const s = setup({ send: async () => { throw Error('network'); } });
  await assert.rejects(s.handle(response), /network/);
  const cold = setup({}, s.state);
  assert.equal(await cold.handle(response), 'duplicate'); assert.equal(cold.sends(), 0);
  assert.equal(JSON.parse([...s.state.values()][0])[receiptId].state, 'pending');
});
test('only explicit decrypted success in the intended session is accepted', async () => {
  for (const result of [{}, { success: true }, { success: true, sessionId: 'other' }, { success: false, sessionId: 'chat-1' }]) {
    const s = setup({ send: async () => result });
    await assert.rejects(s.handle(response), /acceptance invalid/);
    assert.equal(JSON.parse([...s.state.values()][0])[receiptId].state, 'pending');
  }
});
test('task is defined before registration and ignores deliveries and normal taps', async () => {
  let executor, calls = [];
  await register({ platform: 'android', tasks: { isTaskDefined: () => false,
    defineTask: (name, fn) => { assert.equal(name, TASK); executor = fn; calls.push('define'); } },
    notifications: { registerTaskAsync: async name => { assert.equal(name, TASK); calls.push('register'); } },
    handleReply: async value => { assert.equal(value, response); calls.push('reply'); } });
  await executor({ data: { notification: null, data: {} } });
  await executor({ data: { ...response, actionIdentifier: 'default' } });
  await executor({ data: response });
  await assert.rejects(executor({ error: {} }), /task failed/);
  assert.deepEqual(calls, ['define', 'register', 'reply']);
});
test('iOS and web registration are untouched', async () => {
  for (const platform of ['ios', 'web']) await register({ platform,
    tasks: { isTaskDefined: () => { throw Error('unexpected'); }, defineTask: () => { throw Error('unexpected'); } },
    notifications: { registerTaskAsync: async () => { throw Error('unexpected'); } },
    handleReply: async () => { throw Error('unexpected'); } });
});

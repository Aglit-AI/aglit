'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const transport = require('../src/control.cjs');
const { managementCommand } = require('../src/management.cjs');

const employeeId = '11111111-1111-4111-8111-111111111111';
const chatId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const message = 'A follow-up';

function fixture(t, { forwarded = false, rejected = false } = {}) {
  const calls = [];
  t.mock.method(transport, 'control', async (_config, action, _fields, input) => {
    assert.equal(action, 'sdk-request');
    calls.push(input);
    if (input.method === 'GET') return { installedEmployeeId: employeeId };
    if (rejected) throw new Error('Chat sender proof could not be verified');
    return { success: true, queued: true, sessionId: chatId };
  });
  const original = process.env.AGLIT_CLI_CHAT_LOCAL_ONLY;
  t.after(() => {
    if (original === undefined) delete process.env.AGLIT_CLI_CHAT_LOCAL_ONLY;
    else process.env.AGLIT_CLI_CHAT_LOCAL_ONLY = original;
  });
  if (forwarded) process.env.AGLIT_CLI_CHAT_LOCAL_ONLY = '1';
  else delete process.env.AGLIT_CLI_CHAT_LOCAL_ONLY;
  return calls;
}

function send() {
  return managementCommand('unused', null, 'chats-send', undefined, {
    chat: chatId, message, 'request-id': requestId,
  });
}

test('existing local chat requests native sender proof for the same message and destination', async t => {
  const calls = fixture(t);
  assert.equal((await send()).requestId, requestId);
  assert.deepEqual(calls.slice(1), [{
    method: 'POST', path: `/chats/${chatId}/pending-message`,
    body: { employeeId, clientMessageId: requestId, message, senderProofMode: 'prefer-local' },
  }]);
});

test('SSH-forwarded chat does not ask the destination to sign as the origin', async t => {
  const calls = fixture(t, { forwarded: true });
  await send();
  assert.deepEqual(calls[1].body, { employeeId, clientMessageId: requestId, message });
});

test('proof rejection is not retried as an unsigned send', async t => {
  const calls = fixture(t, { rejected: true });
  await assert.rejects(send(), /proof could not be verified/);
  assert.equal(calls.length, 2);
});

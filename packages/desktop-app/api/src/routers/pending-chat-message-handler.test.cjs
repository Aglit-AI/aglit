const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const path = require('node:path');
const { test } = require('node:test');

const source = readFileSync(path.join(__dirname, 'pending-chat-message-handler.ts'), 'utf8');
const start = source.indexOf('export function createPendingChatMessageHandler(');
assert.ok(start >= 0);
const factory = stripTypeScriptTypes(source.slice(start).replace(/^export /, ''));
const createHandler = new Function('customerGuestConsoleReceipt', 'isAuthenticatedLocalSdkRequest',
  `${factory}\nreturn createPendingChatMessageHandler;`)(() => undefined, () => false);

for (const [delivery, expected, statusCode] of [
  ['resumed', ['task'], 200],
  ['unavailable', ['task'], 409],
  ['not_task', ['task', 'ordinary', 'generic resume'], 200],
]) {
  test(`CLI message routing: ${delivery}`, async () => {
    const calls = [];
    const handler = createHandler({
      decrypt: () => true,
      resolveEmployeeId: () => 'employee',
      continueTaskChat: async input => {
        assert.equal(input.clientMessageId, 'client-id');
        assert.equal(input.sessionId, 'task-chat');
        calls.push('task');
        return delivery;
      },
      executeTool: async () => { calls.push('ordinary'); return { content: [] }; },
      resumePausedSession: () => { calls.push('generic resume'); return { resumed: true }; },
    });
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
    await handler({ params: { sessionId: 'task-chat' }, query: {},
      body: { employeeId: 'employee', clientMessageId: 'client-id', message: 'Use blue' } }, response);
    assert.deepEqual(calls, expected);
    assert.equal(response.statusCode, statusCode);
    if (delivery === 'resumed') assert.equal(response.body.receipt.requestId, 'client-id');
  });
}

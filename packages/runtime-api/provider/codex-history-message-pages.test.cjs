const assert = require('node:assert/strict');
const { test } = require('node:test');
const { CodexHistory } = require('./codex-history.cjs');

function reader(pages, cursors) {
  return new CodexHistory({
    originalDeviceId: 'device', employeeId: 'employee', agentName: 'Employee',
    accountNamespace: 'account', originalCodexHome: '/codex',
    assertCurrent() {},
    async request(method, params) {
      assert.equal(params.threadId, 'thread');
      if (method === 'thread/read')
        return { thread: { id: 'thread', createdAt: 1, updatedAt: 2 } };
      assert.equal(method, 'thread/timeline/list');
      cursors.push(params.cursor ?? null);
      return pages[params.cursor ?? 'initial'];
    },
  });
}

test('message history skips event-only pages and returns the next original cursor', async () => {
  const cursors = [];
  const history = reader({
    initial: { data: [{ item: { type: 'reasoning' } }], nextCursor: 'older' },
    older: { data: [{ item: { type: 'agentMessage', id: 'answer', text: 'Actual reply' } }], nextCursor: 'earlier' },
    earlier: { data: [{ item: { type: 'userMessage', id: 'request', content: [{ type: 'text', text: 'Actual request' }] } }], nextCursor: null },
  }, cursors);
  const first = await history.read('thread', { limit: 1 });
  assert.deepEqual(cursors, [null, 'older']);
  assert.deepEqual(first.conversation.messages.map(message => message.content), ['Actual reply']);
  assert.equal(first.nextCursor, 'earlier');
  const next = await history.read('thread', { limit: 1, cursor: first.nextCursor });
  assert.deepEqual(next.conversation.messages.map(message => message.content), ['Actual request']);
  assert.equal(next.hasMore, false);
});

test('message history rejects a cursor cycle', async () => {
  const history = reader({ initial: { data: [], nextCursor: 'older' }, older: { data: [], nextCursor: 'older' } }, []);
  await assert.rejects(history.read('thread'), /cursor did not advance/);
});

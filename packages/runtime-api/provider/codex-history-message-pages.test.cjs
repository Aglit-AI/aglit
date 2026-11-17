const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { CodexHistory } = require('./codex-history.cjs');
const { createNativeImportReader } = require('./history-import/import-provider-codex.cjs');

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

test('native input receipts survive tool-only pages only at their original thread, turn and item', async () => {
  const receipt = (threadId = 'thread', turnId = 'turn', itemId = 'input', role = 'user') => ({
    id: `native-input:${threadId}:${turnId}:${itemId}:${role === 'user' ? 'answer' : 'question'}`,
    role, content: role === 'user' ? 'Show labeled viewer cursors' : 'Cursor requirements?',
    metadata: { source: 'native_user_input', nativeThreadId: threadId,
      nativeTurnId: turnId, nativeUserInputItemId: itemId, excludeFromLLM: true },
  });
  const cursors = [];
  const history = reader({
    initial: { data: [{ turnId: 'turn', item: { type: 'dynamicToolCall', id: 'input' } }], nextCursor: 'older' },
    older: { data: [{ turnId: 'earlier', item: { type: 'userMessage', id: 'request', content: [{ type: 'text', text: 'Original request' }] } }], nextCursor: null },
  }, cursors);
  const saved = [receipt('other'), receipt('thread', 'other'), receipt('thread', 'turn', 'other'),
    receipt('thread', 'turn', 'input', 'assistant'), receipt(), receipt()];
  const first = await history.read('thread', { limit: 1 }, saved);
  assert.deepEqual(cursors, [null]);
  assert.deepEqual(first.conversation.messages.map(message => message.content),
    ['Cursor requirements?', 'Show labeled viewer cursors']);
  assert.equal(first.nextCursor, 'older');
  const next = await history.read('thread', { limit: 1, cursor: first.nextCursor }, saved);
  assert.deepEqual(next.conversation.messages.map(message => message.content), ['Original request']);
  const withoutReceipts = await history.read('thread', { limit: 1 });
  assert.deepEqual(withoutReceipts.conversation.messages.map(message => message.content), ['Original request']);
});

test('native history reads a response with literal line breaks inside its JSON string', { skip: process.platform === 'win32' }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-native-frame-'));
  const executable = path.join(directory, 'reader');
  await fs.writeFile(executable, `#!/usr/bin/env node
const { createInterface } = require('node:readline');
createInterface({ input: process.stdin }).on('line', line => {
  const { id } = JSON.parse(line);
  if (id === undefined) return;
  const frame = JSON.stringify({ id, result: { text: '"quoted" RAW_CRLF middle RAW_LF café' } })
    .replace('RAW_CRLF', '\\r\\n').replace('RAW_LF', '\\n');
  const boundary = frame.indexOf('\\r') + 1;
  process.stdout.write(frame.slice(0, boundary));
  setTimeout(() => process.stdout.write(frame.slice(boundary) + '\\n'), 10);
});
`, { mode: 0o700 });
  const reader = createNativeImportReader(executable, directory);
  try {
    const result = await reader.request('thread/timeline/list', { threadId: 'thread' });
    assert.equal(result.text, '"quoted" \r\n middle \n café');
  } finally {
    await reader.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

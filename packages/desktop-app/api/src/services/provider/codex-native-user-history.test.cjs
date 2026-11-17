const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('tsx/cjs');
const { nativeUserHistory } = require('./codex-native-user-history.ts');

const threadId = 'receiving-thread';
const sourceThreadId = 'original-thread';
const stopped = () => false;
const userEvent = (thread, clientId) => JSON.stringify({
  type: 'event_msg',
  payload: {
    type: 'item_completed',
    thread_id: thread,
    item: { type: 'UserMessage', client_id: clientId, content: [] },
  },
}) + '\n';

function rollout(t, forkedFrom) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-user-history-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'rollout.jsonl');
  fs.writeFileSync(file, JSON.stringify({
    type: 'session_meta',
    payload: { id: threadId, forked_from_id: forkedFrom },
  }) + '\n');
  return file;
}

test('legacy recovery reads a transferred chat without confirming inherited submissions', async t => {
  const file = rollout(t, sourceThreadId);
  fs.appendFileSync(file, userEvent('earlier-thread', 'earlier') +
    userEvent(sourceThreadId, 'inherited') + userEvent(threadId, 'receiving'));
  const page = await nativeUserHistory.read(threadId, file, undefined, undefined, stopped);
  assert.deepEqual(page.data.map(entry => entry.item.clientId), ['receiving']);
  assert.equal(page.nextCursor, null);
});

test('submitted recovery still rejects an event in another thread after its send boundary', async t => {
  const file = rollout(t, sourceThreadId);
  fs.appendFileSync(file, userEvent(sourceThreadId, 'inherited'));
  const boundary = await nativeUserHistory.capture(threadId, file, stopped);
  fs.appendFileSync(file, userEvent(sourceThreadId, 'foreign-after-send'));
  await assert.rejects(nativeUserHistory.read(threadId, file, boundary.cursor, boundary, stopped),
    /Native rollout user identity mismatch/);
});

test('an original chat still rejects a different thread identity', async t => {
  const file = rollout(t);
  fs.appendFileSync(file, userEvent(sourceThreadId, 'foreign'));
  await assert.rejects(nativeUserHistory.read(threadId, file, undefined, undefined, stopped),
    /Native rollout user identity mismatch/);
});

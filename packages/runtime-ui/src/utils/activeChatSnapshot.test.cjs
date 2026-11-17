const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const context = { module: { exports: {} }, TextDecoder, console };
vm.runInNewContext(transformSync(fs.readFileSync(__dirname + '/activeChatSnapshot.ts', 'utf8'), { loader: 'ts', format: 'cjs' }).code, context);
const { readActiveChatSnapshot, isWorkingChat } = context.module.exports;
const working = { employeeId: 'employee', sessionId: 'chat', status: 'active', executionStatus: 'running', providerProcessAlive: true };
function response(chunks, status = 200) {
  let cancelled = false;
  const body = new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); }, cancel() { cancelled = true; } });
  return { response: new Response(body, { status, headers: { 'content-type': 'text/event-stream' } }), cancelled: () => cancelled };
}
test('old start times do not hide still-working participant chats', () => {
  assert.equal(isWorkingChat({ ...working, startTime: 1, lastActivity: 1 }), true);
});
test('completed, stopped, interrupted and idle/prewarmed sessions stay closed', () => {
  for (const patch of [{ turnEnded: true }, { awaitingUserMessage: true }, { prewarm: true }, { status: 'stopped' }, { status: 'ended' }, { executionStatus: 'completed' }, { executionStatus: 'interrupted' }]) assert.equal(isWorkingChat({ ...working, ...patch }), false);
  assert.equal(isWorkingChat({ ...working, sessionId: undefined }), false);
});
test('queued, live tools and approvals are retained without a provider process', () => {
  for (const patch of [{ executionStatus: 'queued' }, { executionStatus: undefined, toolExecutionActive: true }, { executionStatus: undefined, hasPendingApproval: true }]) assert.equal(isWorkingChat({ ...working, providerProcessAlive: false, ...patch }), true);
});
test('reads split initial SSE frames and cancels instead of leaving a stream open', async () => {
  const json = JSON.stringify({ type: 'sessions', sessions: [working, { ...working, sessionId: 'done', turnEnded: true }] });
  const f = response([': keepalive\r\n\r\nda', 'ta: ' + json.slice(0, 24), json.slice(24) + '\r\n\r\n']);
  const result = await readActiveChatSnapshot(f.response, async x => x);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [working]);
  assert.equal(f.cancelled(), true);
});
test('uses authenticated transport decoder before accepting a snapshot', async () => {
  const f = response(['data: {"ciphertext":"protected"}\n\n']);
  const result = await readActiveChatSnapshot(f.response, async event => {
    assert.equal(event.ciphertext, 'protected');
    return { type: 'sessions', sessions: [working] };
  });
  assert.equal(result.length, 1);
  assert.equal(f.cancelled(), true);
});
test('failed decryption releases the reader and opens nothing', async () => {
  const f = response(['data: {}\n\n']);
  await assert.rejects(readActiveChatSnapshot(f.response, async () => { throw Error('wrong scope'); }), /wrong scope/);
  assert.equal(f.cancelled(), true);
});
test('authorization failure cannot be treated as an active snapshot', async () => {
  const f = response([], 403);
  await assert.rejects(readActiveChatSnapshot(f.response, async x => x), /403/);
});

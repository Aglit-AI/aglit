// Regression test for EFTO-406: `p1_system wait until` in a task chat returned
// "No running task is attached to this chat" whenever the chat's durable run was not
// `running` (paused by an earlier wait while the user kept chatting, or succeeded after a
// finished turn). Run: node --experimental-strip-types --test <this file>
// CommonJS form because packages/desktop-app is "type": "commonjs".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const {
  NO_TASK_RUN_FOR_DURABLE_WAIT_MESSAGE,
  selectDurableWaitRun,
} = require('./durable-wait-run-selection.ts');

type DurableWaitRunCandidate = {
  id: string; taskId: string; sessionId: string | null; state: string; updatedAt: number;
};

const SESSION = 'chat-1';
const run = (over: Partial<DurableWaitRunCandidate>): DurableWaitRunCandidate => ({
  id: 'run-1', taskId: 'task-1', sessionId: SESSION, state: 'running', updatedAt: 1, ...over,
});
const open = () => true;

test('a run paused by an earlier wait is reattached instead of refused (the EFTO-406 case)', () => {
  const selection = selectDurableWaitRun([run({ state: 'paused' })], SESSION, open);
  assert.equal(selection.kind, 'parked');
  assert.equal(selection.kind !== 'none' && selection.run.id, 'run-1');
});

test('a run whose last turn succeeded is reattached', () => {
  assert.equal(selectDurableWaitRun([run({ state: 'succeeded' })], SESSION, open).kind, 'parked');
});

test('a live run is paused in place, preferred over older parked runs', () => {
  const selection = selectDurableWaitRun(
    [run({ id: 'old', state: 'paused', updatedAt: 9 }), run({ id: 'live', state: 'running', updatedAt: 2 })],
    SESSION, open);
  assert.deepEqual(selection.kind !== 'none' && [selection.kind, selection.run.id], ['attached', 'live']);
});

test('a queued run is paused in place', () => {
  assert.equal(selectDurableWaitRun([run({ state: 'waiting' })], SESSION, open).kind, 'queued');
});

test('runs of other chats or closed tasks are never borrowed', () => {
  assert.equal(selectDurableWaitRun([run({ sessionId: 'other-chat' })], SESSION, open).kind, 'none');
  assert.equal(selectDurableWaitRun([run({ state: 'paused' })], SESSION, () => false).kind, 'none');
});

test('with no task run at all, the error says what to do instead', () => {
  assert.match(NO_TASK_RUN_FOR_DURABLE_WAIT_MESSAGE, /createTask=true/);
  assert.match(NO_TASK_RUN_FOR_DURABLE_WAIT_MESSAGE, /seconds \(up to 300\)/);
});

test('wait-tool no longer refuses on a missing running task before trying to reattach', () => {
  const source = readFileSync(
    join(__dirname, '../tool/first-party-providers/system/tools/wait-tool.ts'), 'utf8');
  assert.doesNotMatch(source, /No running task is attached to this chat/);
  assert.doesNotMatch(source, /getActiveTaskForSession\(sessionId\)/);
  assert.match(source, /attachDurableWaitRun\(sessionId\)/);
  assert.match(source, /NO_TASK_RUN_FOR_DURABLE_WAIT_MESSAGE/);
});

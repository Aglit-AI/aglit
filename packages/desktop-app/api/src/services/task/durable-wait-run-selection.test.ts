// Regression test for EFTO-406: `p1_system wait until` in a task chat returned
// "No running task is attached to this chat" whenever the chat's durable run was not
// `running` (paused by an earlier wait while the user kept chatting, or succeeded after a
// finished turn).
// Run from the repository root (Node 24; either command works):
//   node --test packages/desktop-app/api/src/services/task/durable-wait-run-selection.test.ts
//   node_modules/.bin/tsx --test packages/desktop-app/api/src/services/task/durable-wait-run-selection.test.ts
// CommonJS form because packages/desktop-app is "type": "commonjs". Node strips this file's
// own types, but cannot require the ES-module syntax of the TypeScript source under test from a
// CommonJS package, so register tsx's CommonJS loader before loading it.
require('tsx/cjs/api').register();
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const {
  NO_TASK_RUN_FOR_DURABLE_WAIT_MESSAGE,
  selectDurableWaitRun,
  isDurableWaitPause,
  isDurableWaitTaskPause,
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

// EFTO-379, 22:31 UTC: a teammate follow-up into a chat waiting on a durable wake-up resumed
// the paused run, which cleared the wake-up registered at 22:23.
test('a run paused on a durable wake-up is recognised as a wait pause', () => {
  const waiting = { state: 'paused', waitCondition: { type: 'time', at: '2026-11-29T22:33:00Z' } };
  assert.equal(isDurableWaitPause({ status: 'paused' }, waiting), true);
  assert.equal(isDurableWaitPause({ status: 'paused' }, { state: 'paused', waitCondition: null }), false);
  assert.equal(isDurableWaitPause({ status: 'active' }, waiting), false);
  assert.equal(isDurableWaitPause({ status: 'paused' }, { ...waiting, state: 'running' }), false);
  assert.equal(isDurableWaitPause(null, waiting), false);
});

const executionSource = () => readFileSync(join(__dirname, 'task-execution-service.ts'), 'utf8');

test('a follow-up into a durable wait keeps the wake-up instead of resuming the run', () => {
  const source = executionSource();
  const branch = source.indexOf('} else if (isDurableWaitPause(task, run)) {');
  const resumeElse = source.indexOf('activeRun = await this.resumeTaskRun(task, run.id', branch);
  assert.ok(branch > 0, 'continueTaskRun has a durable-wait branch');
  assert.ok(resumeElse > branch, 'the durable-wait branch comes before the resuming else branch');
  assert.match(source, /resume_inactive_session: \(!queuedForCapacity && !livePausedDelivery\) \|\| durableWaitDelivery/);
});

test('the dispatcher launches follow-ups for a task paused only by a durable wait', () => {
  const source = readFileSync(join(__dirname, '../chat/follow-up-dispatch-runtime.ts'), 'utf8');
  assert.match(source,
    /if \(!isDurableWaitPause\(task, pausedRun\) && !isDurableWaitTaskPause\(task, intent\.sessionId\)\) \{/);
});

// Dev repro AGLI-85 (22:58 UTC): the wake-up survived the teammate message, but the dispatcher
// refused the turn because a run created for the wake-up is not the chat's session-config taskRunId.
test('a durable-wait pause is recognised from the task when the chat has no recorded run id', () => {
  const waitingCondition = { type: 'wait_until', session_id: 'chat-1', until: { type: 'time' } };
  assert.equal(isDurableWaitTaskPause({ status: 'paused', waitingCondition }, 'chat-1'), true);
  assert.equal(isDurableWaitTaskPause({ status: 'paused', waitingCondition }, 'other-chat'), false);
  assert.equal(isDurableWaitTaskPause({ status: 'active', waitingCondition }, 'chat-1'), false);
  assert.equal(isDurableWaitTaskPause({ status: 'paused', waitingCondition: null }, 'chat-1'), false);
  assert.equal(isDurableWaitTaskPause({ status: 'paused', waitingCondition: { type: 'task_completed', session_id: 'chat-1' } }, 'chat-1'), false);
});

// Dev repro AGLI-85 (23:00:44 onward): after a durable-wait self-pause the woken turns failed with
// "Original native owner retains active work" every ~30 s. handleProviderCompletion unregistered the
// resident Codex turn's registry entry while the process manager kept the resident process, so
// canCloseResident never found an idle entry again.
test('a resident turn ending in a durable-wait pause keeps its idle registry entry', () => {
  const source = readFileSync(join(__dirname, '../chat/chat-orchestrator-service.ts'), 'utf8');
  const start = source.indexOf('const retainIdleResident = (');
  assert.ok(start > 0, 'handleProviderCompletion defines retainIdleResident');
  const helper = source.slice(start, source.indexOf('};', start));
  assert.match(helper, /entry\.status = 'stopped';/);
  assert.match(helper, /entry\.awaitingUserMessage = true;/);
  const suppressed = source.indexOf('if (exitEntry?.[1]?.suppressStopEvent) {', start);
  const pausedRun = source.indexOf("durableRun.state === 'paused') {", start);
  for (const branch of [suppressed, pausedRun]) {
    assert.ok(branch > start, 'branch follows the helper');
    const body = source.slice(branch, branch + 400);
    assert.match(body, /if \(turnCompletion && handle\.isResidentIdle\?\.\(\)\) \{\s*retainIdleResident\(/);
  }
});

test('a task chat with no run gets a parked run created for its wake-up', () => {
  const source = executionSource();
  const start = source.indexOf('public async attachDurableWaitRun(');
  const body = source.slice(start, source.indexOf('public async resumeTaskRun(', start));
  assert.match(body, /resolveTaskBySessionId\(sessionId\)/);
  assert.match(body, /taskRunEnqueue\.enqueue\(\{[\s\S]*availableAt: parkedUntil/);
  assert.doesNotMatch(body, /if \(selection\.kind === 'none'\) return null;/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import 'tsx/cjs';
const { pausedRunSummary, projectTaskExecution } = createRequire(import.meta.url)('./task-execution-projection.ts');

test('an inactive delegated continuation with no pause reason no longer claims progress', () => {
  const task = { id: 't', latestRunId: 'r', latestRunChatSessionId: 's', latestRunStatus: 'running' };
  const run = { id: 'r', taskId: 't', sessionId: 's', state: 'paused', updatedAt: 50,
    ownerId: null, leaseExpiresAt: null, availableAt: 30, startedAt: 10 };
  const read = evidence => {
    const current = projectTaskExecution(task, evidence);
    assert.equal(current.isActive, false);
    return pausedRunSummary(task.latestRunStatus, current.state, current.reason);
  };
  assert.equal(read({ run, pauseCreatedAt: null }), 'Execution paused.');
  assert.equal(read({ run, pauseCreatedAt: 40, pausePayload: {
    taskId: 't', sessionId: 's', terminalReason: 'reply',
  } }), 'Execution paused for a reply.');
  for (const key of ['taskId', 'id', 'sessionId']) {
    assert.equal(read({ run: { ...run, [key]: 'other' } }), undefined);
  }
  assert.equal(read(undefined), undefined);
  assert.equal(task.latestRunStatus, 'running');
});

test('preserves terminal outcomes, live execution and the response bound', () => {
  for (const status of ['failed', 'succeeded', 'cancelled']) {
    assert.equal(pausedRunSummary(status, 'paused'), undefined);
  }
  assert.equal(pausedRunSummary('running', 'running'), undefined);
  assert.equal(pausedRunSummary('pending', 'paused', 'a'.repeat(1300)).length, 1200);
});

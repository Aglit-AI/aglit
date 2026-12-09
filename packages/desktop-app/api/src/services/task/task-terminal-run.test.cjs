const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { join } = require('node:path');
const { test } = require('node:test');

function extractMethod(source, name, next) {
  const start = source.indexOf(`private async ${name}(`);
  const end = source.indexOf(`private async ${next}(`, start);
  assert.ok(start >= 0 && end > start);
  const method = source.slice(start, end).replace('private async', 'async');
  return `return ${stripTypeScriptTypes(`({${method}}).${name}`)};`;
}

const source = readFileSync(join(__dirname, 'task-execution-service.ts'), 'utf8');
const taskToolSource = readFileSync(join(__dirname, '../tool/first-party-providers/system/tools/task-tool.ts'), 'utf8');
const cancelReassignedTask = new Function('transferFixture', 'materializeTaskForOutput',
  extractMethod(taskToolSource.replaceAll("await import('../../../../devices/task-reassignment')", 'transferFixture'),
    'cancelReassignedTask', 'cancelTask'));

test('reassigned cancellation distinguishes terminal owner receipts from source-only closure', async () => {
  const task = { id: 'fixture-task', status: 'active' };
  const updateReceipt = owner => ({ _meta: { result: { success: true, action: 'update', task: owner } } });
  const cases = [
    { label: 'matching terminal task', reply: updateReceipt({ ...task, status: 'completed' }), partial: false },
    { label: 'previous resolution', reply: { _meta: { result: { success: true, action: 'update', alreadyClosed: true,
      task: { ...task, status: 'completed', resolution: 'merged' } } } }, partial: false, adopted: 'merged' },
    { label: 'owner task missing', reply: { _meta: { result: { success: true, action: 'update', taskId: task.id,
      resolvedOriginalRecord: true } } }, partial: false },
    { label: 'owner still active', reply: updateReceipt(task), partial: true },
    { label: 'unrelated task', reply: updateReceipt({ id: 'different-task', status: 'completed' }), partial: true },
    { label: 'empty success envelope', reply: { isError: false }, partial: true },
    { label: 'owner refused', reply: { isError: true, content: [{ type: 'text', text: 'refused' }] }, partial: true },
  ];
  for (const fixture of cases) {
    let sourceTask = task;
    const tool = {
      taskService: {
        getTaskForLifecycle: async () => sourceTask,
        updateTask: async (taskId, updates) => {
          assert.equal(taskId, task.id);
          sourceTask = { ...sourceTask, ...updates };
        },
      },
      notifyTaskUpdated: () => undefined,
      createSuccessResult: result => result,
      createErrorResult: message => assert.fail(message),
    };
    const transfer = { forwardReassignedTaskOperation: async (_storage, taskId, args) => {
      assert.equal(taskId, task.id);
      assert.equal(args.action, 'update');
      return fixture.reply;
    } };
    const result = await cancelReassignedTask(transfer, record => record).call(tool, task, {}, undefined, {}, true);
    assert.equal(result.closedOnThisComputerOnly === true, fixture.partial, fixture.label);
    assert.equal(result.alreadyResolved, fixture.adopted, fixture.label);
    assert.equal(sourceTask.status, 'completed', fixture.label);
    assert.equal(sourceTask.resolution, fixture.adopted ?? 'cancelled', fixture.label);
  }
});
const reconcile = new Function(
  'isTaskTerminalForAutomaticScheduling',
  'getConfiguredTaskEmployeeId',
  'isCompletedTaskRunOwnedBySession',
  'appendTaskSchedulerDebugLog',
  extractMethod(source, 'reconcileTerminalTaskDurableRun', 'reconcileRecoveredDurableRuns')
)(task => task.status === 'cancelled', () => undefined, () => false, () => undefined);

test('retiring a cancelled task persists its matching active run before retiring the durable row', async () => {
  for (const status of ['pending', 'running']) {
    const task = { id: 'task', status: 'cancelled' };
    const run = { id: 'run', taskId: task.id, sessionId: 'originating-session' };
    const writes = [];
    const service = {
      taskService: {
        listTaskRuns: async () => [run],
        recordTaskRun: async (taskId, record) => writes.push(['record', taskId, record]),
      },
      durableRuntime: { finish: async record => writes.push(['finish', record]) },
    };

    assert.equal(await reconcile.call(service, run, task, { ...run, status }), true);
    assert.deepEqual(writes.map(([kind]) => kind), ['record', 'finish']);
    assert.equal(writes[0][1], task.id);
    assert.equal(writes[0][2].status, 'cancelled');
    assert.ok(Number.isFinite(Date.parse(writes[0][2].finishedAt)));
    assert.equal(writes[1][1].state, 'cancelled');
  }
});

test('get_run reports a stale active projection as cancelled only for a matching durable run', async () => {
  const task = { id: 'task', status: 'cancelled' };
  const run = { id: 'run', taskId: task.id, status: 'running', startedAt: '2026-12-06T00:00:00Z' };
  const finishedAt = Date.parse('2026-12-06T00:01:00Z');
  const toolSource = readFileSync(join(__dirname, '../tool/first-party-providers/system/tools/task-tool.ts'), 'utf8');
  const tool = {
    resolveAccessibleTask: async () => task,
    taskService: { getTaskRunDetail: async () => ({ run }) },
    createSuccessResult: result => result,
    describePauseCondition: async () => undefined,
  };
  for (const [durableTaskId, expectedStatus] of [[task.id, 'cancelled'], ['other-task', 'running']]) {
    const store = { get: async () => ({ taskId: durableTaskId, state: 'cancelled', finishedAt }) };
    const getRun = new Function(
      'container', 'DurableTaskRuntimeStore', 'ChatHistoryService',
      'extractTaskRunEmployeeId', 'getConfiguredTaskEmployeeId',
      'readTaskRunActivity', 'hasProviderInvocationOwnerForSession',
      extractMethod(toolSource, 'getTaskRun', 'getWebhookConfig')
    )({ resolve: token => token }, store, {}, () => undefined, () => undefined,
      async activity => activity, () => false);
    const result = await getRun.call(tool, { taskId: task.id, runId: run.id });
    assert.equal(result.run.status, expectedStatus);
    assert.equal(result.run.finishedAt, durableTaskId === task.id ? new Date(finishedAt).toISOString() : undefined);
    assert.equal(result.activity.finishedAt, result.run.finishedAt);
  }
});

test('retiring an old durable run does not overwrite other attempts or terminal results', async () => {
  const task = { id: 'task', status: 'cancelled' };
  const run = { id: 'run', taskId: task.id };
  for (const record of [
    null,
    { ...run, id: 'other-run', status: 'running' },
    { ...run, taskId: 'other-task', status: 'running' },
    { ...run, status: 'succeeded' },
    { ...run, status: 'running' },
  ]) {
    const finished = [];
    const service = {
      taskService: {
        listTaskRuns: async () => [{ id: 'newer-run' }, run],
        recordTaskRun: async () => assert.fail('unexpected run overwrite'),
      },
      durableRuntime: { finish: async result => finished.push(result) },
    };
    await reconcile.call(service, run, task, record);
    assert.equal(finished.length, 1);
    assert.equal(finished[0].runId, run.id);
  }
});

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const path = require('node:path');
const { test } = require('node:test');

const source = readFileSync(path.join(__dirname, 'task-execution-service.ts'), 'utf8');
const questionCheck = source.indexOf('  private async hasLivePausedTaskQuestion(');
const first = questionCheck >= 0 ? questionCheck : source.indexOf('  /** Deliver only to a positively bound live owner');
const last = source.indexOf('  /** Persist dormancy before provider release', first);
assert.ok(first >= 0 && last > first);
const reconcileStart = source.indexOf('  private async reconcileDurableRunTerminalHandoff(');
const reconcileEnd = source.indexOf('\n  }', reconcileStart) + '\n  }'.length;
const serviceSource = stripTypeScriptTypes(`(class {${source.slice(first, last)}${source.slice(reconcileStart, reconcileEnd)}})`);
const toolSource = readFileSync(path.join(__dirname, '../provider/codex-runtime-tools.ts'), 'utf8');
const guardStart = toolSource.indexOf('        if (taskBinding) {');
const guardEnd = toolSource.indexOf('        const response =', guardStart);
assert.ok(guardStart >= 0 && guardEnd > guardStart);
const authorizeTool = new Function('runtime', 'taskBinding', 'sessionId',
  `return (async () => {${toolSource.slice(guardStart, guardEnd)}})()`);

const task = { id: 'task', status: 'paused' };
const input = { runId: 'run', sessionId: 'session', message: 'Use blue', author: { id: 'manager' } };
const run = { id: input.runId, taskId: task.id, sessionId: input.sessionId, state: 'paused', ownerId: null };
const sessionPath = '/sessions/session';
const owner = { employeeId: 'employee', sessionId: input.sessionId, taskId: task.id, sessionPath,
  provider: 'codex', status: 'active', pid: 234, pausedByUser: false };

function setup({ owners = [owner], lifecycle = 'awaiting_input', config = {}, durableRun = run } = {}) {
  const calls = [];
  const dependencies = {
    getConfiguredTaskEmployeeId: () => 'employee',
    getResidentProviderInvocations: () => owners,
    employeeStoragePath: () => sessionPath,
    PathManager: { getUserDataPath: () => '/data' },
    path,
    fs: { promises: { readFile: async () => JSON.stringify({
      employeeId: 'employee', taskId: task.id, taskRunId: run.id, ...config,
    }) } },
    wasSessionUserCancelled: () => false,
    isSessionProviderExplicitlyReleased: () => false,
    isSessionPersistentlyTerminal: () => false,
    isDurableWaitPause: () => false,
    taskSessionLifecycle: async () => ({ state: lifecycle }),
    randomUUID: () => 'continuation',
    TOOL_IDS: { chat: 'p1_chat' },
    withTaskContinuationAuthor: context => context,
    requireDeliveredTaskContinuation: (_sessionId, result) => result.delivery,
    appendTaskSchedulerDebugLog: () => {},
  };
  const Service = new Function(...Object.keys(dependencies), `return ${serviceSource}`)(...Object.values(dependencies));
  const service = Object.assign(new Service(), {
    taskService: { listTaskRuns: async () => [] },
    durableRuntime: { get: async () => durableRun },
    isManagedProviderProcessAlive: async () => true,
    resumeTaskRun: async () => { throw new Error('provider is still exiting'); },
    toolsProviderService: { executeTool: async (...args) => {
      calls.push(args);
      return { _meta: { delivery: 'question_released' } };
    } },
  });
  return { service, calls };
}

test('a paused task sends an answer once to its existing native question', async () => {
  const { service, calls } = setup();
  assert.equal((await service.continueTaskRun(task, input)).delivery, 'question_released');
  assert.equal(calls.length, 1);
  const [tool, message, context] = calls[0];
  assert.equal(tool, 'p1_chat');
  assert.equal(message.message, input.message);
  assert.equal(message.action, 'queue_message');
  assert.equal(message.resume_inactive_session, false);
  assert.equal(context.metadata.livePausedTaskContinuation, true);
  assert.equal(context.metadata.taskRunId, run.id);
});
test('scheduler recovery leaves a live question authorized for the next tool after one reply', async () => {
  const activeTask = { ...task, status: 'active' };
  const durableRun = { ...run, state: 'running', ownerId: 'lease' };
  const { service, calls } = setup({ durableRun });
  Object.assign(service, {
    leaseOwnerId: durableRun.ownerId,
    isTaskRunProviderActive: async () => false,
    readTaskRunUserHandoffState: async () => ({ handoff: { action: 'request_clarification' } }),
    recordUserHandoffRunningTaskRun: async () => 'recorded',
    readPersistedProviderInvocationPid: async () => owner.pid,
    emitTaskChatReady: async () => {},
    scheduler: { requestPass: () => {} },
  });
  Object.assign(service.taskService, {
    getTaskForLifecycle: async () => activeTask,
    getTaskRun: async () => ({ status: 'running' }),
  });
  Object.assign(service.durableRuntime, {
    pause: async () => Object.assign(durableRun, { state: 'paused', ownerId: null }),
    appendEvent: async () => {},
  });
  const binding = { taskId: task.id, taskRunId: run.id, taskRunOwnerId: durableRun.ownerId };
  await service.reconcileDurableRunTerminalHandoff(durableRun, 'durable-maintenance-live');
  assert.equal((await service.continueTaskRun(activeTask, input)).delivery, 'question_released');
  assert.equal(calls.length, 1);
  await authorizeTool(service.durableRuntime, binding, input.sessionId);
  await assert.rejects(authorizeTool(service.durableRuntime, { ...binding, taskRunOwnerId: 'stale' },
    input.sessionId), /Current native task invocation required/);
});

test('a stopping provider, human pause, or different run is not a live task question', async () => {
  for (const options of [
    { lifecycle: 'running' },
    { owners: [{ ...owner, status: 'releasing' }] },
    { owners: [{ ...owner, pausedByUser: true }] },
    { config: { taskRunId: 'another-run' } },
  ]) {
    const { service, calls } = setup(options);
    await assert.rejects(service.continueTaskRun(task, input), /provider is still exiting/);
    assert.equal(calls.length, 0);
  }
});

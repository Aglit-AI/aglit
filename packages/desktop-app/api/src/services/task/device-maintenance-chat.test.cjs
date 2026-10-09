/* global __dirname, Buffer */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID, createHash } = require('node:crypto');
const { stripTypeScriptTypes } = require('node:module');
const definitionsUrl = `data:text/javascript;base64,${Buffer.from(
  stripTypeScriptTypes(fs.readFileSync(path.join(__dirname, 'default-device-tasks.ts'), 'utf8'))
).toString('base64')}`;
const definitions = import(definitionsUrl);
const policy = import(
  `data:text/javascript;base64,${Buffer.from(
    stripTypeScriptTypes(
      fs.readFileSync(path.join(__dirname, 'device-maintenance-chat-policy.ts'), 'utf8')
    ).replace(/(['"])\.\/default-device-tasks\1/g, JSON.stringify(definitionsUrl))
  ).toString('base64')}`
);

// Execute the actual scheduler admission and durable reconciliation path, without loading native
// desktop services or starting a provider on a resource-constrained managed device.
const source = fs.readFileSync(path.join(__dirname, 'task-scheduler-service.ts'), 'utf8');
const invalidErrorStart = source.indexOf('class InvalidTaskDefinitionError extends Error {');
const invalidErrorEnd = source.indexOf('class TaskAgentUnavailableError', invalidErrorStart);
const InvalidTaskDefinitionError = vm.runInNewContext(
  stripTypeScriptTypes(source.slice(invalidErrorStart, invalidErrorEnd)) + '\nInvalidTaskDefinitionError',
  { Error }
);
const start = source.indexOf('  private async startTaskExecution(');
const end = source.indexOf('    const durableLeaseMs =', start);
const resolver = source.slice(
  source.indexOf('  private getExistingTaskSessionId('),
  source.indexOf('  private async isTaskSessionShared(')
);
const coercion = source.slice(
  source.indexOf('function coerceOptionalString('),
  source.indexOf('export function getConfiguredTaskAgentId(')
);
const dispatchStart = source.indexOf('  private async executeToolNode(');
const dispatchEnd = source.indexOf('    const executionAgentId =', dispatchStart);
assert.ok(start >= 0 && end > start);
const admission =
  stripTypeScriptTypes(`${coercion}\nclass Admission {${resolver}${source.slice(start, end)}
return {runId, sessionId: taskSessionId, deduplicated};\n}\n${source.slice(dispatchStart, dispatchEnd)}
return toolArgs;\n}}; Admission`);

async function fixture() {
  const { isDeviceMaintenanceTask } = await definitions;
  const { assertMaintenanceChatArguments } = await policy;
  const task = {
    id: 'maintenance',
    name: 'Owner Device Cleanup',
    source: 'system',
    isSystemTask: true,
    systemTaskKey: 'daily-device-maintenance:device-a',
    workspaceId: 'workspace-a',
    chatSessionId: 'original-chat',
    status: 'active',
    nextRunAt: '2026-10-07T03:00:00Z',
    trigger: [{ type: 'time', frequency: 'daily', timeOfDay: '03:00', timezone: 'UTC' }],
    sequence: {
      tool: {
        type: 'call-tool',
        config: {
          toolId: 'p1_chat',
          agentId: 'assigned-agent',
          arguments: { action: 'send_message', create_session_id: '{{workflow.sessionId}}' },
        },
      },
    },
  };
  const state = {
    shared: false,
    present: true,
    chatTask: 'maintenance',
    ownerAgent: 'assigned-agent',
    writes: 0,
    progress: 0,
    history: false,
  };
  const runs = new Map();
  const globals = {
    randomUUID,
    createHash,
    TOOL_IDS: { chat: 'p1_chat' },
    InvalidTaskDefinitionError,
    isTaskResumptionDisabled: () => false,
    getTaskPriority: () => 'p2',
    getConfiguredTaskAgentId: t => t.sequence.tool.config.agentId,
    isDeviceMaintenanceTask,
    assertMaintenanceChatArguments,
    resolveNotificationRemoteDeviceId: () => 'device-a',
    resolveDeviceMaintenanceOwner: async () => ({
      deviceId: 'device-a',
      workspaceId: 'workspace-a',
      agentId: state.ownerAgent,
    }),
    container: { resolve: () => ({}) },
    FileStorageManager: class {},
    SystemSettingsService: class {},
    isRecord: v => v !== null && typeof v === 'object',
    readPersistedChatDispatchEvidence: () => ({
      sessionPresent: state.present,
      taskId: state.chatTask,
      hasUserTurn: false,
      hasAgentTurn: false,
      hasConversationHistory: state.history,
    }),
    resolveToolArguments: (args, ctx) =>
      Object.fromEntries(
        Object.entries(args).map(([key, value]) => [
          key,
          value === '{{workflow.sessionId}}' ? ctx.sessionId : value,
        ])
      ),
    getTimeTrigger: triggers => triggers.find(t => t.type === 'time'),
    appendTaskSchedulerDebugLog: () => {},
    isTaskSchedulingDisabled: () => false,
    isTaskTerminalForAutomaticScheduling: () => false,
    computeNextRunAt: () => new Date('2026-10-09T03:00:00Z'),
    mergeTaskExecutionMetadata: (a, b) => ({ ...a, ...b }),
    getTaskExecutionMetadata: () => ({ autoApproveTools: false }),
    TASK_EXECUTION_METADATA_KEY: 'taskExecution',
    NATIVE_BROWSER_OPEN_URL_TOOL_ID: 'native_browser',
    buildScopedTaskSessionContext: () => 'scoped',
    resolveTaskChatFocusRequest: () => ({ focus: false }),
  };
  const Admission = vm.runInNewContext(admission, globals);
  const service = new Admission();
  service.taskService = {
    getIncompleteDependencyIds: async () => [],
    getTaskForExecution: async () => task,
    getTask: async () => task,
    getTaskRun: async () => null,
    updateTask: async (_id, patch) => {
      state.writes++;
      state.lastUpdate = patch;
    },
    advanceTaskNextRunIfCurrent: async () => {
      state.writes++;
    },
  };
  service.ensureNotCancelled = () => {};
  service.appendLog = () => {};
  service.recordRunningTaskProgress = async () => {
    state.progress++;
  };
  service.isTaskSessionShared = async () => state.shared;
  service.isCreateChatTaskWithExplicitSession = () => true;
  service.getLatestTaskRun = async () => ({ id: 'unrelated-latest-run' });
  service.getTaskRunNodeSessionId = () => 'unrelated-latest-chat';
  service.getTaskRunResumeSessionId = () => 'unrelated-latest-chat';
  service.taskRunEnqueue = {
    enqueue: async input => {
      const key = input.trigger.key;
      if (runs.has(key)) return { run: runs.get(key), deduplicated: true };
      const run = {
        id: input.runId,
        taskId: input.taskId,
        sessionId: input.sessionId,
        state: 'waiting',
      };
      runs.set(key, run);
      return { run, deduplicated: false };
    },
  };
  return { task, state, runs, service };
}

test('daily occurrences keep the original named chat, produce distinct runs and dedupe an occurrence', async () => {
  const { task, service, runs } = await fixture();
  const first = await service.startTaskExecution(task, { triggerSource: 'time' });
  const duplicate = await service.startTaskExecution(task, { triggerSource: 'time' });
  task.nextRunAt = '2026-10-08T03:00:00Z';
  const second = await service.startTaskExecution(task, { triggerSource: 'time' });
  assert.equal(first.sessionId, 'original-chat');
  assert.equal(second.sessionId, 'original-chat');
  assert.notEqual(first.runId, second.runId);
  assert.equal(duplicate.runId, first.runId);
  assert.equal(duplicate.deduplicated, true);
  assert.equal(runs.size, 2);
  assert.equal(task.name, 'Owner Device Cleanup');
  assert.equal(task.reportHandoffPolicy, undefined);
});

test('real resolver preserves a task-prefixed preallocated maintenance chat on both occurrences', async () => {
  const f = await fixture();
  f.task.chatSessionId = 'task-maintenance-retained';
  const first = await f.service.startTaskExecution(f.task, { triggerSource: 'time' });
  f.task.nextRunAt = '2026-10-08T03:00:00Z';
  const second = await f.service.startTaskExecution(f.task, { triggerSource: 'time' });
  assert.equal(first.sessionId, f.task.chatSessionId);
  assert.equal(second.sessionId, f.task.chatSessionId);
  assert.notEqual(first.runId, second.runId);
});

function dispatchContext(task, runtime) {
  return {
    taskId: task.id,
    runId: 'run',
    sessionId: task.chatSessionId,
    triggerSource: 'time',
    trigger: task.trigger,
    runtime,
    nodes: {},
    results: {},
    logs: [],
  };
}

test('actual final dispatch rejects conflicting runtime and node targets before progress or native calls', async () => {
  for (const history of [false, true]) {
    for (const field of [
      'create_session_id',
      'createSessionId',
      'session_id',
      'sessionId',
      'agent_id',
      'agentId',
    ]) {
      for (const source of ['runtime', 'node']) {
        const f = await fixture();
        f.state.history = history;
        const node = f.task.sequence.tool;
        let runtime;
        if (source === 'runtime') runtime = { toolArguments: { [field]: 'replacement' } };
        else node.config.arguments[field] = 'replacement';
        await assert.rejects(
          f.service.executeToolNode(f.task, node, dispatchContext(f.task, runtime)),
          /Maintenance/
        );
        assert.equal(f.state.progress, 0);
        assert.equal(f.task.chatSessionId, 'original-chat');
      }
    }
  }
});

test('actual final dispatch keeps interrupted and existing task-prefixed chats with same-target overrides', async () => {
  for (const history of [false, true]) {
    const f = await fixture();
    f.state.history = history;
    f.task.chatSessionId = 'task-maintenance-retained';
    const args = await f.service.executeToolNode(
      f.task,
      f.task.sequence.tool,
      dispatchContext(f.task, { toolArguments: { create_session_id: f.task.chatSessionId } })
    );
    assert.equal(args.session_id ?? args.create_session_id, f.task.chatSessionId);
    assert.equal(args.agent_id, 'assigned-agent');
    assert.equal(args.focus, false);
    assert.equal(f.state.progress, 1);
  }
});

test('actual dispatch result rejects a different or missing chat and foreign agent before rebinding', async () => {
  const { assertMaintenanceChatArguments } = await policy;
  const resultStart = source.indexOf(
    '      const sessionId = getSessionIdFromToolResult(result);',
    dispatchStart
  );
  const resultEnd = source.indexOf('      if (!chatAgentId)', resultStart);
  assert.ok(resultStart > dispatchStart && resultEnd > resultStart);
  const resultGuard = stripTypeScriptTypes(source.slice(resultStart, resultEnd));
  const f = await fixture();
  for (const sessionId of ['foreign-chat', null, undefined, f.task.chatSessionId]) {
    for (const agentId of ['foreign-agent', 'assigned-agent']) {
      let rebound = false;
      const run = () =>
        vm.runInNewContext(resultGuard + '\nrebind();', {
          result: { sessionId, agentId },
          getSessionIdFromToolResult: r => r.sessionId,
          getAgentIdFromToolResult: r => r.agentId,
          configuredTaskAgentId: 'assigned-agent',
          maintenanceCanonicalTask: f.task,
          maintenanceOwner: {
            deviceId: 'device-a',
            workspaceId: 'workspace-a',
            agentId: 'assigned-agent',
          },
          context: { sessionId: f.task.chatSessionId },
          assertMaintenanceChatArguments,
          rebind: () => {
            rebound = true;
          },
        });
      if (sessionId === f.task.chatSessionId && agentId === 'assigned-agent') {
        run();
        assert.equal(rebound, true);
      } else {
        assert.throws(run, /Maintenance/);
        assert.equal(rebound, false);
      }
    }
  }
});

test('foreign durable chat/task rows fail before reconciliation for waiting, running and terminal states', async () => {
  for (const state of [
    'waiting',
    'starting',
    'running',
    'paused',
    'succeeded',
    'failed',
    'cancelled',
  ]) {
    for (const change of [
      { sessionId: 'foreign-chat' },
      { sessionId: null },
      { taskId: 'foreign-task' },
    ]) {
      const f = await fixture();
      const row = {
        id: 'legacy-run',
        taskId: f.task.id,
        sessionId: 'original-chat',
        state,
        ...change,
      };
      f.runs.set(`time:${f.task.nextRunAt}`, row);
      await assert.rejects(
        f.service.startTaskExecution(f.task, { triggerSource: 'time' }),
        /durable run.*canonical chat/
      );
      assert.equal(f.state.writes, 0);
      assert.equal(f.runs.size, 1);
      assert.equal(f.runs.values().next().value, row);
      assert.equal(f.task.chatSessionId, 'original-chat');
    }
  }
});

test('canonical durable waiting, running and paused recovery retains the exact run/chat without reviving a pause', async () => {
  for (const state of ['waiting', 'running', 'paused']) {
    const f = await fixture();
    f.runs.set(`time:${f.task.nextRunAt}`, {
      id: 'legacy-run',
      taskId: f.task.id,
      sessionId: 'original-chat',
      state,
    });
    const result = await f.service.startTaskExecution(f.task, { triggerSource: 'time' });
    assert.equal(result.runId, 'legacy-run');
    assert.equal(result.sessionId, 'original-chat');
    assert.equal(f.state.writes, 0);
  }
});

test('missing/shared/foreign chat and changed device owner fail before enqueue without a replacement chat', async () => {
  for (const mutate of [
    f => {
      f.state.present = false;
    },
    f => {
      f.state.shared = true;
    },
    f => {
      f.state.chatTask = 'other-task';
    },
    f => {
      f.state.ownerAgent = 'other-agent';
    },
    f => {
      f.task.chatSessionId = undefined;
    },
    f => {
      f.task.systemTaskKey = 'daily-device-maintenance:other-device';
    },
  ]) {
    const f = await fixture();
    mutate(f);
    await assert.rejects(f.service.startTaskExecution(f.task, { triggerSource: 'time' }));
    assert.equal(f.runs.size, 0);
  }
  const f = await fixture();
  await assert.rejects(
    f.service.startTaskExecution(f.task, { runtime: { sessionId: 'replacement' } }),
    /canonical chat/
  );
  assert.equal(f.runs.size, 0);
});

async function applyActualScheduledLaunchFailure(f, error) {
  const handlerStart = source.indexOf('        const invalidDefinition = error instanceof InvalidTaskDefinitionError;');
  const handlerEnd = source.indexOf('      if (execution.waitingForResource)', handlerStart);
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  const handler = source.slice(handlerStart, handlerEnd).replace(/\s*continue;\s*}\s*$/, '');
  const candidates = [{}];
  const run = vm.runInNewContext(
    stripTypeScriptTypes('(async function () { let scheduledStartsReservedThisTick = 1; ' + handler + '\n})'),
    {
      error, InvalidTaskDefinitionError, TaskAgentUnavailableError: class extends Error {},
      dueCandidates: candidates, task: f.task, appendTaskSchedulerDebugLog: () => {},
      console: { error: () => {} },
    }
  );
  f.service.decrementActiveRun = () => {};
  await run.call(f.service);
  return candidates[0].reason;
}

test('foreign maintenance owner is paused by the real scheduled failure path before creating any run', async () => {
  for (const field of ['device', 'workspace', 'agent']) {
    const f = await fixture();
    if (field === 'device') f.task.systemTaskKey = 'daily-device-maintenance:foreign-device';
    if (field === 'workspace') f.task.workspaceId = 'foreign-workspace';
    if (field === 'agent') f.state.ownerAgent = 'foreign-agent';
    let error;
    try { await f.service.startTaskExecution(f.task, { triggerSource: 'time' }); }
    catch (failure) { error = failure; }
    assert.ok(error, field + ' mismatch must reject admission');
    assert.equal(await applyActualScheduledLaunchFailure(f, error), 'invalid_definition_paused');
    assert.equal(f.state.lastUpdate.status, 'paused');
    assert.equal(f.state.lastUpdate.nextRunAt, null);
    assert.equal(f.runs.size, 0);
    assert.equal(f.task.chatSessionId, 'original-chat');
  }
});

test('temporary launch failures remain retryable without pausing the task', async () => {
  const f = await fixture();
  assert.equal(await applyActualScheduledLaunchFailure(f, new Error('Temporary connection failure')), 'launch_error');
  assert.equal(f.state.writes, 0);
});

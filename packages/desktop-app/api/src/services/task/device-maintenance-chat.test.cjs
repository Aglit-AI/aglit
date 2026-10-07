/* global __dirname, Buffer */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID, createHash } = require('node:crypto');
const { stripTypeScriptTypes } = require('node:module');
const definitions = import(
  `data:text/javascript;base64,${Buffer.from(
    stripTypeScriptTypes(fs.readFileSync(path.join(__dirname, 'default-device-tasks.ts'), 'utf8'))
  ).toString('base64')}`
);

// Execute the actual scheduler admission path through enqueue, without loading native
// desktop services or starting a provider on a resource-constrained managed device.
const source = fs.readFileSync(path.join(__dirname, 'task-scheduler-service.ts'), 'utf8');
const start = source.indexOf('  private async startTaskExecution(');
const end = source.indexOf('    if (deduplicated) {', start);
assert.ok(start >= 0 && end > start);
const admission = stripTypeScriptTypes(`class Admission {${source.slice(start, end)}
return {runId: durableRun.id, sessionId: durableRun.sessionId, deduplicated};\n}}; Admission`);

async function fixture() {
  const { isDeviceMaintenanceTask } = await definitions;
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
          arguments: { create_session_id: '{{workflow.sessionId}}' },
        },
      },
    },
  };
  const state = {
    shared: false,
    present: true,
    chatTask: 'maintenance',
    ownerAgent: 'assigned-agent',
  };
  const runs = new Map();
  const globals = {
    randomUUID,
    createHash,
    TOOL_IDS: { chat: 'p1_chat' },
    InvalidTaskDefinitionError: Error,
    isTaskResumptionDisabled: () => false,
    getTaskPriority: () => 'p2',
    getConfiguredTaskAgentId: t => t.sequence.tool.config.agentId,
    isDeviceMaintenanceTask,
    resolveNotificationRemoteDeviceId: () => 'device-a',
    resolveDeviceMaintenanceOwner: async () => ({
      deviceId: 'device-a',
      workspaceId: 'workspace-a',
      agentId: state.ownerAgent,
    }),
    container: { resolve: () => ({}) },
    FileStorageManager: class {},
    SystemSettingsService: class {},
    coerceOptionalString: v => (typeof v === 'string' ? v : null),
    coerceNativeSessionId: v => (typeof v === 'string' ? v : null),
    isRecord: v => v !== null && typeof v === 'object',
    readPersistedChatDispatchEvidence: () => ({
      sessionPresent: state.present,
      taskId: state.chatTask,
      hasUserTurn: false,
      hasAgentTurn: false,
    }),
    resolveToolArguments: (args, ctx) => ({ create_session_id: ctx.sessionId }),
    getTimeTrigger: triggers => triggers.find(t => t.type === 'time'),
  };
  const Admission = vm.runInNewContext(admission, globals);
  const service = new Admission();
  service.taskService = {
    getIncompleteDependencyIds: async () => [],
    getTaskForExecution: async () => task,
  };
  service.getExistingTaskSessionId = t => t.chatSessionId;
  service.isTaskSessionShared = async () => state.shared;
  service.isCreateChatTaskWithExplicitSession = () => true;
  service.getLatestTaskRun = async () => ({ id: 'unrelated-latest-run' });
  service.getTaskRunNodeSessionId = () => 'unrelated-latest-chat';
  service.getTaskRunResumeSessionId = () => 'unrelated-latest-chat';
  service.taskRunEnqueue = {
    enqueue: async input => {
      const key = input.trigger.key;
      if (runs.has(key)) return { run: runs.get(key), deduplicated: true };
      const run = { id: input.runId, sessionId: input.sessionId };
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

/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { ReadableStream } from 'node:stream/web';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Task, TaskRunDetail, P1ChatConversationSummary } from '@aglit-ai/types';

// Compact rows do not use the recent-conversation surface. Keep its unrelated live hooks out.
jest.mock('../../../../src/components/RecentConversationsPanel', () => ({
  RecentConversationsPanel: () => null,
}));
jest.mock('../../../../src/components/shared/SecureMedia', () => ({
  SecureImage: () => null,
  resolveSessionAssetSrc: () => null,
}));
jest.mock('../../../../src/config/api', () => require('../../../../src/testing/mocks/config-api'));
jest.mock('../../../../src/components/tasks/TaskBoardPanel', () => ({
  buildTaskIssueKeyMap: (summaries: any[]) =>
    new Map(summaries.map(s => [s.id, s.sessionContext.task.ticketId || s.id])),
  getTaskTriggerTags: (summary: any) => summary.sessionContext.task.trigger ?? [],
}));
jest.mock('../../../../src/components/tasks/TaskCardDetails', () => ({
  TaskCardDetails: () => null,
}));
jest.mock('../../../../src/components/chat/shared/ChatParticipantAvatar', () => ({
  ChatParticipantAvatar: () => null,
}));
Object.assign(globalThis, { MessageChannel, MessagePort, ReadableStream });
const { FileStorageManager } = require('../core/file-storage-manager');
const { TaskService } = require('./task-service');
const { DurableTaskRuntimeStore } = require('./durable-task-runtime-store');
const { TaskSchedulerService } = require('./task-scheduler-service');
const { TaskTool } = require('../tool/first-party-providers/system/tools/task-tool');
const { container } = require('tsyringe');
const { TaskListPanel } = require('../../../../src/components/tasks/TaskListPanel');
const { getTaskStatusBucket } = require('../../../../src/components/tasks/taskStatus');
const { isTaskRunActive } = require('../../../../src/components/tasks/taskMetadata');
const { summarizeTaskForNavigation } = require('./task-list-output');

const affected = [
  {
    id: '4b081723-dd88-4f79-a90e-059c9ef1e575',
    runId: 'c562da4a-d294-4f58-a802-3e91a78188d8',
    name: 'Standard Sprint',
    ticketId: 'AGLI-2614',
    sessionId: 'task-4b081723-dd88-4f79-a90e-059c9ef1e575-c562da4a-d294-4f58-a802-3e91a78188d8',
    startedAt: '2026-10-02T09:10:14.161Z',
    repliedAt: '2026-10-02T09:13:44.130Z',
  },
  {
    id: '95c46fd9-32e4-482c-bddb-332937ee8abd',
    runId: 'e1e87755-4f16-46e9-8558-5bb20f3c1187',
    name: 'Report engineering progress every four minutes',
    ticketId: 'AGLI-2612',
    sessionId: '4fd763c8-ca6e-4fa3-b0cd-84f9a533d956',
    startedAt: '2026-10-01T07:28:16.126Z',
    repliedAt: '2026-10-02T05:49:37.305Z',
  },
];
const toSummary = (task: Task): P1ChatConversationSummary => ({
  id: task.id,
  title: task.name,
  agentId: 'agent-test',
  agentName: 'Mike',
  status: 'active',
  messageCount: 0,
  toolExecutionCount: 0,
  lastActivity: task.updatedAt,
  hasErrors: false,
  hasPendingApproval: false,
  // Task navigation carries its hydrated task alongside the generated chat context.
  sessionContext: {
    task,
    taskId: task.id,
  } as unknown as P1ChatConversationSummary['sessionContext'],
});
const renderRow = (task: Task) =>
  renderToStaticMarkup(
    React.createElement(TaskListPanel, {
      compactRows: true,
      summaries: [toSummary(task)],
      onRunTask: () => undefined,
    })
  );

const proofRows: Array<{ label: string; task: Task }> = [];
const rememberProof = (label: string, task: Task) => proofRows.push({ label, task });
afterAll(() => {
  const output = process.env.AGLIT_EXECUTION_PROOF_DIR;
  if (!output) return;
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(
    path.join(output, 'producer-ui-fixtures.json'),
    JSON.stringify(proofRows, null, 2)
  );
  const sections = proofRows
    .map(({ label, task }) => `<section><h2>${label}</h2>${renderRow(task)}</section>`)
    .join('');
  fs.writeFileSync(
    path.join(output, 'index.html'),
    `<!doctype html><html><head>
    <meta charset="utf-8"><link rel="stylesheet" href="proof.css"><title>AGLI-2644 task execution proof</title>
    <style>body{font-family:Arial,sans-serif;background:#f8fafc;color:#171717;padding:36px;margin:0}
    main{max-width:1000px;margin:auto}h1{font-size:24px;font-weight:600}h2{font-size:14px;font-weight:600;margin:24px 0 8px}
    p{font-size:12px;color:#525252;margin:8px 0}section{margin-top:20px}</style></head><body><main>
    <h1>Task execution — AGLI-2644</h1><p>Actual TaskListPanel and TaskCompactMetadata rendered from temporary SQLite producer output.</p>
    <p>Local fixture proof. Production runtime untouched. Source hashes and tested commit are recorded in the evidence manifest.</p>
    ${sections}</main></body></html>`
  );
});

let root: string;
let storage: InstanceType<typeof FileStorageManager>;
let service: InstanceType<typeof TaskService>;
let runtime: InstanceType<typeof DurableTaskRuntimeStore>;
const original = {
  userData: process.env.AGLIT_USER_DATA_PATH,
  bundle: process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT,
};
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-execution-projection-'));
  process.env.AGLIT_USER_DATA_PATH = root;
  process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = path.join(root, 'empty-bundle');
  fs.mkdirSync(process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT);
  storage = new FileStorageManager();
  service = new TaskService(storage);
  // Notification delivery is outside this read projection; no live clients are attached.
  jest.spyOn(service as any, 'emitTaskUpdate').mockResolvedValue(undefined);
  runtime = new DurableTaskRuntimeStore(storage);
});
afterEach(async () => {
  service.dispose();
  await storage.dispose();
  fs.rmSync(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries({
    AGLIT_USER_DATA_PATH: original.userData,
    AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT: original.bundle,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  jest.restoreAllMocks();
});

async function seed(index = 0) {
  const row = affected[index];
  const task: Task = {
    id: row.id,
    name: row.name,
    ticketId: row.ticketId,
    status: 'active',
    schemaVersion: 1,
    trigger:
      index === 0
        ? []
        : [
            {
              type: 'time',
              frequency: 'custom',
              startDate: '2026-10-01',
              timeOfDay: '00:24',
              timezone: 'America/Los_Angeles',
              cronExpression: '*/4 * * * *',
              runOnNextAvailability: true,
            },
          ],
    nextRunAt: index === 0 ? undefined : '2026-10-03T23:40:00.000Z',
    sequence: {
      tool: {
        id: 'chat',
        type: 'call-tool',
        config: {
          toolId: 'p1_chat',
          agentId: 'agent-test',
          arguments: {
            action: 'send_message',
            agent_id: 'agent-test',
            message: row.name,
          },
        },
      },
    },
    createdAt: row.startedAt,
    updatedAt: row.startedAt,
  };
  await storage.put('tasks', `task:${task.id}`, task);
  const run: TaskRunDetail = {
    id: row.runId,
    taskId: row.id,
    status: 'running',
    startedAt: row.startedAt,
    chatSessionId: row.sessionId,
    logs: [],
  };
  await runtime.enqueue({
    runId: run.id,
    taskId: task.id,
    sessionId: row.sessionId,
    triggerKind: 'time',
    triggerKey: `time:${run.id}`,
  });
  await runtime.claim(run.id, 'current-owner', 60_000);
  await runtime.attachProvider(run.id, 'current-owner', 57460, row.sessionId);
  await runtime.markRunning(run.id, 'current-owner');
  await service.recordTaskRun(task.id, run);
  return { row, task, run };
}
async function reply(index = 0) {
  const seeded = await seed(index);
  // Use the exact scheduler producer without starting scheduler timers/providers.
  const scheduler = Object.assign(Object.create(TaskSchedulerService.prototype), {
    taskService: service,
    durableRuntime: runtime,
    leaseOwnerId: 'current-owner',
  });
  const result = await scheduler.recordUserHandoffRunningTaskRun(
    seeded.task,
    seeded.run,
    {
      type: 'handoff',
      action: 'respond_to_user',
      responseIntent: 'reply',
      timestamp: seeded.row.repliedAt,
    },
    new Date(seeded.row.repliedAt)
  );
  expect(result).toBe('pending');
  return seeded;
}

async function toolList(args: Record<string, unknown> = {}) {
  container.registerInstance(FileStorageManager, storage);
  const tool = new TaskTool(service, {} as any);
  return (await tool.listTasks({ action: 'list', limit: 100, ...args }))._meta.result;
}

describe('exact scheduler producer → SQLite → task get/list → task row', () => {
  it.each([0, 1])(
    'renders affected ordinary reply row %i without changing lifecycle, schedule or history',
    async index => {
      const { task, run } = await reply(index);
      const beforeTask = await storage.get('tasks', `task:${task.id}`);
      const beforeRun = await storage.get(`task-runs/${task.id}`, `run:${run.id}`);
      const beforeNative = await runtime.get(run.id);
      const writes = jest.spyOn(storage, 'put');
      const native = jest.spyOn(storage, 'taskRuntime');
      const detail = await service.getTask(task.id);
      const fast = await service.listTasks({ includeLatestRuns: false, includeFastRunState: true });
      const full = await service.listTasks();
      for (const projected of [
        detail,
        fast.find((t: Task) => t.id === task.id),
        full.find((t: Task) => t.id === task.id),
      ]) {
        expect(renderRow(projected)).toContain('aria-label="Awaiting reply"');
        expect(projected).toMatchObject({
          status: 'active',
          latestRunId: run.id,
          latestRunStatus: 'running',
          latestRunExecution: { runId: run.id, state: 'paused', reason: 'reply', isActive: false },
        });
        expect(projected.trigger).toEqual(task.trigger);
        expect(projected.nextRunAt).toBe(task.nextRunAt);
        expect(getTaskStatusBucket(toSummary(projected))).toBe('active');
        expect(isTaskRunActive(toSummary(projected))).toBe(false);
        expect(renderRow(projected)).toContain('aria-label="Awaiting reply"');
        expect(renderRow(projected)).toContain('>Awaiting reply<');
        expect(renderRow(projected)).not.toContain('animate-spin');
        expect(summarizeTaskForNavigation(projected).latestRunExecution).toEqual(
          projected.latestRunExecution
        );
      }
      rememberProof(
        index === 0
          ? 'Ordinary reply: Standard Sprint'
          : 'Ordinary reply: scheduled four-minute report',
        detail
      );
      expect(writes).not.toHaveBeenCalled();
      expect(native.mock.calls.every(([action]) => action === 'run.get-execution')).toBe(true);
      expect(await storage.get('tasks', `task:${task.id}`)).toEqual(beforeTask);
      expect(await storage.get(`task-runs/${task.id}`, `run:${run.id}`)).toEqual(beforeRun);
      expect(await runtime.get(run.id)).toEqual(beforeNative);
    }
  );

  it('keeps an explicit user pause above a retained reply event', async () => {
    const { task, run } = await reply();
    await service.updateTask(task.id, { status: 'paused' });
    await runtime.pauseTask(task.id);
    const projected = await service.getTask(task.id);
    expect(projected.latestRunExecution).toMatchObject({
      state: 'paused',
      reason: 'Paused by user',
      isActive: false,
    });
    expect(renderRow(projected)).toContain('aria-label="Paused"');
    expect(renderRow(projected)).not.toContain('Awaiting reply');
    expect(getTaskStatusBucket(toSummary(projected))).toBe('paused');
    expect((await runtime.get(run.id)).state).toBe('paused');
    rememberProof('Explicit user pause: Paused', projected);
  });

  it('retains a reply pause after a priority-only update', async () => {
    const { task, run } = await reply();
    const [evidence] = await runtime.getExecutionRuns([run.id]);
    await storage.taskRuntime('run.set-priority', {
      runId: run.id,
      priority: 0,
      now: evidence.pauseCreatedAt + 1,
    });
    const projected = await service.getTask(task.id);
    expect(projected.latestRunExecution.reason).toBe('reply');
    expect(renderRow(projected)).toContain('aria-label="Awaiting reply"');
  });

  it('rejects a reply event from before an explicit resumption', async () => {
    const { task, run } = await reply();
    const [evidence] = await runtime.getExecutionRuns([run.id]);
    const resumedAt = evidence.pauseCreatedAt + 1;
    await storage.taskRuntime('run.resume', {
      runId: run.id,
      availableAt: resumedAt,
      now: resumedAt,
    });
    await runtime.claim(run.id, 'new-owner', 60_000);
    await runtime.markRunning(run.id, 'new-owner');
    await runtime.pause(run.id, 'new-owner');
    const projected = await service.getTask(task.id);
    expect(projected.latestRunExecution.reason).not.toBe('reply');
    expect(renderRow(projected)).not.toContain('Awaiting reply');
  });

  it('shows current active owner evidence and refreshes cached list execution after a reply', async () => {
    const { task, run } = await seed();
    const options = { includeLatestRuns: false, includeFastRunState: true };
    const active = (await service.listTasks(options)).find((t: Task) => t.id === task.id);
    expect(active.latestRunExecution).toMatchObject({ state: 'running', isActive: true });
    expect(isTaskRunActive(toSummary(active))).toBe(true);
    expect(renderRow(active)).toContain('aria-label="In Progress"');
    expect(renderRow(active)).toContain('animate-spin');
    rememberProof('Current owner and valid lease: In Progress', active);
    await runtime.pause(run.id, 'current-owner');
    await runtime.appendEvent({
      runId: run.id,
      type: 'run.paused_for_input',
      idempotencyKey: 'cached-reply',
      payload: { taskId: task.id, sessionId: affected[0].sessionId, terminalReason: 'reply' },
    });
    const cached = (await service.listTasks(options)).find((t: Task) => t.id === task.id);
    expect(renderRow(cached)).toContain('aria-label="Awaiting reply"');
    expect(cached.latestRunStatus).toBe('running');
    // A retained PID cannot keep the spinner active after owner/lease release.
    expect((await runtime.get(run.id)).providerPid).toBe(57460);
    expect(isTaskRunActive(toSummary(cached))).toBe(false);
  });

  it.each(['completed', 'cancelled'])(
    'preserves canonical terminal resolution %s above reply evidence',
    async resolution => {
      const { task, run } = await reply();
      await service.updateTask(task.id, { status: 'completed', resolution });
      const beforeRun = await storage.get(`task-runs/${task.id}`, `run:${run.id}`);
      const projected = await service.getTask(task.id);
      expect(projected.resolution).toBe(resolution);
      expect(projected.latestRunStatus).toBe(
        resolution === 'completed' ? 'succeeded' : 'cancelled'
      );
      expect(renderRow(projected)).toContain('aria-label="Completed"');
      expect(renderRow(projected)).not.toContain('Awaiting reply');
      expect(isTaskRunActive(toSummary(projected))).toBe(false);
      expect(await storage.get(`task-runs/${task.id}`, `run:${run.id}`)).toEqual(beforeRun);
      rememberProof(`Terminal task resolution: ${resolution}`, projected);
    }
  );

  it.each(['wrong-task', 'wrong-session', 'old-event', 'no-event', 'wait-reason'])(
    'rejects misleading reply evidence: %s',
    async variant => {
      const { task, run } = await seed();
      if (variant === 'wait-reason') {
        await runtime.pauseUntil({
          runId: run.id,
          ownerId: 'current-owner',
          reason: 'Resource busy',
          condition: {},
        });
      } else await runtime.pause(run.id, 'current-owner');
      if (variant !== 'no-event')
        await storage.taskRuntime('event.append', {
          runId: run.id,
          type: 'run.paused_for_input',
          idempotencyKey: variant,
          now: variant === 'old-event' ? 1 : Date.now(),
          payload: {
            taskId: variant === 'wrong-task' ? 'other' : task.id,
            sessionId: variant === 'wrong-session' ? 'other' : affected[0].sessionId,
            terminalReason: 'reply',
          },
        });
      const projected = await service.getTask(task.id);
      expect(projected.latestRunExecution.reason).not.toBe('reply');
      expect(renderRow(projected)).not.toContain('Awaiting reply');
    }
  );

  it('does not claim active execution from an expired lease or missing native run', async () => {
    const { task, run } = await seed();
    await storage.taskRuntime('run.heartbeat', {
      runId: run.id,
      ownerId: 'current-owner',
      now: 1,
      expiresAt: 2,
    });
    const projected = await service.getTask(task.id);
    expect(projected.latestRunExecution.isActive).toBe(false);
    expect(renderRow(projected)).toContain('Execution unavailable');
    await service.recordTaskRun(task.id, {
      ...run,
      id: 'missing-native',
      startedAt: '2026-10-03T10:00:00.000Z',
    });
    expect((await service.getTask(task.id)).latestRunExecution).toMatchObject({
      state: 'unavailable',
      isActive: false,
    });
  });

  it.each(['taskId', 'sessionId'])('rejects a native row with a mismatched %s', async field => {
    const { task } = await seed();
    const evidence = await runtime.getExecutionRuns([affected[0].runId]);
    const getEvidence = jest.spyOn(DurableTaskRuntimeStore.prototype, 'getExecutionRuns');
    getEvidence.mockResolvedValue([
      { ...evidence[0], run: { ...evidence[0].run, [field]: 'other' } },
    ]);
    const projected = await service.getTask(task.id);
    expect(projected.latestRunExecution).toMatchObject({ state: 'unavailable', isActive: false });
  });

  it('bounds native enrichment to exact batches of 100 and excludes unrelated rows', async () => {
    const { task, run } = await seed();
    const reads = jest.spyOn(storage, 'taskRuntime');
    const tasks = Array.from({ length: 201 }, (_, index) => ({
      ...task,
      latestRunId: index === 0 ? run.id : `missing-${index}`,
    }));
    const projected = await (service as any).attachExecutionStates(tasks);
    const batches = reads.mock.calls.filter(([action]) => action === 'run.get-execution');
    expect(batches.map(([, payload]) => (payload as { runIds: string[] }).runIds.length)).toEqual([
      100, 100, 1,
    ]);
    expect(projected[0].latestRunExecution.isActive).toBe(true);
    expect(projected[200].latestRunExecution.state).toBe('unavailable');
    await expect(
      runtime.getExecutionRuns(Array.from({ length: 101 }, (_, i) => String(i)))
    ).rejects.toThrow('100 exact runs');
  });
});

describe('production p1_task list consumer → shared task row', () => {
  it.each([0, 1])(
    'projects affected ordinary reply %i through board and navigation pages',
    async index => {
      const { task, run } = await reply(index);
      const beforeTask = await storage.get('tasks', `task:${task.id}`);
      const beforeRun = await storage.get(`task-runs/${task.id}`, `run:${run.id}`);
      const beforeNative = await runtime.get(run.id);
      const writes = jest.spyOn(storage, 'put');
      const readOptions = jest.spyOn(service, 'listTasks');
      const fullRuns = jest.spyOn(service as any, 'listTaskRunsForCanonicalTaskId');
      const sessionMetadata = jest.spyOn(service as any, 'attachSessionTodoSummary');
      for (const summary_only of [false, true]) {
        const result = await toolList({ prioritize_actionable: true, summary_only });
        const listed = result.tasks.find((candidate: Task) => candidate.id === task.id);
        expect(listed.latestRunExecution).toMatchObject({
          runId: run.id,
          state: 'paused',
          reason: 'reply',
          isActive: false,
        });
        expect(renderRow(listed)).toContain('aria-label="Awaiting reply"');
        expect(renderRow(listed)).not.toContain('animate-spin');
        expect(listed.latestRunStatus).toBe('running');
        expect(listed.status).toBe('active');
        if (!summary_only) {
          expect(listed.trigger).toEqual(task.trigger);
          expect(listed.nextRunAt).toBe(task.nextRunAt);
          rememberProof(`Production p1_task list: ${task.name}`, listed);
        }
      }
      expect(readOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          includeLatestRuns: false,
          includeFastRunState: false,
          includeSessionMetadata: false,
        })
      );
      expect(fullRuns).not.toHaveBeenCalled();
      expect(sessionMetadata).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
      expect(await storage.get('tasks', `task:${task.id}`)).toEqual(beforeTask);
      expect(await storage.get(`task-runs/${task.id}`, `run:${run.id}`)).toEqual(beforeRun);
      expect(await runtime.get(run.id)).toEqual(beforeNative);
    }
  );

  it('projects a valid owner through board and navigation pages, then refreshes after reply', async () => {
    const { task, run } = await seed();
    for (const summary_only of [false, true]) {
      const result = await toolList({ prioritize_actionable: true, summary_only });
      const listed = result.tasks.find((candidate: Task) => candidate.id === task.id);
      expect(listed.latestRunExecution).toMatchObject({
        runId: run.id,
        state: 'running',
        isActive: true,
      });
      expect(renderRow(listed)).toContain('aria-label="In Progress"');
      expect(renderRow(listed)).toContain('animate-spin');
      if (!summary_only) rememberProof('Production p1_task list: current owner', listed);
    }
    await runtime.pause(run.id, 'current-owner');
    await runtime.appendEvent({
      runId: run.id,
      type: 'run.paused_for_input',
      idempotencyKey: 'production-cache-reply',
      payload: { taskId: task.id, sessionId: affected[0].sessionId, terminalReason: 'reply' },
    });
    const listed = (await toolList()).tasks.find((candidate: Task) => candidate.id === task.id);
    expect(renderRow(listed)).toContain('aria-label="Awaiting reply"');
    expect(renderRow(listed)).not.toContain('animate-spin');
    rememberProof('Production p1_task list: same run after reply', listed);
  });

  it('reads only authorized paginated run identities and keeps catalogue hydration disabled', async () => {
    await reply(0);
    await reply(1);
    const summaries = jest.spyOn(DurableTaskRuntimeStore.prototype, 'getLatestRunSummaries');
    const fullRuns = jest.spyOn(service as any, 'listTaskRunsForCanonicalTaskId');
    const result = await toolList({ search: 'Standard Sprint', limit: 1 });
    expect(result.tasks).toHaveLength(1);
    expect(summaries).toHaveBeenCalledTimes(1);
    expect(summaries).toHaveBeenCalledWith([affected[0].id]);
    expect(fullRuns).not.toHaveBeenCalled();
    await expect(
      runtime.getLatestRunSummaries(Array.from({ length: 101 }, (_, i) => String(i)))
    ).rejects.toThrow('100 exact tasks');
  });
});

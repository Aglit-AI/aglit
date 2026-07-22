/// <reference types="jest" />

import 'reflect-metadata';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { ReadableStream } from 'node:stream/web';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

jest.mock('sharp', () =>
  jest.fn((data?: Buffer) => ({
    metadata: jest.fn(async () => ({ width: 1, height: 1 })),
    toFormat: jest.fn(() => ({
      toBuffer: jest.fn(async () => data ?? Buffer.alloc(0)),
    })),
  }))
);

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TaskSchedulerService } =
  require('./task-scheduler-service') as typeof import('./task-scheduler-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const chatOrchestratorModule =
  require('../chat/chat-orchestrator-service') as typeof import('../chat/chat-orchestrator-service');

const createService = () => {
  const service = Object.create(TaskSchedulerService.prototype) as any;
  service.taskService = {
    listTasks: jest.fn(async () => []),
    listTaskRuns: jest.fn(async () => []),
  };
  service.readActiveTaskSessionIdentityKeys = jest.fn((sessionId: string) => new Set([sessionId]));
  service.getTaskIdentityKeys = jest.fn((task: { id: string }) => new Set([task.id]));
  service.hasUnresolvedTodosForSession = jest.fn(() => false);
  service.readTaskRunTodosUnresolved = jest.fn(() => false);
  service.readTaskRunUserHandoff = jest.fn(() => null);
  return service;
};

describe('priority task admission', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('orders runnable P0 work before older lower-priority work deterministically', () => {
    const service = createService();
    const now = new Date('2026-07-22T12:00:00.000Z');
    const tasks = [
      {
        id: 'p2-old',
        priority: 'p2',
        nextRunAt: '2026-07-22T11:00:00.000Z',
        createdAt: '2026-07-01T00:00:00.000Z',
      },
      {
        id: 'p0-new',
        priority: 'p0',
        nextRunAt: '2026-07-22T11:59:00.000Z',
        createdAt: '2026-07-22T00:00:00.000Z',
      },
      {
        id: 'p1-middle',
        priority: 'p1',
        nextRunAt: '2026-07-22T11:30:00.000Z',
        createdAt: '2026-07-15T00:00:00.000Z',
      },
    ] as any[];

    expect(service.sortTasksForScheduling(tasks, now).map((task: { id: string }) => task.id)).toEqual([
      'p0-new',
      'p1-middle',
      'p2-old',
    ]);
  });

  it('never reclaims a lower-priority provider with an unresolved running run', async () => {
    const service = createService();
    const p0Task = { id: 'p0-task', priority: 'p0' } as any;
    const runningTask = { id: 'running-p2', priority: 'p2' } as any;
    service.taskService.listTasks.mockResolvedValue([runningTask]);
    service.taskService.listTaskRuns.mockResolvedValue([
      {
        id: 'run-p2',
        taskId: runningTask.id,
        status: 'running',
        startedAt: '2026-07-22T11:00:00.000Z',
      },
    ]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([
      {
        streamId: 'stream-running-p2',
        sessionId: runningTask.id,
        status: 'active',
        lastActivity: Date.now(),
        awaitingUserMessage: false,
        hasPendingApproval: false,
        pausedByUser: false,
      } as any,
    ]);
    jest.spyOn(chatOrchestratorModule, 'getActiveToolCount').mockReturnValue(0);
    const stopSpy = jest
      .spyOn(chatOrchestratorModule, 'coldStopPersistedProviderInvocation')
      .mockReturnValue(true);

    await expect(service.reclaimCapacityForP0(p0Task)).resolves.toBeNull();
    expect(stopSpy).not.toHaveBeenCalled();
  });

  it('reclaims exactly one deterministic non-executing lower-priority owner', async () => {
    const service = createService();
    const p0Task = { id: 'p0-task', priority: 'p0' } as any;
    const p1Task = { id: 'p1-terminal', priority: 'p1' } as any;
    const p2Task = { id: 'p2-terminal', priority: 'p2' } as any;
    service.taskService.listTasks.mockResolvedValue([p1Task, p2Task]);
    service.taskService.listTaskRuns.mockImplementation(async (taskId: string) => [
      {
        id: `run-${taskId}`,
        taskId,
        status: 'succeeded',
        startedAt: '2026-07-22T10:00:00.000Z',
        finishedAt: '2026-07-22T10:05:00.000Z',
      },
    ]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([
      {
        streamId: 'stream-p1',
        sessionId: p1Task.id,
        status: 'active',
        lastActivity: 200,
        awaitingUserMessage: false,
        hasPendingApproval: false,
        pausedByUser: false,
      } as any,
      {
        streamId: 'stream-p2',
        sessionId: p2Task.id,
        status: 'active',
        lastActivity: 300,
        awaitingUserMessage: false,
        hasPendingApproval: false,
        pausedByUser: false,
      } as any,
    ]);
    jest.spyOn(chatOrchestratorModule, 'getActiveToolCount').mockReturnValue(0);
    const stopSpy = jest
      .spyOn(chatOrchestratorModule, 'coldStopPersistedProviderInvocation')
      .mockReturnValue(true);

    await expect(service.reclaimCapacityForP0(p0Task)).resolves.toEqual({
      taskId: p2Task.id,
      sessionId: p2Task.id,
      priority: 'p2',
    });
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(stopSpy).toHaveBeenCalledWith('stream-p2', { markSessionCancelled: false });
  });
});

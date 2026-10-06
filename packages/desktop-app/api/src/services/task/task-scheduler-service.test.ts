/// <reference types="jest" />

import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import path from 'path';
import type { TaskSchedulerService as TaskSchedulerServiceType } from './task-scheduler-service';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

jest.mock('sharp', () => {
  return jest.fn((data?: Buffer) => ({
    metadata: jest.fn(async () => ({ width: 1, height: 1 })),
    toFormat: jest.fn(() => ({
      toBuffer: jest.fn(async () => data ?? Buffer.alloc(0)),
    })),
  }));
});

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TaskSchedulerService, extractLiveProviderSessionIds, readActiveHeavyDeployLease } =
  require('./task-scheduler-service') as typeof import('./task-scheduler-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const chatOrchestratorModule =
  require('../chat/chat-orchestrator-service') as typeof import('../chat/chat-orchestrator-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const chatHistoryModule =
  require('../chat/chat-history-service') as typeof import('../chat/chat-history-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PathManager } =
  require('../../utils/path-manager') as typeof import('../../utils/path-manager');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { container } = require('tsyringe') as typeof import('tsyringe');

type PrivateTaskSchedulerService = {
  triggerWebhookEvent: TaskSchedulerServiceType['triggerWebhookEvent'];
  runTaskNow: TaskSchedulerServiceType['runTaskNow'];
  requestCancel: TaskSchedulerServiceType['requestCancel'];
  stopTaskForTerminalStatus: TaskSchedulerServiceType['stopTaskForTerminalStatus'];
  toolsProviderService: {
    executeTool: jest.Mock;
  };
  taskService: {
    listTasks: jest.Mock;
    getTask: jest.Mock;
    getTaskRun?: jest.Mock;
    getTaskForExecution: jest.Mock;
    updateTask: jest.Mock;
    listTaskRuns: jest.Mock;
    recordTaskRun: jest.Mock;
    getIncompleteDependencyIds: jest.Mock;
    getProcessedEmailMessageIds: jest.Mock;
    getConsumedEmailMessageIds: jest.Mock;
    markEmailMessageProcessed: jest.Mock;
    markEmailMessageConsumed: jest.Mock;
  };
  pendingUserMessageService: {
    hasWaiter: jest.Mock;
    queue: jest.Mock;
    discardMatching: jest.Mock;
  };
  slackRelayService: {
    parseInboundMessage: jest.Mock;
    resolveSessionForInbound: jest.Mock;
    bindInboundToSession: jest.Mock;
    buildChatPromptForInbound: jest.Mock;
  };
  emailRelayService: {
    parseInboundMessage: jest.Mock;
    resolveSessionForInbound: jest.Mock;
    resolveAgentIdForSession: jest.Mock;
    resolvePreferredAgentIdForInbound: jest.Mock;
    bindInboundToSession: jest.Mock;
    transferSessionRelayTarget: jest.Mock;
    buildChatPromptForInbound: jest.Mock;
    downloadInboundAttachments: jest.Mock;
    listInboundMessages: jest.Mock;
    toWebhookEvent: jest.Mock;
    resolveMailboxIdentity: jest.Mock;
    evaluateAccessPolicyForInbound: jest.Mock;
    postDeniedAccessReply: jest.Mock;
  };
  appendLog: jest.Mock;
  ensureNotCancelled(taskId: string): void;
  reconcileOrphanedRunningRunCancellation(task: any): Promise<boolean>;
};

describe('cross-generation task process discovery', () => {
  it('closes a todo-completed task run after an ordinary audited reply', async () => {
    const service = createService() as any;
    const task = { id: 'todo-completed-task', name: 'Finish checklist', status: 'completed', resolution: 'completed', trigger: [] };
    const run = { id: 'todo-completed-run', taskId: task.id, status: 'running', startedAt: '2026-10-05T00:00:00Z' };
    const result = await service.recordUserHandoffRunningTaskRun(task, run, {
      type: 'handoff', action: 'respond_to_user', responseIntent: 'reply',
    }, new Date('2026-10-05T01:00:00Z'));
    expect(result).toBe('completed');
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(task.id,
      expect.objectContaining({ id: run.id, status: 'succeeded' }));
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id,
      expect.objectContaining({ status: 'completed', nextRunAt: null }));
  });

  it('projects a verified running provider over a pending persisted run', async () => {
    const service = createService() as any;
    const run = {
      id: 'run-live-pending',
      taskId: 'task-live-pending',
      sessionId: 'session-live-pending',
      state: 'running',
      providerPid: 12345,
    };
    const task = { id: run.taskId, name: 'Live task', status: 'active' };
    const persistedRun = {
      id: run.id,
      taskId: run.taskId,
      chatSessionId: run.sessionId,
      status: 'pending',
      startedAt: '2026-10-01T00:00:00.000Z',
    };
    service.taskService.getTaskForExecution.mockResolvedValue(task);
    service.taskService.getTaskRun = jest.fn(async () => persistedRun);

    await service.reconcileLiveProviderPersistedRun(run);

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ id: run.id, status: 'running' })
    );
  });

  it('does not project a pending run before its durable provider is running', async () => {
    const service = createService() as any;
    const run = {
      id: 'run-starting-pending',
      taskId: 'task-starting-pending',
      sessionId: 'session-starting-pending',
      state: 'starting',
      providerPid: 12345,
    };
    service.taskService.getTaskForExecution.mockResolvedValue({ id: run.taskId, status: 'active' });
    service.taskService.getTaskRun = jest.fn(async () => ({
      id: run.id,
      taskId: run.taskId,
      status: 'pending',
      startedAt: '2026-10-01T00:00:00.000Z',
    }));

    await service.reconcileLiveProviderPersistedRun(run);

    expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
  });

  it('does not restart an audited reply handoff after its provider lease expires', async () => {
    const service = createService() as any;
    const run = {
      id: 'run-awaiting-reply',
      taskId: 'task-awaiting-reply',
      sessionId: 'session-awaiting-reply',
      state: 'waiting',
      attempt: 2,
      priority: 'p0',
      ownerId: null,
      providerPid: null,
      enqueuedAt: Date.now() - 60_000,
      updatedAt: Date.now(),
    };
    const task = { id: run.taskId, name: 'Await reply', status: 'active', trigger: [] };
    const persistedRun = {
      id: run.id,
      status: 'running',
      chatSessionId: run.sessionId,
      startedAt: '2026-10-01T00:00:00.000Z',
    };
    service.leaseOwnerId = 'scheduler-owner';
    service.dependencyBlockedDurableRunIds = new Set();
    service.includeFailedDurableRecoveryCandidates = false;
    service.listLocalRecoveryCandidates = jest.fn(async () => [run]);
    service.rebindRecoveredDelegatedChatSession = jest.fn(async () => run);
    service.updateDurableRecoveryProjection = jest.fn();
    service.taskService.getTask.mockResolvedValue(task);
    service.taskService.getTaskRun = jest.fn(async () => persistedRun);
    service.readTaskRunUserHandoffState = jest.fn(() => ({
      handoff: {
        action: 'respond_to_user',
        responseIntent: 'reply',
        timestamp: '2026-10-01T00:01:00.000Z',
      },
      latestUserMessageAtMs: Date.parse('2026-10-01T00:00:00.000Z'),
    }));
    service.durableRuntime.get = jest.fn(async () => run);
    service.durableRuntime.setState = jest.fn(async (_runId: string, state: string) => {
      run.state = state;
      return true;
    });
    service.durableRuntime.appendEvent = jest.fn(async () => ({}));
    service.restartRecoveredTaskProvider = jest.fn();

    await service.reconcileRecoveredDurableRuns();

    expect(run.state).toBe('paused');
    expect(service.durableRuntime.setState).toHaveBeenCalledWith(run.id, 'paused');
    expect(service.restartRecoveredTaskProvider).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ id: run.id, status: 'running' })
    );
    expect(service.taskService.updateTask).not.toHaveBeenCalled();
  });

  it('claims an awaiting-reply run only once for an explicit session continuation', async () => {
    const service = createService() as any;
    const task = { id: 'task-awaiting-reply', status: 'active' };
    const run = {
      id: 'run-awaiting-reply',
      taskId: task.id,
      sessionId: 'session-awaiting-reply',
      state: 'paused',
    };
    const waitingRun = { ...run, state: 'waiting' };
    let activeRun: Record<string, unknown> | null = null;
    service.leaseOwnerId = 'scheduler-owner';
    service.taskService.getTask.mockResolvedValue(task);
    service.durableRuntime.getActiveBySessionId = jest.fn(async () => activeRun);
    service.durableRuntime.getResumableBySessionId = jest.fn(async () => run);
    service.resumeTaskRun = jest.fn(async () => waitingRun);
    service.durableRuntime.claim = jest.fn(async () => {
      activeRun = {
        ...waitingRun,
        state: 'starting',
        ownerId: service.leaseOwnerId,
        leaseExpiresAt: Date.now() + 60_000,
        providerPid: null,
      };
      return activeRun;
    });

    const first = await service.resumePausedTaskRunForSession(run.sessionId);
    const second = await service.resumePausedTaskRunForSession(run.sessionId);

    expect(first).toEqual({ taskId: task.id, runId: run.id, ownerId: service.leaseOwnerId });
    expect(second).toEqual(first);
    expect(service.resumeTaskRun).toHaveBeenCalledTimes(1);
    expect(service.durableRuntime.claim).toHaveBeenCalledTimes(1);
    expect(service.taskService.updateTask).not.toHaveBeenCalled();
  });

  it('counts MCP sidecars because provider commands do not carry the Aglit session id', () => {
    const output = [
      '/Applications/Aglit AI.app/node mcp-stdio-server.js --agent-id aglit-agle-agent --session-id 11111111-1111-4111-8111-111111111111',
      '/Applications/Aglit AI.app/codex exec --model gpt-5.6',
      '/Applications/Aglit AI.app/node unrelated.js --session-id ignored-session',
    ].join('\n');

    expect(Array.from(extractLiveProviderSessionIds(output))).toEqual([
      '11111111-1111-4111-8111-111111111111',
    ]);
  });

  it('supports non-UUID task session ids used by migrated tasks', () => {
    const output =
      '/Applications/Aglit AI.app/node mcp-stdio-server.js --session-id task-recovery-session-1';

    expect(Array.from(extractLiveProviderSessionIds(output))).toEqual(['task-recovery-session-1']);
  });

  it('recognizes task sessions owned by any registered agent', () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-agent-session-'));
    const sessionId = 'root-agent-task-session';
    const sessionPath = path.join(tempUserData, 'agents', 'root-agent', 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ taskId: 'task-root-agent', ticketId: 'AGLE-1814' })
    );
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);

    try {
      expect((service as any).isScheduledTaskSession(sessionId)).toBe(true);
      expect(Array.from((service as any).readActiveTaskSessionIdentityKeys(sessionId))).toEqual([
        'task-root-agent',
        'AGLE-1814',
      ]);
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });

  it('deduplicates provider restart requests for one durable recovery transition', () => {
    const service = createService();
    const task = { id: 'task-restart-dedupe' } as any;
    const run = { id: 'run-restart-dedupe', attempt: 2, updatedAt: 1234 } as any;
    const first = (service as any).getRecoveredTaskProviderRestartEventKey(task, run);
    const second = (service as any).getRecoveredTaskProviderRestartEventKey(task, run);

    expect(first).toBe(second);
    expect(first).toContain('run-restart-dedupe:provider-restart-requested:');
    expect(first).toContain(':attempt-2');
    expect(first).toContain(':recovery-1234');
    expect(
      (service as any).getRecoveredTaskProviderRestartEventKey(task, {
        ...run,
        attempt: 3,
      })
    ).not.toBe(first);
    expect(
      (service as any).getRecoveredTaskProviderRestartEventKey(task, {
        ...run,
        updatedAt: 5678,
      })
    ).not.toBe(first);
  });

  it('launches a provider directly for a providerless recovered run without queuing continue', async () => {
    const service = createService() as any;
    const task = {
      id: 'task-direct-recovery',
      name: 'Finish task recovery',
      ticketId: 'AGLE-2001',
      status: 'active',
      trigger: [],
      sequence: {
        tool: {
          type: 'call-tool',
          config: { toolId: 'p1_chat', agentId: 'root-agent' },
        },
      },
    };
    const run = {
      id: 'run-direct-recovery',
      taskId: task.id,
      sessionId: 'session-direct-recovery',
      state: 'starting',
      ownerId: 'recovery-owner',
      providerPid: null,
      attempt: 7,
      updatedAt: Date.now(),
    };
    const invokeSpy = jest.spyOn(chatOrchestratorModule, 'invokeSession').mockResolvedValue(true);
    service.leaseOwnerId = 'recovery-owner';
    service.prepareRecoveredTaskProviderSession = jest.fn(async () => {});
    service.isManagedProviderProcessAlive = jest.fn((pid: number) => pid === 424_242);
    service.durableRuntime = {
      getEvent: jest.fn(async () => null),
      appendEvent: jest.fn(async () => ({})),
      get: jest.fn(async () => ({ ...run, providerPid: 424_242 })),
    };

    await expect(service.restartRecoveredTaskProvider(task, run)).resolves.toEqual({
      providerPid: 424_242,
      dispatched: true,
    });

    expect(invokeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'root-agent',
        sessionId: run.sessionId,
        isRecoverySession: true,
        suppressUserMessageLog: true,
        recordUserMessage: false,
        taskRunIdentity: {
          taskId: task.id,
          runId: run.id,
          ownerId: 'recovery-owner',
        },
      })
    );
    expect(invokeSpy.mock.calls[0]?.[0].query).toContain('Finish task recovery (AGLE-2001)');
    expect(invokeSpy.mock.calls[0]?.[0].query).toContain('reconcile the current task board');
    expect(invokeSpy.mock.calls[0]?.[0].query).toContain('fetch and compare upstream Git state');
    expect(invokeSpy.mock.calls[0]?.[0].query.toLowerCase()).not.toBe('continue');
    expect(service.toolsProviderService.executeTool).not.toHaveBeenCalled();
    expect(service.pendingUserMessageService.queue).not.toHaveBeenCalled();
  });

  it('does not launch a second provider while the recovery event is pending', async () => {
    const service = createService() as any;
    const task = {
      id: 'task-pending-recovery',
      sequence: {
        tool: {
          type: 'call-tool',
          config: { toolId: 'p1_chat', agentId: 'root-agent' },
        },
      },
    };
    const run = {
      id: 'run-pending-recovery',
      taskId: task.id,
      sessionId: 'session-pending-recovery',
      state: 'starting',
      providerPid: null,
      attempt: 3,
      updatedAt: Date.now(),
    };
    const invokeSpy = jest.spyOn(chatOrchestratorModule, 'invokeSession').mockResolvedValue(true);
    service.prepareRecoveredTaskProviderSession = jest.fn(async () => {});
    service.durableRuntime = {
      getEvent: jest.fn(async () => ({ type: 'run.provider_restart_requested' })),
    };

    await expect(service.restartRecoveredTaskProvider(task, run)).resolves.toEqual({
      providerPid: null,
      dispatched: false,
    });
    expect(invokeSpy).not.toHaveBeenCalled();
    expect(service.toolsProviderService.executeTool).not.toHaveBeenCalled();
  });

  it('restores and continues a missing durable run in its existing session', async () => {
    const service = createService() as any;
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-failed-continuation-'));
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const task = {
      id: 'task-failed-continuation',
      name: 'Recover notification validation',
      status: 'paused',
      sequence: {
        tool: {
          config: {
            agentId: 'aglit-agle-agent',
          },
        },
      },
    } as any;
    const failedRun = {
      id: 'run-failed-continuation',
      taskId: task.id,
      sessionId: 'session-failed-continuation',
      state: 'failed',
      updatedAt: Date.now(),
    } as any;
    const persistedRun = {
      id: failedRun.id,
      taskId: task.id,
      chatSessionId: failedRun.sessionId,
      startedAt: new Date(Date.now() - 1_000).toISOString(),
      finishedAt: new Date().toISOString(),
      status: 'failed',
      summary: 'Timed out waiting for final response',
      errorDetails: 'Timed out waiting for final response',
      logs: [],
    } as any;

    service.leaseOwnerId = 'test-owner';
    service.pendingUserMessageService.discardMatching = jest.fn();
    service.taskService.listTaskRuns.mockResolvedValue([persistedRun]);
    service.taskService.getTaskRun = jest.fn(async () => persistedRun);
    service.taskService.recordTaskRun.mockImplementation(async (_taskId: string, run: any) => run);
    let durableState: string | null = null;
    service.taskRunEnqueue = {
      enqueue: jest.fn(async () => {
        durableState = 'waiting';
        return {
          run: { ...failedRun, state: durableState },
          deduplicated: false,
        };
      }),
    };
    service.durableRuntime = {
      claim: jest.fn(async () => ({
        ...failedRun,
        state: 'running',
        ownerId: service.leaseOwnerId,
      })),
      list: jest.fn(async () => []),
      setState: jest.fn(async () => {
        durableState = 'paused';
        return true;
      }),
      resume: jest.fn(async () => {
        durableState = 'running';
        return true;
      }),
      get: jest.fn(async () =>
        durableState === null ? null : { ...failedRun, state: durableState }
      ),
    };
    service.toolsProviderService.executeTool.mockResolvedValue({ isError: false, content: [] });
    service.tick = jest.fn();
    const emitTaskChatReady = jest.spyOn(service, 'emitTaskChatReady').mockResolvedValue(undefined);

    try {
      await expect(
        service.continueTaskRun(task, {
          sessionId: failedRun.sessionId,
          runId: failedRun.id,
          message: 'Finish the existing validation.',
        })
      ).resolves.toEqual({
        runId: failedRun.id,
        sessionId: failedRun.sessionId,
        agentId: 'aglit-agle-agent',
      });
      expect(emitTaskChatReady).toHaveBeenCalledWith(
        task,
        expect.objectContaining({ runId: failedRun.id, sessionId: failedRun.sessionId }),
        'aglit-agle-agent',
        failedRun.sessionId,
        expect.any(String)
      );
      expect(service.durableRuntime.claim).toHaveBeenCalledWith(
        failedRun.id,
        service.leaseOwnerId,
        expect.any(Number)
      );
      expect(service.durableRuntime.list).not.toHaveBeenCalled();
      expect(service.taskRunEnqueue.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: task.id,
          runId: failedRun.id,
          sessionId: failedRun.sessionId,
          trigger: expect.objectContaining({
            key: `restored-continuation:${failedRun.id}`,
          }),
        })
      );
      expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
        task.id,
        expect.objectContaining({ id: failedRun.id, status: 'running' })
      );
      expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
        'p1_chat',
        expect.objectContaining({
          action: 'queue_message',
          session_id: failedRun.sessionId,
          resume_inactive_session: true,
        }),
        expect.objectContaining({
          sessionId: failedRun.sessionId,
          metadata: expect.objectContaining({
            taskId: task.id,
            taskRunId: failedRun.id,
            explicitTaskContinuation: true,
          }),
        })
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });

  it('requeues a providerless running row before dispatching an explicit continuation', async () => {
    const service = createService() as any;
    const task = {
      id: 'task-providerless-continuation',
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const run = {
      id: 'run-providerless-continuation',
      taskId: task.id,
      sessionId: 'session-providerless-continuation',
      state: 'running',
      providerPid: null,
      updatedAt: Date.now(),
    } as any;
    const persistedRun = {
      id: run.id,
      taskId: task.id,
      chatSessionId: run.sessionId,
      status: 'running',
    } as any;

    service.taskService.listTaskRuns.mockResolvedValue([persistedRun]);
    service.readPersistedProviderInvocationPid = jest.fn(() => null);
    service.leaseOwnerId = 'test-continuation-owner';
    service.durableRuntime = {
      get: jest
        .fn()
        .mockResolvedValueOnce(run)
        .mockResolvedValueOnce({ ...run, state: 'waiting' }),
      requeueProviderlessActiveRun: jest.fn(async () => true),
      claim: jest.fn(async () => ({
        ...run,
        state: 'starting',
        ownerId: service.leaseOwnerId,
      })),
    };
    service.toolsProviderService.executeTool.mockResolvedValue({ isError: false, content: [] });
    service.tick = jest.fn();

    await expect(
      service.continueTaskRun(task, {
        sessionId: run.sessionId,
        runId: run.id,
        message: 'Resume the exact run.',
      })
    ).resolves.toEqual({
      runId: run.id,
      sessionId: run.sessionId,
      agentId: 'aglit-agle-agent',
    });
    expect(service.durableRuntime.requeueProviderlessActiveRun).toHaveBeenCalledWith({
      runId: run.id,
      taskId: task.id,
      sessionId: run.sessionId,
    });
    expect(service.durableRuntime.claim).toHaveBeenCalledWith(
      run.id,
      service.leaseOwnerId,
      expect.any(Number)
    );
    expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'queue_message',
        session_id: run.sessionId,
        resume_inactive_session: true,
      }),
      expect.objectContaining({
        sessionId: run.sessionId,
        metadata: expect.objectContaining({
          taskId: task.id,
          taskRunId: run.id,
          taskRunOwnerId: service.leaseOwnerId,
          explicitTaskContinuation: true,
        }),
      })
    );
    expect(service.tick).toHaveBeenCalled();
  });

  it('requeues a dead persisted provider before dispatching an explicit continuation', async () => {
    const service = createService() as any;
    const task = {
      id: 'task-dead-provider-continuation',
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const run = {
      id: 'run-dead-provider-continuation',
      taskId: task.id,
      sessionId: 'session-dead-provider-continuation',
      state: 'starting',
      providerPid: 98765,
      updatedAt: Date.now(),
    } as any;

    service.taskService.listTaskRuns.mockResolvedValue([
      { id: run.id, taskId: task.id, chatSessionId: run.sessionId, status: 'running' },
    ]);
    service.readPersistedProviderInvocationPid = jest.fn(() => run.providerPid);
    service.isPersistedProviderInvocationAlive = jest.fn(() => false);
    service.isManagedProviderProcessAlive = jest.fn(() => false);
    service.leaseOwnerId = 'test-dead-provider-owner';
    service.durableRuntime = {
      get: jest
        .fn()
        .mockResolvedValueOnce(run)
        .mockResolvedValueOnce({ ...run, state: 'waiting', providerPid: null }),
      requeueDeadProviderRun: jest.fn(async () => true),
      requeueProviderlessActiveRun: jest.fn(async () => false),
      claim: jest.fn(async () => ({
        ...run,
        state: 'starting',
        providerPid: null,
        ownerId: service.leaseOwnerId,
      })),
    };
    service.toolsProviderService.executeTool.mockResolvedValue({ isError: false, content: [] });
    service.tick = jest.fn();

    await expect(
      service.continueTaskRun(task, {
        sessionId: run.sessionId,
        runId: run.id,
        message: 'Resume after the deployment interruption.',
      })
    ).resolves.toEqual({
      runId: run.id,
      sessionId: run.sessionId,
      agentId: 'aglit-agle-agent',
    });
    expect(service.durableRuntime.requeueDeadProviderRun).toHaveBeenCalledWith({
      runId: run.id,
      taskId: task.id,
      sessionId: run.sessionId,
      providerPid: run.providerPid,
    });
    expect(service.durableRuntime.claim).toHaveBeenCalledWith(
      run.id,
      service.leaseOwnerId,
      expect.any(Number)
    );
  });

  it.each(['waiting', 'running', 'starting'])(
    'keeps a %s continuation queued when provider capacity is full',
    async state => {
      const service = createService() as any;
      const task = {
        id: 'task-capacity-continuation',
        priority: 'p0',
        sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
      } as any;
      const run = {
        id: 'run-capacity-continuation',
        taskId: task.id,
        sessionId: 'session-capacity-continuation',
        state,
        providerPid: state === 'starting' ? 98765 : null,
      };
      service.taskService.listTaskRuns.mockResolvedValue([
        { id: run.id, taskId: task.id, chatSessionId: run.sessionId, status: 'running' },
      ]);
      service.readPersistedProviderInvocationPid = jest.fn(() => null);
      service.isPersistedProviderInvocationAlive = jest.fn(() => false);
      service.durableRuntime = {
        get: jest
          .fn()
          .mockResolvedValueOnce(run)
          .mockResolvedValue({ ...run, state: 'waiting', providerPid: null }),
        requeueDeadProviderRun: jest.fn(async () => true),
        requeueProviderlessActiveRun: jest.fn(async () => true),
        claim: jest.fn(),
      };
      jest.spyOn(chatOrchestratorModule, 'reserveAutomaticProviderStart').mockReturnValue({
        accepted: false,
        reason: 'capacity',
        activeCount: 2,
      } as any);
      service.toolsProviderService.executeTool.mockResolvedValue({ isError: false, content: [] });
      service.tick = jest.fn();
      await expect(
        service.continueTaskRun(task, {
          sessionId: run.sessionId,
          runId: run.id,
          message: 'Keep this exact follow-up.',
          author: { kind: 'agent', id: 'aglit-mike-agent', displayName: 'Mike' },
        })
      ).resolves.toEqual({ runId: run.id, sessionId: run.sessionId, agentId: 'aglit-agle-agent' });
      expect(service.durableRuntime.claim).not.toHaveBeenCalled();
      expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
      expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
        'p1_chat',
        expect.objectContaining({
          session_id: run.sessionId,
          message: 'Keep this exact follow-up.',
          resume_inactive_session: false,
        }),
        expect.objectContaining({
          metadata: { taskId: task.id, taskRunId: run.id, explicitTaskContinuation: true },
        })
      );
      expect(service.tick).toHaveBeenCalled();
      const { getTaskContinuationAuthor } = await import('../chat/task-continuation-author');
      const dispatchedContext = service.toolsProviderService.executeTool.mock.calls.at(-1)[2];
      expect(getTaskContinuationAuthor(dispatchedContext)).toEqual({
        kind: 'agent',
        id: 'aglit-mike-agent',
        displayName: 'Mike',
      });
      expect(dispatchedContext.agentId).toBe('aglit-agle-agent');
      expect(dispatchedContext.sessionId).toBe(run.sessionId);
    }
  );

  it('carries authenticated human continuation metadata without replacing run ownership', async () => {
    const service = createService() as any;
    const task = {
      id: 'task-human-continuation',
      priority: 'p0',
      sequence: { tool: { config: { agentId: 'receiving-agent' } } },
    } as any;
    const run = {
      id: 'same-run',
      taskId: task.id,
      sessionId: 'same-chat',
      state: 'waiting',
      providerPid: null,
    };
    service.taskService.listTaskRuns.mockResolvedValue([
      { id: run.id, taskId: task.id, chatSessionId: run.sessionId, status: 'running' },
    ]);
    service.readPersistedProviderInvocationPid = jest.fn(() => null);
    service.durableRuntime = { get: jest.fn(async () => run), claim: jest.fn() };
    jest.spyOn(chatOrchestratorModule, 'reserveAutomaticProviderStart').mockReturnValue({
      accepted: false,
      reason: 'capacity',
      activeCount: 2,
    } as any);
    service.toolsProviderService.executeTool.mockResolvedValue({ isError: false, content: [] });
    service.tick = jest.fn();
    const result = await service.continueTaskRun(task, {
      sessionId: run.sessionId,
      runId: run.id,
      message: 'My real follow-up',
      userMetadata: { userInitiated: true, remoteAuth: { userEmail: 'allen@aglit.ai' } },
    });
    expect(result).toEqual({ runId: run.id, sessionId: run.sessionId, agentId: 'receiving-agent' });
    const context = service.toolsProviderService.executeTool.mock.calls.at(-1)[2];
    expect(context.agentId).toBe('receiving-agent');
    expect(context.sessionId).toBe('same-chat');
    expect(context.metadata).toEqual({
      taskId: task.id,
      taskRunId: run.id,
      explicitTaskContinuation: true,
      userInitiated: true,
      remoteAuth: { userEmail: 'allen@aglit.ai' },
    });
    const { getTaskContinuationAuthor } = await import('../chat/task-continuation-author');
    expect(getTaskContinuationAuthor(context)).toBeUndefined();
  });

  it.each([
    [
      'hourly',
      {
        type: 'time',
        frequency: 'hourly',
        startDate: '2026-10-01',
        timeOfDay: '09:00',
        timezone: 'America/Los_Angeles',
      },
    ],
    [
      'half-hour',
      {
        type: 'time',
        frequency: 'custom',
        cronExpression: '*/30 * * * *',
        startDate: '2026-10-01',
        timeOfDay: '09:00',
        timezone: 'America/Los_Angeles',
      },
    ],
  ])(
    'rebinds a providerless %s placeholder to its historical canonical chat',
    async (_cadence, trigger) => {
      const service = createService() as any;
      const tempUserData = writeDispatchedChatFixture('manager-agent', 'original-chat');
      const task = {
        id: 'hourly-report',
        status: 'active',
        chatSessionId: 'timer-placeholder',
        latestRunChatSessionId: 'original-chat',
        reportHandoffPolicy: 'hourly_persistent_chat',
        trigger: [trigger],
        sequence: { tool: { config: { agentId: 'manager-agent' } } },
      } as any;
      const run = {
        id: 'timer-run',
        taskId: task.id,
        sessionId: 'timer-placeholder',
        state: 'waiting',
        providerPid: null,
      };
      service.taskService.listTaskRuns.mockResolvedValue([
        {
          id: 'original-run',
          taskId: task.id,
          chatSessionId: 'original-chat',
          status: 'running',
          actionSnapshot: {
            workflowContext: { nodes: { chat: { metadata: { chatSessionId: 'original-chat' } } } },
          },
        },
        { id: run.id, taskId: task.id, chatSessionId: 'timer-placeholder', status: 'running' },
      ]);
      let durableRun = run;
      service.durableRuntime = {
        get: jest.fn(async () => durableRun),
        rebindProviderlessSession: jest.fn(async () => {
          durableRun = { ...run, sessionId: 'original-chat' };
          return true;
        }),
      };
      jest.spyOn(chatOrchestratorModule, 'reserveAutomaticProviderStart').mockReturnValue({
        accepted: false,
        reason: 'capacity',
        activeCount: 2,
      } as any);
      service.toolsProviderService.executeTool.mockResolvedValue({ isError: false, content: [] });
      service.tick = jest.fn();

      await expect(
        service.continueTaskRun(task, {
          sessionId: 'original-chat',
          runId: run.id,
          message: 'Continue the stand-up.',
        })
      ).resolves.toEqual({ runId: run.id, sessionId: 'original-chat', agentId: 'manager-agent' });
      expect(service.durableRuntime.rebindProviderlessSession).toHaveBeenCalledWith({
        runId: run.id,
        taskId: task.id,
        priorSessionId: 'timer-placeholder',
        sessionId: 'original-chat',
      });
      expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
        'p1_chat',
        expect.objectContaining({ session_id: 'original-chat' }),
        expect.anything()
      );
      expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
        chatSessionId: 'original-chat',
      });
      fs.rmSync(tempUserData, { recursive: true, force: true, maxRetries: 3 });
    }
  );

  it('refuses an uncorroborated hourly chat rebind', async () => {
    const service = createService() as any;
    const task = {
      id: 'hourly-report',
      status: 'active',
      chatSessionId: 'timer-placeholder',
      latestRunChatSessionId: 'different-chat',
      reportHandoffPolicy: 'hourly_persistent_chat',
      trigger: [
        {
          type: 'time',
          frequency: 'hourly',
          startDate: '2026-10-01',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
        },
      ],
      sequence: { tool: { config: { agentId: 'manager-agent' } } },
    } as any;
    const run = {
      id: 'timer-run',
      taskId: task.id,
      sessionId: 'timer-placeholder',
      state: 'waiting',
      providerPid: null,
    };
    service.taskService.listTaskRuns.mockResolvedValue([
      { id: run.id, taskId: task.id, chatSessionId: 'timer-placeholder', status: 'running' },
    ]);
    service.durableRuntime = {
      get: jest.fn(async () => run),
      rebindProviderlessSession: jest.fn(),
    };

    await expect(
      service.continueTaskRun(task, {
        sessionId: 'unrelated-chat',
        runId: run.id,
        message: 'Wrong destination.',
      })
    ).resolves.toBeNull();
    expect(service.durableRuntime.rebindProviderlessSession).not.toHaveBeenCalled();
    expect(service.toolsProviderService.executeTool).not.toHaveBeenCalled();
  });

  it.each([
    [
      'hourly',
      {
        type: 'time',
        frequency: 'hourly',
        startDate: '2026-10-01',
        timeOfDay: '09:00',
        timezone: 'America/Los_Angeles',
      },
      '2026-10-01T19:00:00.000Z',
    ],
    [
      'half-hour',
      {
        type: 'time',
        frequency: 'custom',
        cronExpression: '*/30 * * * *',
        startDate: '2026-10-01',
        timeOfDay: '09:00',
        timezone: 'America/Los_Angeles',
      },
      '2026-10-01T18:30:00.000Z',
    ],
  ])(
    'retains a %s due time while the prior provider run recovers',
    async (_cadence, trigger, expectedNextRunAt) => {
      const service = createService() as any;
      const task = {
        id: 'hourly-report',
        status: 'active',
        nextRunAt: '2026-10-01T19:00:00.000Z',
        reportHandoffPolicy: 'hourly_persistent_chat',
        trigger: [trigger],
      } as any;
      const persistedRun = {
        id: 'prior-hour',
        taskId: task.id,
        chatSessionId: 'original-chat',
        status: 'running',
        startedAt: '2026-10-01T18:00:00.000Z',
      } as any;
      const durableRun = {
        id: persistedRun.id,
        taskId: task.id,
        sessionId: 'original-chat',
        state: 'waiting',
      } as any;

      await expect(
        service.preserveDurableProviderRecovery(task, persistedRun, durableRun, 'test')
      ).resolves.toBe(true);
      expect(service.taskService.updateTask).not.toHaveBeenCalled();

      await service.preserveDurableProviderRecovery(
        { ...task, nextRunAt: null },
        persistedRun,
        durableRun,
        'test'
      );
      expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
        nextRunAt: expectedNextRunAt,
      });
    }
  );

  it('uses the configured simplified prompt instead of a stale report description', async () => {
    const service = createService() as any;
    const task = {
      id: 'hourly-report',
      name: 'Team stand-up',
      description: 'Review the current squad board and report blockers.',
      reportHandoffPolicy: 'hourly_persistent_chat',
      trigger: [],
      sequence: {
        tool: {
          id: 'report',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'manager-agent',
            arguments: { action: 'send_message', message: 'Run standup using aglit-team-standup.' },
          },
        },
      },
    } as any;
    const startedAt = new Date('2026-10-01T18:00:00.000Z');
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'report-run',
      sessionId: 'original-chat',
      triggeredAt: startedAt.toISOString(),
      trigger: [],
      triggerSource: 'time',
      results: {},
      nodes: {},
      logs: [],
    } as any;
    service.executeNode = jest.fn(async () => ({ status: 'succeeded' }));
    service.durableRuntime.get = jest.fn(async () => ({ state: 'paused' }));

    await service.executeTask(task, context, startedAt);

    expect(service.executeNode).toHaveBeenCalledWith(
      task,
      expect.objectContaining({
        config: expect.objectContaining({
          arguments: expect.objectContaining({
            message: task.sequence.tool.config.arguments.message,
          }),
        }),
      }),
      context
    );
    expect(task.sequence.tool.config.arguments.message).toBe(
      'Run standup using aglit-team-standup.'
    );
  });

  it.each(['claim', 'dispatch'])(
    'releases continuation capacity after a %s failure',
    async failure => {
      const service = createService() as any;
      const task = {
        id: 'task-reservation',
        sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
      } as any;
      const run = {
        id: 'run-reservation',
        taskId: task.id,
        sessionId: 'session-reservation',
        state: 'waiting',
      };
      service.taskService.listTaskRuns.mockResolvedValue([]);
      service.leaseOwnerId = 'test-owner';
      const release = jest.fn();
      const reserve = jest
        .spyOn(chatOrchestratorModule, 'reserveAutomaticProviderStart')
        .mockReturnValue({
          accepted: true,
          activeCount: 0,
          reservation: { id: 'reservation', release },
        });
      service.durableRuntime = {
        get: jest.fn(async () => run),
        claim: jest.fn(async () => {
          expect(reserve).toHaveBeenCalled();
          if (failure === 'claim') throw new Error('claim failed');
          return { ...run, state: 'starting', ownerId: service.leaseOwnerId };
        }),
      };
      service.toolsProviderService.executeTool.mockRejectedValue(new Error('dispatch failed'));
      service.requestBackfillTick = jest.fn();
      await expect(
        service.continueTaskRun(task, {
          sessionId: run.sessionId,
          runId: run.id,
          message: 'Resume existing thread.',
        })
      ).rejects.toThrow(`${failure} failed`);
      expect(release).toHaveBeenCalledTimes(1);
    }
  );

  it('reopens an existing cancelled row for an explicit continuation', async () => {
    const service = createService() as any;
    const task = {
      id: 'task-cancelled-continuation',
      name: 'Resume cancelled task chat',
      status: 'paused',
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.leaseOwnerId = 'continuation-owner';
    const run = {
      id: 'run-cancelled-continuation',
      taskId: task.id,
      sessionId: 'session-cancelled-continuation',
      state: 'cancelled',
      updatedAt: Date.now(),
    } as any;
    const persistedRun = {
      id: run.id,
      taskId: task.id,
      chatSessionId: run.sessionId,
      status: 'cancelled',
      finishedAt: new Date().toISOString(),
    } as any;

    service.taskService.listTaskRuns.mockResolvedValue([persistedRun]);
    service.taskService.getTaskRun = jest.fn(async () => persistedRun);
    service.taskService.recordTaskRun.mockImplementation(
      async (_taskId: string, value: any) => value
    );
    service.taskService.updateTask.mockResolvedValue({ ...task, status: 'active' });
    service.pendingUserMessageService.discardMatching = jest.fn();
    service.durableRuntime = {
      get: jest
        .fn()
        .mockResolvedValueOnce(run)
        .mockResolvedValueOnce(run)
        .mockResolvedValueOnce({ ...run, state: 'waiting', ownerId: 'continuation-owner' })
        .mockResolvedValueOnce({ ...run, state: 'waiting', ownerId: 'continuation-owner' }),
      resume: jest.fn(async () => true),
      claim: jest.fn(async () => ({
        ...run,
        state: 'starting',
        ownerId: 'continuation-owner',
      })),
    };
    service.toolsProviderService.executeTool.mockResolvedValue({ isError: false, content: [] });
    service.tick = jest.fn();

    await expect(
      service.continueTaskRun(task, {
        sessionId: run.sessionId,
        runId: run.id,
        message: 'Resume the exact cancelled run.',
      })
    ).resolves.toEqual({
      runId: run.id,
      sessionId: run.sessionId,
      agentId: 'aglit-agle-agent',
    });
    expect(service.durableRuntime.resume).toHaveBeenCalledWith(run.id);
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ id: run.id, status: 'running' })
    );
    expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'queue_message',
        session_id: run.sessionId,
        resume_inactive_session: true,
      }),
      expect.objectContaining({
        sessionId: run.sessionId,
        metadata: expect.objectContaining({
          taskId: task.id,
          taskRunId: run.id,
          explicitTaskContinuation: true,
        }),
      })
    );
  });

  it('does not let a dependency-blocked P0 recovery starve unrelated work', () => {
    const service = createService();
    (service as any).dependencyBlockedDurableRunIds = new Set(['blocked-p0-run']);

    (service as any).updateDurableRecoveryProjection([
      { id: 'blocked-p0-run', taskId: 'blocked-p0-task', state: 'waiting', priority: 'p0' },
      { id: 'runnable-p1-run', taskId: 'runnable-p1-task', state: 'waiting', priority: 'p1' },
    ]);

    expect((service as any).durableRecoveryPriorityBarrier).toBe('p1');
    expect((service as any).durableRecoveryTaskIds).toEqual(
      new Set(['blocked-p0-task', 'runnable-p1-task'])
    );
  });
});

describe('heavy deploy task admission', () => {
  it('recognizes a live, recently heartbeating deploy lease', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-task-deploy-lease-'));
    const ownerPath = path.join(root, 'owner.json');
    fs.writeFileSync(
      ownerPath,
      JSON.stringify({
        pid: 42,
        label: 'desktop-managed-fast',
        heartbeatAt: '2026-07-22T06:00:00.000Z',
      })
    );

    expect(
      readActiveHeavyDeployLease({
        ownerPath,
        nowMs: Date.parse('2026-07-22T06:00:30.000Z'),
        processAlive: pid => pid === 42,
      })
    ).toEqual({
      pid: 42,
      label: 'desktop-managed-fast',
      heartbeatAt: '2026-07-22T06:00:00.000Z',
    });
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('ignores stale or dead deploy leases', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-task-deploy-lease-'));
    const ownerPath = path.join(root, 'owner.json');
    fs.writeFileSync(
      ownerPath,
      JSON.stringify({ pid: 42, heartbeatAt: '2026-07-22T06:00:00.000Z' })
    );

    expect(
      readActiveHeavyDeployLease({
        ownerPath,
        nowMs: Date.parse('2026-07-22T06:02:00.000Z'),
        processAlive: () => true,
      })
    ).toBeNull();
    expect(
      readActiveHeavyDeployLease({
        ownerPath,
        nowMs: Date.parse('2026-07-22T06:00:10.000Z'),
        processAlive: () => false,
      })
    ).toBeNull();
    fs.rmSync(root, { recursive: true, force: true });
  });
});

const createService = (): PrivateTaskSchedulerService => {
  jest.spyOn(chatOrchestratorModule, 'getResidentProviderInvocations').mockImplementation(
    () =>
      chatOrchestratorModule
        .getActiveProviderInvocations(true)
        .filter(invocation => invocation.provider !== 'task')
        .map(invocation => ({ ...invocation, pid: (invocation as any).pid ?? 1 })) as any
  );
  jest
    .spyOn(chatOrchestratorModule, 'reserveAutomaticProviderStart')
    .mockImplementation(options => ({
      accepted: true,
      activeCount: 0,
      reservation: { id: options.reservationId, release: jest.fn() },
    }));
  const service = Object.create(TaskSchedulerService.prototype) as PrivateTaskSchedulerService;
  const getTask = jest.fn(async () => null);
  service.toolsProviderService = {
    executeTool: jest.fn(),
  };
  service.taskService = {
    listTasks: jest.fn(async () => []),
    getTask,
    getTaskForExecution: jest.fn(() => getTask()),
    updateTask: jest.fn(async (_taskId, updates) => updates),
    listTaskRuns: jest.fn(async () => []),
    getTaskRun: jest.fn(async () => null),
    recordTaskRun: jest.fn(async (_taskId, run) => run),
    getIncompleteDependencyIds: jest.fn(async () => []),
    getProcessedEmailMessageIds: jest.fn(async () => []),
    getConsumedEmailMessageIds: jest.fn(async () => []),
    markEmailMessageProcessed: jest.fn(async () => {}),
    markEmailMessageConsumed: jest.fn(async () => {}),
  };
  service.pendingUserMessageService = {
    hasWaiter: jest.fn(() => false),
    queue: jest.fn(),
    discardMatching: jest.fn(),
  };
  service.slackRelayService = {
    parseInboundMessage: jest.fn(() => null),
    resolveSessionForInbound: jest.fn(() => null),
    bindInboundToSession: jest.fn(),
    buildChatPromptForInbound: jest.fn(
      (inbound, prompt) => `slack:${String(inbound?.text || '')}${prompt ? `\\n${prompt}` : ''}`
    ),
  };
  service.emailRelayService = {
    parseInboundMessage: jest.fn(() => null),
    resolveSessionForInbound: jest.fn(() => null),
    resolveAgentIdForSession: jest.fn(() => null),
    resolvePreferredAgentIdForInbound: jest.fn(async (_inbound, fallback) => fallback ?? null),
    bindInboundToSession: jest.fn(),
    transferSessionRelayTarget: jest.fn(),
    buildChatPromptForInbound: jest.fn(
      (inbound, prompt) => `email:${String(inbound?.text || '')}${prompt ? `\\n${prompt}` : ''}`
    ),
    downloadInboundAttachments: jest.fn(async () => []),
    listInboundMessages: jest.fn(async () => []),
    toWebhookEvent: jest.fn(inbound => inbound),
    resolveMailboxIdentity: jest.fn(trigger => trigger.mailbox ?? trigger.to ?? 'default'),
    evaluateAccessPolicyForInbound: jest.fn(async () => ({
      allowed: true,
      reason: 'matched',
    })),
    postDeniedAccessReply: jest.fn(async () => ({ sent: true })),
  };
  (service as any).runningTaskCounts = new Map<string, number>();
  (service as any).runningTaskKeyCounts = new Map<string, number>();
  (service as any).runningTaskStartedAt = new Map<string, number>();
  (service as any).cancelRequested = new Set<string>();
  (service as any).inFlightEmailMessageIds = new Set<string>();
  (service as any).inspectedOneTimeTaskRunFingerprints = new Map<string, string>();
  (service as any).durableRuntime = {
    list: jest.fn(async () => []),
    pauseTask: jest.fn(async () => 0),
    getActiveByTaskId: jest.fn(async () => null),
    get: jest.fn(async () => null),
  };
  (service as any).inactiveGenerationLogAt = 0;
  (service as any).startupAtMs = Date.now();
  (service as any).scheduledTaskSnapshot = [];
  (service as any).scheduledTaskSnapshotAt = 0;
  service.appendLog = jest.fn();
  service.ensureNotCancelled = jest.fn();
  return service;
};

describe('recovered task session identity', () => {
  it('backfills task header metadata into an existing session config', async () => {
    const service = createService() as any;
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-session-identity-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const sessionId = 'existing-task-session';
    const agentId = 'agent-1';
    const configPath = path.join(
      tempUserData,
      'agents',
      agentId,
      'sessions',
      sessionId,
      'session-config.json'
    );
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        sessionId,
        agentId,
        workspaceId: 'workspace-1',
        taskRunId: 'run-1',
      })
    );
    service.repairedRecoveredSessionScopes = new Set<string>();
    service.taskService.getTaskForExecution.mockResolvedValue({
      id: 'task-1',
      ticketId: 'AGLE-1',
      requestedByEmail: 'Requester@Aglit.AI',
      workspaceId: 'workspace-1',
      sequence: {
        tool: {
          id: 'chat-node',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId,
            arguments: { action: 'send_message', message: 'Run task' },
          },
        },
      },
    });

    await service.repairRecoveredTaskSessionScope({
      id: 'run-1',
      taskId: 'task-1',
      sessionId,
    });

    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual(
      expect.objectContaining({
        taskId: 'task-1',
        ticketId: 'AGLE-1',
        requestedByEmail: 'requester@aglit.ai',
      })
    );
  });

  it('inherits an explicit session stop when task identity is backfilled later', async () => {
    const service = createService() as any;
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-session-late-stop-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const sessionId = 'stopped-before-task-binding';
    const agentId = 'agent-1';
    const configPath = path.join(tempUserData, 'sessions', sessionId, 'session-config.json');
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        sessionId,
        agentId,
        workspaceId: 'workspace-1',
        taskRunId: 'run-1',
        terminalReason: 'stopped',
        stopAudit: [
          {
            explicitUserActionSource: 'stop_button',
            taskBinding: { taskId: null },
          },
        ],
      })
    );
    service.repairedRecoveredSessionScopes = new Set<string>();
    service.taskService.getTaskForExecution.mockResolvedValue({
      id: 'task-1',
      status: 'active',
      workspaceId: 'workspace-1',
      sequence: {
        tool: {
          type: 'call-tool',
          config: { toolId: 'p1_chat', agentId },
        },
      },
    });

    await expect(
      service.repairRecoveredTaskSessionScope({
        id: 'run-1',
        taskId: 'task-1',
        sessionId,
      })
    ).resolves.toBe(true);

    expect(service.taskService.updateTask).toHaveBeenCalledWith('task-1', {
      status: 'paused',
      nextRunAt: null,
    });
    expect(service.durableRuntime.pauseTask).toHaveBeenCalledWith('task-1');
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual(
      expect.objectContaining({ taskId: 'task-1', terminalReason: 'stopped' })
    );
  });
});

describe('task progress notification quality', () => {
  it('suppresses an interval when the provider did not author a checkpoint', async () => {
    const service = createService() as any;
    const now = Date.now();
    const run = {
      id: 'run-static-progress',
      taskId: 'task-static-progress',
      sessionId: 'session-static-progress',
      startedAt: now - 60 * 60_000,
    };
    service.compactedLegacyTodoScaffoldSessions = new Set([run.sessionId]);
    service.taskService.getTaskForExecution.mockResolvedValue({
      id: run.taskId,
      name: 'Finish the real acceptance gate',
      sequence: {
        tool: {
          type: 'call-tool',
          config: { toolId: 'p1_chat', agentId: 'root-agent' },
        },
      },
    });
    service.durableRuntime = {
      getEvent: jest.fn(async (eventKey: string) =>
        eventKey.includes('task-progress-nudge:') ? { createdAt: now - 3 * 60_000 } : null
      ),
      appendEvent: jest.fn(async () => ({})),
      claimEvent: jest.fn(),
      claimProgressUpdate: jest.fn(),
    };

    await service.nudgeOverdueTaskProgress(run, 'test');

    expect(service.durableRuntime.appendEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: run.id,
        type: 'task.progress_interval_suppressed',
        payload: expect.objectContaining({ reason: 'no_authored_checkpoint' }),
      })
    );
    expect(service.durableRuntime.claimEvent).not.toHaveBeenCalled();
    expect(service.durableRuntime.claimProgressUpdate).not.toHaveBeenCalled();
  });
});

describe('durable provider lease renewal', () => {
  it('rejects a missing provider PID without treating it as live', () => {
    const service = createService() as any;
    expect(service.isNonZombieProcessAlive(2_147_483_647)).toBe(false);
  });

  it('reconciles a providerless run from its persisted terminal handoff', async () => {
    const service = createService() as any;
    const run = {
      id: 'run-providerless-handoff',
      taskId: 'task-providerless-handoff',
      sessionId: 'session-providerless-handoff',
      providerPid: null,
    } as any;

    service.leaseOwnerId = 'test-owner';
    service.liveTaskProcessSessionIds = new Set();
    service.liveTaskProcessPidBySessionId = new Map();
    service.isPersistedProviderInvocationAlive = jest.fn(() => false);
    service.reconcileDurableRunTerminalHandoff = jest.fn(async () => true);
    service.durableRuntime = {
      listOwnedProviderRuns: jest.fn(async () => [run]),
      heartbeat: jest.fn(async () => true),
    };

    await service.renewOwnedProviderRunLeases('test');

    expect(service.reconcileDurableRunTerminalHandoff).toHaveBeenCalledWith(run, 'test');
    expect(service.durableRuntime.heartbeat).not.toHaveBeenCalled();
  });

  it('does not heartbeat a dead provider when its paused task retains an MCP helper', async () => {
    const service = createService() as any;
    const run = {
      id: 'run-dead-paused-provider',
      taskId: 'task-dead-paused-provider',
      sessionId: 'session-dead-paused-provider',
      providerPid: 424242,
    } as any;

    service.leaseOwnerId = 'test-owner';
    service.liveTaskProcessSessionIds = new Set([run.sessionId]);
    service.liveTaskProcessPidBySessionId = new Map([[run.sessionId, 434343]]);
    service.taskService.getTaskForExecution.mockResolvedValue({
      id: run.taskId,
      status: 'paused',
    });
    service.isPersistedProviderInvocationAlive = jest.fn(() => false);
    service.isManagedProviderProcessAlive = jest.fn(() => false);
    service.readPersistedProviderInvocationPid = jest.fn(async () => null);
    service.reconcileDurableRunTerminalHandoff = jest.fn(async () => false);
    service.durableRuntime = {
      listOwnedProviderRuns: jest.fn(async () => [run]),
      heartbeat: jest.fn(async () => true),
      requeueOwnedProviderRun: jest.fn(async () => true),
    };

    await service.renewOwnedProviderRunLeases('test');

    expect(service.durableRuntime.heartbeat).not.toHaveBeenCalled();
    expect(service.durableRuntime.requeueOwnedProviderRun).toHaveBeenCalledWith({
      runId: run.id,
      ownerId: 'test-owner',
      providerPid: run.providerPid,
    });
  });

  it('requeues a dead provider when its stale owner projection rejects the update', async () => {
    const service = createService() as any;
    const run = {
      id: 'run-dead-stale-owner',
      taskId: 'task-dead-stale-owner',
      sessionId: 'session-dead-stale-owner',
      providerPid: 424242,
    } as any;

    service.leaseOwnerId = 'current-owner';
    service.liveTaskProcessSessionIds = new Set();
    service.liveTaskProcessPidBySessionId = new Map();
    service.taskService.getTaskForExecution.mockResolvedValue({
      id: run.taskId,
      status: 'active',
    });
    service.isPersistedProviderInvocationAlive = jest.fn(() => false);
    service.isManagedProviderProcessAlive = jest.fn(() => false);
    service.reconcileDurableRunTerminalHandoff = jest.fn(async () => false);
    service.requestBackfillTick = jest.fn();
    service.durableRuntime = {
      listOwnedProviderRuns: jest.fn(async () => [run]),
      requeueOwnedProviderRun: jest.fn(async () => false),
      requeueDeadProviderRun: jest.fn(async () => true),
    };

    await service.renewOwnedProviderRunLeases('test');

    expect(service.durableRuntime.requeueDeadProviderRun).toHaveBeenCalledWith({
      runId: run.id,
      taskId: run.taskId,
      sessionId: run.sessionId,
      providerPid: run.providerPid,
    });
    expect(service.requestBackfillTick).toHaveBeenCalled();
  });
});

const createConstructedService = (): TaskSchedulerServiceType =>
  new TaskSchedulerService(
    {
      listTasks: jest.fn(async () => []),
      getTask: jest.fn(async () => null),
      getTaskForExecution: jest.fn(async () => null),
      updateTask: jest.fn(async (_taskId, updates) => updates),
      listTaskRuns: jest.fn(async () => []),
      recordTaskRun: jest.fn(async (_taskId, run) => run),
      getIncompleteDependencyIds: jest.fn(async () => []),
      getProcessedEmailMessageIds: jest.fn(async () => []),
      getConsumedEmailMessageIds: jest.fn(async () => []),
      markEmailMessageProcessed: jest.fn(async () => {}),
      markEmailMessageConsumed: jest.fn(async () => {}),
    } as any,
    { executeTool: jest.fn() } as any,
    {} as any,
    {
      hasWaiter: jest.fn(() => false),
      queue: jest.fn(),
      discardMatching: jest.fn(),
    } as any,
    {
      parseInboundMessage: jest.fn(() => null),
      resolveSessionForInbound: jest.fn(() => null),
      bindInboundToSession: jest.fn(),
      buildChatPromptForInbound: jest.fn(),
    } as any,
    {
      parseInboundMessage: jest.fn(() => null),
      resolveSessionForInbound: jest.fn(() => null),
      resolveAgentIdForSession: jest.fn(() => null),
      resolvePreferredAgentIdForInbound: jest.fn(async () => null),
      bindInboundToSession: jest.fn(),
      transferSessionRelayTarget: jest.fn(),
      buildChatPromptForInbound: jest.fn(),
      downloadInboundAttachments: jest.fn(async () => []),
      listInboundMessages: jest.fn(async () => []),
      toWebhookEvent: jest.fn(),
      resolveMailboxIdentity: jest.fn(trigger => trigger.mailbox ?? trigger.to ?? 'default'),
      evaluateAccessPolicyForInbound: jest.fn(async () => ({
        allowed: true,
        reason: 'matched',
      })),
      postDeniedAccessReply: jest.fn(async () => ({ sent: true })),
    } as any,
    undefined,
    undefined,
    {
      discardMessagesMatchingPrefixes: jest.fn(async () => 0),
    } as any
  );

const writeTimelineFixture = (
  sessionPath: string,
  entries: Array<Record<string, unknown> & { role: 'user' | 'assistant' | 'system' | 'tool' }>
): void => {
  const timelineDir = path.join(sessionPath, 'timeline');
  const normalizedEntries = entries.map((entry, index) => ({
    ...entry,
    sequence: typeof entry.sequence === 'number' ? entry.sequence : index + 1,
    timestamp:
      typeof entry.timestamp === 'string' && entry.timestamp.trim().length > 0
        ? entry.timestamp
        : new Date().toISOString(),
  }));
  const counts = normalizedEntries.reduce(
    (accumulator, entry) => {
      accumulator[entry.role] += 1;
      return accumulator;
    },
    { user: 0, assistant: 0, system: 0, tool: 0 }
  );

  fs.mkdirSync(timelineDir, { recursive: true });
  fs.writeFileSync(
    path.join(timelineDir, 'chunk-000000.jsonl'),
    normalizedEntries.map(entry => JSON.stringify(entry)).join('\n') + '\n'
  );
  fs.writeFileSync(
    path.join(timelineDir, 'manifest.json'),
    JSON.stringify(
      {
        version: 1,
        chunkSize: 64,
        nextSequence: normalizedEntries.length + 1,
        activeChunkId: 0,
        chunks: [
          {
            chunkId: 0,
            fileName: 'chunk-000000.jsonl',
            entryCount: normalizedEntries.length,
            counts,
            firstSequence: normalizedEntries[0]?.sequence ?? null,
            lastSequence: normalizedEntries[normalizedEntries.length - 1]?.sequence ?? null,
          },
        ],
      },
      null,
      2
    ) + '\n'
  );
};

const writeDispatchedChatFixture = (agentId: string, sessionId: string): string => {
  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-dispatch-evidence-'));
  jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
  writeTimelineFixture(path.join(tempUserData, 'agents', agentId, 'sessions', sessionId), [
    { role: 'user', content: 'Run the task.', timestamp: new Date().toISOString() },
    { role: 'assistant', content: 'Task response.', timestamp: new Date().toISOString() },
  ]);
  return tempUserData;
};

describe('TaskSchedulerService polling interval', () => {
  const originalIntervalOverride = process.env.AGLIT_TASK_POLL_INTERVAL_MS;
  const originalDisableTaskResumption = process.env.AGLIT_DISABLE_TASK_RESUMPTION;

  afterEach(() => {
    if (originalIntervalOverride === undefined) {
      delete process.env.AGLIT_TASK_POLL_INTERVAL_MS;
    } else {
      process.env.AGLIT_TASK_POLL_INTERVAL_MS = originalIntervalOverride;
    }
    if (originalDisableTaskResumption === undefined) {
      delete process.env.AGLIT_DISABLE_TASK_RESUMPTION;
    } else {
      process.env.AGLIT_DISABLE_TASK_RESUMPTION = originalDisableTaskResumption;
    }
    jest.restoreAllMocks();
  });

  it('polls every 10 seconds by default for email and chat triggers', () => {
    delete process.env.AGLIT_TASK_POLL_INTERVAL_MS;

    const service = createConstructedService();

    expect((service as any).intervalMs).toBe(10_000);
  });

  it('releases its scheduler lease on stop so a promoted generation can take over promptly', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-scheduler-stop-lease-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const service = createConstructedService() as any;

    await expect(service.tryOwnSchedulerLease('Initial')).resolves.toBe(true);
    expect(fs.existsSync(service.leasePath)).toBe(true);

    service.stop();

    expect(fs.existsSync(service.leasePath)).toBe(false);
  });

  it('denies the scheduler lease when supervised active-generation state is unavailable', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-scheduler-fence-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    process.env.AGLIT_SUPERVISED_GENERATION = '1';
    process.env.AGLIT_DEPLOY_GENERATION_ID = 'retired-generation';
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('controller unavailable'));
    const service = createConstructedService() as any;

    await expect(service.tryOwnSchedulerLease('Scheduled')).resolves.toBe(false);
    expect(fs.existsSync(service.leasePath)).toBe(false);

    delete process.env.AGLIT_SUPERVISED_GENERATION;
    delete process.env.AGLIT_DEPLOY_GENERATION_ID;
    delete process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
  });

  it('reads scheduler ownership from the lightweight supervisor state route', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-scheduler-active-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    process.env.AGLIT_SUPERVISED_GENERATION = '1';
    process.env.AGLIT_DEPLOY_GENERATION_ID = 'active-generation';
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ supervisor: { activeGenerationId: 'active-generation' } }),
    } as any);
    const service = createConstructedService() as any;

    await expect(service.tryOwnSchedulerLease('Scheduled')).resolves.toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:49118/__aglit/deploy/status',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );

    service.stop();
    delete process.env.AGLIT_SUPERVISED_GENERATION;
    delete process.env.AGLIT_DEPLOY_GENERATION_ID;
    delete process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
  });

  it('keeps the last verified active scheduler running during a supervisor outage', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-scheduler-active-outage-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    process.env.AGLIT_SUPERVISED_GENERATION = '1';
    process.env.AGLIT_DEPLOY_GENERATION_ID = 'active-generation';
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          supervisor: {
            activeGenerationId: 'active-generation',
            generations: { 'active-generation': { pid: process.pid } },
          },
        }),
      } as any)
      .mockRejectedValueOnce(new Error('controller unavailable'));
    const service = createConstructedService() as any;

    await expect(service.tryOwnSchedulerLease('Initial')).resolves.toBe(true);
    await expect(service.tryOwnSchedulerLease('Scheduled')).resolves.toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    service.stop();
    delete process.env.AGLIT_SUPERVISED_GENERATION;
    delete process.env.AGLIT_DEPLOY_GENERATION_ID;
    delete process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
  });

  it('prevents an unnamed local dev scheduler from adopting packaged managed runs', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-scheduler-local-fence-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    delete process.env.AGLIT_DEPLOY_GENERATION_ID;
    delete process.env.AGLIT_RUNTIME_MODE;
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        supervisor: {
          activeGenerationId: 'packaged-generation',
          generations: {
            'packaged-generation': { id: 'packaged-generation', pid: 4242 },
          },
        },
      }),
    } as any);
    const service = createConstructedService() as any;

    await expect(service.tryOwnSchedulerLease('Scheduled')).resolves.toBe(false);
    expect(fs.existsSync(service.leasePath)).toBe(false);

    delete process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
  });

  it('lets isolated desktop dev recover its own tasks beside a packaged generation', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'task-scheduler-isolated-dev-'));
    const tempUserData = path.join(tempRoot, 'Aglit AI (Dev)');
    fs.mkdirSync(tempUserData, { recursive: true });
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const priorNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    delete process.env.AGLIT_DEPLOY_GENERATION_ID;
    delete process.env.AGLIT_RUNTIME_MODE;
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        supervisor: {
          activeGenerationId: 'packaged-generation',
          generations: {
            'packaged-generation': { id: 'packaged-generation', pid: 4242 },
          },
        },
      }),
    } as any);
    const service = createConstructedService() as any;

    await expect(service.tryOwnSchedulerLease('Scheduled')).resolves.toBe(true);

    service.stop();
    if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = priorNodeEnv;
    delete process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
  });

  it('keeps an unnamed local scheduler fenced when supervisor state is temporarily unavailable', async () => {
    const tempUserData = fs.mkdtempSync(
      path.join(os.tmpdir(), 'task-scheduler-local-fail-closed-')
    );
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    delete process.env.AGLIT_DEPLOY_GENERATION_ID;
    delete process.env.AGLIT_RUNTIME_MODE;
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('controller unavailable'));
    const service = createConstructedService() as any;

    await expect(service.tryOwnSchedulerLease('Scheduled')).resolves.toBe(false);
    expect(fs.existsSync(service.leasePath)).toBe(false);

    delete process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
  });

  it('does not overlap ticks when a previous poll is still running', async () => {
    jest.useFakeTimers();
    delete process.env.AGLIT_TASK_POLL_INTERVAL_MS;
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-overlap-tick-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);

    const service = createConstructedService() as any;
    let resolveTick: (() => void) | null = null;
    const tickSpy = jest.spyOn(service, 'tick').mockImplementation(
      () =>
        new Promise<void>(resolve => {
          resolveTick = resolve;
        })
    );

    service.start();
    await (service as any).leaseCheckInFlight;
    expect(tickSpy).toHaveBeenCalledTimes(1);

    (service as any).runTickIfIdle('Scheduled');
    await (service as any).leaseCheckInFlight;
    expect(tickSpy).toHaveBeenCalledTimes(1);

    const firstTickPromise = (service as any).tickInFlight as Promise<void>;
    (resolveTick as (() => void) | null)?.();
    await firstTickPromise;

    (service as any).runTickIfIdle('Scheduled');
    await (service as any).leaseCheckInFlight;
    expect(tickSpy).toHaveBeenCalledTimes(2);

    service.stop();
    jest.useRealTimers();
  });

  it('recovers when a scheduler tick remains in flight past the stale watchdog', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-stale-tick-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const service = createConstructedService() as any;
    let resolveFirstTick: (() => void) | null = null;
    const tickSpy = jest
      .spyOn(service, 'tick')
      .mockImplementationOnce(
        () =>
          new Promise<void>(resolve => {
            resolveFirstTick = resolve;
          })
      )
      .mockResolvedValueOnce(undefined);

    (service as any).runTickIfIdle('Initial');
    await (service as any).leaseCheckInFlight;
    expect(tickSpy).toHaveBeenCalledTimes(1);

    (service as any).tickInFlightStartedAt = Date.now() - 121_000;
    (service as any).runTickIfIdle('Scheduled');
    await (service as any).leaseCheckInFlight;

    expect(tickSpy).toHaveBeenCalledTimes(2);

    (resolveFirstTick as (() => void) | null)?.();
  });

  it('runs task truth repair only through the single-flight maintenance path', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-truth-maintenance-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const service = createConstructedService() as any;
    const maintenance = jest.fn().mockResolvedValue({
      processed: 1,
      reconciled: 1,
      completed: true,
    });
    service.taskService.runTaskTruthReconciliationMaintenance = maintenance;
    const leaseSpy = jest.spyOn(service, 'tryOwnSchedulerLease').mockResolvedValue(true);

    expect(maintenance).not.toHaveBeenCalled();

    service.runTaskTruthMaintenanceIfIdle();
    const firstMaintenance = service.taskTruthMaintenanceInFlight as Promise<void>;
    service.runTaskTruthMaintenanceIfIdle();
    await firstMaintenance;

    expect(maintenance).toHaveBeenCalledTimes(1);
    expect(leaseSpy).toHaveBeenCalledWith('Scheduled', { runRecovery: false });
  });

  it('does not start task truth maintenance while a scheduler lease check or tick is active', () => {
    const service = createConstructedService() as any;
    const leaseSpy = jest.spyOn(service, 'tryOwnSchedulerLease').mockResolvedValue(true);

    service.leaseCheckInFlight = Promise.resolve();
    service.runTaskTruthMaintenanceIfIdle();
    service.leaseCheckInFlight = null;
    service.tickInFlight = Promise.resolve();
    service.runTaskTruthMaintenanceIfIdle();

    expect(leaseSpy).not.toHaveBeenCalled();
    expect(service.taskTruthMaintenanceInFlight).toBeNull();
  });

  it('runs due one-time tasks based on trigger lifecycle, not draft status', async () => {
    const service = createService();
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const dueTask = {
      id: 'task-due-draft',
      name: 'Due draft task',
      status: 'draft',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: yesterday.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([dueTask]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-due-draft',
      sessionId: 'session-due-draft',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).toHaveBeenCalledWith(dueTask, {
      triggerSource: 'time',
    });
    expect(service.taskService.updateTask).toHaveBeenCalledWith(dueTask.id, {
      nextRunAt: expect.any(String),
    });
  });

  it('does not start scheduled tasks when task resumption is disabled', async () => {
    process.env.AGLIT_DISABLE_TASK_RESUMPTION = '1';
    const service = createService();
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const dueTask = {
      id: 'task-disabled-scheduled',
      name: 'Disabled scheduled task',
      status: 'draft',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: yesterday.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([dueTask]);
    (service as any).startTaskExecution = jest.fn();

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.toolsProviderService.executeTool).not.toHaveBeenCalled();
  });

  it('loads lightweight latest run state before scheduling decisions', async () => {
    const service = createService();
    service.taskService.listTasks.mockResolvedValue([]);

    await (service as any).tick();

    expect(service.taskService.listTasks).toHaveBeenCalledWith({
      includeLatestRuns: false,
      includeFastRunState: false,
      includeSessionMetadata: false,
    });
  });

  it('starts scheduled tasks up to provider capacity in a single tick even when workflow completion is immediate', async () => {
    const service = createService();
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const tasks = Array.from({ length: 5 }, (_, index) => ({
      id: 'task-due-batch-' + index,
      name: 'Due batch task ' + index,
      status: 'draft',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: yesterday.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    })) as any[];
    service.taskService.listTasks.mockResolvedValue(tasks);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);
    (service as any).startTaskExecution = jest.fn().mockImplementation(async task => ({
      runId: 'run-' + task.id,
      sessionId: 'session-' + task.id,
      completion: Promise.resolve(),
    }));

    await (service as any).tick();

    expect((service as any).startTaskExecution).toHaveBeenCalledTimes(3);
    expect((service as any).startTaskExecution.mock.calls.map((call: any[]) => call[0].id)).toEqual(
      ['task-due-batch-0', 'task-due-batch-1', 'task-due-batch-2']
    );
  });

  it('never launches terminal tasks and clears stale due state', async () => {
    const service = createService();
    (service as any).resumeSatisfiedWaits = jest.fn();
    (service as any).scheduledTaskSnapshot = [];
    (service as any).scheduledTaskSnapshotAt = 0;
    const now = new Date();
    const terminalTasks = [
      {
        id: 'task-completed-stale-due',
        name: 'Completed stale due task',
        status: 'completed',
        nextRunAt: new Date(now.getTime() - 60_000).toISOString(),
        trigger: [],
      },
      {
        id: 'task-cancelled-stale-due',
        name: 'Cancelled stale due task',
        status: 'cancelled',
        nextRunAt: new Date(now.getTime() - 60_000).toISOString(),
        trigger: [],
      },
    ] as any[];
    service.taskService.listTasks.mockResolvedValue(terminalTasks);
    (service as any).startTaskExecution = jest.fn();

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.taskService.updateTask).toHaveBeenCalledWith(terminalTasks[0].id, {
      nextRunAt: null,
    });
    expect(service.taskService.updateTask).toHaveBeenCalledWith(terminalTasks[1].id, {
      nextRunAt: null,
    });
  });

  it('prioritizes already-started task chats over fresh due backlog work after restart', async () => {
    const service = createService();
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const freshTask = {
      id: 'task-fresh-due',
      name: 'Fresh due task',
      status: 'draft',
      createdAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: yesterday.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const startedTask = {
      id: 'task-started-due',
      name: 'Started due task',
      status: 'active',
      createdAt: new Date(now.getTime() - 30 * 60 * 1000).toISOString(),
      nextRunAt: new Date(now.getTime() - 30_000).toISOString(),
      chatSessionId: 'existing-started-session',
      todoSummary: { total: 4, completed: 2, cancelled: 0, pending: 2, allResolved: false },
      trigger: freshTask.trigger,
      sequence: freshTask.sequence,
    } as any;
    service.taskService.listTasks.mockResolvedValue([freshTask, startedTask]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);
    (service as any).startTaskExecution = jest.fn().mockImplementation(async task => ({
      runId: 'run-' + task.id,
      sessionId: task.chatSessionId ?? 'session-' + task.id,
      completion: Promise.resolve(),
    }));

    await (service as any).tick();

    expect((service as any).startTaskExecution).toHaveBeenCalledTimes(2);
    expect((service as any).startTaskExecution.mock.calls.map((call: any[]) => call[0].id)).toEqual(
      ['task-started-due', 'task-fresh-due']
    );
  });

  it('does not count ordinary active chats against scheduled task concurrency', async () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-active-chat-count-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const dueTask = {
      id: 'task-due-with-open-chats',
      name: 'Due with open chats',
      status: 'draft',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: yesterday.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    for (let index = 0; index < 3; index += 1) {
      const sessionDir = path.join(tempUserData, 'sessions', `chat-session-${index}`);
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ workspaceId: 'workspace-1' })
      );
    }
    service.taskService.listTasks.mockResolvedValue([dueTask]);
    jest
      .spyOn(chatOrchestratorModule, 'getActiveProviderInvocations')
      .mockReturnValue([
        { streamId: 'chat-session-0', sessionId: 'chat-session-0' } as any,
        { streamId: 'chat-session-1', sessionId: 'chat-session-1' } as any,
        { streamId: 'chat-session-2', sessionId: 'chat-session-2' } as any,
      ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-due-with-open-chats',
      sessionId: 'session-due-with-open-chats',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).toHaveBeenCalledWith(dueTask, {
      triggerSource: 'time',
    });
  });

  it('counts active task chat sessions from previous runtimes against scheduled task concurrency', async () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-active-task-count-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const dueTask = {
      id: 'task-due-with-active-tasks',
      name: 'Due with active tasks',
      status: 'draft',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: yesterday.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    for (let index = 0; index < 8; index += 1) {
      const sessionDir = path.join(tempUserData, 'sessions', `task-session-${index}`);
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ taskId: `task-active-${index}`, ticketId: `AGLE-${index}` })
      );
    }
    service.taskService.listTasks.mockResolvedValue([dueTask]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue(
      Array.from({ length: 8 }, (_, index) => ({
        streamId: `task-session-${index}`,
        sessionId: `task-session-${index}`,
      })) as any
    );
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-due-with-active-tasks',
      sessionId: 'session-due-with-active-tasks',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
  });

  it("does not attribute another generation's task provider to local drain ownership", () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-cross-generation-drain-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const sessionId = 'task-owned-by-another-generation';
    const sessionDir = path.join(tempUserData, 'sessions', sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify({ taskId: 'remote-generation-task' })
    );
    jest
      .spyOn(chatOrchestratorModule, 'getActiveProviderInvocations')
      .mockReturnValue([
        { streamId: sessionId, sessionId, provider: 'codex', status: 'active' } as any,
      ]);
    jest.spyOn(service as any, 'getLiveTaskProcessSessionIds').mockReturnValue(new Set());

    expect((service as any).getActiveRunCount()).toBe(1);
  });

  it('does not retry a task while a previous provider session for the same ticket is still active', async () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-active-same-ticket-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const now = new Date();
    const dueTask = {
      id: 'task-retry-with-active-provider',
      ticketId: 'AGLE-391',
      name: 'Retry with active provider',
      status: 'draft',
      lastRunAt: new Date(now.getTime() - 60_000).toISOString(),
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const sessionDir = path.join(tempUserData, 'sessions', 'active-agli-391-session');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify({ ticketId: 'AGLE-391', taskId: 'older-task-wrapper' })
    );
    service.taskService.listTasks.mockResolvedValue([dueTask]);
    service.taskService.listTaskRuns.mockResolvedValue([
      {
        id: 'failed-run',
        taskId: dueTask.id,
        startedAt: dueTask.lastRunAt,
        finishedAt: dueTask.lastRunAt,
        status: 'failed',
      },
    ]);
    jest.spyOn(chatOrchestratorModule, 'getResidentProviderInvocations').mockReturnValue([
      {
        provider: 'codex',
        sessionId: 'active-agli-391-session',
        streamId: 'active-agli-391-session',
      } as any,
    ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'duplicate-run',
      sessionId: 'duplicate-session',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
  });

  it('does not launch a tracked task into its still-active chat session', async () => {
    const service = createService();
    const now = new Date();
    const dueTask = {
      id: 'task-linked-active-chat',
      name: 'Tracked active chat',
      status: 'active',
      chatSessionId: 'active-linked-chat-session',
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([dueTask]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([
      {
        provider: 'codex',
        sessionId: dueTask.chatSessionId,
        streamId: dueTask.chatSessionId,
      } as any,
    ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'duplicate-run',
      sessionId: 'duplicate-session',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
  });
  it('retains a due hourly report while its prior chat run is active', async () => {
    const service = createService();
    const now = new Date();
    const dueTask = {
      id: 'task-hourly-report-active-chat',
      name: 'Team stand-up',
      status: 'active',
      chatSessionId: 'original-standup-chat',
      reportHandoffPolicy: 'hourly_persistent_chat',
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'hourly',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([dueTask]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([
      {
        provider: 'codex',
        sessionId: dueTask.chatSessionId,
        streamId: dueTask.chatSessionId,
      } as any,
    ]);
    (service as any).startTaskExecution = jest.fn();

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(
      dueTask.id,
      expect.objectContaining({ nextRunAt: expect.any(String) })
    );
  });
  it('defers later retry bookkeeping after a task consumes the per-tick start cap', async () => {
    process.env.AGLIT_MAX_SCHEDULED_TASK_STARTS_PER_TICK = '1';
    const service = createService();
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const trigger = [
      {
        type: 'time',
        frequency: 'once',
        startDate: yesterday.toISOString().slice(0, 10),
        timeOfDay: '00:00',
        timezone: 'America/Los_Angeles',
        runOnNextAvailability: true,
      },
    ];
    const launchTasks = Array.from({ length: 3 }, (_, index) => ({
      id: 'task-launch-' + index,
      name: 'Launch task ' + index,
      status: 'draft',
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger,
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    })) as any[];
    const retryableTask = {
      id: 'task-retry-after-cap',
      name: 'Retry after cap',
      status: 'draft',
      lastRunAt: new Date(now.getTime() - 60_000).toISOString(),
      trigger,
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([...launchTasks, retryableTask]);
    service.taskService.listTaskRuns.mockImplementation(async taskId =>
      taskId === retryableTask.id
        ? [
            {
              id: 'run-failed-after-cap',
              taskId,
              startedAt: retryableTask.lastRunAt,
              status: 'failed',
            },
          ]
        : []
    );
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);
    (service as any).startTaskExecution = jest.fn().mockImplementation(async task => ({
      runId: 'run-' + task.id,
      sessionId: 'session-' + task.id,
      completion: Promise.resolve(),
    }));

    await (service as any).tick();

    expect((service as any).startTaskExecution).toHaveBeenCalledTimes(1);
    expect((service as any).startTaskExecution).not.toHaveBeenCalledWith(retryableTask, {
      triggerSource: 'time',
    });
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(
      retryableTask.id,
      expect.objectContaining({
        nextRunAt: expect.any(String),
      })
    );
  });

  it('prioritizes explicit retry timestamps before old blank run-on-availability tasks', async () => {
    process.env.AGLIT_MAX_SCHEDULED_TASK_STARTS_PER_TICK = '1';
    const service = createService();
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const trigger = [
      {
        type: 'time',
        frequency: 'once',
        startDate: yesterday.toISOString().slice(0, 10),
        timeOfDay: '00:00',
        timezone: 'America/Los_Angeles',
        runOnNextAvailability: true,
      },
    ];
    const blankTask = {
      id: 'task-old-blank',
      name: 'Old blank task',
      status: 'draft',
      createdAt: new Date(now.getTime() - 60 * 60_000).toISOString(),
      trigger,
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const retryTask = {
      id: 'task-explicit-retry',
      name: 'Explicit retry task',
      status: 'draft',
      createdAt: new Date(now.getTime() - 10 * 60_000).toISOString(),
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger,
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([blankTask, retryTask]);
    (service as any).startTaskExecution = jest.fn().mockImplementation(async task => ({
      runId: 'run-' + task.id,
      sessionId: 'session-' + task.id,
      completion: Promise.resolve(),
    }));

    await (service as any).tick();

    expect((service as any).startTaskExecution.mock.calls.map((call: any[]) => call[0].id)).toEqual(
      [retryTask.id]
    );
  });

  it('keeps a failed one-time task retryable even when lastRunAt is set', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-failed-last-run',
      name: 'Failed once task',
      status: 'draft',
      lastRunAt: new Date(now.getTime() - 60_000).toISOString(),
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.listTaskRuns.mockResolvedValue([
      { id: 'run-failed', taskId: task.id, startedAt: task.lastRunAt, status: 'failed' },
      {
        id: 'run-older-success',
        taskId: task.id,
        startedAt: new Date(now.getTime() - 120_000).toISOString(),
        status: 'succeeded',
      },
    ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-retry',
      sessionId: 'session-retry',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).toHaveBeenCalledWith(task, {
      triggerSource: 'time',
    });
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(task.id, { nextRunAt: null });
  });

  it('keeps an overdue runtime-interruption retry due without schedule catch-up enabled', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-overdue-runtime-retry',
      name: 'Overdue runtime retry',
      status: 'active',
      lastRunAt: new Date(now.getTime() - 10 * 60_000).toISOString(),
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.listTaskRuns.mockResolvedValue([
      {
        id: 'run-overdue-runtime-retry',
        taskId: task.id,
        startedAt: task.lastRunAt,
        finishedAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
        status: 'failed',
        errorDetails: 'Task run was marked running but no active provider invocation was found.',
      },
    ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-recovered',
      sessionId: 'session-recovered',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).toHaveBeenCalledWith(task, {
      triggerSource: 'time',
    });
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(task.id, { nextRunAt: null });
  });

  it('does not duplicate a one-time task while its latest run still has an active provider', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-running-last-run',
      name: 'Running once task',
      status: 'draft',
      lastRunAt: new Date(now.getTime() - 60_000).toISOString(),
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.listTaskRuns.mockResolvedValue([
      { id: 'run-running', taskId: task.id, startedAt: task.lastRunAt, status: 'running' },
    ]);
    jest
      .spyOn(chatOrchestratorModule, 'getActiveProviderInvocations')
      .mockReturnValue([
        { streamId: 'run-running', sessionId: 'run-running', agentId: 'aglit-agle-agent' } as any,
      ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-duplicate',
      sessionId: 'session-duplicate',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: null,
      status: 'active',
    });
  });

  it('canonicalizes legacy final-message task chats to durable queued ownership', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-timeout-generic-text-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    writeTimelineFixture(
      path.join(tempUserData, 'agents', 'lucas', 'sessions', 'created-chat-session'),
      [
        { role: 'user', content: 'Run delegated work.', timestamp: new Date().toISOString() },
        { role: 'assistant', content: 'Still running.', timestamp: new Date().toISOString() },
      ]
    );
    const service = createService();
    service.toolsProviderService.executeTool.mockResolvedValueOnce({
      isError: false,
      content: [{ type: 'text', text: 'Chat was queued and is still running.' }],
      _meta: {
        sessionId: 'created-chat-session',
        agentId: 'lucas',
        awaitFinalMessageTimedOut: true,
      },
    });
    const task = {
      id: 'task-timeout-with-generic-text',
      name: 'Run delegated work',
      trigger: [],
      sequence: {},
    } as any;
    const node = {
      id: 'node-timeout-with-generic-text',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        arguments: {
          action: 'send_message',
          message: 'Run delegated work',
          await_final_message: true,
        },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-timeout-with-generic-text',
      sessionId: 'task-timeout-with-generic-text-session',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      1,
      'p1_chat',
      expect.objectContaining({
        completion_mode: 'queued',
      }),
      expect.any(Object)
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[1]).not.toHaveProperty(
      'await_final_message'
    );
  });

  it('summarizes the current persisted todo step for progress notifications', () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-progress-step-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const sessionId = 'task-progress-step-session';
    const sessionPath = path.join(
      tempUserData,
      'agents',
      'aglit-agle-agent',
      'sessions',
      sessionId
    );
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'todo-list.json'),
      JSON.stringify({
        items: [
          { type: 'todo', content: 'Diagnose the failure', status: 'completed' },
          { type: 'todo', content: 'Verify iPhone notification delivery', status: 'pending' },
          { type: 'todo', content: 'Record deployment evidence', status: 'pending' },
        ],
      })
    );
    const service = createService();

    expect(
      (service as any).readTaskRunTodoProgress({
        id: 'run-progress-step',
        taskId: 'task-progress-step',
        status: 'running',
        startedAt: new Date().toISOString(),
        chatSessionId: sessionId,
      })
    ).toEqual({
      completed: 1,
      total: 3,
      pendingStep: 'Verify iPhone notification delivery',
    });

    expect(
      (service as any).readTaskRunTodoProgress({
        id: 'durable-run-progress-step',
        taskId: 'task-progress-step',
        state: 'running',
        sessionId,
        startedAt: Date.now(),
      })
    ).toEqual({
      completed: 1,
      total: 3,
      pendingStep: 'Verify iPhone notification delivery',
    });
  });

  it('does not treat the synthetic task session marker as an active provider', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-synthetic-marker',
      name: 'Synthetic marker task',
      status: 'draft',
      lastRunAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
      nextRunAt: null,
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const runningRun = {
      id: 'run-synthetic-marker',
      taskId: task.id,
      startedAt: task.lastRunAt,
      status: 'running',
      actionSnapshot: {
        workflowContext: { sessionId: 'task-task-synthetic-marker-run-synthetic-marker' },
      },
    };
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.listTaskRuns.mockResolvedValue([runningRun]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([
      {
        streamId: 'task-task-synthetic-marker-run-synthetic-marker',
        sessionId: 'task-task-synthetic-marker-run-synthetic-marker',
        agentId: 'aglit-agle-agent',
        provider: 'task',
      } as any,
    ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-duplicate',
      sessionId: 'session-duplicate',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        id: runningRun.id,
        status: 'failed',
        errorDetails: 'Task run was marked running but no active provider invocation was found.',
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ nextRunAt: expect.any(String) })
    );
  });

  it('does not resurrect an orphaned running projection after its durable run was cancelled', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-orphaned-running',
      name: 'Orphaned running task',
      status: 'draft',
      lastRunAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
      nextRunAt: null,
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const runningRun = {
      id: 'run-orphaned',
      taskId: task.id,
      startedAt: task.lastRunAt,
      status: 'running',
      actionSnapshot: { workflowContext: { sessionId: 'task-task-orphaned-running-run-orphaned' } },
    };
    const durableRun = {
      id: runningRun.id,
      taskId: task.id,
      sessionId: 'task-task-orphaned-running-run-orphaned',
      state: 'cancelled',
    };
    (service as any).durableRuntime = {
      get: jest.fn(async () => durableRun),
      resume: jest.fn(async () => true),
    };
    const requestBackfillTick = jest
      .spyOn(service as any, 'requestBackfillTick')
      .mockImplementation(() => undefined);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-duplicate',
      sessionId: 'session-duplicate',
      completion: Promise.resolve(),
    });

    await expect(
      (service as any).recordOrphanedRunningTaskRun(task, runningRun, now)
    ).resolves.toBeNull();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect((service as any).durableRuntime.resume).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
    expect(service.taskService.updateTask).not.toHaveBeenCalled();
    expect(requestBackfillTick).not.toHaveBeenCalled();
  });

  it('never terminates a live provider merely because its session artifacts are quiet', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-live-quiet-provider',
      name: 'Live quiet provider',
      status: 'active',
      lastRunAt: new Date(now.getTime() - 30 * 60_000).toISOString(),
      nextRunAt: null,
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const runningRun = {
      id: 'run-live-quiet-provider',
      taskId: task.id,
      startedAt: task.lastRunAt,
      status: 'running',
      actionSnapshot: { workflowContext: { sessionId: 'live-quiet-provider-session' } },
    } as any;
    service.taskService.listTaskRuns.mockResolvedValue([runningRun]);
    jest.spyOn(service as any, 'isTaskRunProviderActive').mockReturnValue(true);
    jest.spyOn(service as any, 'getRecentTaskRunSessionActivityMs').mockReturnValue(0);
    const nextRun = await (service as any).ensureNextRun(task, now);

    expect(nextRun).toBeNull();
    expect(service.taskService.recordTaskRun).not.toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ status: 'failed' })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: null,
      status: 'active',
    });
  });

  it('keeps a running task in restart grace while its session is still producing activity', async () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-provider-restart-grace-'));
    const sessionId = 'provider-restart-grace-session';
    const timelineDir = path.join(tempUserData, 'sessions', sessionId, 'timeline');
    fs.mkdirSync(timelineDir, { recursive: true });
    fs.writeFileSync(path.join(timelineDir, 'manifest.json'), '{}', 'utf8');
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);

    const now = new Date();
    const task = {
      id: 'task-provider-restart-grace',
      name: 'Provider restart grace',
      status: 'active',
      lastRunAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
      nextRunAt: null,
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const runningRun = {
      id: 'run-provider-restart-grace',
      taskId: task.id,
      startedAt: task.lastRunAt,
      status: 'running',
      chatSessionId: sessionId,
      actionSnapshot: { workflowContext: { sessionId } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.listTaskRuns.mockResolvedValue([runningRun]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);

    await (service as any).tick();

    expect(service.taskService.recordTaskRun).not.toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ status: 'failed' })
    );
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ nextRunAt: expect.any(String) })
    );
  });

  it('restores a failed run to running when its provider resumes in the same session', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-provider-resumed',
      name: 'Provider resumed task',
      status: 'active',
      lastRunAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
      nextRunAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const failedRun = {
      id: 'run-provider-resumed',
      taskId: task.id,
      startedAt: task.lastRunAt,
      finishedAt: now.toISOString(),
      status: 'failed',
      errorDetails: 'Provider stopped unexpectedly.',
      actionSnapshot: { workflowContext: { sessionId: 'provider-resumed-session' } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.listTaskRuns.mockResolvedValue([failedRun]);
    (service as any).isTaskRunProviderActive = jest.fn(() => true);

    await (service as any).tick();

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        id: failedRun.id,
        status: 'running',
        summary: expect.stringContaining('resumed provider execution'),
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: null,
      status: 'active',
    });
  });

  it('keeps completed task state authoritative without terminating a leftover provider', async () => {
    const service = createService();
    (service as any).resumeSatisfiedWaits = jest.fn();
    (service as any).scheduledTaskSnapshot = [];
    (service as any).scheduledTaskSnapshotAt = 0;
    const now = new Date();
    const task = {
      id: 'task-provider-completed-too-early',
      name: 'Provider still composing',
      status: 'completed',
      lastRunAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
      nextRunAt: null,
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const succeededRun = {
      id: 'run-provider-completed-too-early',
      taskId: task.id,
      startedAt: task.lastRunAt,
      finishedAt: now.toISOString(),
      status: 'succeeded',
      actionSnapshot: {
        workflowContext: { sessionId: 'provider-completed-too-early-session' },
      },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.listTaskRuns.mockResolvedValue([succeededRun]);
    await (service as any).tick();

    expect(service.taskService.listTaskRuns).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
  });

  it('rechecks a cached running task after provider exit without completing from todos alone', async () => {
    const service = createService();
    const now = new Date();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-running-cache-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const runId = 'run-cached-provider-exit';
    const sessionDir = path.join(tempUserData, 'sessions', runId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'todo-list.json'),
      JSON.stringify({ items: [{ id: 'todo-1', status: 'completed', content: 'Done' }] })
    );
    const task = {
      id: 'task-cached-provider-exit',
      name: 'Cached provider exit task',
      status: 'active',
      updatedAt: now.toISOString(),
      lastRunAt: new Date(now.getTime() - 60_000).toISOString(),
      nextRunAt: null,
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const runningRun = {
      id: runId,
      taskId: task.id,
      startedAt: task.lastRunAt,
      status: 'running',
    };
    service.taskService.listTaskRuns.mockResolvedValue([runningRun]);
    let providerActive = true;
    jest
      .spyOn(chatOrchestratorModule, 'getActiveProviderInvocations')
      .mockImplementation(() =>
        providerActive
          ? ([{ streamId: runId, sessionId: runId, agentId: 'aglit-agle-agent' }] as any)
          : []
      );

    await (service as any).ensureNextRun(task, now);
    providerActive = false;
    await (service as any).ensureNextRun(task, new Date(now.getTime() + 61_000));

    // Two lifecycle reads plus the bounded retry-history audit after the provider disappears.
    expect(service.taskService.listTaskRuns).toHaveBeenCalledTimes(3);
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ id: runId, status: 'failed' })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ nextRunAt: expect.any(String), status: 'active' })
    );
  });

  it('does not complete a paused manual run from resolved todos alone', async () => {
    const service = createService();
    const now = new Date();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-paused-run-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const runId = 'run-paused-manual';
    const sessionDir = path.join(tempUserData, 'sessions', runId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'todo-list.json'),
      JSON.stringify({ items: [{ id: 'todo-1', status: 'completed', content: 'Done' }] })
    );
    const task = {
      id: 'task-paused-manual',
      name: 'Paused manual task',
      status: 'paused',
      latestRunStatus: 'running',
      updatedAt: now.toISOString(),
      lastRunAt: new Date(now.getTime() - 60_000).toISOString(),
      nextRunAt: null,
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.listTaskRuns.mockResolvedValue([
      { id: runId, taskId: task.id, startedAt: task.lastRunAt, status: 'running' },
    ]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);
    (service as any).startTaskExecution = jest.fn();

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ status: 'completed' })
    );
  });

  it('cancels a stale durable running run when no scheduler or provider execution owns it', async () => {
    const service = createService();
    const task = {
      id: 'task-orphan-cancel',
      name: 'Orphan cancellation',
      status: 'active',
      trigger: [],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const run = {
      id: 'run-orphan-cancel',
      taskId: task.id,
      status: 'running',
      startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      actionSnapshot: { workflowContext: { sessionId: 'orphan-cancel-session' } },
    } as any;
    service.taskService.listTaskRuns.mockResolvedValue([run]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);

    await expect(service.reconcileOrphanedRunningRunCancellation(task)).resolves.toBe(true);

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        id: run.id,
        status: 'cancelled',
        finishedAt: expect.any(String),
        errorDetails: expect.stringContaining('no active scheduler execution'),
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, { status: 'active' });
  });

  it('does not reconcile a fresh durable running run as orphaned', async () => {
    const service = createService();
    const task = {
      id: 'task-fresh-cancel',
      name: 'Fresh cancellation',
      status: 'active',
      trigger: [],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTaskRuns.mockResolvedValue([
      {
        id: 'run-fresh-cancel',
        taskId: task.id,
        status: 'running',
        startedAt: new Date().toISOString(),
      },
    ] as any);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);

    await expect(service.reconcileOrphanedRunningRunCancellation(task)).resolves.toBe(false);
    expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
  });

  it('preserves a matching detached provider instead of cancelling its stale run', async () => {
    const service = createService();
    const sessionId = 'detached-provider-session';
    const task = {
      id: 'task-detached-provider-cancel',
      name: 'Detached provider cancellation',
      status: 'active',
      trigger: [],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const run = {
      id: 'run-detached-provider-cancel',
      taskId: task.id,
      status: 'running',
      startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      chatSessionId: sessionId,
      actionSnapshot: { workflowContext: { sessionId } },
    } as any;
    service.taskService.listTaskRuns.mockResolvedValue([run]);
    jest.spyOn(chatOrchestratorModule, 'getResidentProviderInvocations').mockReturnValue([
      {
        streamId: sessionId,
        sessionId,
        pid: 626_262,
        provider: 'codex',
        status: 'active',
      } as any,
    ]);
    const coldStopPersistedProviderInvocation = jest
      .spyOn(chatOrchestratorModule, 'coldStopPersistedProviderInvocation')
      .mockReturnValue(true);

    await expect(service.reconcileOrphanedRunningRunCancellation(task)).resolves.toBe(false);

    expect(coldStopPersistedProviderInvocation).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
  });

  it('preserves a matching old-generation provider task tree', async () => {
    const service = createService();
    const sessionId = 'old-generation-provider-task-session';
    const task = {
      id: 'task-old-generation-cancel',
      name: 'Old generation cancellation',
      status: 'active',
      trigger: [],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTaskRuns.mockResolvedValue([
      {
        id: 'run-old-generation-cancel',
        taskId: task.id,
        status: 'running',
        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        chatSessionId: sessionId,
        actionSnapshot: { workflowContext: { sessionId } },
      },
    ] as any);
    jest.spyOn(chatOrchestratorModule, 'getResidentProviderInvocations').mockReturnValue([
      {
        streamId: sessionId,
        sessionId,
        pid: 717_171,
        provider: 'task',
        status: 'active',
      },
    ]);
    const coldStop = jest
      .spyOn(chatOrchestratorModule, 'coldStopPersistedProviderInvocation')
      .mockReturnValue(true);
    await expect(service.reconcileOrphanedRunningRunCancellation(task)).resolves.toBe(false);
    expect(coldStop).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
  });

  it('reconciles a running record without reopening a terminal task', async () => {
    const service = createService();
    const task = {
      id: 'task-terminal-stop',
      name: 'Terminal stop',
      status: 'completed',
      ticketId: 'AGLE-9999',
      trigger: [],
    } as any;
    const run = {
      id: 'run-terminal-stop',
      taskId: task.id,
      status: 'running',
      startedAt: new Date().toISOString(),
    } as any;
    service.taskService.listTaskRuns.mockResolvedValue([run]);
    jest.spyOn(service, 'requestCancel').mockReturnValue(true);
    await expect(service.stopTaskForTerminalStatus(task)).resolves.toEqual({
      cancelRequested: true,
      providerTerminated: false,
      runReconciled: true,
    });
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ status: 'cancelled', finishedAt: expect.any(String) })
    );
    expect(service.taskService.updateTask).not.toHaveBeenCalled();
  });

  it('marks a linked inactive session terminal when a task is externally completed', async () => {
    const service = createService();
    const task = {
      id: 'task-linked-inactive-session',
      name: 'Linked inactive session',
      status: 'completed',
      ticketId: 'AGLE-10001',
      chatSessionId: 'inactive-task-session',
      trigger: [],
      sequence: {
        tool: {
          id: 'chat',
          type: 'call-tool',
          config: { toolId: 'p1_chat', agentId: 'aglit-agle-agent', arguments: {} },
        },
      },
    } as any;
    service.taskService.listTaskRuns.mockResolvedValue([]);
    const lifecycleState = await import('../chat/session-lifecycle-state-service');
    const persistTerminal = jest
      .spyOn(lifecycleState, 'persistSessionTerminalState')
      .mockResolvedValue(true);

    await expect(service.stopTaskForTerminalStatus(task)).resolves.toEqual({
      cancelRequested: false,
      providerTerminated: false,
      runReconciled: false,
    });
    expect(persistTerminal).toHaveBeenCalledWith('inactive-task-session', 'completed', {
      agentId: 'aglit-agle-agent',
    });
  });

  it('stops a paused task provider owned by an older runtime generation', async () => {
    const service = createService();
    const sessionId = 'task-old-generation-invoice-run';
    const task = {
      id: 'old-generation-invoice',
      name: 'Review invoices',
      status: 'paused',
      chatSessionId: sessionId,
      latestRunChatSessionId: sessionId,
      trigger: [],
    } as any;
    service.taskService.listTaskRuns.mockResolvedValue([]);
    const lifecycleState = await import('../chat/session-lifecycle-state-service');
    jest.spyOn(lifecycleState, 'persistSessionTerminalState').mockResolvedValue(true);
    const localStop = jest
      .spyOn(chatOrchestratorModule, 'killProcessBySessionId')
      .mockReturnValue(false);
    const durableStop = jest
      .spyOn(chatOrchestratorModule, 'coldStopPersistedProviderInvocationsForSession')
      .mockReturnValue(1);
    const processTree = await import('../chat/provider-process-tree-service');
    const residentStop = jest
      .spyOn(processTree, 'coldStopResidentProviderProcessesForSession')
      .mockResolvedValue(0);

    await expect(service.stopTaskForTerminalStatus(task)).resolves.toEqual({
      cancelRequested: false,
      providerTerminated: true,
      runReconciled: false,
    });
    expect(localStop).toHaveBeenCalledWith(sessionId, 'SIGTERM', { markUserCancelled: true });
    expect(durableStop).toHaveBeenCalledTimes(1);
    expect(durableStop).toHaveBeenCalledWith(sessionId, { markSessionCancelled: true });
    expect(residentStop).toHaveBeenCalledWith(sessionId);
    expect(service.taskService.updateTask).not.toHaveBeenCalled();
  });

  it('pauses queued work when a manager request uses the employee owning session', async () => {
    const service = createService() as any;
    const task = {
      id: 'delegated-pause',
      name: 'Paused work',
      status: 'paused',
      resolution: 'completed',
      trigger: [],
    };
    service.taskService.listTaskRuns.mockResolvedValue([
      { id: 'queued-run', taskId: task.id, status: 'pending' },
    ]);
    const identity = jest
      .spyOn(service, 'readActiveTaskSessionIdentityKeys')
      .mockResolvedValue(new Set([task.id]));
    await expect(
      service.stopTaskForTerminalStatus(task, {
        callerSessionId: 'employee-owning-session',
      })
    ).resolves.toMatchObject({ runReconciled: true });
    expect(identity).not.toHaveBeenCalled();
    expect(service.durableRuntime.pauseTask).toHaveBeenCalledWith(task.id);
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ id: 'queued-run', status: 'cancelled' })
    );
  });

  it('lets a task owner emit its terminal reply after persisting completion', async () => {
    const service = createService();
    const task = {
      id: 'task-self-completion',
      name: 'Self completion',
      status: 'completed',
      ticketId: 'AGLE-10000',
      trigger: [],
    } as any;
    jest
      .spyOn(service as any, 'readActiveTaskSessionIdentityKeys')
      .mockReturnValue(new Set([task.id]));
    const requestCancel = jest.spyOn(service, 'requestCancel');
    await expect(
      service.stopTaskForTerminalStatus(task, { callerSessionId: 'owning-task-session' })
    ).resolves.toEqual({
      cancelRequested: false,
      providerTerminated: false,
      runReconciled: false,
    });
    expect(requestCancel).not.toHaveBeenCalled();
    expect(service.taskService.listTaskRuns).not.toHaveBeenCalled();
  });

  it('does not reconcile a stale run while the scheduler still owns the task', async () => {
    const service = createService();
    const task = {
      id: 'task-live-cancel',
      name: 'Live cancellation',
      status: 'active',
      trigger: [],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    (service as any).runningTaskCounts.set(task.id, 1);

    await expect(service.reconcileOrphanedRunningRunCancellation(task)).resolves.toBe(false);
    expect(service.taskService.listTaskRuns).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
  });

  it('finalizes an orphaned running one-time task that already responded to the user', async () => {
    const service = createService();
    const now = new Date();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-handoff-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const runId = 'run-user-handoff';
    const handoffAt = new Date(now.getTime() - 30_000).toISOString();
    writeTimelineFixture(path.join(tempUserData, 'sessions', runId), [
      {
        role: 'tool',
        tool_name: 'p1_system',
        content: 'OK',
        arguments: { action: 'respond_to_user' },
        timestamp: handoffAt,
      },
    ]);
    const task = {
      id: 'task-user-handoff',
      name: 'User handoff task',
      status: 'draft',
      lastRunAt: new Date(now.getTime() - 60_000).toISOString(),
      nextRunAt: now.toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const runningRun = {
      id: runId,
      taskId: task.id,
      startedAt: task.lastRunAt,
      status: 'running',
    };
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.listTaskRuns.mockResolvedValue([runningRun]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-duplicate',
      sessionId: 'session-duplicate',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        id: runningRun.id,
        status: 'succeeded',
        finishedAt: handoffAt,
        summary: 'Task "User handoff task" reached respond_to_user.',
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: null,
      status: 'completed',
    });
  });

  it('converges a cancelled paused run after its completed task delivers an audited reply', async () => {
    const service = createService();
    const now = new Date();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-paused-handoff-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const runId = 'run-paused-handoff';
    const startedAt = new Date(now.getTime() - 60_000).toISOString();
    const handoffAt = new Date(now.getTime() - 30_000).toISOString();
    writeTimelineFixture(path.join(tempUserData, 'sessions', runId), [
      {
        role: 'tool',
        tool_name: 'p1_system',
        content: 'Response delivered to the user.',
        arguments: { action: 'respond_to_user' },
        timestamp: handoffAt,
      },
    ]);
    const task = {
      id: 'task-paused-handoff',
      name: 'Recovered paused task',
      status: 'completed',
      resolution: 'completed',
      lastRunAt: startedAt,
      nextRunAt: null,
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const cancelledRun = {
      id: runId,
      taskId: task.id,
      startedAt,
      finishedAt: new Date(now.getTime() - 45_000).toISOString(),
      status: 'cancelled',
      summary: 'Task "Recovered paused task" finalized as paused.',
    };
    service.taskService.listTaskRuns.mockResolvedValue([cancelledRun]);

    await expect(service.stopTaskForTerminalStatus(task)).resolves.toEqual({
      cancelRequested: false,
      providerTerminated: false,
      runReconciled: true,
    });

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        id: cancelledRun.id,
        status: 'succeeded',
        finishedAt: handoffAt,
        summary: 'Task "Recovered paused task" reached respond_to_user.',
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: null,
      status: 'completed',
    });
  });

  it('ignores a stale handoff when a task reuses an older chat session', () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-stale-handoff-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const sessionId = 'reused-task-session';
    writeTimelineFixture(path.join(tempUserData, 'sessions', sessionId), [
      {
        role: 'tool',
        tool_name: 'p1_system',
        content: 'Old completion',
        arguments: { action: 'respond_to_user' },
        timestamp: '2026-07-18T09:57:33.533Z',
      },
    ]);

    expect(
      (service as any).readTaskRunUserHandoff({
        id: 'new-run-id',
        status: 'running',
        startedAt: '2026-07-18T10:31:16.303Z',
        chatSessionId: sessionId,
      })
    ).toBeNull();
  });

  it('does not finalize a task when a waiting interaction resolves with the next user delta', () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-waiting-reply-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const sessionId = 'waiting-reply-session';
    writeTimelineFixture(path.join(tempUserData, 'sessions', sessionId), [
      {
        role: 'user',
        content: 'Please update the icon too.',
        timestamp: '2026-08-27T12:00:00.000Z',
      },
      {
        role: 'tool',
        tool_name: 'p1_system',
        content: '[USER MESSAGE] Please update the icon too.',
        arguments: { action: 'respond_to_user' },
        metadata: { waitingForUserResolved: true },
        timestamp: '2026-08-27T12:00:00.010Z',
      },
    ]);

    expect(
      (service as any).readTaskRunUserHandoff({
        id: 'waiting-reply-run',
        status: 'running',
        startedAt: '2026-08-27T11:59:00.000Z',
        chatSessionId: sessionId,
      })
    ).toBeNull();
  });

  it('detects handoff and unresolved todos in legacy agent-scoped task sessions', async () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-agent-scoped-session-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const sessionId = 'agent-scoped-run';
    const sessionDir = path.join(tempUserData, 'agents', 'aglit-agle-agent', 'sessions', sessionId);
    writeTimelineFixture(sessionDir, [
      {
        role: 'tool',
        tool_name: 'p1_system',
        content: 'Need input',
        arguments: { action: 'request_clarification' },
        timestamp: '2026-06-24T08:16:11.100Z',
      },
    ]);
    fs.writeFileSync(
      path.join(sessionDir, 'todo-list.json'),
      JSON.stringify({
        items: [{ id: 'todo-1', status: 'pending', content: 'Still needs work' }],
      })
    );
    const run = {
      id: 'run-wrapper-id',
      status: 'running',
      chatSessionId: sessionId,
      actionSnapshot: { workflowContext: { sessionId } },
    } as any;

    expect((service as any).readTaskRunUserHandoff(run)).toEqual({
      action: 'request_clarification',
      timestamp: '2026-06-24T08:16:11.100Z',
    });
    expect((service as any).readTaskRunTodosResolved(run)).toBe(false);
  });

  it('does not treat not-possible todo cancellations as successful resolution', () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-not-possible-todo-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const sessionId = 'not-possible-session';
    const sessionDir = path.join(tempUserData, 'sessions', sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'todo-list.json'),
      JSON.stringify({
        items: [
          {
            id: 'todo-1',
            status: 'cancelled',
            cancelledType: 'not_possible',
            content: 'Production proof was not completed',
          },
        ],
      })
    );
    const run = { id: 'run-wrapper-id', status: 'running', chatSessionId: sessionId } as any;

    expect((service as any).readTaskRunTodosResolved(run)).toBe(false);
  });

  it('records explicit task completion without treating intermediate audit steps as a provider recovery gate', async () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-unresolved-handoff-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const sessionId = 'unresolved-handoff-session';
    const sessionDir = path.join(tempUserData, 'sessions', sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'todo-list.json'),
      JSON.stringify({ items: [{ id: 'todo-1', status: 'pending', content: 'Verify prod UI' }] })
    );
    const task = { id: 'task-unresolved-handoff', name: 'Verify prod UI' } as any;
    const run = {
      id: 'run-unresolved-handoff',
      taskId: task.id,
      status: 'running',
      chatSessionId: sessionId,
    } as any;
    await (service as any).recordUserHandoffRunningTaskRun(
      task,
      run,
      { type: 'handoff', action: 'respond_to_user' },
      new Date('2026-07-22T12:00:00.000Z')
    );

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        status: 'succeeded',
        summary: 'Task "Verify prod UI" reached respond_to_user.',
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: null,
      status: 'completed',
    });
  });

  it('pauses a task awaiting clarification without falsely completing its run', async () => {
    const service = createService();
    const task = { id: 'task-needs-login', name: 'Deploy mobile app' } as any;
    const run = {
      id: 'run-needs-login',
      taskId: task.id,
      status: 'running',
      startedAt: '2026-07-10T08:00:00.000Z',
    } as any;

    await (service as any).recordUserHandoffRunningTaskRun(
      task,
      run,
      {
        type: 'handoff',
        action: 'request_clarification',
        timestamp: '2026-07-10T08:01:00.000Z',
      },
      new Date('2026-07-10T08:01:00.000Z')
    );

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(task.id, {
      ...run,
      status: 'running',
      summary: 'Task "Deploy mobile app" is awaiting user clarification.',
    });
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: null,
      status: 'paused',
    });
  });

  it('pauses the durable run for clarification instead of succeeding and restarting it', async () => {
    const service = createService() as any;
    const task = { id: 'task-needs-user-input', name: 'Verify physical device' } as any;
    const run = {
      id: 'run-needs-user-input',
      taskId: task.id,
      sessionId: 'session-needs-user-input',
      state: 'running',
      ownerId: 'test-owner',
    } as any;
    const persistedRun = {
      id: run.id,
      taskId: task.id,
      chatSessionId: run.sessionId,
      status: 'running',
      startedAt: '2026-08-08T04:00:00.000Z',
    } as any;

    service.leaseOwnerId = 'test-owner';
    service.taskService.getTask.mockResolvedValue(task);
    service.taskService.getTaskRun = jest.fn(async () => persistedRun);
    service.readTaskRunUserHandoffState = jest.fn(() => ({
      handoff: {
        action: 'request_clarification',
        timestamp: '2026-08-08T04:01:00.000Z',
      },
      latestUserMessageAtMs: null,
    }));
    service.recordUserHandoffRunningTaskRun = jest.fn(async () => {});
    service.durableRuntime = {
      pause: jest.fn(async () => true),
      setState: jest.fn(async () => true),
      appendEvent: jest.fn(async () => ({})),
      finish: jest.fn(async () => ({ changed: true, run })),
    };

    await expect(service.reconcileDurableRunTerminalHandoff(run, 'test')).resolves.toBe(true);

    expect(service.durableRuntime.pause).toHaveBeenCalledWith(run.id, 'test-owner');
    expect(service.durableRuntime.appendEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: run.id,
        type: 'run.paused_for_input',
      })
    );
    expect(service.durableRuntime.finish).not.toHaveBeenCalled();
  });

  it('uses a recovered report chat binding before closing an audited hourly handoff', async () => {
    const service = createService() as any;
    const task = {
      id: 'task-hourly-recovery',
      name: 'Team stand-up',
      chatSessionId: 'timer-wrapper-chat',
      reportHandoffPolicy: 'hourly_persistent_chat',
    } as any;
    const recoveredTask = { ...task, chatSessionId: 'original-standup-chat' };
    const run = {
      id: 'hourly-wrapper-run',
      taskId: task.id,
      sessionId: recoveredTask.chatSessionId,
      state: 'running',
      ownerId: 'test-owner',
    } as any;
    const persistedRun = {
      id: run.id,
      taskId: task.id,
      chatSessionId: recoveredTask.chatSessionId,
      status: 'running',
      startedAt: '2026-10-01T18:00:00.000Z',
    } as any;
    service.leaseOwnerId = 'test-owner';
    service.taskService.getTask.mockResolvedValue(task);
    service.taskService.getTaskForExecution.mockResolvedValue(recoveredTask);
    service.taskService.getTaskRun = jest.fn(async () => persistedRun);
    service.readTaskRunUserHandoffState = jest.fn(() => ({
      handoff: { action: 'respond_to_user', timestamp: '2026-10-01T18:30:00.000Z' },
      latestUserMessageAtMs: null,
    }));
    service.recordUserHandoffRunningTaskRun = jest.fn(async () => 'completed');
    service.durableRuntime = {
      finish: jest.fn(async () => ({ changed: true, run })),
      appendEvent: jest.fn(async () => ({})),
    };

    await expect(service.reconcileDurableRunTerminalHandoff(run, 'test')).resolves.toBe(true);
    expect(service.taskService.getTaskForExecution).toHaveBeenCalledWith(task.id);
    expect(service.recordUserHandoffRunningTaskRun).toHaveBeenCalledWith(
      recoveredTask,
      persistedRun,
      expect.objectContaining({ type: 'handoff', action: 'respond_to_user' }),
      expect.any(Date)
    );
    expect(service.durableRuntime.finish).toHaveBeenCalledWith(
      expect.objectContaining({ runId: run.id, state: 'succeeded' })
    );
  });

  it('keeps a durable run active after provider-exit final prose', async () => {
    const service = createService() as any;
    const task = { id: 'task-final-answer', name: 'Return exact phrase' } as any;
    const run = {
      id: 'run-final-answer',
      taskId: task.id,
      sessionId: 'session-final-answer',
      state: 'running',
      ownerId: 'test-owner',
    } as any;
    const persistedRun = {
      id: run.id,
      taskId: task.id,
      chatSessionId: run.sessionId,
      status: 'running',
      startedAt: '2026-08-08T04:00:00.000Z',
    } as any;

    service.leaseOwnerId = 'test-owner';
    service.taskService.getTask.mockResolvedValue(task);
    service.taskService.getTaskRun = jest.fn(async () => persistedRun);
    service.readTaskRunUserHandoffState = jest.fn(() => ({
      handoff: null,
      latestUserMessageAtMs: Date.parse('2026-08-08T04:01:00.000Z'),
    }));
    service.readTaskRunFinalMessageCompletion = jest.fn(() => false);
    service.recordUserHandoffRunningTaskRun = jest.fn(async () => {});
    service.durableRuntime = {
      finish: jest.fn(async () => ({ changed: true, run })),
      appendEvent: jest.fn(async () => ({})),
    };

    await expect(service.reconcileDurableRunTerminalHandoff(run, 'test')).resolves.toBe(false);

    expect(service.recordUserHandoffRunningTaskRun).not.toHaveBeenCalled();
    expect(service.durableRuntime.finish).not.toHaveBeenCalled();
  });

  it('does not treat persisted active-provider records without a live process as fresh forever', () => {
    const service = createService();
    const now = Date.now();
    const ids = new Set(['stale-session']);

    expect(
      (service as any).isFreshTaskProviderInvocation(
        {
          sessionId: 'stale-session',
          status: 'active',
          ownerProcessPid: 999999999,
          lastActivity: now - 11 * 60_000,
        },
        ids,
        now
      )
    ).toBe(false);
    expect(
      (service as any).isFreshTaskProviderInvocation(
        {
          sessionId: 'stale-session',
          status: 'active',
          hasPendingApproval: true,
          lastActivity: now - 1_000,
        },
        ids,
        now
      )
    ).toBe(true);
  });

  it('does not treat resolved todos as a terminal user response', async () => {
    const service = createService();
    const now = new Date();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-todos-resolved-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const runId = 'run-todos-resolved';
    const sessionDir = path.join(tempUserData, 'sessions', runId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'todo-list.json'),
      JSON.stringify({
        items: [
          { id: 'todo-1', status: 'completed', content: 'Done' },
          { id: 'todo-2', status: 'cancelled', content: 'Cancelled with reason' },
        ],
      })
    );
    const task = {
      id: 'task-todos-resolved',
      name: 'Todos resolved task',
      status: 'draft',
      lastRunAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
      nextRunAt: now.toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    const runningRun = {
      id: runId,
      taskId: task.id,
      startedAt: task.lastRunAt,
      status: 'running',
    };
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.listTaskRuns.mockResolvedValue([runningRun]);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-duplicate',
      sessionId: 'session-duplicate',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.taskService.recordTaskRun).not.toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ status: 'succeeded' })
    );
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ status: 'completed' })
    );
  });

  it('clears the active run marker when a scheduled task fails to start', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-start-fails',
      name: 'Task start fails',
      status: 'draft',
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    (service as any).startTaskExecution = jest.fn().mockRejectedValue(new Error('boom'));

    await (service as any).tick();

    expect((service as any).hasActiveRun(task.id)).toBe(false);
  });

  it('keeps overdue one-time run-on-availability tasks due while they are already active', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-already-active',
      name: 'Task already active',
      status: 'draft',
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    (service as any).incrementActiveRun(task.id);

    await (service as any).tick();

    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: expect.any(String),
    });
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(task.id, { nextRunAt: null });
  });

  it('does not run paused tasks even when their trigger is due', async () => {
    const service = createService();
    const now = new Date();
    const pausedTask = {
      id: 'task-paused',
      name: 'Paused task',
      status: 'paused',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: { tool: { config: { agentId: 'aglit-agle-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([pausedTask]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-paused',
      sessionId: 'session-paused',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
  });
});

describe('TaskSchedulerService refreshed due-time admission', () => {
  const now = '2026-10-04T00:00:34.612Z';
  const overdue = '2026-10-04T00:00:00.000Z';
  const future = '2026-10-04T00:30:00.000Z';
  const sessionId = 'd89d0edc-3301-4677-bd85-cb9157f82347';
  let tempUserData: string;
  const originalDisableTaskResumption = process.env.AGLIT_DISABLE_TASK_RESUMPTION;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.useFakeTimers().setSystemTime(new Date(now));
    delete process.env.AGLIT_DISABLE_TASK_RESUMPTION;
    tempUserData = writeDispatchedChatFixture('root-agent', sessionId);
    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);
  });

  afterEach(() => {
    fs.rmSync(tempUserData, { recursive: true, force: true });
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (originalDisableTaskResumption === undefined) {
      delete process.env.AGLIT_DISABLE_TASK_RESUMPTION;
    } else {
      process.env.AGLIT_DISABLE_TASK_RESUMPTION = originalDisableTaskResumption;
    }
  });

  const createAdmission = (nextRunAt: string | null = overdue, triggerless = false) => {
    const service = createService() as any;
    let task = {
      id: 'task-due-time',
      name: 'Due-time admission',
      status: 'active',
      chatSessionId: sessionId,
      nextRunAt,
      reportHandoffPolicy: triggerless ? undefined : 'hourly_persistent_chat',
      trigger: triggerless
        ? []
        : [
            {
              type: 'time',
              frequency: 'custom',
              cronExpression: '*/30 * * * *',
              timezone: 'America/Los_Angeles',
              runOnNextAvailability: true,
            },
          ],
      sequence: {
        tool: {
          id: 'chat',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            arguments: { action: 'send_message', create_session_id: '{{workflow.sessionId}}' },
          },
        },
      },
    } as any;
    service.scheduledTaskSnapshot = [{ ...task, nextRunAt: overdue }];
    service.scheduledTaskSnapshotAt = Date.now();
    service.taskService.getTask.mockImplementation(async () => task);
    service.taskService.getTaskForExecution.mockImplementation(async () => task);
    service.taskService.updateTask.mockImplementation(async (_id: string, updates: any) => {
      task = { ...task, ...updates };
      return task;
    });
    service.taskService.advanceTaskNextRunIfCurrent = jest.fn(
      async (expected: any, nextRunAt: string) => {
        await service.taskService.updateTask(expected.id, { nextRunAt });
        return true;
      }
    );
    service.getActiveRunCount = jest.fn(async () => 0);
    service.hasActiveProviderForTask = jest.fn(async () => false);
    service.waitForProviderStartupOrTerminalRun = jest.fn(async () => {});
    service.leaseOwnerId = 'due-time-owner';
    let durableRun: any;
    service.taskRunEnqueue = {
      enqueue: jest.fn(async (input: any) => {
        durableRun = {
          id: input.runId,
          taskId: input.taskId,
          sessionId: input.sessionId,
          state: 'waiting',
          ownerId: null,
        };
        return { run: durableRun, deduplicated: false };
      }),
    };
    Object.assign(service.durableRuntime, {
      claim: jest.fn(async () => {
        durableRun = { ...durableRun, state: 'starting', ownerId: service.leaseOwnerId };
        return durableRun;
      }),
      get: jest.fn(async () => durableRun ?? null),
      appendEvent: jest.fn(async () => ({})),
      finish: jest.fn(async () => true),
    });
    service.executeTask = jest.fn(async () => 'pending');
    return { service, getTask: () => task };
  };

  const createConsumedOccurrence = (state = 'succeeded') => {
    jest.setSystemTime(new Date('2026-10-04T03:48:20.204Z'));
    const fixture = createAdmission(future);
    const { service, getTask } = fixture;
    service.scheduledTaskSnapshot = [{ ...getTask() }];
    const consumed = {
      id: '6975adb8-2ba3-4e63-854c-a6c179a3b662',
      taskId: getTask().id,
      sessionId,
      triggerKind: 'time',
      triggerKey: `${getTask().id}:time:${future}`,
      state,
      finishedAt: Date.parse('2026-10-04T00:01:04.505Z'),
      attempt: 1,
    };
    const enqueueFresh = service.taskRunEnqueue.enqueue.getMockImplementation();
    service.taskRunEnqueue.enqueue.mockImplementation(async (input: any) =>
      input.trigger.key === `time:${future}`
        ? { run: consumed, deduplicated: true }
        : enqueueFresh(input)
    );
    return { ...fixture, consumed };
  };

  const createPersistentConsumedOccurrence = async () => {
    // Keep the test clock deterministic while real SQLite workers and subscriptions use real timers.
    jest.useFakeTimers({
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'nextTick',
        'queueMicrotask',
        'performance',
      ],
    });
    const { FileStorageManager } = require('../core/file-storage-manager');
    const { SqliteStorageBackend } = require('../core/sqlite-storage-backend');
    const { TaskService } = require('./task-service');
    const workspace = require('../workspace/workspace-service');
    jest.spyOn(workspace, 'isManagedTaskId').mockResolvedValue(false);
    const fixture = createConsumedOccurrence();
    const storage = new FileStorageManager();
    const writer = new SqliteStorageBackend(tempUserData);
    const reader = new TaskService(storage) as any;
    const task = {
      ...fixture.getTask(),
      ticketId: 'AGLI-2615',
      workspaceId: 'scheduler-race-workspace',
      categories: [],
      createdAt: overdue,
      updatedAt: overdue,
      note: 'Preserve unrelated task fields',
      sequence: {
        ...fixture.getTask().sequence,
        tool: {
          ...fixture.getTask().sequence.tool,
          config: {
            ...fixture.getTask().sequence.tool.config,
            arguments: { action: 'send_message', message: 'Report progress' },
          },
        },
      },
    };
    const key = `task:${task.id}`;
    await storage.put('tasks', key, task);
    reader.resolveCanonicalTaskId = jest.fn(async (id: string) => id);
    reader.getTaskForExecution = jest.fn(async () => storage.get('tasks', key));
    reader.getTaskForLifecycle = reader.getTaskForExecution;
    reader.assignTaskTicketFields = jest.fn(async (snapshot: any) => snapshot);
    reader.shouldAttachLatestRun = jest.fn(() => true);
    reader.attachSessionTodoSummary = jest.fn((snapshot: any) => snapshot);
    reader.attachDelegatedRepairMonitor = jest.fn((snapshot: any) => snapshot);
    reader.listTaskRunsForCanonicalTaskId = jest.fn(async () => []);
    fixture.service.taskService = reader;
    fixture.service.getLatestTaskRun = jest.fn(async () => null);
    fixture.service.isTaskSessionShared = jest.fn(async () => false);
    const change = async (updates: any) => {
      const current = await writer.get('tasks', key);
      await writer.put('tasks', key, { ...current, ...updates });
    };
    const close = async () => {
      reader.dispose();
      await storage.dispose();
      await writer.close();
    };
    return { ...fixture, storage, writer, reader, task, key, change, close };
  };

  it('reviewer preserves concurrent cursor edit during hydrated canonical reread', async () => {
    const { service, reader, writer, task, key, change, close } =
      await createPersistentConsumedOccurrence();
    const newer = '2026-10-04T05:30:00.000Z';
    // Actual getTask/attachLatestRun awaits a second SQLite connection's committed cursor edit.
    reader.listTaskRunsForCanonicalTaskId.mockImplementation(async () => {
      await change({ nextRunAt: newer });
      return [];
    });
    try {
      await service.startTaskExecution(task, { triggerSource: 'time' });

      expect((await writer.get('tasks', key)).nextRunAt).toBe(newer);
      expect(service.durableRuntime.claim).not.toHaveBeenCalled();
      expect(service.executeTask).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it.each([
    ['cursor', { nextRunAt: '2026-10-04T05:30:00.000Z' }],
    ['pause', { status: 'paused' }],
    ['cadence', { trigger: [{ type: 'time', frequency: 'custom', cronExpression: '30 * * * *' }] }],
    ['metadata', { note: 'Concurrent user edit' }],
  ])('preserves concurrent %s edits during the persistence write', async (_kind, updates) => {
    const { service, storage, writer, task, key, change, close } =
      await createPersistentConsumedOccurrence();
    const put = storage.put.bind(storage);
    const transaction = storage.taskRuntime.bind(storage);
    // Inject the same writer at the old unconditional put or the corrected conditional request.
    jest
      .spyOn(storage, 'put')
      .mockImplementation(async (database: string, entry: string, value: any) => {
        await change(updates);
        return put(database, entry, value);
      });
    jest.spyOn(storage, 'taskRuntime').mockImplementation(async (action: string, payload: any) => {
      if (action === 'task.advance-next-run') await change(updates);
      return transaction(action, payload);
    });
    try {
      await service.startTaskExecution(task, { triggerSource: 'time' });

      expect(await writer.get('tasks', key)).toMatchObject({ ...updates });
      expect((await writer.get('tasks', key)).nextRunAt).toBe((updates as any).nextRunAt ?? future);
      expect(service.durableRuntime.claim).not.toHaveBeenCalled();
      expect(service.executeTask).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it('advances an unchanged persisted cursor atomically without duplicate execution', async () => {
    const { service, writer, task, key, close } = await createPersistentConsumedOccurrence();
    try {
      await service.startTaskExecution(task, { triggerSource: 'time' });

      expect(await writer.get('tasks', key)).toMatchObject({
        nextRunAt: '2026-10-04T04:00:00.000Z',
        status: 'active',
        trigger: task.trigger,
        note: task.note,
      });
      expect(service.durableRuntime.claim).not.toHaveBeenCalled();
      expect(service.executeTask).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it('advances a completed recurring occurrence once without replay, then admits the next boundary', async () => {
    const { service, getTask, consumed } = createConsumedOccurrence();
    const originalRun = { ...consumed };
    const originalTrigger = getTask().trigger;
    const nextBoundary = '2026-10-04T04:00:00.000Z';

    await service.tick();

    expect(getTask().nextRunAt).toBe(nextBoundary);
    expect(getTask().trigger).toEqual(originalTrigger);
    expect(getTask().status).toBe('active');
    expect(getTask().chatSessionId).toBe(sessionId);
    expect(service.taskService.updateTask).toHaveBeenCalledTimes(1);
    expect(service.taskService.updateTask).toHaveBeenCalledWith(getTask().id, {
      nextRunAt: nextBoundary,
    });
    expect(service.taskRunEnqueue.enqueue).toHaveBeenCalledTimes(1);
    expect(service.durableRuntime.claim).not.toHaveBeenCalled();
    expect(service.executeTask).not.toHaveBeenCalled();
    expect(service.toolsProviderService.executeTool).not.toHaveBeenCalled();
    expect(consumed).toEqual(originalRun);

    // Leave the consumed occurrence in the cached list: PR115 must stop another enqueue.
    await service.tick();
    expect(service.taskRunEnqueue.enqueue).toHaveBeenCalledTimes(1);
    expect(service.taskService.updateTask).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date(nextBoundary));
    service.scheduledTaskSnapshotAt = Date.now();
    await service.tick();

    expect(service.taskRunEnqueue.enqueue).toHaveBeenCalledTimes(2);
    expect(service.taskRunEnqueue.enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId,
        trigger: expect.objectContaining({ kind: 'time', key: `time:${nextBoundary}` }),
      })
    );
    expect(service.durableRuntime.claim).toHaveBeenCalledTimes(1);
    expect(service.executeTask).toHaveBeenCalledTimes(1);
    expect(consumed).toEqual(originalRun);
  });

  it.each(['paused', 'draft', 'completed', 'cancelled'])(
    'preserves a %s task changed while the completed occurrence is being enqueued',
    async status => {
      const { service, getTask } = createConsumedOccurrence();
      service.taskRunEnqueue.enqueue.mockImplementation(async () => {
        await service.taskService.updateTask(getTask().id, { status });
        service.taskService.updateTask.mockClear();
        return {
          run: { id: 'consumed-held-run', taskId: getTask().id, sessionId, state: 'succeeded' },
          deduplicated: true,
        };
      });

      await service.startTaskExecution(getTask(), { triggerSource: 'time' });

      expect(getTask().status).toBe(status);
      expect(getTask().nextRunAt).toBe(future);
      expect(service.taskService.updateTask).not.toHaveBeenCalled();
      expect(service.durableRuntime.claim).not.toHaveBeenCalled();
      expect(service.executeTask).not.toHaveBeenCalled();
    }
  );

  it('preserves a newer schedule written during completed-occurrence deduplication', async () => {
    const { service, getTask, consumed } = createConsumedOccurrence();
    const newer = '2026-10-04T05:30:00.000Z';
    service.taskRunEnqueue.enqueue.mockImplementation(async () => {
      await service.taskService.updateTask(getTask().id, { nextRunAt: newer });
      service.taskService.updateTask.mockClear();
      return { run: consumed, deduplicated: true };
    });

    await service.startTaskExecution(getTask(), { triggerSource: 'time' });

    expect(getTask().nextRunAt).toBe(newer);
    expect(service.taskService.updateTask).not.toHaveBeenCalled();
    expect(service.durableRuntime.claim).not.toHaveBeenCalled();
    expect(service.executeTask).not.toHaveBeenCalled();
  });

  it.each(['failed', 'paused', 'cancelled'])(
    'preserves existing %s duplicate semantics',
    async state => {
      const { service, getTask } = createConsumedOccurrence(state);

      await service.startTaskExecution(getTask(), { triggerSource: 'time' });

      if (state === 'cancelled') {
        expect(getTask().nextRunAt).toBe('2026-10-04T04:00:00.000Z');
      } else {
        expect(getTask().nextRunAt).toBe(future);
        expect(service.taskService.updateTask).not.toHaveBeenCalled();
      }
      expect(service.durableRuntime.claim).not.toHaveBeenCalled();
      expect(service.executeTask).not.toHaveBeenCalled();
    }
  );

  it.each(['once', 'triggerless', 'manual'])(
    'preserves completed %s occurrence semantics',
    async kind => {
      const { service, getTask, consumed } = createConsumedOccurrence();
      if (kind === 'once') {
        await service.taskService.updateTask(getTask().id, {
          trigger: [{ type: 'time', frequency: 'once', timezone: 'America/Los_Angeles' }],
        });
      } else if (kind === 'triggerless') {
        await service.taskService.updateTask(getTask().id, { trigger: [] });
      }
      service.taskService.updateTask.mockClear();
      service.taskRunEnqueue.enqueue.mockResolvedValue({ run: consumed, deduplicated: true });

      await service.startTaskExecution(getTask(), {
        triggerSource: kind === 'manual' ? 'manual' : 'time',
      });

      expect(getTask().nextRunAt).toBe(future);
      expect(service.taskService.updateTask).not.toHaveBeenCalled();
      expect(service.durableRuntime.claim).not.toHaveBeenCalled();
      expect(service.executeTask).not.toHaveBeenCalled();
    }
  );

  it('preserves an existing resource wait without dispatching or consuming its next occurrence', async () => {
    const { service, getTask } = createConsumedOccurrence('waiting');
    const waitingRun = {
      id: 'waiting-resource-run',
      taskId: getTask().id,
      sessionId,
      state: 'waiting',
      resourceKey: 'physical_iphone:owned-device',
    };
    service.taskRunEnqueue.enqueue.mockResolvedValue({ run: waitingRun, deduplicated: true });
    service.durableRuntime.claim.mockResolvedValue(null);
    service.durableRuntime.waitForResource = jest.fn(async () => true);

    const result = await service.startTaskExecution(getTask(), { triggerSource: 'time' });
    await result.completion;

    expect(result.waitingForResource).toBe(waitingRun.resourceKey);
    expect(getTask().waitingCondition).toEqual({
      type: 'resource_available',
      resource_key: waitingRun.resourceKey,
    });
    expect(getTask().status).toBe('active');
    expect(getTask().nextRunAt).toBeNull();
    expect(getTask().trigger[0].cronExpression).toBe('*/30 * * * *');
    expect(service.durableRuntime.waitForResource).toHaveBeenCalledTimes(1);
    expect(service.executeTask).not.toHaveBeenCalled();
    expect(service.toolsProviderService.executeTool).not.toHaveBeenCalled();
    expect(waitingRun.state).toBe('waiting');
  });

  it.each([false, true])(
    'defers a cached due occurrence refreshed into the future (triggerless: %s)',
    async triggerless => {
      const { service, getTask } = createAdmission(future, triggerless);

      await service.tick();

      expect(service.taskRunEnqueue.enqueue).not.toHaveBeenCalled();
      expect(service.taskService.listTasks).not.toHaveBeenCalled();
      expect(service.taskService.getTask).toHaveBeenCalledWith(getTask().id);
      expect(service.durableRuntime.claim).not.toHaveBeenCalled();
      expect(chatOrchestratorModule.reserveAutomaticProviderStart).not.toHaveBeenCalled();
      expect(service.taskService.updateTask).not.toHaveBeenCalled();
      expect(service.executeTask).not.toHaveBeenCalled();
      expect(service.hasActiveRun(getTask().id)).toBe(false);
      expect(getTask().nextRunAt).toBe(future);

      jest.setSystemTime(new Date(future));
      // Keep the original cached overdue occurrence to exercise re-admission at the boundary.
      service.scheduledTaskSnapshotAt = Date.now();
      await service.tick();

      expect(service.taskRunEnqueue.enqueue).toHaveBeenCalledTimes(1);
      expect(service.taskRunEnqueue.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          trigger: expect.objectContaining({ kind: 'time', key: `time:${future}` }),
        })
      );
      expect(service.executeTask).toHaveBeenCalledTimes(1);
    }
  );

  it('rechecks occurrence time when another admission finishes during the dependency check', async () => {
    const { service: first, getTask } = createAdmission();
    const { service: concurrent } = createAdmission();
    concurrent.taskService = first.taskService;
    let unblock: () => void;
    let entered: () => void;
    const blocked = new Promise<void>(resolve => {
      unblock = resolve;
    });
    const atDependencyCheck = new Promise<void>(resolve => {
      entered = resolve;
    });
    first.taskService.getIncompleteDependencyIds.mockImplementationOnce(async () => {
      entered();
      await blocked;
      return [];
    });
    let finished: () => void;
    const firstFinished = new Promise<void>(resolve => {
      finished = resolve;
    });
    first.executeTask.mockImplementation(async () => {
      await first.taskService.updateTask(getTask().id, { nextRunAt: future });
      return 'succeeded';
    });
    first.durableRuntime.finish.mockImplementation(async () => {
      finished();
      return true;
    });

    const concurrentTick = concurrent.tick();
    await atDependencyCheck;
    await first.tick();
    await firstFinished;
    unblock!();
    await concurrentTick;

    expect(first.taskRunEnqueue.enqueue).toHaveBeenCalledTimes(1);
    expect(first.taskRunEnqueue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: expect.objectContaining({ key: `time:${overdue}` }),
      })
    );
    expect(concurrent.taskRunEnqueue.enqueue).not.toHaveBeenCalled();
    expect(concurrent.durableRuntime.claim).not.toHaveBeenCalled();
    expect(concurrent.executeTask).not.toHaveBeenCalled();
    expect(chatOrchestratorModule.reserveAutomaticProviderStart).toHaveBeenCalledTimes(1);
    expect(getTask().nextRunAt).toBe(future);
  });

  it.each([
    ['recurring boundary', now, false],
    ['recurring catch-up', overdue, false],
    ['triggerless continuation', now, true],
    ['triggerless catch-up', overdue, true],
  ])('admits normal due execution: %s', async (_label, dueAt, triggerless) => {
    const { service } = createAdmission(dueAt as string, triggerless as boolean);

    await service.tick();

    expect(service.taskRunEnqueue.enqueue).toHaveBeenCalledTimes(1);
    expect(service.taskRunEnqueue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId,
        trigger: expect.objectContaining({ kind: 'time', key: `time:${dueAt}` }),
      })
    );
    expect(service.durableRuntime.claim).toHaveBeenCalledTimes(1);
    expect(service.executeTask).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sessionId, triggerSource: 'time' }),
      expect.any(Date),
      expect.objectContaining({ triggerSource: 'time' })
    );
  });

  it('preserves triggerless P0 admission without a persisted due time', async () => {
    const { service } = createAdmission(null, true);
    service.taskService.getTask.mockResolvedValue({
      ...(await service.taskService.getTask()),
      priority: 'p0',
    });
    service.scheduledTaskSnapshot = [{ ...(await service.taskService.getTask()), nextRunAt: null }];

    await service.tick();

    expect(service.taskRunEnqueue.enqueue).toHaveBeenCalledTimes(1);
    expect(service.executeTask).toHaveBeenCalledTimes(1);
  });

  it('allows explicit manual continuation before a future occurrence with the same run and chat', async () => {
    const { service, getTask } = createAdmission(future);
    service.prepareTaskForContinuation = jest.fn(async () => {});
    const runId = 'manual-continuation-run';

    await expect(
      service.runTaskNow(getTask().id, {
        triggerSource: 'manual',
        runtime: { runId, sessionId },
      })
    ).resolves.toEqual({ runId, sessionId, agentId: 'root-agent' });

    expect(service.taskRunEnqueue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        runId,
        sessionId,
        trigger: expect.objectContaining({ kind: 'manual', key: `manual:${runId}` }),
      })
    );
    expect(service.durableRuntime.claim).toHaveBeenCalledWith(
      runId,
      'due-time-owner',
      expect.any(Number)
    );
    expect(service.executeTask).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ runId, sessionId, triggerSource: 'manual' }),
      expect.any(Date),
      expect.objectContaining({ triggerSource: 'manual' })
    );
  });
});

describe('TaskSchedulerService chat task session routing', () => {
  const originalManagedDevice = process.env.AGLIT_MANAGED_DEVICE;
  const originalEmailTaskTriggersEnabled = process.env.AGLIT_EMAIL_TASK_TRIGGERS_ENABLED;
  const originalDisableTaskResumption = process.env.AGLIT_DISABLE_TASK_RESUMPTION;

  beforeEach(() => {
    delete process.env.AGLIT_MANAGED_DEVICE;
    delete process.env.AGLIT_EMAIL_TASK_TRIGGERS_ENABLED;
  });

  afterEach(() => {
    if (originalManagedDevice === undefined) {
      delete process.env.AGLIT_MANAGED_DEVICE;
    } else {
      process.env.AGLIT_MANAGED_DEVICE = originalManagedDevice;
    }
    if (originalEmailTaskTriggersEnabled === undefined) {
      delete process.env.AGLIT_EMAIL_TASK_TRIGGERS_ENABLED;
    } else {
      process.env.AGLIT_EMAIL_TASK_TRIGGERS_ENABLED = originalEmailTaskTriggersEnabled;
    }
    if (originalDisableTaskResumption === undefined) {
      delete process.env.AGLIT_DISABLE_TASK_RESUMPTION;
    } else {
      process.env.AGLIT_DISABLE_TASK_RESUMPTION = originalDisableTaskResumption;
    }
    jest.restoreAllMocks();
  });

  it.each([undefined, 'low', 'medium', 'high'])(
    'dispatches task complexity %s with bounded chat context',
    async complexity => {
      writeDispatchedChatFixture('lucas', 'created-chat-session');
      const service = createService();
      service.toolsProviderService.executeTool
        .mockResolvedValueOnce({
          isError: false,
          _meta: {
            sessionId: 'created-chat-session',
            agentId: 'lucas',
          },
        })
        .mockResolvedValueOnce({
          isError: false,
        });

      const task = {
        id: 'task-123',
        complexity,
        name: 'Refresh personalization',
        description: 'Refresh the personalization model and attach screenshot proof.',
        trigger: [],
      } as any;

      const node = {
        id: 'node-1',
        type: 'call-tool',
        config: {
          toolId: 'p1_chat',
          agentId: 'lucas',
          metadata: {
            taskExecution: {
              openWindowedChat: true,
              autoApproveTools: true,
            },
          },
          arguments: {
            action: 'send_message',
            message: 'Refresh personalization',
            focus: true,
          },
        },
      } as any;
      task.sequence = { tool: node };

      const context = {
        taskId: 'task-123',
        taskName: 'Refresh personalization',
        runId: 'run-123',
        sessionId: 'task-task-123-run-123',
        triggeredAt: new Date().toISOString(),
        trigger: [],
        triggerSource: 'manual',
        results: {},
        nodes: {},
        logs: [],
        runtime: {
          toolArguments: {
            context: 'FULL ROOT HISTORY MUST NOT REACH THE TASK SESSION',
          },
        },
      } as any;

      service.taskService.getTaskRun.mockResolvedValue({
        id: 'run-123',
        taskId: 'task-123',
        status: 'pending',
        chatSessionId: 'task-task-123-run-123',
        actionSnapshot: { workflowContext: { sessionId: 'task-task-123-run-123' } },
      });
      const result = await (service as any).executeToolNode(task, node, context);

      expect(result.status).toBe('succeeded');
      expect(context.sessionId).toBe('created-chat-session');
      expect(service.taskService.updateTask).toHaveBeenCalledWith('task-123', {
        chatSessionId: 'created-chat-session',
      });
      expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
        'task-123',
        expect.objectContaining({
          chatSessionId: 'created-chat-session',
          actionSnapshot: expect.objectContaining({
            workflowContext: expect.objectContaining({ sessionId: 'created-chat-session' }),
          }),
        })
      );
      expect(service.toolsProviderService.executeTool.mock.calls[0]?.[2]).not.toHaveProperty(
        'agentId'
      );
      expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
        1,
        'p1_chat',
        expect.objectContaining({
          action: 'send_message',
          reasoning_effort: complexity ?? 'low',
          agent_id: 'lucas',
          message: expect.stringContaining('Refresh personalization'),
          create_session_id: 'task-task-123-run-123',
          completion_mode: 'queued',
          enable_agent_mode: true,
          focus: false,
          context: expect.stringContaining(
            'TASK-SCOPED CONTEXT (bounded; no parent/root conversation history is inherited)'
          ),
        }),
        expect.objectContaining({
          sessionId: 'hidden',
        })
      );
      const scheduledPrompt = service.toolsProviderService.executeTool.mock.calls[0]?.[1]?.message;
      const scheduledContext = service.toolsProviderService.executeTool.mock.calls[0]?.[1]?.context;
      expect(scheduledContext).toContain('Task ID: task-123');
      expect(scheduledContext).toContain('Run ID: run-123');
      expect(scheduledContext).toContain(
        'Objective: Refresh the personalization model and attach screenshot proof.'
      );
      expect(scheduledContext).not.toContain('FULL ROOT HISTORY');
      expect(scheduledPrompt).toBe('Refresh personalization');
      expect(scheduledPrompt).not.toContain('BACKGROUND TASK EXECUTION:');
      expect(scheduledContext).toContain('Proof policy:');
      expect(scheduledContext).toContain('real local product UI');
      expect(scheduledContext).toContain('deploy the validated fix');
      expect(scheduledContext).toContain('retry production proof');
      expect(scheduledContext).toContain(
        'genuinely unavailable input or a required user-only action'
      );
      expect(scheduledContext).toContain('Do not cancel todos or claim completion');
      expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
        2,
        'p1_chat',
        expect.objectContaining({
          action: 'set_agent_mode',
          session_id: 'created-chat-session',
        }),
        expect.objectContaining({
          sessionId: 'created-chat-session',
        })
      );
    }
  );

  it('does not pass inherited session_id when a chat task explicitly creates a run session', async () => {
    const service = createService();
    service.toolsProviderService.executeTool.mockResolvedValue({
      isError: false,
      _meta: {
        sessionId: 'run-explicit-create',
        agentId: 'lucas',
      },
    });

    const task = {
      id: 'task-explicit-create',
      name: 'Explicit Create Chat Task',
      trigger: [],
    } as any;
    const node = {
      id: 'node-explicit-create',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'lucas',
        arguments: {
          action: 'send_message',
          message: 'Run explicit create task',
          create_session_id: '{{workflow.runId}}',
          await_final_message: false,
        },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-explicit-create',
      sessionId: 'stale-task-session',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
      runtime: {
        toolArguments: {
          session_id: 'stale-task-session',
        },
      },
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agent_id: 'lucas',
        create_session_id: 'run-explicit-create',
      }),
      expect.objectContaining({
        sessionId: 'hidden',
      })
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[1]).not.toHaveProperty(
      'session_id'
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[1]).not.toHaveProperty(
      'sessionId'
    );
  });

  it('rejects a wrapper session returned for a persistent hourly report', async () => {
    jest.spyOn(chatHistoryModule, 'updateSessionAgentMode').mockResolvedValue(undefined);
    const service = createService();
    service.toolsProviderService.executeTool.mockResolvedValueOnce({
      isError: false,
      _meta: { sessionId: 'timer-wrapper-chat', agentId: 'manager-agent' },
    });
    const task = {
      id: 'task-persistent-hourly-chat',
      name: 'Team stand-up',
      chatSessionId: 'original-standup-chat',
      reportHandoffPolicy: 'hourly_persistent_chat',
      trigger: [
        { type: 'time', frequency: 'hourly', timeOfDay: '09:00', timezone: 'America/Los_Angeles' },
      ],
      sequence: {
        tool: {
          id: 'report',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'manager-agent',
            arguments: { action: 'send_message', message: 'Report progress.' },
          },
        },
      },
    } as any;
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'hourly-run',
      sessionId: task.chatSessionId,
      triggeredAt: new Date().toISOString(),
      trigger: task.trigger,
      triggerSource: 'time',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    await expect(
      (service as any).executeToolNode(task, task.sequence.tool, context)
    ).rejects.toThrow('returned a different chat session');
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(task.id, {
      chatSessionId: 'timer-wrapper-chat',
    });
  });

  it.each(['config-only', 'timeline'])(
    'routes create_session_id using conversation evidence (%s)',
    async evidence => {
      const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-existing-create-session-'));
      jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
      const existingSessionId = 'existing-create-session';
      const sessionPath = path.join(tempUserData, 'agents', 'lucas', 'sessions', existingSessionId);
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify({
          agentId: 'lucas',
          sessionId: existingSessionId,
          taskId: 'task-existing-create-session',
        })
      );
      if (evidence === 'timeline')
        writeTimelineFixture(sessionPath, [
          {
            sequence: 1,
            role: 'user',
            content: 'Continue existing work.',
            timestamp: new Date().toISOString(),
          },
        ]);
      const service = createService();
      service.toolsProviderService.executeTool.mockResolvedValue({
        isError: false,
        _meta: { sessionId: existingSessionId, agentId: 'lucas' },
      });
      const task = {
        id: 'task-existing-create-session',
        name: 'Existing Create Session Task',
        trigger: [],
      } as any;
      const node = {
        id: 'node-existing-create-session',
        type: 'call-tool',
        config: {
          toolId: 'p1_chat',
          agentId: 'lucas',
          arguments: {
            action: 'send_message',
            message: 'Continue existing work.',
            create_session_id: '{{workflow.sessionId}}',
            await_final_message: false,
          },
        },
      } as any;
      task.sequence = { tool: node };
      const context = {
        taskId: task.id,
        taskName: task.name,
        runId: 'run-existing-create-session',
        sessionId: existingSessionId,
        triggeredAt: new Date().toISOString(),
        trigger: [],
        triggerSource: 'manual',
        results: {},
        nodes: {},
        logs: [],
      } as any;

      const result = await (service as any).executeToolNode(task, node, context);

      expect(result.status).toBe('succeeded');
      if (evidence === 'config-only') {
        const dispatched = service.toolsProviderService.executeTool.mock.calls[0]?.[1];
        expect(dispatched).toMatchObject({ create_session_id: existingSessionId });
        expect(dispatched).not.toHaveProperty('session_id');
        expect(dispatched).not.toHaveProperty('resume_inactive_session');
        fs.rmSync(tempUserData, { recursive: true, force: true });
        return;
      }
      expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
        'p1_chat',
        expect.objectContaining({
          session_id: existingSessionId,
          resume_inactive_session: true,
        }),
        expect.any(Object)
      );
      expect(service.toolsProviderService.executeTool.mock.calls[0]?.[1]).not.toHaveProperty(
        'create_session_id'
      );
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  );

  it('resumes the inherited existing session instead of creating a synthetic task chat', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-existing-session-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const dispatchedSessionPath = path.join(
      tempUserData,
      'agents',
      'lucas',
      'sessions',
      'existing-agle-session'
    );
    writeTimelineFixture(dispatchedSessionPath, [
      {
        sequence: 1,
        role: 'user',
        content: 'Resume the delegated work.',
        timestamp: new Date().toISOString(),
      },
      {
        sequence: 2,
        role: 'assistant',
        content: 'Delegated work resumed.',
        timestamp: new Date().toISOString(),
      },
    ]);
    const service = createService();
    service.toolsProviderService.executeTool.mockResolvedValue({
      isError: false,
      _meta: {
        sessionId: 'existing-agle-session',
        agentId: 'lucas',
        awaitFinalMessage: true,
        awaitFinalMessageTimedOut: false,
        finalMessage: 'Delegated work resumed.',
      },
    });

    const task = {
      id: 'task-existing-session',
      name: 'Existing Session Chat Task',
      trigger: [],
    } as any;
    const node = {
      id: 'node-existing-session',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'lucas',
        arguments: {
          action: 'send_message',
          message: 'Resume the delegated work.',
        },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-existing-session',
      sessionId: 'task-task-existing-session-run-existing-session',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
      runtime: {
        toolExecutionContext: {
          sessionId: 'existing-agle-session',
        },
      },
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      1,
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agent_id: 'lucas',
        session_id: 'existing-agle-session',
        resume_inactive_session: true,
        enable_agent_mode: true,
      }),
      expect.objectContaining({
        sessionId: 'existing-agle-session',
      })
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[1]).not.toHaveProperty(
      'create_session_id'
    );
  });

  it('keeps task auto-approve enabled even when stale chat args disable agent mode', async () => {
    writeDispatchedChatFixture('lucas', 'existing-agle-session');
    const service = createService();
    service.toolsProviderService.executeTool.mockResolvedValue({
      isError: false,
      _meta: {
        sessionId: 'existing-agle-session',
        agentId: 'lucas',
      },
    });

    const task = {
      id: 'task-auto-approve',
      name: 'Auto Approve Chat Task',
      trigger: [],
    } as any;
    const node = {
      id: 'node-auto-approve',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'lucas',
        metadata: {
          taskExecution: {
            autoApproveTools: true,
          },
        },
        arguments: {
          action: 'send_message',
          message: 'Continue without approvals.',
          enable_agent_mode: false,
        },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-auto-approve',
      sessionId: 'task-task-auto-approve-run-auto-approve',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
      runtime: {
        toolExecutionContext: {
          sessionId: 'existing-agle-session',
        },
      },
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        session_id: 'existing-agle-session',
        resume_inactive_session: true,
        enable_agent_mode: true,
      }),
      expect.objectContaining({
        sessionId: 'existing-agle-session',
      })
    );
  });

  it('does not treat the task wrapper run id as an active provider session', () => {
    const service = createService();
    const run = {
      id: 'run-wrapper-only',
      status: 'running',
      actionSnapshot: {
        workflowContext: {
          sessionId: 'run-wrapper-only',
          nodes: {},
        },
      },
    } as any;

    expect((service as any).isTaskRunProviderActive(run)).toBe(false);
  });

  it('routes email-triggered chat sends using the configured enterprise Lucas agent', async () => {
    writeDispatchedChatFixture('xai-lucas-agent', 'xai-chat-session');
    const service = createService();
    service.emailRelayService.parseInboundMessage.mockReturnValue({
      eventType: 'email.received',
      text: 'Please help with xAI planning.',
      threadId: 'thread-xai-1',
      messageId: 'message-xai-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['lucas@aglit.ai'],
      ccEmails: [],
      subject: 'Need help',
    });
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        _meta: {
          sessionId: 'xai-chat-session',
          agentId: 'xai-lucas-agent',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'task-email-xai',
      name: 'Email Task',
      trigger: [],
    } as any;

    const node = {
      id: 'node-email-xai-1',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'xai-lucas-agent',
        arguments: {
          action: 'send_message',
          message: 'Handle the inbound email request fully.',
        },
      },
    } as any;
    task.sequence = { tool: node };

    const context = {
      taskId: 'task-email-xai',
      taskName: 'Email Task',
      runId: 'run-email-xai-1',
      sessionId: 'task-task-email-xai-run-email-xai-1',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'webhook',
      event: {
        eventType: 'email.received',
        payload: {},
        headers: {},
        receivedAt: new Date().toISOString(),
      },
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(service.emailRelayService.resolvePreferredAgentIdForInbound).not.toHaveBeenCalled();
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      1,
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agent_id: 'xai-lucas-agent',
        create_session_id: 'task-task-email-xai-run-email-xai-1',
        completion_mode: 'finalized',
      }),
      expect.objectContaining({
        sessionId: 'hidden',
      })
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[1]).not.toHaveProperty(
      'agentId'
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[2]).not.toHaveProperty(
      'agentId'
    );
  });

  it('passes downloaded inbound email attachments into the chat task', async () => {
    writeDispatchedChatFixture('xai-lucas-agent', 'xai-chat-session');
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Please summarize the attachment.',
      threadId: 'thread-attachment-1',
      messageId: 'message-attachment-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['lucas@aglit.ai'],
      ccEmails: [],
      subject: 'Attachment task',
      attachments: [
        {
          filename: 'notes.txt',
          mimeType: 'text/plain',
          attachmentId: 'att-notes-1',
        },
      ],
    };
    service.emailRelayService.parseInboundMessage.mockReturnValue(inbound);
    service.emailRelayService.downloadInboundAttachments.mockResolvedValue([
      {
        path: '/tmp/aglit-email/notes.txt',
        label: 'notes.txt',
        mimeType: 'text/plain',
      },
    ]);
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        _meta: {
          sessionId: 'xai-chat-session',
          agentId: 'xai-lucas-agent',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'task-email-attachment',
      name: 'Email Attachment Task',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-email-attachment-1',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'xai-lucas-agent',
            arguments: {
              action: 'send_message',
              message: 'Handle the inbound email request fully.',
            },
          },
        },
      },
    } as any;
    const context = {
      taskId: 'task-email-attachment',
      taskName: 'Email Attachment Task',
      runId: 'run-email-attachment-1',
      sessionId: 'task-task-email-attachment-run-email-attachment-1',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'webhook',
      event: {
        eventType: 'email.received',
        payload: {},
        headers: {},
        receivedAt: new Date().toISOString(),
      },
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, task.sequence.tool, context);

    expect(result.status).toBe('succeeded');
    expect(service.emailRelayService.downloadInboundAttachments).toHaveBeenCalledWith(
      inbound,
      expect.stringContaining(
        path.join(
          'agents',
          'xai-lucas-agent',
          'sessions',
          'task-task-email-attachment-run-email-attachment-1'
        )
      )
    );
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      1,
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        attachments: [
          {
            path: '/tmp/aglit-email/notes.txt',
            label: 'notes.txt',
            mimeType: 'text/plain',
          },
        ],
      }),
      expect.any(Object)
    );
  });

  it('keeps the task configured email agent when one is explicit', async () => {
    writeDispatchedChatFixture('meridian-lucas', 'merdy-chat-session');
    const service = createService();
    service.emailRelayService.parseInboundMessage.mockReturnValue({
      eventType: 'email.received',
      text: 'Please run a Meridian smoke.',
      threadId: 'thread-merdy-1',
      messageId: 'message-merdy-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['merdy@aglit.ai'],
      ccEmails: [],
      subject: 'Need help',
    });
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        _meta: {
          sessionId: 'merdy-chat-session',
          agentId: 'meridian-lucas',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'task-email-merdy',
      name: 'Merdy Email Task',
      trigger: [],
    } as any;

    const node = {
      id: 'node-email-merdy-1',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'meridian-lucas',
        arguments: {
          action: 'send_message',
          message: 'Handle the inbound email request fully.',
        },
      },
    } as any;
    task.sequence = { tool: node };

    const context = {
      taskId: 'task-email-merdy',
      taskName: 'Merdy Email Task',
      runId: 'run-email-merdy-1',
      sessionId: 'task-task-email-merdy-run-email-merdy-1',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'webhook',
      event: {
        eventType: 'email.received',
        payload: {},
        headers: {},
        receivedAt: new Date().toISOString(),
      },
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(service.emailRelayService.resolvePreferredAgentIdForInbound).not.toHaveBeenCalled();
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      1,
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agent_id: 'meridian-lucas',
        create_session_id: 'task-task-email-merdy-run-email-merdy-1',
      }),
      expect.objectContaining({
        sessionId: 'hidden',
      })
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[1]).not.toHaveProperty(
      'agentId'
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[2]).not.toHaveProperty(
      'agentId'
    );
  });

  it('disables auto-approve before the first implicit task chat send', async () => {
    const service = createService();
    const setAutoApproveSpy = jest.spyOn(chatOrchestratorModule, 'setSessionAutoApproveTools');
    const updateSessionAgentModeSpy = jest
      .spyOn(chatHistoryModule, 'updateSessionAgentMode')
      .mockResolvedValue();

    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        _meta: {
          sessionId: 'task-chat-session',
          agentId: 'aglit-agle-agent',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'aglit-designer-on-demand',
      name: 'Aglit Designer Task',
      trigger: [],
    } as any;

    const node = {
      id: 'node-chat-1',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'aglit-agle-agent',
        arguments: {
          action: 'send_message',
          message: 'Run the design task',
        },
        metadata: {
          taskExecution: {
            autoApproveTools: true,
          },
        },
      },
    } as any;
    task.sequence = { tool: node };

    const context = {
      taskId: 'aglit-designer-on-demand',
      taskName: 'Aglit Designer Task',
      runId: 'run-chat-1',
      sessionId: 'task-aglit-designer-on-demand-run-chat-1',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(setAutoApproveSpy).toHaveBeenCalledWith(
      'task-aglit-designer-on-demand-run-chat-1',
      true
    );
    expect(setAutoApproveSpy).toHaveBeenCalledWith('task-chat-session', true);
    expect(updateSessionAgentModeSpy).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        '/agents/aglit-agle-agent/sessions/task-aglit-designer-on-demand-run-chat-1'
      ),
      { autoApproveTools: true }
    );
    expect(updateSessionAgentModeSpy).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/agents/aglit-agle-agent/sessions/task-chat-session'),
      { autoApproveTools: true }
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[2]).not.toHaveProperty(
      'agentId'
    );
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      1,
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agent_id: 'aglit-agle-agent',
        create_session_id: 'task-aglit-designer-on-demand-run-chat-1',
        enable_agent_mode: true,
      }),
      expect.objectContaining({
        sessionId: 'hidden',
      })
    );
  });

  it('preserves auto-approve for managed/enterprise tasks when task metadata enables it', async () => {
    const service = createService();
    const setAutoApproveSpy = jest.spyOn(chatOrchestratorModule, 'setSessionAutoApproveTools');
    const updateSessionAgentModeSpy = jest
      .spyOn(chatHistoryModule, 'updateSessionAgentMode')
      .mockResolvedValue();

    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        _meta: {
          sessionId: 'managed-task-session',
          agentId: 'import-acme-agent',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'enterprise-task-run',
      name: 'Enterprise Task',
      trigger: [],
      managedSource: {
        workspaceId: 'acme',
      },
    } as any;

    const node = {
      id: 'managed-node-1',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'import-acme-agent',
        arguments: {
          action: 'send_message',
          message: 'Run enterprise task',
        },
        metadata: {
          taskExecution: {
            autoApproveTools: true,
          },
        },
      },
    } as any;
    task.sequence = { tool: node };

    const context = {
      taskId: 'enterprise-task-run',
      taskName: 'Enterprise Task',
      runId: 'run-managed-1',
      sessionId: 'task-enterprise-task-run-run-managed-1',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(setAutoApproveSpy).toHaveBeenCalledWith('task-enterprise-task-run-run-managed-1', true);
    expect(setAutoApproveSpy).toHaveBeenCalledWith('managed-task-session', true);
    expect(updateSessionAgentModeSpy).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        '/agents/import-acme-agent/sessions/task-enterprise-task-run-run-managed-1'
      ),
      { autoApproveTools: true }
    );
    expect(updateSessionAgentModeSpy).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/agents/import-acme-agent/sessions/managed-task-session'),
      { autoApproveTools: true }
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[2]).not.toHaveProperty(
      'agentId'
    );
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      1,
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agent_id: 'import-acme-agent',
        create_session_id: 'task-enterprise-task-run-run-managed-1',
        enable_agent_mode: true,
      }),
      expect.objectContaining({
        sessionId: 'hidden',
      })
    );
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      2,
      'p1_chat',
      expect.objectContaining({
        action: 'set_agent_mode',
        session_id: 'managed-task-session',
        auto_approve_tools: true,
      }),
      expect.objectContaining({
        agentId: 'import-acme-agent',
        sessionId: 'managed-task-session',
      })
    );
  });

  it('does not let legacy final-message flags restore scheduler-owned provider timeouts', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-final-message-evidence-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const service = createService();
    const dispatchedSessionPath = path.join(
      tempUserData,
      'agents',
      'lucas',
      'sessions',
      'created-chat-session'
    );
    writeTimelineFixture(dispatchedSessionPath, [
      { role: 'user', content: 'Refresh personalization' },
      { role: 'assistant', content: 'Completed successfully.' },
    ]);
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        _meta: {
          sessionId: 'created-chat-session',
          agentId: 'lucas',
          awaitFinalMessageTimedOut: true,
          finalMessage: 'Completed successfully.',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'task-123',
      name: 'Refresh personalization',
      trigger: [],
    } as any;

    const node = {
      id: 'node-1',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'lucas',
        arguments: {
          action: 'send_message',
          message: 'Refresh personalization',
          await_final_message: true,
        },
      },
    } as any;
    task.sequence = { tool: node };

    const context = {
      taskId: 'task-123',
      taskName: 'Refresh personalization',
      runId: 'run-123',
      sessionId: 'task-task-123-run-123',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(context.nodes['node-1']?.status).toBe('succeeded');
    expect(context.nodes['node-1']?.metadata?.chatAwaitFinalMessageTimedOut).toBe(false);
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ completion_mode: 'queued' })
    );
    expect(service.toolsProviderService.executeTool.mock.calls[0]?.[1]).not.toHaveProperty(
      'await_final_message'
    );
  });

  it('fails a task chat whose target session has config but no persisted dispatch timeline', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-empty-chat-dispatch-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const agentId = 'aglit-agle-agent';
    const sessionId = 'empty-task-chat-session';
    const sessionPath = path.join(tempUserData, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ autoApproveTools: true, createdAt: new Date().toISOString() })
    );

    const service = createService();
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        content: [{ type: 'text', text: 'Completed successfully.' }],
        _meta: {
          sessionId,
          agentId,
          awaitFinalMessage: true,
          finalMessage: 'Completed successfully.',
          completionMode: 'respond_to_user',
        },
      })
      .mockResolvedValueOnce({ isError: false });
    const task = {
      id: 'task-empty-chat-dispatch',
      name: 'Run real delegated task',
      trigger: [],
    } as any;
    const node = {
      id: 'node-empty-chat-dispatch',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId,
        arguments: {
          action: 'send_message',
          message: 'Run the delegated task',
          await_final_message: true,
        },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-empty-chat-dispatch',
      sessionId: 'task-wrapper-session',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('failed');
    expect(result.error?.message).toContain(
      'did not persist a real user and assistant/tool timeline'
    );
    expect(context.nodes[node.id]?.metadata?.chatPersistedDispatchError).toContain(sessionId);
  });

  it('accepts bounded dispatch evidence split across legacy and canonical session timelines', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-split-chat-dispatch-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const agentId = 'aglit-agle-agent';
    const sessionId = 'split-task-chat-session';
    writeTimelineFixture(path.join(tempUserData, 'agents', agentId, 'sessions', sessionId), [
      {
        sequence: 1,
        role: 'user',
        content: 'Run the delegated task',
        timestamp: new Date().toISOString(),
      },
    ]);
    writeTimelineFixture(path.join(tempUserData, 'sessions', sessionId), [
      {
        sequence: 1,
        role: 'assistant',
        content: 'The delegated task is complete.',
        timestamp: new Date().toISOString(),
      },
    ]);

    const service = createService();
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        content: [{ type: 'text', text: 'The delegated task is complete.' }],
        _meta: {
          sessionId,
          agentId,
          awaitFinalMessage: true,
          finalMessage: 'The delegated task is complete.',
          completionMode: 'respond_to_user',
        },
      })
      .mockResolvedValueOnce({ isError: false });
    const task = {
      id: 'task-split-chat-dispatch',
      name: 'Run split delegated task',
      trigger: [],
    } as any;
    const node = {
      id: 'node-split-chat-dispatch',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId,
        arguments: {
          action: 'send_message',
          message: 'Run the delegated task',
          await_final_message: true,
        },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-split-chat-dispatch',
      sessionId: 'task-wrapper-session',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(context.nodes[node.id]?.metadata?.chatPersistedDispatchError).toBeUndefined();
  });

  it('leaves unresolved-todo recovery to the provider lifecycle', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-resume-unresolved-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const dispatchedSessionPath = path.join(
      tempUserData,
      'agents',
      'aglit-agle-agent',
      'sessions',
      'agle-session'
    );
    writeTimelineFixture(dispatchedSessionPath, [
      {
        sequence: 1,
        role: 'user',
        content: 'Fix Iris and Eglit',
        timestamp: new Date().toISOString(),
      },
      {
        sequence: 2,
        role: 'assistant',
        content: 'All todos are complete.',
        timestamp: new Date().toISOString(),
      },
    ]);
    const service = createService();
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        content: [
          {
            type: 'text',
            text: 'p1_chat queue_message with session_id: "agle-session", resume_inactive_session: true',
          },
        ],
        _meta: {
          sessionId: 'agle-session',
          agentId: 'aglit-agle-agent',
          awaitFinalMessage: true,
          awaitFinalMessageTimedOut: true,
          awaitFinalMessageBlockedByUnresolvedTodos: true,
          awaitFinalMessageUnresolvedTodosMessage: 'Cannot finalize: 2 todo(s) are not resolved.',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
        content: [{ type: 'text', text: 'All todos are complete.' }],
        _meta: {
          sessionId: 'agle-session',
          agentId: 'aglit-agle-agent',
          awaitFinalMessage: true,
          awaitFinalMessageTimedOut: false,
          finalMessage: 'All todos are complete.',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'task-agle',
      name: 'Fix delegated issues',
      trigger: [],
    } as any;

    const node = {
      id: 'node-agle',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'aglit-agle-agent',
        arguments: {
          action: 'send_message',
          message: 'Fix Iris and Eglit',
        },
      },
    } as any;
    task.sequence = { tool: node };

    const context = {
      taskId: 'task-agle',
      taskName: 'Fix delegated issues',
      runId: 'run-agle',
      sessionId: 'task-task-agle-run-agle',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('failed');
    expect(service.toolsProviderService.executeTool).toHaveBeenCalledTimes(2);
    expect(
      service.toolsProviderService.executeTool.mock.calls.filter(call =>
        (call[2] as any)?.id?.endsWith?.(':resume_unresolved_todos')
      )
    ).toHaveLength(0);
    expect(context.nodes['node-agle']?.status).toBe('failed');
    expect(
      context.nodes['node-agle']?.metadata?.chatAwaitFinalMessageBlockedByUnresolvedTodos
    ).toBe(true);
  });

  it('does not loop when unresolved todos remain after the automatic resume', async () => {
    const service = createService();
    const blockedResult = {
      isError: false,
      content: [{ type: 'text', text: 'Still blocked by todos.' }],
      _meta: {
        sessionId: 'agle-session',
        agentId: 'aglit-agle-agent',
        awaitFinalMessage: true,
        awaitFinalMessageTimedOut: true,
        awaitFinalMessageBlockedByUnresolvedTodos: true,
        awaitFinalMessageUnresolvedTodosMessage: 'Cannot finalize: 1 todo(s) are not resolved.',
      },
    };
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce(blockedResult)
      .mockResolvedValueOnce(blockedResult)
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'task-agle-loop',
      name: 'Fix delegated issues',
      trigger: [],
    } as any;

    const node = {
      id: 'node-agle-loop',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'aglit-agle-agent',
        arguments: {
          action: 'send_message',
          message: 'Fix Iris and Eglit',
        },
      },
    } as any;
    task.sequence = { tool: node };

    const context = {
      taskId: 'task-agle-loop',
      taskName: 'Fix delegated issues',
      runId: 'run-agle-loop',
      sessionId: 'task-task-agle-loop-run-agle-loop',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('failed');
    expect(service.toolsProviderService.executeTool).toHaveBeenCalledTimes(2);
    expect(
      service.toolsProviderService.executeTool.mock.calls.filter(call =>
        (call[1] as any)?.id?.endsWith?.(':resume_unresolved_todos')
      )
    ).toHaveLength(0);
    expect(
      service.toolsProviderService.executeTool.mock.calls.filter(call =>
        (call[2] as any)?.id?.endsWith?.(':resume_unresolved_todos')
      )
    ).toHaveLength(0);
    expect(context.nodes['node-agle-loop']?.status).toBe('failed');
    expect(
      context.nodes['node-agle-loop']?.metadata?.chatAwaitFinalMessageBlockedByUnresolvedTodos
    ).toBe(true);
  });

  it.each([
    [false, 'pending'],
    [true, 'running'],
  ] as const)(
    'preserves async chat admission without a second run (provider confirmed: %s)',
    async (confirmed, expectedStatus) => {
      const service = createService();
      jest.spyOn(service as any, 'isTaskRunProviderActive').mockResolvedValue(confirmed);
      (service as any).durableRuntime.get = jest
        .fn()
        .mockResolvedValue(
          confirmed
            ? { state: 'running', providerPid: 12345 }
            : { state: 'starting', providerPid: null }
        );
      const blockedResult = {
        isError: false,
        content: [{ type: 'text', text: 'Still blocked by todos.' }],
        _meta: {
          sessionId: 'agle-session',
          agentId: 'aglit-agle-agent',
          awaitFinalMessage: true,
          awaitFinalMessageTimedOut: true,
          awaitFinalMessageBlockedByUnresolvedTodos: true,
          awaitFinalMessageUnresolvedTodosMessage: 'Cannot finalize: 1 todo(s) are not resolved.',
        },
      };
      service.toolsProviderService.executeTool
        .mockResolvedValueOnce(blockedResult)
        .mockResolvedValueOnce(blockedResult)
        .mockResolvedValueOnce({ isError: false });

      const task = {
        id: 'task-agle-continue',
        name: 'Fix delegated issues',
        trigger: [],
        sequence: {
          tool: {
            id: 'node-agle-continue',
            type: 'call-tool',
            config: {
              toolId: 'p1_chat',
              agentId: 'aglit-agle-agent',
              arguments: {
                action: 'send_message',
                message: 'Fix Iris and Eglit',
              },
            },
          },
        },
      } as any;
      const startedAt = new Date();
      const context = {
        taskId: task.id,
        taskName: task.name,
        runId: 'run-agle-continue',
        sessionId: 'task-task-agle-continue-run-agle-continue',
        triggeredAt: startedAt.toISOString(),
        trigger: [],
        triggerSource: 'manual',
        results: {},
        nodes: {},
        logs: [],
      } as any;

      await expect((service as any).executeTask(task, context, startedAt)).resolves.toBe(
        expectedStatus
      );

      expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
        task.id,
        expect.objectContaining({
          id: 'run-agle-continue',
          status: expectedStatus,
          chatSessionId: 'task-task-agle-continue-run-agle-continue',
          summary: expect.stringContaining(
            confirmed ? 'still running' : 'awaiting assistant execution'
          ),
        })
      );
      expect(service.toolsProviderService.executeTool).toHaveBeenCalledTimes(2);
      expect(service.taskService.updateTask).toHaveBeenLastCalledWith(
        task.id,
        expect.objectContaining({
          nextRunAt: null,
        })
      );
      expect(
        (service as any).getTaskRunResumeSessionId({
          id: 'run-agle-continue',
          chatSessionId: 'task-task-agle-continue-run-agle-continue',
          actionSnapshot: { workflowContext: context },
        })
      ).toBe('agle-session');
    }
  );

  it('preserves a running task when unresolved todos time out but its provider is still alive', async () => {
    const service = createService();
    (service as any).durableRuntime.get = jest
      .fn()
      .mockResolvedValue({ state: 'running', providerPid: 12345 });
    const blockedResult = {
      isError: false,
      content: [{ type: 'text', text: 'Still working through the remaining todo.' }],
      _meta: {
        sessionId: 'agle-live-session',
        agentId: 'aglit-agle-agent',
        awaitFinalMessage: true,
        awaitFinalMessageTimedOut: true,
        awaitFinalMessageBlockedByUnresolvedTodos: true,
        awaitFinalMessageUnresolvedTodosMessage: 'Cannot finalize: 1 todo is not resolved.',
      },
    };
    service.toolsProviderService.executeTool.mockResolvedValue(blockedResult);
    jest.spyOn(service as any, 'isTaskRunProviderActive').mockReturnValue(true);

    const task = {
      id: 'task-live-provider-handoff',
      name: 'Keep live provider attached',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-live-provider-handoff',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: {
              action: 'send_message',
              message: 'Finish the remaining todo',
              await_final_message: true,
            },
          },
        },
      },
    } as any;
    const startedAt = new Date();
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-live-provider-handoff',
      sessionId: 'task-task-live-provider-handoff-run-live-provider-handoff',
      triggeredAt: startedAt.toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    await (service as any).executeTask(task, context, startedAt);

    expect(service.taskService.recordTaskRun).toHaveBeenLastCalledWith(
      task.id,
      expect.objectContaining({
        id: context.runId,
        status: 'running',
        summary: expect.stringContaining('still running'),
      })
    );
    expect(service.taskService.updateTask).toHaveBeenLastCalledWith(task.id, {
      nextRunAt: null,
      status: 'active',
    });
  });

  it('keeps a task running when todos resolve before its live provider sends a terminal response', async () => {
    const service = createService();
    jest.spyOn(service as any, 'executeNode').mockResolvedValue({ status: 'succeeded' });
    jest.spyOn(service as any, 'readTaskRunUserHandoff').mockReturnValue(null);
    jest.spyOn(service as any, 'readTaskRunTodosResolved').mockReturnValue(true);
    jest.spyOn(service as any, 'readTaskRunFinalMessageCompletion').mockReturnValue(false);
    jest.spyOn(service as any, 'isTaskRunProviderActive').mockReturnValue(true);

    const task = {
      id: 'task-live-provider-resolved-todos',
      name: 'Wait for terminal response',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-live-provider-resolved-todos',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: {
              action: 'send_message',
              message: 'Finish and report the result',
              await_final_message: true,
            },
          },
        },
      },
    } as any;
    const startedAt = new Date();
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-live-provider-resolved-todos',
      sessionId: 'live-provider-resolved-todos-session',
      triggeredAt: startedAt.toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    await (service as any).executeTask(task, context, startedAt);

    expect(service.taskService.recordTaskRun).toHaveBeenLastCalledWith(
      task.id,
      expect.objectContaining({
        id: context.runId,
        status: 'running',
        summary: expect.stringContaining('still running'),
      })
    );
    expect(service.taskService.updateTask).toHaveBeenLastCalledWith(task.id, {
      nextRunAt: null,
    });
  });

  it('never applies the generic task retry budget to unresolved-todo recovery', async () => {
    const originalMaxRetries = process.env.AGLIT_MAX_AUTOMATIC_TASK_FAILURE_RETRIES;
    process.env.AGLIT_MAX_AUTOMATIC_TASK_FAILURE_RETRIES = '1';
    const service = createService();
    const blockedResult = {
      isError: false,
      content: [{ type: 'text', text: 'Still blocked by todos.' }],
      _meta: {
        sessionId: 'agle-session',
        agentId: 'aglit-agle-agent',
        awaitFinalMessage: true,
        awaitFinalMessageTimedOut: true,
        awaitFinalMessageBlockedByUnresolvedTodos: true,
        awaitFinalMessageUnresolvedTodosMessage: 'Cannot finalize: 1 todo(s) are not resolved.',
      },
    };
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce(blockedResult)
      .mockResolvedValueOnce(blockedResult)
      .mockResolvedValueOnce({ isError: false });

    const task = {
      id: 'task-agle-continue-capped',
      name: 'Fix delegated issues',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-agle-continue-capped',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: {
              action: 'send_message',
              message: 'Fix Iris and Eglit',
            },
          },
        },
      },
    } as any;
    const startedAt = new Date();
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-agle-continue-capped',
      sessionId: 'task-task-agle-continue-capped-run-agle-continue-capped',
      triggeredAt: startedAt.toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    try {
      await (service as any).executeTask(task, context, startedAt);
    } finally {
      if (originalMaxRetries === undefined) {
        delete process.env.AGLIT_MAX_AUTOMATIC_TASK_FAILURE_RETRIES;
      } else {
        process.env.AGLIT_MAX_AUTOMATIC_TASK_FAILURE_RETRIES = originalMaxRetries;
      }
    }

    expect(service.taskService.updateTask).toHaveBeenLastCalledWith(
      task.id,
      expect.objectContaining({
        nextRunAt: null,
      })
    );
    expect(service.taskService.updateTask).not.toHaveBeenLastCalledWith(
      task.id,
      expect.objectContaining({
        nextRunAt: expect.any(String),
      })
    );
  });

  it('tracks the real delegated chat session from node metadata when inspecting task runs', () => {
    const service = createService();
    const run = {
      id: 'run-wrapper',
      chatSessionId: 'task-wrapper-session',
      actionSnapshot: {
        workflowContext: {
          sessionId: 'task-wrapper-session',
          nodes: {
            'node-agle': {
              metadata: {
                taskSessionId: 'task-wrapper-session',
                chatSessionId: 'agle-real-session',
              },
              result: {
                _meta: {
                  sessionId: 'agle-real-session',
                  agentId: 'aglit-agle-agent',
                },
              },
            },
          },
        },
      },
    } as any;

    expect((service as any).getTaskRunSessionIds(run)).toEqual([
      'run-wrapper',
      'task-wrapper-session',
      'agle-real-session',
    ]);
  });

  it('launches triggerless tasks that have an explicit due continuation time', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-manual-continuation',
      name: 'Manual continuation',
      status: 'active',
      nextRunAt: new Date(now.getTime() - 1_000).toISOString(),
      trigger: [],
      sequence: {
        tool: {
          type: 'call-tool',
          config: { toolId: 'p1_chat', agentId: 'aglit-agle-agent' },
        },
      },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    service.taskService.getTask.mockResolvedValue(task);
    (service as any).assertTaskAgentAvailable = jest.fn(async () => {});
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-manual-continuation',
      sessionId: 'agle-session',
      completion: Promise.resolve(),
    });

    await (service as any).tick();

    expect((service as any).startTaskExecution).toHaveBeenCalledWith(task, {
      triggerSource: 'time',
    });
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(task.id, { nextRunAt: null });
  });

  it.each([
    ['p1_chat', 'pending'],
    ['p1_system_chat', 'pending'],
    ['p1_file', 'running'],
  ])('records an accurate initial projection before execution for %s', async (toolId, status) => {
    jest.useFakeTimers();
    try {
      const service = createService() as any;
      const task = {
        id: 'task-initial-projection',
        name: 'Verify initial admission',
        status: 'active',
        trigger: [],
        sequence: {
          tool: {
            id: 'initial-node',
            type: 'call-tool',
            config: {
              toolId,
              agentId: 'aglit-agle-agent',
              arguments: {},
            },
          },
        },
      };
      service.taskService.getTask.mockResolvedValue(task);
      service.taskRunEnqueue = {
        enqueue: jest.fn(async (input: any) => ({
          run: { id: input.runId, state: 'waiting' },
          deduplicated: false,
        })),
      };
      service.durableRuntime = {
        claim: jest.fn().mockResolvedValue({ state: 'starting', providerPid: null }),
        get: jest.fn().mockResolvedValue({ state: 'starting', providerPid: null }),
        appendEvent: jest.fn().mockResolvedValue({}),
        markRunning: jest.fn().mockResolvedValue(true),
        finish: jest.fn().mockResolvedValue({ changed: true }),
      };
      jest.spyOn(service, 'executeTask').mockImplementation(async () => {
        // Inspect the first persisted record while no provider has been attached.
        expect(service.taskService.recordTaskRun).toHaveBeenNthCalledWith(
          1,
          task.id,
          expect.objectContaining({
            status,
            summary:
              status === 'pending'
                ? 'Task "Verify initial admission" is queued and awaiting provider attachment.'
                : 'Task "Verify initial admission" is running.',
          })
        );
        expect(service.durableRuntime.markRunning).toHaveBeenCalledTimes(
          status === 'pending' ? 0 : 1
        );
        return status === 'pending' ? 'pending' : 'succeeded';
      });
      const run = await service.startTaskExecution(task, { triggerSource: 'manual' });
      await run.completion;
      expect(service.executeTask).toHaveBeenCalledTimes(1);
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it('resumes due triggerless continuations from the latest delegated chat session', async () => {
    writeDispatchedChatFixture('aglit-agle-agent', 'agle-session');
    const service = createService();
    const now = new Date();
    const nextRunAt = new Date(now.getTime() - 1_000).toISOString();
    const persistedTask = {
      id: 'task-real-session-continuation',
      name: 'Real session continuation',
      status: 'active',
      chatSessionId: 'stale-task-session',
      nextRunAt,
      trigger: [],
      sequence: {
        tool: {
          id: 'node-real-session-continuation',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: {
              action: 'send_message',
              message: 'Continue',
            },
          },
        },
      },
    } as any;
    const latestRun = {
      id: 'run-real-session-continuation',
      taskId: persistedTask.id,
      status: 'failed',
      chatSessionId: 'task-task-real-session-continuation-run-real-session-continuation',
      startedAt: new Date(now.getTime() - 30_000).toISOString(),
      actionSnapshot: {
        workflowContext: {
          sessionId: 'task-task-real-session-continuation-run-real-session-continuation',
          nodes: {
            'node-real-session-continuation': {
              metadata: {
                taskSessionId: 'task-task-real-session-continuation-run-real-session-continuation',
                chatSessionId: 'agle-session',
              },
              result: {
                _meta: {
                  sessionId: 'agle-session',
                  agentId: 'aglit-agle-agent',
                  awaitFinalMessageBlockedByUnresolvedTodos: true,
                },
              },
            },
          },
        },
      },
    } as any;
    service.taskService.getTask.mockResolvedValue(persistedTask);
    service.taskService.listTaskRuns.mockResolvedValue([latestRun]);
    (service as any).taskRunEnqueue = {
      enqueue: jest.fn(async (input: any) => ({
        run: { id: input.runId, state: 'waiting' },
        deduplicated: false,
      })),
    };
    (service as any).durableRuntime = {
      claim: jest.fn().mockResolvedValue({ state: 'starting', providerPid: null }),
      get: jest.fn().mockResolvedValue({ state: 'starting', providerPid: null }),
      appendEvent: jest.fn().mockResolvedValue({}),
      finish: jest.fn().mockResolvedValue({ changed: true }),
    };
    let capturedContext: any;
    jest.spyOn(service as any, 'executeTask').mockImplementation((_task, workflowContext) => {
      capturedContext = workflowContext;
      return Promise.resolve();
    });

    const run = await (service as any).startTaskExecution(persistedTask, {
      triggerSource: 'time',
    });

    await run.completion;
    expect(run.sessionId).toBe('agle-session');
    expect(capturedContext.sessionId).toBe('agle-session');
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      persistedTask.id,
      expect.objectContaining({
        id: run.runId,
        chatSessionId: 'agle-session',
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(
      persistedTask.id,
      expect.objectContaining({
        chatSessionId: 'agle-session',
        nextRunAt: null,
      })
    );
  });

  it('preserves due triggerless continuations when an active run blocks launch', async () => {
    const service = createService();
    const now = new Date();
    const nextRunAt = new Date(now.getTime() - 1_000).toISOString();
    const task = {
      id: 'task-active-continuation',
      name: 'Active continuation',
      status: 'active',
      nextRunAt,
      trigger: [],
      sequence: {
        tool: {
          type: 'call-tool',
          config: { toolId: 'p1_chat', agentId: 'aglit-agle-agent' },
        },
      },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    jest.spyOn(service as any, 'hasActiveProviderForTask').mockReturnValue(true);

    await (service as any).tick();

    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, { nextRunAt });
    expect(service.taskService.updateTask).not.toHaveBeenCalledWith(task.id, { nextRunAt: null });
    expect(service.toolsProviderService.executeTool).not.toHaveBeenCalled();
  });

  it('fails chat task runs when a provider quota response is returned as content', async () => {
    const service = createService();
    service.toolsProviderService.executeTool.mockResolvedValueOnce({
      isError: false,
      content: [{ type: 'text', text: 'Provider quota or rate limit reached' }],
      _meta: {
        sessionId: 'quota-session',
        agentId: 'aglit-agle-agent',
      },
    });

    const task = {
      id: 'task-quota',
      name: 'Recover stalled task',
      trigger: [],
    } as any;

    const node = {
      id: 'node-quota',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'aglit-agle-agent',
        arguments: {
          action: 'send_message',
          message: 'Recover stalled task',
        },
      },
    } as any;
    task.sequence = { tool: node };

    const context = {
      taskId: 'task-quota',
      taskName: 'Recover stalled task',
      runId: 'run-quota',
      sessionId: 'task-task-quota-run-quota',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('failed');
    expect(result.error?.message).toBe('Provider quota or rate limit reached');
    expect(context.nodes['node-quota']?.status).toBe('failed');
    expect(context.nodes['node-quota']?.metadata?.chatProviderLimitMessage).toBe(
      'Provider quota or rate limit reached'
    );
  });

  it('fails a task node when p1_chat returns a nonzero exit as result text', async () => {
    const service = createService();
    service.toolsProviderService.executeTool.mockResolvedValueOnce({
      isError: false,
      content: [{ type: 'text', text: 'Exited with code: 1' }],
      _meta: {
        sessionId: 'nonzero-exit-session',
        agentId: 'aglit-agle-agent',
      },
    });

    const task = {
      id: 'task-nonzero-exit-node',
      name: 'Run delegated work',
      trigger: [],
    } as any;
    const node = {
      id: 'node-nonzero-exit',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'aglit-agle-agent',
        arguments: {
          action: 'send_message',
          message: 'Run delegated work',
        },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-nonzero-exit-node',
      sessionId: 'task-task-nonzero-exit-node-run-nonzero-exit-node',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('failed');
    expect(result.error?.message).toBe('Exited with code: 1');
    expect(context.nodes[node.id]?.status).toBe('failed');
    expect(context.nodes[node.id]?.metadata?.toolNonzeroExitMessage).toBe('Exited with code: 1');
  });

  it.each<[Record<string, unknown>, string]>([
    [{ timedOut: true }, 'Tool execution timed out'],
    [{ signal: 'SIGKILL' }, 'Tool process terminated by signal SIGKILL'],
    [{ processStatus: 'killed' }, 'Tool process killed'],
    [
      { content: [{ type: 'text', text: 'Timed out waiting for final response.' }] },
      'Timed out waiting for final response',
    ],
    [
      { content: [{ type: 'text', text: 'Process was killed by SIGKILL' }] },
      'Tool process terminated by signal SIGKILL',
    ],
  ])('fails a task node on explicit runtime termination evidence %#', async (payload, message) => {
    const service = createService();
    service.toolsProviderService.executeTool.mockResolvedValueOnce({
      isError: false,
      ...payload,
    });
    const task = {
      id: 'task-runtime-failure',
      name: 'Run delegated work',
      trigger: [],
    } as any;
    const node = {
      id: 'node-runtime-failure',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'aglit-agle-agent',
        arguments: { action: 'send_message', message: 'Run delegated work' },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-runtime-failure',
      sessionId: 'task-task-runtime-failure-run-runtime-failure',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('failed');
    expect(result.error?.message).toBe(message);
    expect(context.nodes[node.id]?.status).toBe('failed');
  });

  it('does not infer runtime failure from ordinary successful prose', async () => {
    const service = createService();
    service.toolsProviderService.executeTool.mockResolvedValue({
      isError: false,
      content: [
        {
          type: 'text',
          text: 'Documented how SIGKILL and timeout handling work; validation passed.',
        },
      ],
    });
    const task = { id: 'task-prose', name: 'Document runtime behavior', trigger: [] } as any;
    const node = {
      id: 'node-prose',
      type: 'call-tool',
      config: {
        toolId: 'p1_file',
        agentId: 'aglit-agle-agent',
        arguments: { action: 'read' },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-prose',
      sessionId: 'task-task-prose-run-prose',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(context.nodes[node.id]?.status).toBe('succeeded');
  });

  it('records the task run as failed when its sole node returns a nonzero exit', async () => {
    const service = createService();
    service.toolsProviderService.executeTool.mockResolvedValueOnce({
      isError: false,
      content: [{ type: 'text', text: 'Exited with code: 1' }],
      _meta: {
        sessionId: 'nonzero-exit-run-session',
        agentId: 'aglit-agle-agent',
      },
    });

    const task = {
      id: 'task-nonzero-exit-run',
      name: 'Run delegated work',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-nonzero-exit-run',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: {
              action: 'send_message',
              message: 'Run delegated work',
            },
          },
        },
      },
    } as any;
    const startedAt = new Date();
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-nonzero-exit',
      sessionId: 'task-task-nonzero-exit-run-nonzero-exit',
      triggeredAt: startedAt.toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);

    await (service as any).executeTask(task, context, startedAt);

    expect(context.nodes['node-nonzero-exit-run']?.status).toBe('failed');
    expect(service.taskService.recordTaskRun).toHaveBeenLastCalledWith(
      task.id,
      expect.objectContaining({
        id: context.runId,
        status: 'failed',
        errorDetails: 'Exited with code: 1',
        summary: expect.stringContaining('due to error: Exited with code: 1'),
      })
    );
  });

  it('holds all automatic task starts after a provider quota failure', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-provider-cooldown-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-quota-retry',
      name: 'Retry quota task',
      nextRunAt: now.toISOString(),
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: now.toISOString().slice(0, 10),
          timeOfDay: '00:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
      sequence: {
        tool: {
          id: 'node-quota-retry',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: {
              action: 'send_message',
              message: 'Retry quota task',
            },
          },
        },
      },
    } as any;
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-quota-retry',
      sessionId: 'task-task-quota-retry-run-quota-retry',
      triggeredAt: now.toISOString(),
      trigger: task.trigger,
      triggerSource: 'time',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    (service as any).executeNode = jest.fn(async () => ({
      status: 'failed',
      error: new Error('Provider quota or rate limit reached'),
    }));

    await (service as any).executeTask(task, context, now, { triggerSource: 'time' });

    expect(service.taskService.recordTaskRun).toHaveBeenLastCalledWith(
      task.id,
      expect.objectContaining({
        id: context.runId,
        status: 'failed',
        errorDetails: 'Provider quota or rate limit reached',
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        nextRunAt: null,
        status: 'paused',
      })
    );
    const cooldown = JSON.parse(
      fs.readFileSync(
        path.join(tempUserData, 'runtime', 'task-provider-limit-cooldown.json'),
        'utf8'
      )
    );
    expect(Date.parse(cooldown.until)).toBeGreaterThan(Date.now());

    const secondTask = {
      ...task,
      id: 'task-blocked-by-provider-cooldown',
      name: 'Blocked by provider cooldown',
      nextRunAt: now.toISOString(),
    };
    service.taskService.listTasks.mockResolvedValue([secondTask]);
    (service as any).startTaskExecution = jest.fn();

    await (service as any).tick();

    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
  });

  it('does not renew provider cooldown from a historical quota failure', async () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-old-provider-cooldown-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const service = createService();
    const oldFailure = {
      id: 'old-quota-run',
      taskId: 'old-quota-task',
      status: 'failed',
      startedAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
      finishedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
      errorDetails: 'Provider quota or rate limit reached',
    } as any;

    const decision = await (service as any).shouldHoldAutomaticTaskRetry(
      { id: oldFailure.taskId, trigger: [] },
      oldFailure
    );

    expect(decision).toEqual({ hold: true, reason: 'provider_limit' });
    expect(
      fs.existsSync(path.join(tempUserData, 'runtime', 'task-provider-limit-cooldown.json'))
    ).toBe(false);
  });

  it('holds permanent provider authentication failures without consuming another retry', async () => {
    const service = createService();
    const currentFailure = {
      id: 'run-provider-auth-failure',
      taskId: 'task-provider-auth-failure',
      status: 'failed',
      startedAt: new Date(Date.now() - 1_000).toISOString(),
      finishedAt: new Date().toISOString(),
      errorDetails:
        '401 Unauthorized: Missing authentication. Provide a valid session cookie or Google bearer token.',
    } as any;

    const decision = await (service as any).shouldHoldAutomaticTaskRetry(
      { id: currentFailure.taskId, trigger: [] },
      currentFailure
    );

    expect(decision).toEqual({ hold: true, reason: 'provider_authentication' });
    expect(service.taskService.listTaskRuns).not.toHaveBeenCalled();
  });

  it('bounds repeated orphan recovery and holds the task after the retry limit', async () => {
    const service = createService();
    const currentFailure = {
      id: 'orphan-run-3',
      taskId: 'task-orphan-loop',
      status: 'failed',
      startedAt: new Date(Date.now() - 60_000).toISOString(),
      finishedAt: new Date().toISOString(),
      errorDetails: 'Task run was marked running but no active provider invocation was found.',
    } as any;
    service.taskService.listTaskRuns.mockResolvedValue([
      currentFailure,
      {
        ...currentFailure,
        id: 'orphan-run-2',
        finishedAt: new Date(Date.now() - 60_000).toISOString(),
      },
      {
        ...currentFailure,
        id: 'orphan-run-1',
        finishedAt: new Date(Date.now() - 120_000).toISOString(),
      },
    ]);

    const decision = await (service as any).shouldHoldAutomaticTaskRetry(
      { id: currentFailure.taskId, trigger: [] },
      currentFailure
    );

    expect(decision).toEqual({ hold: true, reason: 'retry_limit' });
  });

  it('keeps explicit queued chat launch tasks running until assistant execution is observed', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-queued-chat',
      name: 'Queued chat task',
      nextRunAt: now.toISOString(),
      trigger: [],
      sequence: {
        tool: {
          id: 'node-queued-chat',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: {
              action: 'send_message',
              message: 'Start the delegated work.',
              create_session_id: '{{workflow.runId}}',
              await_final_message: false,
            },
          },
        },
      },
    } as any;
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-queued-chat',
      sessionId: 'run-queued-chat',
      triggeredAt: now.toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    (service as any).executeNode = jest.fn(async () => {
      context.nodes['node-queued-chat'] = {
        id: 'node-queued-chat',
        type: 'call-tool',
        status: 'succeeded',
        result: {
          isError: false,
          _meta: {
            sessionId: 'run-queued-chat',
            agentId: 'aglit-agle-agent',
            completionMode: 'queued',
          },
        },
      };
      return { status: 'succeeded' };
    });

    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);

    await (service as any).executeTask(task, context, now, { triggerSource: 'manual' });

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        id: context.runId,
        status: 'running',
        summary: 'Task "Queued chat task" queued its chat and is awaiting assistant execution.',
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, { nextRunAt: null });
  });

  it.each([
    [
      'hourly',
      {
        type: 'time',
        frequency: 'hourly',
        startDate: '2026-10-01',
        timeOfDay: '09:00',
        timezone: 'America/Los_Angeles',
      },
      60,
    ],
    [
      'half-hour',
      {
        type: 'time',
        frequency: 'custom',
        cronExpression: '*/30 * * * *',
        startDate: '2026-10-01',
        timeOfDay: '09:00',
        timezone: 'America/Los_Angeles',
      },
      30,
    ],
  ])(
    'keeps the next %s run scheduled while a report chat is still pending',
    async (_cadence, trigger, intervalMinutes) => {
      const service = createService();
      const now = new Date('2026-10-01T18:00:00.000Z');
      const task = {
        id: 'task-pending-hourly-report',
        name: 'Team stand-up',
        chatSessionId: 'original-standup-chat',
        reportHandoffPolicy: 'hourly_persistent_chat',
        trigger: [trigger],
        sequence: {
          tool: {
            id: 'report',
            type: 'call-tool',
            config: {
              toolId: 'p1_chat',
              agentId: 'manager-agent',
              arguments: { action: 'send_message', message: 'Report progress.' },
            },
          },
        },
      } as any;
      const context = {
        taskId: task.id,
        taskName: task.name,
        runId: 'pending-report-run',
        sessionId: task.chatSessionId,
        triggeredAt: now.toISOString(),
        trigger: task.trigger,
        triggerSource: 'time',
        results: {},
        nodes: {},
        logs: [],
      } as any;
      (service as any).executeNode = jest.fn().mockResolvedValue({ status: 'succeeded' });
      (service as any).durableRuntime.get = jest
        .fn()
        .mockResolvedValue({ state: 'starting', providerPid: null });

      await expect((service as any).executeTask(task, context, now)).resolves.toBe('pending');
      expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
        nextRunAt: expect.any(String),
        status: 'active',
      });
      const nextRunAt = new Date(service.taskService.updateTask.mock.calls.at(-1)?.[1].nextRunAt);
      expect(nextRunAt.getUTCMinutes() % intervalMinutes).toBe(0);
      expect(nextRunAt.getTime() - Date.now()).toBeGreaterThan(0);
      expect(nextRunAt.getTime() - Date.now()).toBeLessThanOrEqual(intervalMinutes * 60_000);
    }
  );

  it('finalizes an async-looking chat task when runtime execution returns a canonical final message', async () => {
    const service = createService();
    const now = new Date();
    const task = {
      id: 'task-runtime-awaited-chat',
      name: 'Runtime awaited chat task',
      nextRunAt: now.toISOString(),
      trigger: [],
      sequence: {
        tool: {
          id: 'node-runtime-awaited-chat',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: {
              action: 'send_message',
              message: 'Finish this task.',
              create_session_id: '{{workflow.runId}}',
            },
          },
        },
      },
    } as any;
    const context = {
      taskId: task.id,
      taskName: task.name,
      runId: 'run-runtime-awaited-chat',
      sessionId: 'run-runtime-awaited-chat',
      triggeredAt: now.toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    (service as any).executeNode = jest.fn(async () => {
      context.nodes['node-runtime-awaited-chat'] = {
        id: 'node-runtime-awaited-chat',
        type: 'call-tool',
        status: 'succeeded',
        result: {
          isError: false,
          _meta: {
            sessionId: 'run-runtime-awaited-chat',
            agentId: 'aglit-agle-agent',
            finalMessage: 'Finished.',
            finalMessageSource: 'respond_to_user',
            awaitFinalMessage: true,
            awaitFinalMessageTimedOut: false,
          },
        },
      };
      return { status: 'succeeded' };
    });

    jest.spyOn(chatOrchestratorModule, 'getActiveProviderInvocations').mockReturnValue([]);

    await (service as any).executeTask(task, context, now, { triggerSource: 'manual' });

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        id: context.runId,
        status: 'succeeded',
        summary: `Task "${task.name}" received a final assistant response.`,
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: null,
      status: 'completed',
    });
  });

  it('fails email-triggered chat sends when no final email response was delivered', async () => {
    const service = createService();
    service.emailRelayService.parseInboundMessage.mockReturnValue({
      eventType: 'email.received',
      text: 'Make a small site.',
      threadId: 'thread-no-final',
      messageId: 'message-no-final',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['lucas@aglit.ai'],
      ccEmails: [],
      subject: 'Site request',
    });
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: true,
        _meta: {
          sessionId: 'email-chat-session-no-final',
          agentId: 'xai-lucas-agent',
          awaitFinalMessage: true,
          awaitFinalMessageTimedOut: false,
          emailRelayFinalResponseRequired: true,
          emailRelayFinalResponseDelivered: false,
          emailRelayFinalResponseMissing: true,
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'task-email-no-final',
      name: 'Email Task',
      trigger: [],
    } as any;

    const node = {
      id: 'node-email-no-final',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'xai-lucas-agent',
        arguments: {
          action: 'send_message',
          message: 'Handle the inbound email request fully.',
          await_final_message: true,
        },
      },
    } as any;
    task.sequence = { tool: node };

    const context = {
      taskId: 'task-email-no-final',
      taskName: 'Email Task',
      runId: 'run-email-no-final',
      sessionId: 'task-task-email-no-final-run-email-no-final',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'webhook',
      event: {
        eventType: 'email.received',
        payload: {},
        headers: {},
        receivedAt: new Date().toISOString(),
      },
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('failed');
    expect(result.error?.message).toContain('did not send a final email response');
    expect(context.nodes['node-email-no-final']?.status).toBe('failed');
    expect(context.nodes['node-email-no-final']?.metadata?.chatEmailRelayFinalResponseMissing).toBe(
      true
    );
  });

  it('adds Slack context to chat prompts and binds Slack thread to session', async () => {
    writeDispatchedChatFixture('lucas', 'slack-session-1');
    const service = createService();
    const inbound = {
      eventType: 'slack.message_received',
      text: 'Can you summarize this thread?',
      channelId: 'C123',
      threadTs: '1710000000.100',
      userId: 'U222',
      botToken: 'xoxb-test',
    };
    service.slackRelayService.parseInboundMessage.mockReturnValue(inbound);
    service.slackRelayService.buildChatPromptForInbound.mockReturnValue(
      'This request came from Slack.\\n\\nSlack message:\\nCan you summarize this thread?'
    );

    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        _meta: {
          sessionId: 'slack-session-1',
          agentId: 'lucas',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'task-slack-1',
      name: 'Slack task',
      trigger: [{ type: 'webhook', eventType: 'slack.message_received' }],
    } as any;
    const node = {
      id: 'node-slack',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'lucas',
        arguments: {
          action: 'send_message',
          message: 'Handle inbound Slack message',
        },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: 'task-slack-1',
      taskName: 'Slack task',
      runId: 'run-slack-1',
      sessionId: 'task-task-slack-1-run-slack-1',
      triggeredAt: new Date().toISOString(),
      trigger: task.trigger,
      triggerSource: 'webhook',
      event: {
        eventType: 'slack.message_received',
        payload: {},
        headers: {},
        receivedAt: new Date().toISOString(),
      },
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(service.slackRelayService.buildChatPromptForInbound).toHaveBeenCalledWith(
      inbound,
      'Handle inbound Slack message'
    );
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      1,
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        message:
          'This request came from Slack.\\n\\nSlack message:\\nCan you summarize this thread?',
      }),
      expect.any(Object)
    );
    expect(service.slackRelayService.bindInboundToSession).toHaveBeenCalledWith(
      inbound,
      'slack-session-1'
    );
  });

  it('routes Slack replies directly to waiting sessions before task matching', async () => {
    const service = createService();
    const inbound = {
      eventType: 'slack.message_received',
      text: 'Here is the clarification.',
      channelId: 'C123',
      threadTs: '1710000000.100',
    };
    service.slackRelayService.parseInboundMessage.mockReturnValue(inbound);
    service.slackRelayService.resolveSessionForInbound.mockReturnValue('session-slack-1');
    service.pendingUserMessageService.hasWaiter.mockReturnValue(true);

    const result = await service.triggerWebhookEvent({
      eventType: 'slack.message_received',
      payload: {},
      headers: {},
      receivedAt: new Date().toISOString(),
    } as any);

    expect(result).toEqual({ matchedTaskIds: [] });
    expect(service.pendingUserMessageService.queue).toHaveBeenCalledWith(
      'session-slack-1',
      'Here is the clarification.',
      { source: 'slack_webhook' }
    );
    expect(service.taskService.listTasks).not.toHaveBeenCalled();
  });

  it('does not start webhook tasks when task resumption is disabled', async () => {
    process.env.AGLIT_DISABLE_TASK_RESUMPTION = '1';
    const service = createService();
    service.taskService.listTasks.mockResolvedValue([
      {
        id: 'task-disabled-webhook',
        name: 'Disabled webhook task',
        trigger: [{ type: 'webhook', eventType: 'slack.message_received' }],
        sequence: {
          tool: {
            config: {
              agentId: 'lucas',
              toolId: 'p1_chat',
              arguments: { action: 'send_message', message: 'Handle Slack' },
            },
          },
        },
      } as any,
    ]);
    (service as any).startTaskExecution = jest.fn();

    const result = await service.triggerWebhookEvent({
      eventType: 'slack.message_received',
      payload: {},
      headers: {},
      receivedAt: new Date().toISOString(),
    } as any);

    expect(result).toEqual({ matchedTaskIds: [] });
    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.toolsProviderService.executeTool).not.toHaveBeenCalled();
  });

  it('routes email replies directly to waiting sessions before task matching', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Here is the clarification.',
      threadId: 'thread-123',
      messageId: 'message-123',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['allen@aglit.ai'],
      subject: 'Aglit Email Trigger Smoke',
    };
    service.emailRelayService.parseInboundMessage.mockReturnValue(inbound);
    service.emailRelayService.resolveSessionForInbound.mockReturnValue('session-email-1');
    service.pendingUserMessageService.hasWaiter.mockReturnValue(true);

    const result = await service.triggerWebhookEvent({
      eventType: 'email.received',
      payload: {},
      headers: {},
      receivedAt: new Date().toISOString(),
    } as any);

    expect(result).toEqual({ matchedTaskIds: [] });
    expect(service.pendingUserMessageService.queue).toHaveBeenCalledWith(
      'session-email-1',
      'Here is the clarification.',
      { source: 'email_webhook' }
    );
    expect(service.emailRelayService.bindInboundToSession).toHaveBeenCalledWith(
      inbound,
      'session-email-1',
      undefined
    );
    expect(service.taskService.listTasks).not.toHaveBeenCalled();
  });

  it('routes mapped email replies to an idle existing session before task matching', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Can you implement it?',
      threadId: 'thread-handy-1',
      messageId: 'message-handy-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['allen@aglit.ai'],
      subject: 'Re: Handy task',
    };
    service.emailRelayService.parseInboundMessage.mockReturnValue(inbound);
    service.emailRelayService.resolveSessionForInbound.mockReturnValue('session-handy-1');
    service.emailRelayService.resolveAgentIdForSession.mockReturnValue('handy-agent');

    const result = await service.triggerWebhookEvent({
      eventType: 'email.received',
      payload: {},
      headers: {},
      receivedAt: new Date().toISOString(),
    } as any);

    expect(result).toEqual({ matchedTaskIds: [] });
    expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'queue_message',
        agent_id: 'handy-agent',
        session_id: 'session-handy-1',
        message: 'Can you implement it?',
        resume_inactive_session: true,
      }),
      expect.objectContaining({
        agentId: 'handy-agent',
        sessionId: 'session-handy-1',
      })
    );
    expect(service.emailRelayService.bindInboundToSession).toHaveBeenCalledWith(
      inbound,
      'session-handy-1',
      undefined
    );
    expect(service.pendingUserMessageService.queue).not.toHaveBeenCalled();
    expect(service.taskService.listTasks).not.toHaveBeenCalled();
  });

  it('routes polled mapped email replies to the matching agent session without launching another task', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Can you implement it?',
      threadId: 'thread-handy-2',
      messageId: 'message-handy-2',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['allen@aglit.ai'],
      subject: 'Re: Handy task',
      receivedAt: new Date().toISOString(),
      internetMessageId: '<message-handy-2@example.com>',
      references: [],
    };
    service.emailRelayService.listInboundMessages.mockResolvedValue([inbound]);
    service.emailRelayService.resolveSessionForInbound.mockReturnValue('session-handy-2');
    service.emailRelayService.resolveAgentIdForSession.mockReturnValue('handy-agent');
    (service as any).startTaskExecution = jest.fn();

    await (service as any).processEmailTriggers([
      {
        id: 'task-handy-email-1',
        status: 'active',
        trigger: [
          {
            type: 'email',
            provider: 'gmail',
            mailbox: 'allen@aglit.ai',
            consumeMessage: true,
          },
        ],
        sequence: {
          tool: {
            config: {
              agentId: 'handy-agent',
            },
          },
        },
      },
    ]);

    expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'queue_message',
        agent_id: 'handy-agent',
        session_id: 'session-handy-2',
        message: 'Can you implement it?',
        resume_inactive_session: true,
      }),
      expect.objectContaining({
        agentId: 'handy-agent',
        sessionId: 'session-handy-2',
      })
    );
    expect(service.taskService.markEmailMessageProcessed).toHaveBeenCalledWith(
      'task-handy-email-1',
      'message-handy-2'
    );
    expect(service.taskService.markEmailMessageConsumed).toHaveBeenCalledWith(
      'allen@aglit.ai',
      'message-handy-2'
    );
    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
  });

  it('routes a mapped email reply by existing session even when first seen by another alias task', async () => {
    process.env.AGLIT_EMAIL_TASK_TRIGGERS_ENABLED = '1';
    delete process.env.AGLIT_DISABLE_TASK_RESUMPTION;
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Can you implement it?',
      threadId: 'thread-handy-3',
      messageId: 'message-handy-3',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['allen@aglit.ai'],
      subject: 'Re: Handy task',
      receivedAt: new Date().toISOString(),
      internetMessageId: '<message-handy-3@example.com>',
      references: [],
    };
    service.emailRelayService.listInboundMessages
      .mockResolvedValueOnce([inbound])
      .mockResolvedValueOnce([inbound]);
    service.emailRelayService.resolveSessionForInbound.mockReturnValue('session-handy-3');
    service.emailRelayService.resolveAgentIdForSession.mockReturnValue('handy-agent');
    (service as any).resolveEmailApprovalReply = jest.fn(async () => false);
    (service as any).startTaskExecution = jest.fn();

    await (service as any).processEmailTriggers([
      {
        id: 'task-merdy-email-1',
        status: 'active',
        trigger: [{ type: 'email', provider: 'gmail', mailbox: 'merdy@aglit.ai' }],
        sequence: {
          tool: {
            config: {
              agentId: 'merdy-agent',
            },
          },
        },
      },
      {
        id: 'task-handy-email-1',
        status: 'active',
        trigger: [{ type: 'email', provider: 'gmail', mailbox: 'handy@aglit.ai' }],
        sequence: {
          tool: {
            config: {
              agentId: 'handy-agent',
            },
          },
        },
      },
    ]);

    expect(service.toolsProviderService.executeTool).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'queue_message',
        agent_id: 'handy-agent',
        session_id: 'session-handy-3',
        message: 'Can you implement it?',
        resume_inactive_session: true,
      }),
      expect.objectContaining({
        agentId: 'handy-agent',
        sessionId: 'session-handy-3',
      })
    );
    expect(service.pendingUserMessageService.queue).not.toHaveBeenCalled();
    expect(service.emailRelayService.bindInboundToSession).toHaveBeenCalledWith(
      inbound,
      'session-handy-3',
      'handy@aglit.ai'
    );
    expect(service.taskService.markEmailMessageProcessed).toHaveBeenCalledWith(
      'system:mapped-email-followups',
      'message-handy-3'
    );
    expect(service.taskService.markEmailMessageProcessed).toHaveBeenCalledWith(
      'system:mapped-email-followups',
      'message-handy-3'
    );
    expect(service.taskService.markEmailMessageProcessed).toHaveBeenCalledWith(
      'task-handy-email-1',
      'message-handy-3'
    );
    expect(service.taskService.markEmailMessageProcessed).not.toHaveBeenCalledWith(
      'task-merdy-email-1',
      'message-handy-3'
    );
    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
  });

  it('routes mapped email replies through approval intent resolution before task matching', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'approve',
      threadId: 'thread-approval-1',
      messageId: 'message-approval-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['allen@aglit.ai'],
      subject: 'Approval needed',
    };
    service.emailRelayService.parseInboundMessage.mockReturnValue(inbound);
    service.emailRelayService.resolveSessionForInbound.mockReturnValue('session-email-approval-1');
    (service as any).resolveEmailApprovalReply = jest.fn(async () => true);

    const result = await service.triggerWebhookEvent({
      eventType: 'email.received',
      payload: {},
      headers: {},
      receivedAt: new Date().toISOString(),
    } as any);

    expect(result).toEqual({ matchedTaskIds: [] });
    expect((service as any).resolveEmailApprovalReply).toHaveBeenCalledWith(
      'session-email-approval-1',
      inbound,
      'email_webhook'
    );
    expect(service.pendingUserMessageService.queue).not.toHaveBeenCalled();
    expect(service.taskService.listTasks).not.toHaveBeenCalled();
  });

  it('marks polled email approval replies processed after shared approval resolution', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'go ahead',
      threadId: 'thread-approval-2',
      messageId: 'message-approval-2',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['allen@aglit.ai'],
      subject: 'Approval needed',
      receivedAt: new Date().toISOString(),
      internetMessageId: '<message-approval-2@example.com>',
      references: [],
    };
    service.emailRelayService.listInboundMessages.mockResolvedValue([inbound]);
    service.emailRelayService.resolveSessionForInbound.mockReturnValue('session-email-approval-2');
    (service as any).resolveEmailApprovalReply = jest.fn(async () => true);

    await (service as any).processEmailTriggers([
      {
        id: 'task-email-approval-1',
        status: 'active',
        trigger: [
          {
            type: 'email',
            provider: 'gmail',
            mailbox: 'agle@aglit.ai',
            consumeMessage: true,
          },
        ],
      },
    ]);

    expect((service as any).resolveEmailApprovalReply).toHaveBeenCalledWith(
      'session-email-approval-2',
      inbound,
      'email_trigger'
    );
    expect(service.taskService.markEmailMessageProcessed).toHaveBeenCalledWith(
      'task-email-approval-1',
      'message-approval-2'
    );
    expect(service.taskService.markEmailMessageConsumed).toHaveBeenCalledWith(
      'agle@aglit.ai',
      'message-approval-2'
    );
    expect(service.pendingUserMessageService.queue).not.toHaveBeenCalled();
  });

  it('uses the shared pending-approval intent resolver for inbound email approval replies', async () => {
    const service = createService();
    const resolver = jest.fn(async () => ({
      handled: true,
      success: true,
      action: 'approve',
      toolExecutionId: 'tool-email-approval-1',
      intentSource: 'regex',
    }));
    const resolveSpy = jest.spyOn(container, 'resolve').mockReturnValue({
      resolvePendingApprovalFromUserMessage: resolver,
    } as any);
    const inbound = {
      eventType: 'email.received',
      text: 'approve it',
      threadId: 'thread-approval-3',
      messageId: 'message-approval-3',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['allen@aglit.ai'],
      subject: 'Approval needed',
      receivedAt: new Date().toISOString(),
      internetMessageId: '<message-approval-3@example.com>',
      references: [],
    };

    try {
      const handled = await (service as any).resolveEmailApprovalReply(
        'session-email-approval-3',
        inbound,
        'email_trigger'
      );

      expect(handled).toBe(true);
      expect(resolver).toHaveBeenCalledWith({
        sessionId: 'session-email-approval-3',
        message: 'approve it',
        unknownIntentBehavior: 'reject',
        skipBiometricApproval: true,
      });
      expect(service.emailRelayService.bindInboundToSession).toHaveBeenCalledWith(
        inbound,
        'session-email-approval-3'
      );
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it('binds inbound email metadata to newly started webhook task sessions', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Please reply to this email.',
      threadId: 'thread-456',
      messageId: 'message-456',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['allen@aglit.ai'],
      subject: 'Aglit Email Trigger Smoke',
    };
    service.emailRelayService.parseInboundMessage.mockReturnValue(inbound);
    service.taskService.listTasks.mockResolvedValue([
      {
        id: 'task-email-1',
        status: 'active',
        trigger: [{ type: 'webhook', eventType: 'email.received' }],
      } as any,
    ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-email-1',
      sessionId: 'task-session-email-1',
      completion: Promise.resolve(),
    });

    const result = await service.triggerWebhookEvent({
      eventType: 'email.received',
      payload: {},
      headers: {},
      receivedAt: new Date().toISOString(),
    } as any);

    expect(result).toEqual({ matchedTaskIds: ['task-email-1'] });
    expect((service as any).startTaskExecution).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'task-email-1' }),
      expect.objectContaining({
        triggerSource: 'webhook',
        triggerEvent: expect.objectContaining({ eventType: 'email.received' }),
        emailInbound: inbound,
      })
    );
    expect(service.emailRelayService.bindInboundToSession).not.toHaveBeenCalled();
  });

  it('does not route an email webhook that is already being handled as a follow-up', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Please reply to this email.',
      threadId: 'thread-inflight-webhook-1',
      messageId: 'message-inflight-webhook-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['miki@aglit.ai'],
      ccEmails: [],
      subject: 'Miki duplicate suppression',
    };
    (service as any).inFlightEmailMessageIds.add(inbound.messageId);
    service.emailRelayService.parseInboundMessage.mockReturnValue(inbound);
    service.emailRelayService.resolveSessionForInbound.mockReturnValue('session-inflight-1');

    const result = await service.triggerWebhookEvent({
      eventType: 'email.received',
      payload: {},
      headers: {},
      receivedAt: new Date().toISOString(),
    } as any);

    expect(result).toEqual({ matchedTaskIds: [] });
    expect(service.emailRelayService.resolveSessionForInbound).not.toHaveBeenCalled();
    expect(service.toolsProviderService.executeTool).not.toHaveBeenCalled();
    expect(service.pendingUserMessageService.queue).not.toHaveBeenCalled();
  });

  it('claims email webhook messages until the started task run completes', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Please reply to this email.',
      threadId: 'thread-claim-webhook-1',
      messageId: 'message-claim-webhook-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['miki@aglit.ai'],
      ccEmails: [],
      subject: 'Miki duplicate suppression',
    };
    const task = {
      id: 'task-email-webhook-claim',
      status: 'active',
      trigger: [{ type: 'webhook', eventType: 'email.received' }],
    } as any;
    let resolveCompletion!: () => void;
    const completion = new Promise<void>(resolve => {
      resolveCompletion = resolve;
    });
    service.emailRelayService.parseInboundMessage.mockReturnValue(inbound);
    service.taskService.listTasks.mockResolvedValue([task]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-email-webhook-claim',
      sessionId: 'session-email-webhook-claim',
      completion,
    });

    const firstResult = await service.triggerWebhookEvent({
      eventType: 'email.received',
      payload: {},
      headers: {},
      receivedAt: new Date().toISOString(),
    } as any);
    const secondResult = await service.triggerWebhookEvent({
      eventType: 'email.received',
      payload: {},
      headers: {},
      receivedAt: new Date().toISOString(),
    } as any);

    expect(firstResult).toEqual({ matchedTaskIds: [task.id] });
    expect(secondResult).toEqual({ matchedTaskIds: [] });
    expect((service as any).startTaskExecution).toHaveBeenCalledTimes(1);
    expect((service as any).inFlightEmailMessageIds.has(inbound.messageId)).toBe(true);
    expect(service.taskService.markEmailMessageProcessed).not.toHaveBeenCalled();

    resolveCompletion();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    expect(service.taskService.markEmailMessageProcessed).toHaveBeenCalledWith(
      task.id,
      inbound.messageId
    );
    expect((service as any).inFlightEmailMessageIds.has(inbound.messageId)).toBe(false);
  });

  it('binds inbound email metadata before task execution starts', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Please reply to this email.',
      threadId: 'thread-prebind-1',
      messageId: 'message-prebind-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['allen@aglit.ai'],
      subject: 'Aglit Email Trigger Smoke',
    };
    const bindOrder: string[] = [];
    service.emailRelayService.bindInboundToSession.mockImplementation(() => {
      bindOrder.push('bind');
    });
    service.taskService.recordTaskRun.mockImplementation(async () => {
      bindOrder.push('record');
      return {};
    });
    jest.spyOn(service as any, 'executeTask').mockImplementation(async () => {
      bindOrder.push('execute');
    });

    await (service as any).startTaskExecution(
      {
        id: 'task-email-1',
        name: 'Email relay smoke test',
        trigger: [],
        sequence: {
          tool: {
            id: 'node-email-1',
            type: 'call-tool',
            config: {
              toolId: 'p1_chat',
              agentId: 'root-agent',
              arguments: {
                action: 'send_message',
                message: 'Please reply to this email.',
              },
            },
          },
        },
      },
      {
        triggerSource: 'webhook',
        triggerEvent: {
          eventType: 'email.received',
          payload: {},
          headers: {},
          receivedAt: new Date().toISOString(),
        },
        emailInbound: inbound,
      }
    );

    expect(bindOrder).toEqual(['bind', 'record', 'execute']);
    expect(service.emailRelayService.bindInboundToSession).toHaveBeenCalledWith(
      inbound,
      expect.stringMatching(/^task-task-email-1-/),
      undefined
    );
  });

  it('passes configured email mailbox when an email webhook starts a task', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Please reply to this email.',
      threadId: 'thread-webhook-mailbox-1',
      messageId: 'message-webhook-mailbox-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['merdy@aglit.ai'],
      ccEmails: [],
      subject: 'Merdy webhook mailbox smoke',
    };
    service.emailRelayService.parseInboundMessage.mockReturnValue(inbound);
    service.emailRelayService.resolveMailboxIdentity.mockImplementation(
      (trigger: any) => trigger.mailbox ?? trigger.to ?? 'default'
    );
    service.taskService.listTasks.mockResolvedValue([
      {
        id: 'task-email-webhook-1',
        status: 'active',
        trigger: [
          { type: 'webhook', eventType: 'email.received' },
          {
            type: 'email',
            mailbox: 'merdy@aglit.ai',
            to: 'merdy@aglit.ai',
            allowedToEmailPatterns: ['merdy@aglit.ai', 'allen@aglit.ai'],
          },
        ],
      } as any,
    ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-email-webhook-1',
      sessionId: 'task-session-email-webhook-1',
      completion: Promise.resolve(),
    });

    const result = await service.triggerWebhookEvent({
      eventType: 'email.received',
      payload: {},
      headers: {},
      receivedAt: new Date().toISOString(),
    } as any);

    expect(result).toEqual({ matchedTaskIds: ['task-email-webhook-1'] });
    expect((service as any).startTaskExecution).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'task-email-webhook-1' }),
      expect.objectContaining({
        emailInbound: inbound,
        emailReplyMailbox: 'merdy@aglit.ai',
      })
    );
  });

  it('moves email relay targets from synthetic task sessions to the real chat session', () => {
    const service = createService();

    (service as any).ensureTaskSessionRegistered(
      { id: 'task-email-1', name: 'Email task' },
      {
        taskId: 'task-email-1',
        taskName: 'Email task',
        runId: 'run-email-1',
        sessionId: 'task-task-email-1-run-email-1',
        triggeredAt: new Date().toISOString(),
        trigger: [],
        triggerSource: 'webhook',
        results: {},
        nodes: {},
        logs: [],
      },
      {
        agentId: 'root-agent',
        sessionId: 'real-chat-session-1',
        autoApproveTools: true,
      }
    );

    expect(service.emailRelayService.transferSessionRelayTarget).toHaveBeenCalledWith(
      'task-task-email-1-run-email-1',
      'real-chat-session-1'
    );
  });

  it('restores synthetic task session state after seeding a non-chat task session', async () => {
    const service = createService();
    const registerSpy = jest.spyOn(chatOrchestratorModule, 'registerProviderInvocation');
    jest.spyOn(chatHistoryModule, 'updateSessionAgentMode').mockResolvedValue();
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        _meta: {
          sessionId: 'task-meridian-smoke-test-on-demand-run-123',
          agentId: 'import9b4f348eb0_meridian-lucas',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'meridian-smoke-test-on-demand',
      name: 'Meridian Regression Testing',
      trigger: [],
    } as any;
    const node = {
      id: 'tool-1',
      type: 'call-tool',
      config: {
        toolId: 'p1_desktop',
        agentId: 'import9b4f348eb0_meridian-lucas',
        arguments: {},
        metadata: {
          taskExecution: {
            autoApproveTools: true,
          },
        },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: 'meridian-smoke-test-on-demand',
      taskName: 'Meridian Regression Testing',
      runId: 'run-123',
      sessionId: 'task-meridian-smoke-test-on-demand-run-123',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(registerSpy).toHaveBeenCalledWith(
      'task-meridian-smoke-test-on-demand-run-123',
      expect.objectContaining({
        agentId: 'import9b4f348eb0_meridian-lucas',
        sessionId: 'task-meridian-smoke-test-on-demand-run-123',
        title: 'Meridian Regression Testing',
        provider: 'task',
        autoApproveTools: true,
        status: 'active',
      }),
      { persist: false }
    );
  });

  it('applies runtime task execution overrides that enable auto-approve', async () => {
    const service = createService();
    const registerSpy = jest.spyOn(chatOrchestratorModule, 'registerProviderInvocation');
    jest.spyOn(chatHistoryModule, 'updateSessionAgentMode').mockResolvedValue();
    service.toolsProviderService.executeTool
      .mockResolvedValueOnce({
        isError: false,
        _meta: {
          sessionId: 'task-meridian-smoke-test-on-demand-run-456',
          agentId: 'import9b4f348eb0_meridian-lucas',
        },
      })
      .mockResolvedValueOnce({
        isError: false,
      })
      .mockResolvedValueOnce({
        isError: false,
      });

    const task = {
      id: 'meridian-smoke-test-on-demand',
      name: 'Meridian Regression Testing',
      trigger: [],
    } as any;
    const node = {
      id: 'tool-override-1',
      type: 'call-tool',
      config: {
        toolId: 'p1_desktop',
        agentId: 'import9b4f348eb0_meridian-lucas',
        arguments: {},
        metadata: {
          taskExecution: {
            autoApproveTools: false,
          },
        },
      },
    } as any;
    task.sequence = { tool: node };
    const context = {
      taskId: 'meridian-smoke-test-on-demand',
      taskName: 'Meridian Regression Testing',
      runId: 'run-456',
      sessionId: 'task-meridian-smoke-test-on-demand-run-456',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      runtime: {
        taskExecution: {
          autoApproveTools: true,
        },
      },
      results: {},
      nodes: {},
      logs: [],
    } as any;

    const result = await (service as any).executeToolNode(task, node, context);

    expect(result.status).toBe('succeeded');
    expect(registerSpy).toHaveBeenCalledWith(
      'task-meridian-smoke-test-on-demand-run-456',
      expect.objectContaining({
        agentId: 'import9b4f348eb0_meridian-lucas',
        sessionId: 'task-meridian-smoke-test-on-demand-run-456',
        title: 'Meridian Regression Testing',
        provider: 'task',
        autoApproveTools: true,
        status: 'active',
      }),
      { persist: false }
    );
  });

  it('blocks concurrent manual runs for the same task id', async () => {
    const service = createService();
    const task = {
      id: 'task-concurrent-1',
      name: 'Concurrent Task',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-concurrent-1',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            arguments: {
              action: 'send_message',
              message: 'Run concurrent task',
            },
          },
        },
      },
    } as any;
    service.taskService.getTaskForExecution.mockResolvedValue(task);

    let releaseFirst: (() => void) | null = null;
    const firstExecution = new Promise<void>(resolve => {
      releaseFirst = () => {
        resolve();
      };
    });

    const executeTaskSpy = jest
      .spyOn(service as any, 'executeTask')
      .mockImplementationOnce(() => firstExecution);

    const firstRunPromise = service.runTaskNow(task.id, { triggerSource: 'manual' });
    const secondRunPromise = service.runTaskNow(task.id, { triggerSource: 'manual' });

    await expect(firstRunPromise).resolves.toEqual(
      expect.objectContaining({
        runId: expect.any(String),
        sessionId: expect.stringMatching(/^task-task-concurrent-1-/),
      })
    );
    await expect(secondRunPromise).rejects.toThrow('Task task-concurrent-1 is already running');

    expect(executeTaskSpy).toHaveBeenCalledTimes(1);
    expect(chatOrchestratorModule.reserveAutomaticProviderStart).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'task-scheduler',
        taskIds: expect.arrayContaining([task.id]),
      })
    );
    expect((service as any).runningTaskCounts.get(task.id)).toBe(1);

    (releaseFirst as (() => void) | null)?.();
    await Promise.resolve();
    await Promise.resolve();

    expect((service as any).runningTaskCounts.has(task.id)).toBe(false);
  });

  it('releases manual-run reservations when task startup fails', async () => {
    const service = createService();
    const task = {
      id: 'task-manual-start-fails',
      name: 'Manual task start fails',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-manual-start-fails',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            arguments: { action: 'send_message', message: 'Fail before launch' },
          },
        },
      },
    } as any;
    service.taskService.getTaskForExecution.mockResolvedValue(task);
    (service as any).startTaskExecution = jest
      .fn()
      .mockRejectedValue(new Error('task startup failed'));

    await expect(service.runTaskNow(task.id, { triggerSource: 'manual' })).rejects.toThrow(
      'task startup failed'
    );

    const singleFlightKey = (service as any).getTaskSingleFlightKey(task.id);
    expect((service as any).runningTaskCounts.has(task.id)).toBe(false);
    expect((service as any).runningTaskStartedAt.has(task.id)).toBe(false);
    expect((service as any).runningTaskKeyCounts.has(singleFlightKey)).toBe(false);
    expect((service as any).hasActiveRun(task.id)).toBe(false);
    expect((service as any).hasActiveRunForKey(singleFlightKey)).toBe(false);
  });

  it('denies queue admission when the configured durable agent is not registered', async () => {
    const service = createService();
    const task = {
      id: 'task-missing-agent',
      name: 'Missing agent task',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-missing-agent',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'deleted-agent',
            arguments: { action: 'send_message', message: 'Keep this task durable' },
          },
        },
      },
    } as any;
    service.taskService.getTaskForExecution.mockResolvedValue(task);
    const resolveSpy = jest.spyOn(container, 'resolve').mockReturnValue({
      getAgent: jest.fn().mockResolvedValue(null),
    } as any);

    try {
      await expect(service.runTaskNow(task.id, { triggerSource: 'manual' })).rejects.toThrow(
        /configured agent deleted-agent is not registered/i
      );
      expect(chatOrchestratorModule.reserveAutomaticProviderStart).not.toHaveBeenCalled();
      expect((service as any).runningTaskCounts.has(task.id)).toBe(false);
      expect((service as any).startTaskExecution).toBeDefined();
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it('admits a task when its configured agent is provided by the managed workspace', async () => {
    const service = createService();
    const task = {
      id: 'task-managed-agent',
      name: 'Managed agent task',
      workspaceId: 'workspace-managed',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-managed-agent',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'managed-agent',
            arguments: { action: 'send_message', message: 'Use managed agent' },
          },
        },
      },
    } as any;
    const managedAgent = { id: 'managed-agent' } as any;
    const getManagedAgentForWorkspace = jest.fn().mockResolvedValue(managedAgent);
    const resolveSpy = jest.spyOn(container, 'resolve').mockReturnValue({
      getAgent: jest.fn().mockResolvedValue(null),
      getManagedAgentForWorkspace,
    } as any);
    try {
      await expect((service as any).assertTaskAgentAvailable(task)).resolves.toBeUndefined();
      expect(getManagedAgentForWorkspace).toHaveBeenCalledWith(
        'workspace-managed',
        'managed-agent',
        { skipProviderHydration: true }
      );
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it('interrupts an in-flight tool wait when cancellation is requested', async () => {
    const service = createService();
    const taskId = 'task-cancel-in-flight';
    (service as any).cancellationWaiters = new Map();
    (service as any).incrementActiveRun(taskId);
    const operation = new Promise<never>(() => undefined);
    const raced = (service as any).raceWithTaskCancellation(taskId, operation);

    expect((service as any).requestCancel(taskId)).toBe(true);
    await expect(raced).rejects.toThrow(`Task ${taskId} was cancelled`);

    (service as any).decrementActiveRun(taskId);
    expect((service as any).runningTaskCounts.has(taskId)).toBe(false);
    expect((service as any).cancellationWaiters.has(taskId)).toBe(false);
  });

  it('records a running task run before runTaskNow resolves', async () => {
    const service = createService();
    const task = {
      id: 'task-running-1',
      name: 'Running Task',
      trigger: [],
      nextRunAt: null,
      sequence: {
        tool: {
          id: 'node-running-1',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            arguments: {
              action: 'send_message',
              message: 'Run task',
            },
          },
        },
      },
    } as any;
    service.taskService.getTask.mockResolvedValue(task);

    let releaseExecution: (() => void) | null = null;
    const execution = new Promise<void>(resolve => {
      releaseExecution = resolve;
    });
    jest.spyOn(service as any, 'executeTask').mockImplementation(() => execution);

    const run = await service.runTaskNow(task.id, { triggerSource: 'manual' });

    expect(run).toEqual(
      expect.objectContaining({
        runId: expect.any(String),
        sessionId: expect.stringMatching(/^task-task-running-1-/),
      })
    );
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        id: run.runId,
        status: 'running',
        startedAt: expect.any(String),
        summary: `Task "${task.name}" is running.`,
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      chatSessionId: run.sessionId,
      nextRunAt: null,
      status: 'active',
    });

    (releaseExecution as (() => void) | null)?.();
    await Promise.resolve();
  });

  it.each(['canonical-report-chat', 'task-workspace-new-report-existing-chat'])(
    'launches an hourly report into its provisioned canonical chat %s',
    async chatSessionId => {
      const service = createService();
      const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-new-report-chat-'));
      jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
      const task = {
        id: 'workspace-new-report',
        name: 'Team stand-up',
        workspaceId: 'workspace-new',
        chatSessionId,
        reportHandoffPolicy: 'hourly_persistent_chat',
        trigger: [
          {
            type: 'time',
            frequency: 'hourly',
            startDate: '2026-10-01',
            timeOfDay: '09:00',
            timezone: 'America/Los_Angeles',
          },
        ],
        sequence: {
          tool: {
            id: 'report',
            type: 'call-tool',
            config: {
              toolId: 'p1_chat',
              agentId: 'manager-agent',
              arguments: { action: 'send_message', message: 'Report progress.' },
            },
          },
        },
      } as any;
      const { ensureCanonicalStandupChat } =
        require('../chat/canonical-standup-chat') as typeof import('../chat/canonical-standup-chat');
      await ensureCanonicalStandupChat({
        taskId: task.id,
        workspaceId: task.workspaceId,
        deviceId: 'manager-device',
        agentId: 'manager-agent',
        title: task.name,
        canonicalSessionId: task.chatSessionId,
        resolveSessionPath: sessionId =>
          path.join(tempUserData, 'agents', 'manager-agent', 'sessions', sessionId),
      });
      service.taskService.getTask.mockResolvedValue(task);
      service.taskService.getTaskForExecution.mockResolvedValue(task);
      (service as any).taskRunEnqueue = {
        enqueue: jest.fn(async (input: any) => ({
          run: { id: input.runId, state: 'waiting' },
          deduplicated: false,
        })),
      };
      (service as any).durableRuntime = {
        claim: jest.fn().mockResolvedValue({ state: 'starting', providerPid: null }),
        get: jest.fn().mockResolvedValue({ state: 'starting', providerPid: null }),
        appendEvent: jest.fn().mockResolvedValue({}),
        finish: jest.fn().mockResolvedValue({ changed: true }),
      };
      jest.spyOn(service as any, 'executeTask').mockResolvedValue(undefined);
      try {
        const run = await (service as any).startTaskExecution(task, { triggerSource: 'time' });
        await run.completion;
        expect(run.sessionId).toBe(task.chatSessionId);
        expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
          task.id,
          expect.objectContaining({
            chatSessionId: task.chatSessionId,
          })
        );
      } finally {
        fs.rmSync(tempUserData, { recursive: true, force: true });
        jest.restoreAllMocks();
      }
    }
  );

  it('replaces a stale persisted chat binding when the agent session is missing', async () => {
    const service = createService();
    const task = {
      id: 'task-stale-chat-binding',
      name: 'Recover stale chat binding',
      chatSessionId: 'missing-session',
      trigger: [],
      nextRunAt: null,
      sequence: {
        tool: {
          id: 'node-stale-chat-binding',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: { action: 'send_message', message: 'Continue' },
          },
        },
      },
    } as any;
    service.taskService.getTask.mockResolvedValue(task);
    jest.spyOn(service as any, 'executeTask').mockResolvedValue(undefined);

    const run = await service.runTaskNow(task.id, { triggerSource: 'manual' });

    expect(run.sessionId).toMatch(/^task-task-stale-chat-binding-/);
    expect(run.sessionId).not.toBe('missing-session');
  });

  it('does not resume an empty task chat directory without durable session evidence', async () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-empty-chat-shell-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const emptySessionId = 'empty-task-chat-shell';
    fs.mkdirSync(path.join(tempUserData, 'agents', 'root-agent', 'sessions', emptySessionId), {
      recursive: true,
    });
    const task = {
      id: 'task-empty-chat-shell',
      name: 'Replace Empty Chat Shell',
      chatSessionId: emptySessionId,
      trigger: [],
      sequence: {
        tool: {
          id: 'node-empty-chat-shell',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            arguments: {
              action: 'send_message',
              message: 'Run task',
              create_session_id: '{{workflow.sessionId}}',
            },
          },
        },
      },
    } as any;
    service.taskService.getTaskForExecution.mockResolvedValue(task);
    service.taskService.listTaskRuns.mockResolvedValue([]);
    service.taskService.getTaskRun = jest.fn().mockResolvedValue({ status: 'succeeded' });
    let durableRun: any;
    (service as any).leaseOwnerId = 'test-owner';
    (service as any).taskRunEnqueue = {
      enqueue: jest.fn(async input => {
        durableRun = {
          id: input.runId,
          taskId: input.taskId,
          sessionId: input.sessionId,
          state: 'starting',
        };
        return { run: durableRun, deduplicated: false };
      }),
    };
    (service as any).durableRuntime = {
      list: jest.fn(async () => []),
      claim: jest.fn(async () => durableRun),
      appendEvent: jest.fn(async () => ({})),
      finish: jest.fn(async () => true),
    };
    jest.spyOn(service as any, 'executeTask').mockResolvedValue(undefined);

    const run = await service.runTaskNow(task.id, { triggerSource: 'manual' });

    expect(run.sessionId).toBe(run.runId);
    expect(run.sessionId).not.toBe(emptySessionId);
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ chatSessionId: run.runId })
    );
  });

  it.each([
    ['manual fresh run', 'manual', '{{workflow.runId}}', 'new'],
    ['scenario fresh run', 'scenario', '{{workflow.runId}}', 'new'],
    ['manual literal session', 'manual', '865230c7-5b34-4849-b55b-18ed6bfe9ba3', 'new'],
    ['canonical continuation', 'manual', '{{workflow.sessionId}}', 'new'],
    ['hourly canonical report', 'time', '{{workflow.sessionId}}', 'report'],
    ['waiting retry', 'manual', '{{workflow.runId}}', 'waiting'],
    ['cancelled duplicate', 'manual', '{{workflow.runId}}', 'cancelled'],
    ['lost claim', 'manual', '{{workflow.runId}}', 'lost-claim'],
    ['cancel before dispatch', 'manual', '{{workflow.runId}}', 'cancel-before-dispatch'],
  ])(
    'binds persisted-chat dispatch before its queued receipt: %s',
    async (_label, triggerSource, createSessionId, mode) => {
      const { isCurrentDurableTaskInvocation } =
        require('../provider/provider-request-handler') as typeof import('../provider/provider-request-handler');
      jest.useFakeTimers();
      const service = createService() as any;
      const priorSessionId = 'd89d0edc-3301-4677-bd85-cb9157f82347';
      const tempUserData = writeDispatchedChatFixture('root-agent', priorSessionId);
      const priorSessionPath = path.join(
        tempUserData,
        'agents',
        'root-agent',
        'sessions',
        priorSessionId
      );
      fs.writeFileSync(
        path.join(priorSessionPath, 'session-config.json'),
        JSON.stringify({ taskId: 'fresh-binding' })
      );
      const oldTimeline = fs.readFileSync(
        path.join(priorSessionPath, 'timeline', 'chunk-000000.jsonl'),
        'utf8'
      );
      const task = {
        id: 'fresh-binding',
        name: 'Fresh binding regression',
        chatSessionId: priorSessionId,
        trigger: [],
        nextRunAt: null,
        ...(mode === 'report' ? { reportHandoffPolicy: 'hourly_persistent_chat' } : {}),
        sequence: {
          tool: {
            id: 'chat',
            type: 'call-tool',
            config: {
              toolId: 'p1_chat',
              agentId: 'root-agent',
              arguments: {
                action: 'send_message',
                message: 'Run the task.',
                create_session_id: createSessionId,
              },
            },
          },
        },
      };
      service.taskService.getTask.mockResolvedValue(task);
      service.taskService.getTaskForExecution.mockResolvedValue(task);
      service.taskService.listTaskRuns.mockResolvedValue([
        { id: 'old-run', chatSessionId: priorSessionId, status: 'cancelled' },
      ]);
      service.leaseOwnerId = 'binding-owner';
      service.ensureNotCancelled =
        TaskSchedulerService.prototype['ensureNotCancelled'].bind(service);
      service.ensureTaskSessionRegistered = jest.fn(async () => {});
      service.emitTaskChatReady = jest.fn(async () => {});
      let durableRun: any;
      let enqueueSessionId: string;
      let claimSessionId: string;
      let dispatchedSessionId: string | undefined;
      let dispatchedContext: any;
      service.taskRunEnqueue = {
        enqueue: jest.fn(async (input: any) => {
          enqueueSessionId = input.sessionId;
          const deduplicated = mode === 'waiting' || mode === 'cancelled';
          durableRun = {
            id: deduplicated ? '518c7f79-6bfe-4163-9be3-9e4a5fc5fb5a' : input.runId,
            taskId: task.id,
            sessionId: deduplicated ? '518c7f79-6bfe-4163-9be3-9e4a5fc5fb5a' : input.sessionId,
            state: mode === 'cancelled' ? 'cancelled' : 'waiting',
            ownerId: null,
          };
          return { run: durableRun, deduplicated };
        }),
      };
      service.durableRuntime = {
        claim: jest.fn(async () => {
          if (mode === 'lost-claim') return null;
          claimSessionId = durableRun.sessionId;
          durableRun = { ...durableRun, state: 'starting', ownerId: service.leaseOwnerId };
          if (mode === 'cancel-before-dispatch') service.cancelRequested.add(task.id);
          return durableRun;
        }),
        get: jest.fn(async () => durableRun),
        appendEvent: jest.fn(async () => ({})),
        finish: jest.fn(async () => true),
        rebindProviderlessSession: jest.fn(async () => {
          throw new Error('Late rebind must not repair this dispatch');
        }),
      };
      service.toolsProviderService.executeTool.mockImplementation(
        async (_tool: string, args: any, context: any) => {
          if (args.action !== 'send_message') return { isError: false };
          dispatchedSessionId = args.create_session_id ?? args.session_id;
          dispatchedContext = context;
          // The provider starts before the queued tool receipt returns. Exercise the same
          // ownership predicate as the provider handler at that point, with no late repair.
          const identity = {
            taskId: context.metadata.taskId,
            runId: context.metadata.taskRunId,
            ownerId: context.metadata.taskRunOwnerId,
          };
          expect(isCurrentDurableTaskInvocation(durableRun, identity, dispatchedSessionId!)).toBe(
            true
          );
          expect(context.metadata.workflowContext.sessionId).toBe(dispatchedSessionId);
          expect(args.completion_mode).toBe('queued');
          return {
            isError: false,
            _meta: { sessionId: dispatchedSessionId, agentId: 'root-agent' },
          };
        }
      );
      jest.spyOn(service, 'executeTask').mockImplementation(async (_task: any, context: any) => {
        const result = await service.executeToolNode(task, task.sequence.tool, context);
        expect(result.status).toBe('succeeded');
        return 'pending';
      });
      try {
        if (mode === 'lost-claim') {
          await expect(service.startTaskExecution(task, { triggerSource })).rejects.toThrow(
            'could not be claimed'
          );
        } else {
          const run = await service.startTaskExecution(task, { triggerSource });
          if (mode === 'cancel-before-dispatch') {
            await expect(run.completion).rejects.toThrow('was cancelled');
          } else {
            await run.completion;
          }
          if (mode === 'cancelled') {
            expect(service.durableRuntime.claim).not.toHaveBeenCalled();
            expect(service.taskService.recordTaskRun).not.toHaveBeenCalled();
          } else if (mode !== 'cancel-before-dispatch') {
            const expectedSessionId =
              createSessionId === '{{workflow.sessionId}}'
                ? priorSessionId
                : createSessionId === '{{workflow.runId}}'
                  ? run.runId
                  : createSessionId;
            expect(run.sessionId).toBe(expectedSessionId);
            expect(claimSessionId!).toBe(expectedSessionId);
            if (mode !== 'waiting') expect(enqueueSessionId!).toBe(expectedSessionId);
            expect(dispatchedSessionId).toBe(expectedSessionId);
            expect(dispatchedContext.metadata.taskRunOwnerId).toBe(service.leaseOwnerId);
            expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
              task.id,
              expect.objectContaining({ chatSessionId: expectedSessionId })
            );
            expect(service.durableRuntime.rebindProviderlessSession).not.toHaveBeenCalled();
          }
        }
        if (['cancelled', 'lost-claim', 'cancel-before-dispatch'].includes(mode)) {
          expect(service.toolsProviderService.executeTool).not.toHaveBeenCalled();
        }
        expect(
          fs.readFileSync(path.join(priorSessionPath, 'timeline', 'chunk-000000.jsonl'), 'utf8')
        ).toBe(oldTimeline);
      } finally {
        fs.rmSync(tempUserData, { recursive: true, force: true });
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    }
  );

  it.each(['task-empty-chat-shell', 'other-task'])(
    'reuses only the preallocated chat bound to this task (%s)',
    async boundTaskId => {
      const service = createService();
      const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-empty-chat-shell-'));
      jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
      const emptySessionId = 'empty-task-chat-shell';
      fs.mkdirSync(path.join(tempUserData, 'agents', 'root-agent', 'sessions', emptySessionId), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(
          tempUserData,
          'agents',
          'root-agent',
          'sessions',
          emptySessionId,
          'session-config.json'
        ),
        JSON.stringify({
          taskId: boundTaskId,
          agentId: 'root-agent',
          sessionId: emptySessionId,
        })
      );
      const task = {
        id: 'task-empty-chat-shell',
        name: 'Replace Empty Chat Shell',
        chatSessionId: emptySessionId,
        trigger: [],
        sequence: {
          tool: {
            id: 'node-empty-chat-shell',
            type: 'call-tool',
            config: {
              toolId: 'p1_chat',
              agentId: 'root-agent',
              arguments: {
                action: 'send_message',
                message: 'Run task',
                create_session_id: '{{workflow.sessionId}}',
              },
            },
          },
        },
      } as any;
      service.taskService.getTaskForExecution.mockResolvedValue(task);
      service.taskService.listTaskRuns.mockResolvedValue([]);
      service.taskService.getTaskRun = jest.fn().mockResolvedValue({ status: 'succeeded' });
      let durableRun: any;
      (service as any).leaseOwnerId = 'test-owner';
      (service as any).taskRunEnqueue = {
        enqueue: jest.fn(async input => {
          durableRun = {
            id: input.runId,
            taskId: input.taskId,
            sessionId: input.sessionId,
            state: 'starting',
          };
          return { run: durableRun, deduplicated: false };
        }),
      };
      (service as any).durableRuntime = {
        list: jest.fn(async () => []),
        get: jest.fn(async () => durableRun),
        claim: jest.fn(async () => durableRun),
        appendEvent: jest.fn(async () => ({})),
        finish: jest.fn(async () => true),
      };
      jest.spyOn(service as any, 'executeTask').mockResolvedValue(undefined);

      const run = await (service as any).startTaskExecution(task, { triggerSource: 'manual' });
      await run.completion;

      if (boundTaskId === task.id) {
        expect(run.sessionId).toBe(emptySessionId);
      } else {
        expect(run.sessionId).not.toBe(emptySessionId);
      }
      expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
        task.id,
        expect.objectContaining({ chatSessionId: run.sessionId })
      );
      fs.rmSync(tempUserData, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  );

  it('starts manual create-chat tasks with fresh run sessions instead of stale task chat sessions', async () => {
    const service = createService();
    const task = {
      id: 'task-create-chat-fresh',
      name: 'Fresh Create Chat Task',
      chatSessionId: 'stale-task-session',
      trigger: [],
      nextRunAt: null,
      sequence: {
        tool: {
          id: 'node-create-chat-fresh',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            arguments: {
              action: 'send_message',
              message: 'Run task',
              create_session_id: '{{workflow.runId}}',
              await_final_message: false,
            },
          },
        },
      },
    } as any;
    service.taskService.getTask.mockResolvedValue(task);
    service.taskService.listTaskRuns.mockResolvedValue([
      {
        id: 'old-run',
        chatSessionId: 'older-run-session',
        status: 'failed',
        startedAt: new Date().toISOString(),
      },
    ]);

    let capturedContext: any;
    jest.spyOn(service as any, 'executeTask').mockImplementation((_task, workflowContext) => {
      capturedContext = workflowContext;
      return Promise.resolve();
    });

    const run = await service.runTaskNow(task.id, { triggerSource: 'manual' });

    expect(run.sessionId).toBe(run.runId);
    expect(run.sessionId).not.toBe('stale-task-session');
    expect(run.sessionId).not.toBe('older-run-session');
    expect(capturedContext.sessionId).toBe(run.runId);
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        id: run.runId,
        chatSessionId: run.runId,
      })
    );
  });

  it('uses a literal delegated create_session_id as the durable session identity', async () => {
    const service = createService();
    const task = {
      id: 'task-literal-chat-session',
      name: 'Literal Chat Session',
      chatSessionId: 'stale-task-session',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-literal-chat-session',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            arguments: {
              action: 'send_message',
              message: 'Run task',
              create_session_id: '865230c7-5b34-4849-b55b-18ed6bfe9ba3',
              await_final_message: false,
            },
          },
        },
      },
    } as any;
    service.taskService.getTaskForExecution.mockResolvedValue(task);
    const durableRun = {
      id: 'run-literal-chat-session',
      taskId: task.id,
      sessionId: '865230c7-5b34-4849-b55b-18ed6bfe9ba3',
      state: 'starting',
    } as any;
    (service as any).leaseOwnerId = 'test-owner';
    (service as any).taskRunEnqueue = {
      enqueue: jest.fn(async () => ({ run: durableRun, deduplicated: false })),
    };
    (service as any).durableRuntime = {
      claim: jest.fn(async () => durableRun),
      appendEvent: jest.fn(async () => ({})),
      finish: jest.fn(async () => true),
    };
    jest.spyOn(service as any, 'executeTask').mockResolvedValue(undefined);

    const run = await (service as any).startTaskExecution(task, { triggerSource: 'manual' });

    expect(run.sessionId).toBe('865230c7-5b34-4849-b55b-18ed6bfe9ba3');
    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ chatSessionId: '865230c7-5b34-4849-b55b-18ed6bfe9ba3' })
    );
  });

  it('resumes a deduplicated paused run before claiming its existing session', async () => {
    const service = createService() as any;
    const task = {
      id: 'task-paused-single-flight',
      name: 'Resume existing task session',
      status: 'active',
      trigger: [],
      sequence: {
        tool: {
          id: 'node-paused-single-flight',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: { action: 'send_message', message: 'Finish the task' },
          },
        },
      },
    };
    const pausedRun = {
      id: 'run-paused-single-flight',
      taskId: task.id,
      sessionId: 'session-paused-single-flight',
      state: 'paused',
    };
    const waitingRun = { ...pausedRun, state: 'waiting' };
    const startingRun = { ...pausedRun, state: 'starting', ownerId: 'test-owner' };
    service.leaseOwnerId = 'test-owner';
    service.taskService.listTaskRuns.mockResolvedValue([]);
    service.taskRunEnqueue = {
      enqueue: jest.fn(async () => ({ run: pausedRun, deduplicated: true })),
    };
    service.resumeTaskRun = jest.fn(async () => waitingRun);
    service.durableRuntime = {
      claim: jest.fn(async () => startingRun),
      appendEvent: jest.fn(async () => ({})),
      finish: jest.fn(async () => true),
    };
    service.executeTask = jest.fn(async () => 'running');

    const result = await service.startTaskExecution(task, { triggerSource: 'time' });
    await result.completion;

    expect(service.resumeTaskRun).toHaveBeenCalledWith(task, pausedRun.id, {
      deferTick: true,
    });
    expect(service.durableRuntime.claim).toHaveBeenCalledWith(
      pausedRun.id,
      'test-owner',
      expect.any(Number)
    );
    expect(service.executeTask).toHaveBeenCalledWith(
      task,
      expect.objectContaining({
        runId: pausedRun.id,
        sessionId: pausedRun.sessionId,
      }),
      expect.any(Date),
      expect.anything()
    );
    expect(result).toMatchObject({
      runId: pausedRun.id,
      sessionId: pausedRun.sessionId,
    });
  });

  it('pauses a due continuation after its durable run was cancelled', async () => {
    const service = createService() as any;
    const task = {
      id: 'task-cancelled-continuation',
      name: 'Cancelled continuation',
      status: 'active',
      nextRunAt: new Date(Date.now() - 60_000).toISOString(),
      trigger: [],
      sequence: {
        tool: {
          id: 'node-cancelled-continuation',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: { action: 'send_message', message: 'Finish the task' },
          },
        },
      },
    };
    const cancelledRun = {
      id: 'run-cancelled-continuation',
      taskId: task.id,
      sessionId: 'session-cancelled-continuation',
      state: 'cancelled',
    };
    service.taskService.listTaskRuns.mockResolvedValue([]);
    service.taskRunEnqueue = {
      enqueue: jest.fn(async () => ({ run: cancelledRun, deduplicated: true })),
    };
    service.durableRuntime = { claim: jest.fn() };

    const result = await service.startTaskExecution(task, { triggerSource: 'time' });
    await result.completion;

    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      status: 'paused',
      nextRunAt: null,
    });
    expect(service.durableRuntime.claim).not.toHaveBeenCalled();
  });

  it('preserves a completed run when its existing chat receives a conversational follow-up', async () => {
    const service = createService() as any;
    const task = {
      id: 'task-completed-follow-up',
      name: 'Continue completed chat',
      status: 'completed',
    };
    const completedRun = {
      id: 'run-completed-follow-up',
      taskId: task.id,
      sessionId: 'session-completed-follow-up',
      state: 'succeeded',
      updatedAt: Date.now(),
    };
    const resumedRun = {
      ...completedRun,
      state: 'running',
      ownerId: 'test-owner',
    };
    service.durableRuntime = {
      getActiveBySessionId: jest.fn(async () => null),
      getResumableBySessionId: jest.fn(async () => completedRun),
      claim: jest.fn(async () => resumedRun),
    };
    service.taskService.getTask.mockResolvedValue(task);
    service.resumeTaskRun = jest.fn(async () => resumedRun);
    service.leaseOwnerId = 'test-owner';

    await expect(service.resumePausedTaskRunForSession(completedRun.sessionId)).resolves.toBeNull();
    expect(service.resumeTaskRun).not.toHaveBeenCalled();
    expect(service.durableRuntime.claim).not.toHaveBeenCalled();
    expect(service.durableRuntime.getResumableBySessionId).toHaveBeenCalledWith(
      completedRun.sessionId
    );
  });

  it('resumes a paused run and claims its lease for a composer follow-up without a banner action', async () => {
    const service = createService() as any;
    service.leaseOwnerId = 'test-owner';
    const task = { id: 'task-user-resume', name: 'User follow-up', status: 'paused' };
    const run = {
      id: 'run-user-resume',
      taskId: task.id,
      sessionId: 'chat-user-resume',
      state: 'paused',
      updatedAt: Date.now(),
    };
    service.durableRuntime = {
      getActiveBySessionId: jest.fn(async () => null),
      getResumableBySessionId: jest.fn(async () => run),
      claim: jest.fn(async () => ({ ...run, state: 'running', ownerId: 'test-owner' })),
    };
    service.taskService.getTask.mockResolvedValue(task);
    service.resumeTaskRun = jest.fn(async () => ({ ...run, state: 'queued' }));
    await expect(service.resumePausedTaskRunForSession(run.sessionId)).resolves.toEqual({
      taskId: task.id,
      runId: run.id,
      ownerId: 'test-owner',
    });
    expect(service.resumeTaskRun).toHaveBeenCalledWith(task, run.id, { deferTick: true });
    expect(service.durableRuntime.getResumableBySessionId).toHaveBeenCalledWith(run.sessionId);
    expect(service.durableRuntime.claim).toHaveBeenCalledWith(
      run.id,
      'test-owner',
      expect.any(Number)
    );
  });

  it('reactivates a paused task projection when a user replies to its waiting run', async () => {
    const service = createService() as any;
    service.leaseOwnerId = 'test-owner';
    const task = { id: 'task-waiting-reply', name: 'Waiting task', status: 'paused' };
    const run = {
      id: 'run-waiting-reply',
      taskId: task.id,
      sessionId: 'chat-waiting-reply',
      state: 'waiting',
      updatedAt: Date.now(),
    };
    service.durableRuntime = {
      getActiveBySessionId: jest.fn(async () => null),
      getResumableBySessionId: jest.fn(async () => run),
      claim: jest.fn(async () => ({ ...run, state: 'starting', ownerId: 'test-owner' })),
    };
    service.taskService.getTask.mockResolvedValue(task);
    service.taskService.updateTask = jest.fn(async () => ({ ...task, status: 'active' }));
    service.resumeTaskRun = jest.fn();

    await expect(service.resumePausedTaskRunForSession(run.sessionId)).resolves.toEqual({
      taskId: task.id,
      runId: run.id,
      ownerId: 'test-owner',
    });
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      status: 'active',
      nextRunAt: null,
      waitingReason: null,
      waitingResourceKey: null,
      waitingCondition: null,
    });
    expect(service.resumeTaskRun).not.toHaveBeenCalled();
  });

  it('retains the same scheduler lease when a direct reply races its queued launch', async () => {
    const service = createService() as any;
    service.leaseOwnerId = 'test-owner';
    const activeRun = {
      id: 'claimed-run',
      taskId: 'task',
      sessionId: 'session',
      state: 'starting',
      ownerId: 'test-owner',
      leaseExpiresAt: Date.now() + 60_000,
      providerPid: null,
    };
    service.durableRuntime = { getActiveBySessionId: jest.fn(async () => activeRun) };
    service.resumeTaskRun = jest.fn();
    await expect(service.resumePausedTaskRunForSession('session')).resolves.toEqual({
      taskId: 'task',
      runId: 'claimed-run',
      ownerId: 'test-owner',
    });
    expect(service.resumeTaskRun).not.toHaveBeenCalled();
  });

  it.each([{ ownerId: 'another-owner' }, { leaseExpiresAt: 0 }, { providerPid: 1234 }])(
    'does not launch an unowned continuation when the existing lease conflicts: %j',
    async override => {
      const service = createService() as any;
      service.leaseOwnerId = 'test-owner';
      service.durableRuntime = {
        getActiveBySessionId: jest.fn(async () => ({
          id: 'claimed-run',
          taskId: 'task',
          sessionId: 'session',
          state: 'starting',
          ownerId: 'test-owner',
          leaseExpiresAt: Date.now() + 60_000,
          providerPid: null,
          ...override,
        })),
      };
      await expect(service.resumePausedTaskRunForSession('session')).rejects.toThrow(
        'already owned'
      );
    }
  );

  it('rebinds a providerless recovered legacy UUID wrapper run to its delegated chat session', async () => {
    const service = createService() as any;
    const legacyWrapperSessionId = '791c37b2-f35d-45f6-a8d6-b3a803496bf9';
    const persistedRun = {
      id: 'run-delegated-recovery',
      taskId: 'task-delegated-recovery',
      status: 'running',
      chatSessionId: legacyWrapperSessionId,
      actionSnapshot: {
        workflowContext: {
          sessionId: legacyWrapperSessionId,
          nodes: {
            delegated: {
              metadata: { chatSessionId: 'real-delegated-recovery-session' },
            },
          },
        },
      },
    };
    service.taskService.getTaskRun = jest.fn(async () => persistedRun);
    service.durableRuntime = {
      rebindProviderlessSession: jest.fn(async () => true),
    };

    const rebound = await service.rebindRecoveredDelegatedChatSession({
      id: persistedRun.id,
      taskId: persistedRun.taskId,
      sessionId: persistedRun.chatSessionId,
      providerPid: null,
      updatedAt: 1,
    });

    expect(rebound.sessionId).toBe('real-delegated-recovery-session');
    expect(service.durableRuntime.rebindProviderlessSession).toHaveBeenCalledWith({
      runId: persistedRun.id,
      taskId: persistedRun.taskId,
      priorSessionId: persistedRun.chatSessionId,
      sessionId: 'real-delegated-recovery-session',
    });
    expect(service.taskService.updateTask).toHaveBeenCalledWith(persistedRun.taskId, {
      chatSessionId: 'real-delegated-recovery-session',
    });
  });

  it('requeues a failed durable row when the exact persisted run was reopened', async () => {
    const service = createService() as any;
    const durableRun = {
      id: 'run-reopened-provider',
      taskId: 'task-reopened-provider',
      sessionId: 'session-reopened-provider',
      state: 'failed',
      providerPid: null,
      attempt: 1,
      priority: 'p2',
      updatedAt: Date.now(),
      enqueuedAt: Date.now(),
    };
    const task = {
      id: durableRun.taskId,
      name: 'Reopened provider task',
      status: 'active',
      trigger: [],
    };
    service.includeFailedDurableRecoveryCandidates = true;
    service.dependencyBlockedDurableRunIds = new Set();
    service.durableRecoveryTaskIds = new Set();
    service.durableRuntime = {
      listRecoveryCandidates: jest.fn(async () => [durableRun]),
      resume: jest.fn(async () => true),
    };
    service.taskService.getTaskForExecution.mockResolvedValue(task);
    const persistedRun = {
      id: durableRun.id,
      taskId: durableRun.taskId,
      chatSessionId: durableRun.sessionId,
      status: 'running',
      startedAt: new Date().toISOString(),
    };
    service.taskService.listTaskRuns.mockResolvedValue([persistedRun]);
    service.taskService.getTaskRun = jest.fn(async () => persistedRun);
    service.requestBackfillTick = jest.fn();

    await service.reconcileRecoveredDurableRuns();

    expect(service.durableRuntime.resume).toHaveBeenCalledWith(durableRun.id);
    expect(service.requestBackfillTick).toHaveBeenCalled();
  });

  it('releases stale-generation recovery admission when takeover recovery throws', async () => {
    const service = createService() as any;
    const release = jest.fn();
    const durableRun = {
      id: 'run-takeover-release',
      taskId: 'task-takeover-release',
      sessionId: 'session-takeover-release',
      state: 'running',
      ownerId: 'retired-generation:999999',
      providerPid: null,
      attempt: 1,
      priority: 'p2',
      updatedAt: Date.now(),
      enqueuedAt: Date.now(),
    };
    const task = {
      id: durableRun.taskId,
      ticketId: 'AGLE-TAKEOVER',
      name: 'Takeover release task',
      status: 'active',
      trigger: [],
    };
    const persistedRun = {
      id: durableRun.id,
      taskId: durableRun.taskId,
      chatSessionId: durableRun.sessionId,
      status: 'running',
      startedAt: new Date().toISOString(),
    };
    jest.spyOn(chatOrchestratorModule, 'reserveAutomaticProviderStart').mockReturnValue({
      accepted: true,
      activeCount: 0,
      reservation: { id: 'takeover-release', release },
    });
    service.includeFailedDurableRecoveryCandidates = false;
    service.dependencyBlockedDurableRunIds = new Set();
    service.durableRecoveryTaskIds = new Set();
    service.rebindRecoveredDelegatedChatSession = jest.fn(async (run: any) => run);
    service.reconcileDurableRunTerminalHandoff = jest.fn(async () => false);
    service.reconcileTerminalTaskDurableRun = jest.fn(async () => false);
    service.readPersistedProviderInvocationPid = jest.fn(() => null);
    service.isPersistedProviderInvocationAlive = jest.fn(() => false);
    service.isManagedProviderProcessAlive = jest.fn(() => false);
    service.preserveDurableProviderRecovery = jest
      .fn()
      .mockRejectedValue(new Error('state recovery failed'));
    service.durableRuntime = {
      listRecoveryCandidates: jest
        .fn()
        .mockResolvedValueOnce([durableRun])
        .mockResolvedValueOnce([]),
      takeoverStaleProviderOwner: jest.fn(async () => true),
      get: jest.fn(async () => ({ ...durableRun, ownerId: service.leaseOwnerId })),
    };
    service.taskService.getTaskForExecution.mockResolvedValue(task);
    service.taskService.getTaskRun = jest.fn(async () => persistedRun);

    await expect(service.reconcileRecoveredDurableRuns()).rejects.toThrow('state recovery failed');

    expect(release).toHaveBeenCalledTimes(1);
  });

  it('restores task auto-approval before restarting a recovered provider', async () => {
    const service = createService() as any;
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-recovery-agent-mode-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const sessionId = 'recovered-auto-approve-session';
    const sessionPath = path.join(tempUserData, 'agents', 'root-agent', 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        sessionId,
        agentId: 'root-agent',
        autoApproveTools: false,
        project: '/Applications/.aglit-deploys/generations/retired/Aglit AI.app/Contents/MacOS',
        workingDirectory:
          '/Applications/.aglit-deploys/generations/retired/Aglit AI.app/Contents/MacOS',
      })
    );
    const task = {
      id: 'task-recovery-agent-mode',
      source: 'chat-session',
      trigger: [],
      sequence: {
        tool: {
          id: 'chat',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            metadata: {
              taskExecution: { openWindowedChat: true, autoApproveTools: true },
            },
          },
        },
      },
    };

    await service.prepareRecoveredTaskProviderSession(task, sessionId, 'root-agent');

    const repairedConfig = JSON.parse(
      fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8')
    );
    expect(repairedConfig.autoApproveTools).toBe(true);
    expect(repairedConfig.project).toBe(PathManager.findWorkspaceRoot());
    expect(repairedConfig.workingDirectory).toBe(PathManager.findWorkspaceRoot());
  });

  it('resumes an existing persisted chat when a manual task uses create_session_id', async () => {
    const service = createService();
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'task-manual-existing-chat-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const existingSessionId = 'existing-manual-task-session';
    writeTimelineFixture(
      path.join(tempUserData, 'agents', 'root-agent', 'sessions', existingSessionId),
      [
        {
          sequence: 1,
          role: 'user',
          content: 'Continue the task.',
          timestamp: new Date().toISOString(),
        },
      ]
    );
    const task = {
      id: 'task-manual-existing-chat',
      name: 'Existing Manual Chat Task',
      chatSessionId: existingSessionId,
      trigger: [],
      sequence: {
        tool: {
          id: 'node-manual-existing-chat',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            arguments: {
              action: 'send_message',
              message: 'Continue the task.',
              create_session_id: '{{workflow.sessionId}}',
            },
          },
        },
      },
    } as any;
    service.taskService.getTaskForExecution.mockResolvedValue(task);
    service.taskService.listTaskRuns.mockResolvedValue([]);
    jest.spyOn(service as any, 'executeTask').mockResolvedValue(undefined);

    const run = await service.runTaskNow(task.id, { triggerSource: 'manual' });

    expect(run.sessionId).toBe(existingSessionId);
  });

  it('returns the configured task agent when starting a run', async () => {
    const service = createService();
    const task = {
      id: 'task-agent-config-1',
      name: 'Configured Agent Task',
      trigger: [],
      sequence: {
        tool: {
          id: 'configured-task-chat',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'configured-lucas-agent',
            arguments: {
              action: 'send_message',
              message: 'Run configured task',
            },
          },
        },
      },
    } as any;
    service.taskService.getTask.mockResolvedValue(task);
    jest.spyOn(service as any, 'executeTask').mockResolvedValue(undefined);

    const run = await service.runTaskNow(task.id, { triggerSource: 'manual' });

    expect(run).toEqual(
      expect.objectContaining({
        runId: expect.any(String),
        sessionId: expect.stringMatching(/^task-task-agent-config-1-/),
        agentId: 'configured-lucas-agent',
      })
    );
  });

  it('ignores the deprecated default email router system task', async () => {
    const service = createService();
    const staleReceivedAt = new Date(Date.now() - 5 * 60_000).toISOString();
    service.taskService.listTasks.mockResolvedValue([
      {
        id: 'task-email-router',
        name: 'Default Email Router',
        status: 'active',
        isSystemTask: true,
        systemTaskKey: 'default-email-router',
        trigger: [{ type: 'email', mailbox: 'lucas@aglit.ai' }],
      } as any,
    ]);
    service.emailRelayService.listInboundMessages.mockResolvedValue([
      {
        eventType: 'email.received',
        text: 'Old email that should not replay',
        threadId: 'thread-stale-1',
        messageId: 'message-stale-1',
        fromEmail: 'allen@aglit.ai',
        toEmails: ['lucas@aglit.ai'],
        subject: 'Old email',
        receivedAt: staleReceivedAt,
      },
    ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-stale-1',
      sessionId: 'session-stale-1',
      completion: Promise.resolve(),
    });

    await (service as any).processEmailTriggers(await service.taskService.listTasks());

    expect(service.emailRelayService.listInboundMessages).not.toHaveBeenCalled();
    expect(service.taskService.markEmailMessageProcessed).not.toHaveBeenCalled();
    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
  });

  it('never polls unrelated email tasks on managed devices even with the launcher flag', async () => {
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_EMAIL_TASK_TRIGGERS_ENABLED = '1';

    const service = createService();
    service.taskService.listTasks.mockResolvedValue([
      {
        id: 'task-email-merdy',
        name: 'Email Merdy',
        status: 'active',
        trigger: [{ type: 'email', mailbox: 'merdy@aglit.ai' }],
      } as any,
    ]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-email-disabled',
      sessionId: 'session-email-disabled',
      completion: Promise.resolve(),
    });

    await (service as any).processEmailTriggers(await service.taskService.listTasks());

    expect(service.emailRelayService.listInboundMessages).not.toHaveBeenCalled();
    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
  });

  it('polls an explicit managed employee email task without a launcher flag', async () => {
    process.env.AGLIT_MANAGED_DEVICE = '1';
    delete process.env.AGLIT_EMAIL_TASK_TRIGGERS_ENABLED;

    const service = createService();
    service.taskService.listTasks.mockResolvedValue([
      {
        id: 'task-managed-email',
        name: 'Employee email',
        status: 'active',
        systemTaskKey: 'managed-employee-email:aglit-iris-agent',
        trigger: [{ type: 'email', mailbox: 'allen@aglit.ai', to: 'iris@aglit.ai' }],
      } as any,
    ]);
    service.emailRelayService.listInboundMessages.mockResolvedValue([]);

    await (service as any).processEmailTriggers(await service.taskService.listTasks());

    expect(service.emailRelayService.listInboundMessages).toHaveBeenCalledTimes(1);
  });

  it('does not rerun an already processed email after restart', async () => {
    const service = createService();
    service.taskService.listTasks.mockResolvedValue([
      {
        id: 'task-email-router',
        name: 'Default Email Router',
        status: 'active',
        trigger: [{ type: 'email', mailbox: 'lucas@aglit.ai' }],
      } as any,
    ]);
    service.taskService.getProcessedEmailMessageIds.mockResolvedValue(['message-repeat-1']);
    service.emailRelayService.listInboundMessages.mockResolvedValue([]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-repeat-1',
      sessionId: 'session-repeat-1',
      completion: Promise.resolve(),
    });

    await (service as any).processEmailTriggers(await service.taskService.listTasks());

    expect(service.emailRelayService.listInboundMessages).toHaveBeenCalledWith(expect.anything(), [
      'message-repeat-1',
    ]);
    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.taskService.markEmailMessageProcessed).not.toHaveBeenCalled();
  });

  it('replies and stops when an inbound email fails the registered-company allow policy', async () => {
    const service = createService();
    service.taskService.listTasks.mockResolvedValue([
      {
        id: 'task-email-router',
        name: 'Default Email Router',
        status: 'active',
        trigger: [
          {
            type: 'email',
            mailbox: 'lucas@aglit.ai',
            allowPolicy: 'registered_company',
            onDenied: {
              action: 'reply_and_stop',
              templateId: 'request_access_v2',
            },
            consumeMessage: true,
          },
        ],
      } as any,
    ]);
    service.emailRelayService.listInboundMessages.mockResolvedValue([
      {
        eventType: 'email.received',
        text: 'Can you do this for me?',
        threadId: 'thread-denied-1',
        messageId: 'message-denied-1',
        fromEmail: 'allen@aglit.ai',
        toEmails: ['lucas@aglit.ai'],
        ccEmails: [],
        subject: 'Need help',
        receivedAt: new Date().toISOString(),
        references: [],
      },
    ]);
    service.emailRelayService.evaluateAccessPolicyForInbound.mockResolvedValue({
      allowed: false,
      reason: 'unregistered_company',
    });
    (service as any).startTaskExecution = jest.fn();

    await (service as any).processEmailTriggers(await service.taskService.listTasks());

    expect(service.emailRelayService.postDeniedAccessReply).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'message-denied-1' }),
      'request_access_v2'
    );
    expect((service as any).startTaskExecution).not.toHaveBeenCalled();
    expect(service.taskService.markEmailMessageProcessed).toHaveBeenCalledWith(
      'task-email-router',
      'message-denied-1'
    );
    expect(service.taskService.markEmailMessageConsumed).toHaveBeenCalledWith(
      'lucas@aglit.ai',
      'message-denied-1'
    );
  });

  it('uses consumed mailbox message ids to prevent duplicate handling across email tasks', async () => {
    const service = createService();
    service.taskService.listTasks.mockResolvedValue([
      {
        id: 'task-email-router-a',
        name: 'Router A',
        status: 'active',
        trigger: [{ type: 'email', mailbox: 'lucas@aglit.ai', consumeMessage: true }],
      } as any,
      {
        id: 'task-email-router-b',
        name: 'Router B',
        status: 'active',
        trigger: [{ type: 'email', mailbox: 'lucas@aglit.ai', consumeMessage: true }],
      } as any,
    ]);
    service.emailRelayService.listInboundMessages
      .mockResolvedValueOnce([
        {
          eventType: 'email.received',
          text: 'Handle once',
          threadId: 'thread-consume-1',
          messageId: 'message-consume-1',
          fromEmail: 'person@aglit.ai',
          toEmails: ['lucas@aglit.ai'],
          ccEmails: [],
          subject: 'Consume',
          receivedAt: new Date().toISOString(),
          references: [],
        },
      ])
      .mockResolvedValueOnce([]);
    service.taskService.getConsumedEmailMessageIds
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(['message-consume-1']);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-consume-1',
      sessionId: 'session-consume-1',
      completion: Promise.resolve(),
    });

    await (service as any).processEmailTriggers(await service.taskService.listTasks());

    expect((service as any).startTaskExecution).toHaveBeenCalledTimes(1);
    expect(service.taskService.markEmailMessageConsumed).toHaveBeenCalledWith(
      'lucas@aglit.ai',
      'message-consume-1'
    );
    expect(service.emailRelayService.listInboundMessages).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      ['message-consume-1']
    );
  });

  it('starts a new email-triggered run for a new message even when the same agent task is active', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Create another app',
      threadId: 'thread-email-parallel-1',
      messageId: 'message-email-parallel-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['handy@aglit.ai', 'allen@aglit.ai'],
      ccEmails: [],
      subject: 'Create another app',
      receivedAt: new Date().toISOString(),
      references: [],
    };
    const task = {
      id: 'handshake-handshake-lucas-agent-email-trigger',
      name: 'Handy Email Trigger',
      status: 'active',
      trigger: [
        {
          type: 'email',
          mailbox: 'handy@aglit.ai',
          to: 'handy@aglit.ai',
          consumeMessage: true,
        },
      ],
      sequence: {
        tool: {
          config: {
            agentId: 'handshake-lucas-agent',
          },
        },
      },
    };
    service.taskService.listTasks.mockResolvedValue([task]);
    service.emailRelayService.listInboundMessages.mockResolvedValue([inbound]);
    (service as any).runningTaskCounts.set(task.id, 1);
    (service as any).runningTaskKeyCounts.set(task.id, 1);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-email-parallel-1',
      sessionId: 'session-email-parallel-1',
      completion: Promise.resolve(),
    });

    await (service as any).processEmailTriggers(await service.taskService.listTasks());

    expect((service as any).startTaskExecution).toHaveBeenCalledTimes(1);
    expect((service as any).startTaskExecution).toHaveBeenCalledWith(
      expect.objectContaining({ id: task.id }),
      expect.objectContaining({
        triggerSource: 'webhook',
        emailInbound: inbound,
        emailReplyMailbox: 'handy@aglit.ai',
      })
    );
    await new Promise(resolve => setImmediate(resolve));

    expect(service.taskService.markEmailMessageProcessed).toHaveBeenCalledWith(
      task.id,
      inbound.messageId
    );
    expect(service.taskService.markEmailMessageConsumed).toHaveBeenCalledWith(
      'handy@aglit.ai',
      inbound.messageId
    );
  });

  it('keeps an active email message in flight until the task run finishes', async () => {
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Create a dashboard',
      threadId: 'thread-email-inflight-1',
      messageId: 'message-email-inflight-1',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['handy@aglit.ai'],
      ccEmails: [],
      subject: 'Create a dashboard',
      receivedAt: new Date().toISOString(),
      references: [],
    };
    const task = {
      id: 'handshake-handshake-lucas-agent-email-trigger',
      name: 'Handy Email Trigger',
      status: 'active',
      trigger: [
        {
          type: 'email',
          mailbox: 'handy@aglit.ai',
          to: 'handy@aglit.ai',
          consumeMessage: true,
        },
      ],
      sequence: {
        tool: {
          config: {
            agentId: 'handshake-lucas-agent',
          },
        },
      },
    };
    let resolveCompletion!: () => void;
    const completion = new Promise<void>(resolve => {
      resolveCompletion = resolve;
    });
    service.taskService.listTasks.mockResolvedValue([task]);
    service.emailRelayService.listInboundMessages.mockResolvedValue([inbound]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-email-inflight-1',
      sessionId: 'session-email-inflight-1',
      completion,
    });

    await (service as any).processEmailTriggers(await service.taskService.listTasks());
    await (service as any).processEmailTriggers(await service.taskService.listTasks());

    expect((service as any).startTaskExecution).toHaveBeenCalledTimes(1);
    expect(service.taskService.markEmailMessageProcessed).not.toHaveBeenCalled();
    expect(service.emailRelayService.listInboundMessages).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.arrayContaining([inbound.messageId])
    );

    resolveCompletion();
    await new Promise(resolve => setImmediate(resolve));

    expect(service.taskService.markEmailMessageProcessed).toHaveBeenCalledWith(
      task.id,
      inbound.messageId
    );
    expect(service.taskService.markEmailMessageConsumed).toHaveBeenCalledWith(
      'handy@aglit.ai',
      inbound.messageId
    );
  });

  it('reserves email-trigger ownership before starting its provider', async () => {
    process.env.AGLIT_EMAIL_TASK_TRIGGERS_ENABLED = '1';
    delete process.env.AGLIT_DISABLE_TASK_RESUMPTION;
    const service = createService();
    const inbound = {
      eventType: 'email.received',
      text: 'Start the reserved task',
      threadId: 'thread-email-reservation',
      messageId: 'message-email-reservation',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['handy@aglit.ai'],
      subject: 'Reserved task',
      receivedAt: new Date().toISOString(),
      internetMessageId: '<message-email-reservation@example.com>',
      references: [],
    };
    const task = {
      id: 'task-email-reservation',
      ticketId: 'AGLE-1363',
      status: 'active',
      trigger: [{ type: 'email', provider: 'gmail', mailbox: 'handy@aglit.ai' }],
      sequence: { tool: { config: { agentId: 'handy-agent' } } },
    } as any;
    service.taskService.listTasks.mockResolvedValue([task]);
    service.emailRelayService.listInboundMessages.mockResolvedValue([inbound]);
    (service as any).startTaskExecution = jest.fn().mockResolvedValue({
      runId: 'run-email-reservation',
      sessionId: 'session-email-reservation',
      completion: Promise.resolve(),
    });

    await (service as any).processEmailTriggers([task]);

    expect(chatOrchestratorModule.reserveAutomaticProviderStart).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'task-scheduler',
        reservationId: expect.stringContaining(inbound.messageId),
        taskIds: expect.arrayContaining([task.id, task.ticketId]),
      })
    );
    expect((service as any).startTaskExecution).toHaveBeenCalledTimes(1);
  });

  it('records terminal handoffs without terminating their provider sessions', async () => {
    const service = createService();
    const task = { id: 'task-terminal-reap', name: 'Terminal reap task' } as any;
    const run = {
      id: 'run-terminal-reap',
      taskId: task.id,
      status: 'running',
      startedAt: new Date().toISOString(),
    } as any;
    await (service as any).recordUserHandoffRunningTaskRun(
      task,
      run,
      { type: 'handoff', action: 'request_clarification' },
      new Date()
    );
    await (service as any).recordUserHandoffRunningTaskRun(
      task,
      run,
      { type: 'handoff', action: 'respond_to_user' },
      new Date()
    );
  });

  it('keeps an email-triggered task active after a successful reply handoff', async () => {
    const service = createService();
    const task = {
      id: 'task-email-handoff',
      name: 'Handle Miki email',
      trigger: [{ type: 'email', provider: 'gmail', mailbox: 'allen@aglit.ai' }],
    } as any;
    const run = {
      id: 'run-email-handoff',
      taskId: task.id,
      status: 'running',
      startedAt: new Date().toISOString(),
    } as any;

    await (service as any).recordUserHandoffRunningTaskRun(
      task,
      run,
      { type: 'handoff', action: 'respond_to_user' },
      new Date()
    );

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ status: 'succeeded' })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: null,
      status: 'active',
    });
  });

  it.each([
    [
      'hourly',
      { type: 'time', frequency: 'hourly', timeOfDay: '09:00', timezone: 'America/Los_Angeles' },
      '2026-10-01T21:00:00.000Z',
    ],
    [
      'half-hour',
      {
        type: 'time',
        frequency: 'custom',
        cronExpression: '*/30 * * * *',
        timeOfDay: '09:00',
        timezone: 'America/Los_Angeles',
      },
      '2026-10-01T20:30:00.000Z',
    ],
  ])(
    'completes a %s recurring report handoff while preserving unresolved chat todos',
    async (_cadence, trigger, expectedNextRunAt) => {
      const service = createService();
      const task = {
        id: 'new-workspace-hourly-report',
        name: 'Team stand-up',
        chatSessionId: 'the-original-report-chat',
        reportHandoffPolicy: 'hourly_persistent_chat',
        trigger: [trigger],
      } as any;
      const run = {
        id: 'run-recurring-report',
        taskId: task.id,
        status: 'running',
        chatSessionId: task.chatSessionId,
        startedAt: new Date().toISOString(),
      } as any;

      await (service as any).recordUserHandoffRunningTaskRun(
        task,
        run,
        { type: 'handoff', action: 'respond_to_user', responseIntent: 'reply' },
        new Date('2026-10-01T20:00:00.000Z')
      );

      expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
        task.id,
        expect.objectContaining({ status: 'succeeded' })
      );
      expect(service.taskService.updateTask).toHaveBeenCalledWith(
        task.id,
        expect.objectContaining({ status: 'active', nextRunAt: expectedNextRunAt })
      );
    }
  );

  it('keeps an hourly report open when its run points at another chat', async () => {
    const service = createService();
    const task = {
      id: 'another-workspace-report',
      name: 'Team stand-up',
      chatSessionId: 'canonical-chat',
      reportHandoffPolicy: 'hourly_persistent_chat',
      trigger: [
        { type: 'time', frequency: 'hourly', timeOfDay: '09:00', timezone: 'America/Los_Angeles' },
      ],
    } as any;
    const run = {
      id: 'run-other-chat',
      taskId: task.id,
      status: 'running',
      chatSessionId: 'unrelated-chat',
      startedAt: new Date().toISOString(),
    } as any;
    (service as any).durableRuntime = {
      get: jest.fn(async () => ({
        id: run.id,
        sessionId: run.chatSessionId,
        state: 'running',
        ownerId: 'another-owner',
      })),
      setState: jest.fn(async () => true),
      appendEvent: jest.fn(),
    };

    await (service as any).recordUserHandoffRunningTaskRun(
      task,
      run,
      { type: 'handoff', action: 'respond_to_user', responseIntent: 'reply' },
      new Date('2026-10-01T20:00:00.000Z')
    );

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ status: 'running' })
    );
  });

  it('keeps an unrelated recurring task open when its todos are unresolved', async () => {
    const service = createService();
    const task = {
      id: 'task-unrelated-hourly',
      name: 'Unrelated hourly task',
      trigger: [
        { type: 'time', frequency: 'hourly', timeOfDay: '09:00', timezone: 'America/Los_Angeles' },
      ],
    } as any;
    const run = {
      id: 'run-unrelated-hourly',
      taskId: task.id,
      status: 'running',
      startedAt: new Date().toISOString(),
    } as any;
    (service as any).durableRuntime = {
      get: jest.fn(async () => ({
        id: run.id,
        sessionId: run.chatSessionId,
        state: 'running',
        ownerId: 'another-owner',
      })),
      setState: jest.fn(async () => true),
      appendEvent: jest.fn(),
    };

    await (service as any).recordUserHandoffRunningTaskRun(
      task,
      run,
      { type: 'handoff', action: 'respond_to_user', responseIntent: 'reply' },
      new Date('2026-10-01T20:00:00.000Z')
    );

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ status: 'running' })
    );
    expect((service as any).durableRuntime.setState).toHaveBeenCalledWith(run.id, 'paused');
    expect(service.taskService.updateTask).not.toHaveBeenCalled();
  });

  it.each(['reply', 'final_message'])(
    'pauses %s for manager follow-up without completing or recovering the task',
    async kind => {
      const service = createService();
      const task = {
        id: 'task-one-time-handoff',
        name: 'One-time task',
        trigger: [
          { type: 'time', frequency: 'once', timeOfDay: '09:00', timezone: 'America/Los_Angeles' },
        ],
      } as any;
      const run = {
        id: 'run-one-time-handoff',
        taskId: task.id,
        status: 'running',
        startedAt: new Date().toISOString(),
      } as any;
      (service as any).durableRuntime = {
        get: jest.fn(async () => ({
          id: run.id,
          sessionId: run.chatSessionId,
          state: 'running',
          ownerId: 'another-owner',
        })),
        setState: jest.fn(async () => true),
        appendEvent: jest.fn(),
      };

      await (service as any).recordUserHandoffRunningTaskRun(
        task,
        run,
        kind === 'reply'
          ? { type: 'handoff', action: 'respond_to_user', responseIntent: 'reply' }
          : { type: 'final_message' },
        new Date('2026-10-01T20:00:00.000Z')
      );

      expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
        task.id,
        expect.objectContaining({ status: 'running' })
      );
      expect((service as any).durableRuntime.setState).toHaveBeenCalledWith(run.id, 'paused');
      expect(service.taskService.updateTask).not.toHaveBeenCalled();
    }
  );

  it('reconciles a timed-out chat node when its live provider later hands off canonically', async () => {
    const service = createService();
    const task = { id: 'task-late-handoff', name: 'Late handoff task' } as any;
    const run = {
      id: 'run-late-handoff',
      taskId: task.id,
      status: 'running',
      startedAt: new Date().toISOString(),
      actionSnapshot: {
        workflowContext: {
          nodes: {
            chat: {
              id: 'chat',
              status: 'failed',
              metadata: { chatAwaitFinalMessageTimedOut: true },
              result: {
                isError: true,
                _meta: { awaitFinalMessageTimedOut: true },
              },
            },
          },
        },
      },
    } as any;
    await (service as any).recordUserHandoffRunningTaskRun(
      task,
      run,
      { type: 'handoff', action: 'respond_to_user' },
      new Date()
    );

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        status: 'succeeded',
        actionSnapshot: expect.objectContaining({
          workflowContext: expect.objectContaining({
            nodes: expect.objectContaining({
              chat: expect.objectContaining({
                status: 'succeeded',
                metadata: expect.objectContaining({
                  chatAwaitFinalMessageTimedOut: false,
                  lateTerminalHandoffAction: 'respond_to_user',
                }),
                result: expect.objectContaining({
                  isError: false,
                  _meta: expect.objectContaining({
                    awaitFinalMessageTimedOut: false,
                    lateTerminalHandoffAction: 'respond_to_user',
                  }),
                }),
              }),
            }),
          }),
        }),
      })
    );
  });

  it('records canonical handoff evidence on an already queued chat node', async () => {
    const service = createService();
    const task = { id: 'task-queued-handoff', name: 'Queued handoff task' } as any;
    const run = {
      id: 'run-queued-handoff',
      taskId: task.id,
      status: 'running',
      startedAt: new Date().toISOString(),
      actionSnapshot: {
        workflowContext: {
          nodes: {
            chat: {
              id: 'chat',
              status: 'succeeded',
              metadata: { chatAwaitFinalMessageTimedOut: false },
              result: {
                isError: false,
                _meta: { queued: true, completionMode: 'queued' },
              },
            },
          },
        },
      },
    } as any;
    await (service as any).recordUserHandoffRunningTaskRun(
      task,
      run,
      { type: 'handoff', action: 'respond_to_user' },
      new Date()
    );

    expect(service.taskService.recordTaskRun).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        status: 'succeeded',
        actionSnapshot: expect.objectContaining({
          workflowContext: expect.objectContaining({
            nodes: expect.objectContaining({
              chat: expect.objectContaining({
                status: 'succeeded',
                metadata: expect.objectContaining({
                  lateTerminalHandoffAction: 'respond_to_user',
                }),
                result: expect.objectContaining({
                  _meta: expect.objectContaining({
                    queued: true,
                    lateTerminalHandoffAction: 'respond_to_user',
                  }),
                }),
              }),
            }),
          }),
        }),
      })
    );
    expect(service.taskService.updateTask).toHaveBeenCalledWith(task.id, {
      nextRunAt: null,
      status: 'completed',
    });
  });
});

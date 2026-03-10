/// <reference types="jest" />

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TaskSchedulerService } =
  require('./task-scheduler-service') as typeof import('./task-scheduler-service');

type PrivateTaskSchedulerService = TaskSchedulerService & {
  toolsProviderService: {
    executeTool: jest.Mock<
      Promise<any>,
      [string, Record<string, unknown>, Record<string, unknown>]
    >;
  };
  appendLog: jest.Mock<void, [unknown, string, string, (Record<string, unknown> | undefined)?]>;
  ensureNotCancelled(taskId: string): void;
};

const createService = (): PrivateTaskSchedulerService => {
  const service = Object.create(TaskSchedulerService.prototype) as PrivateTaskSchedulerService;
  service.toolsProviderService = {
    executeTool: jest.fn(),
  };
  service.appendLog = jest.fn();
  service.ensureNotCancelled = jest.fn();
  return service;
};

describe('TaskSchedulerService chat task session routing', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('migrates implicit chat creation to hidden execution plus create_session_id', async () => {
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
      name: 'Refresh personalization',
      trigger: [],
    } as any;

    const node = {
      id: 'node-1',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        arguments: {
          action: 'send_message',
          agent_id: 'lucas',
          message: 'Refresh personalization',
        },
      },
    } as any;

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
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      1,
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agent_id: 'lucas',
        message: 'Refresh personalization',
        create_session_id: 'task-task-123-run-123',
      }),
      expect.objectContaining({
        agentId: 'lucas',
        sessionId: 'hidden',
      })
    );
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      2,
      'p1_chat',
      expect.objectContaining({
        action: 'set_agent_mode',
        sessionId: 'created-chat-session',
      }),
      expect.objectContaining({
        sessionId: 'created-chat-session',
      })
    );
  });
});

/// <reference types="jest" />

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TaskSchedulerService } =
  require('./task-scheduler-service') as typeof import('./task-scheduler-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const chatOrchestratorModule =
  require('../chat/chat-orchestrator-service') as typeof import('../chat/chat-orchestrator-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const chatHistoryModule =
  require('../chat/chat-history-service') as typeof import('../chat/chat-history-service');

type PrivateTaskSchedulerService = TaskSchedulerService & {
  toolsProviderService: {
    executeTool: jest.Mock<
      Promise<any>,
      [string, Record<string, unknown>, Record<string, unknown>]
    >;
  };
  taskService: {
    listTasks: jest.Mock<Promise<any[]>, []>;
    getTask: jest.Mock<Promise<any | null>, [string]>;
    updateTask: jest.Mock<Promise<any>, [string, Record<string, unknown>]>;
    recordTaskRun: jest.Mock<Promise<any>, [string, Record<string, unknown>]>;
  };
  pendingUserMessageService: {
    hasWaiter: jest.Mock<boolean, [string]>;
    queue: jest.Mock<void, [string, string, { source: string }]>;
  };
  slackRelayService: {
    parseInboundMessage: jest.Mock<any, [any]>;
    resolveSessionForInbound: jest.Mock<string | null, [any]>;
    bindInboundToSession: jest.Mock<void, [any, string]>;
    buildChatPromptForInbound: jest.Mock<string, [any, string | null | undefined]>;
  };
  appendLog: jest.Mock<void, [unknown, string, string, (Record<string, unknown> | undefined)?]>;
  ensureNotCancelled(taskId: string): void;
};

const createService = (): PrivateTaskSchedulerService => {
  const service = Object.create(TaskSchedulerService.prototype) as PrivateTaskSchedulerService;
  service.toolsProviderService = {
    executeTool: jest.fn(),
  };
  service.taskService = {
    listTasks: jest.fn(async () => []),
    getTask: jest.fn(async () => null),
    updateTask: jest.fn(async (_taskId, updates) => updates),
    recordTaskRun: jest.fn(async (_taskId, run) => run),
  };
  service.pendingUserMessageService = {
    hasWaiter: jest.fn(() => false),
    queue: jest.fn(),
  };
  service.slackRelayService = {
    parseInboundMessage: jest.fn(() => null),
    resolveSessionForInbound: jest.fn(() => null),
    bindInboundToSession: jest.fn(),
    buildChatPromptForInbound: jest.fn(
      (inbound, prompt) => `slack:${String(inbound?.text || '')}${prompt ? `\\n${prompt}` : ''}`
    ),
  };
  (service as any).runningTaskCounts = new Map<string, number>();
  (service as any).runningTaskKeyCounts = new Map<string, number>();
  (service as any).cancelRequested = new Set<string>();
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

  it('pre-enables auto-approve before the first implicit task chat send', async () => {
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
        arguments: {
          action: 'send_message',
          agent_id: 'aglit-agle-agent',
          message: 'Run the design task',
        },
        metadata: {
          taskExecution: {
            autoApproveTools: true,
          },
        },
      },
    } as any;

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
    expect(updateSessionAgentModeSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        '/agents/aglit-agle-agent/sessions/task-aglit-designer-on-demand-run-chat-1'
      ),
      { autoApproveTools: true }
    );
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      1,
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agent_id: 'aglit-agle-agent',
        create_session_id: 'task-aglit-designer-on-demand-run-chat-1',
      }),
      expect.objectContaining({
        agentId: 'aglit-agle-agent',
        sessionId: 'hidden',
      })
    );
  });

  it('disables auto-approve for managed/enterprise tasks regardless of task metadata', async () => {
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
        arguments: {
          action: 'send_message',
          agent_id: 'import-acme-agent',
          message: 'Run enterprise task',
        },
        metadata: {
          taskExecution: {
            autoApproveTools: true,
          },
        },
      },
    } as any;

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
    expect(setAutoApproveSpy).toHaveBeenCalledWith('managed-task-session', false);
    expect(updateSessionAgentModeSpy).toHaveBeenCalledWith(
      expect.stringContaining('/agents/import-acme-agent/sessions/managed-task-session'),
      { autoApproveTools: false }
    );
    expect(service.toolsProviderService.executeTool).toHaveBeenNthCalledWith(
      2,
      'p1_chat',
      expect.objectContaining({
        action: 'set_agent_mode',
        sessionId: 'managed-task-session',
        autoApproveTools: false,
      }),
      expect.objectContaining({
        agentId: 'import-acme-agent',
        sessionId: 'managed-task-session',
      })
    );
    expect(setAutoApproveSpy).not.toHaveBeenCalledWith(expect.any(String), true);
  });

  it('treats await_final_message timeout as success when final message evidence is present', async () => {
    const service = createService();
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
        arguments: {
          action: 'send_message',
          agent_id: 'lucas',
          message: 'Refresh personalization',
          await_final_message: true,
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
    expect(context.nodes['node-1']?.status).toBe('succeeded');
    expect(context.nodes['node-1']?.metadata?.chatAwaitFinalMessageTimedOut).toBe(false);
  });

  it('adds Slack context to chat prompts and binds Slack thread to session', async () => {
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
        arguments: {
          action: 'send_message',
          agent_id: 'lucas',
          message: 'Handle inbound Slack message',
        },
      },
    } as any;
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

  it('restores synthetic task session state after seeding a non-chat task session', async () => {
    const service = createService();
    const registerSpy = jest.spyOn(chatOrchestratorModule, 'registerProviderInvocation');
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
        toolId: 'custom_meridian_app',
        metadata: {
          taskExecution: {
            autoApproveTools: true,
          },
        },
      },
    } as any;
    const context = {
      taskId: 'meridian-smoke-test-on-demand',
      taskName: 'Meridian Regression Testing',
      runId: 'run-123',
      sessionId: 'task-meridian-smoke-test-on-demand-run-123',
      triggeredAt: new Date().toISOString(),
      trigger: [],
      triggerSource: 'manual',
      runtime: {
        toolExecutionContext: {
          agentId: 'import9b4f348eb0_meridian-lucas',
        },
      },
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

  it('applies runtime task execution overrides over baked task metadata', async () => {
    const service = createService();
    const registerSpy = jest.spyOn(chatOrchestratorModule, 'registerProviderInvocation');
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
        toolId: 'custom_meridian_app',
        metadata: {
          taskExecution: {
            autoApproveTools: false,
          },
        },
      },
    } as any;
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
        toolExecutionContext: {
          agentId: 'import9b4f348eb0_meridian-lucas',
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

  it('allows concurrent manual runs for the same task id', async () => {
    const service = createService();
    const task = {
      id: 'task-concurrent-1',
      name: 'Concurrent Task',
      trigger: [],
    } as any;
    service.taskService.getTask.mockResolvedValue(task);

    let releaseFirst: (() => void) | null = null;
    let releaseSecond: (() => void) | null = null;
    const firstExecution = new Promise<void>(resolve => {
      releaseFirst = () => {
        resolve();
      };
    });
    const secondExecution = new Promise<void>(resolve => {
      releaseSecond = () => {
        resolve();
      };
    });

    const executeTaskSpy = jest
      .spyOn(service as any, 'executeTask')
      .mockImplementationOnce(() => firstExecution)
      .mockImplementationOnce(() => secondExecution);

    const firstRunPromise = service.runTaskNow(task.id, { triggerSource: 'manual' });
    const secondRunPromise = service.runTaskNow(task.id, { triggerSource: 'manual' });

    await expect(firstRunPromise).resolves.toEqual(
      expect.objectContaining({
        runId: expect.any(String),
        sessionId: expect.stringMatching(/^task-task-concurrent-1-/),
      })
    );
    await expect(secondRunPromise).resolves.toEqual(
      expect.objectContaining({
        runId: expect.any(String),
        sessionId: expect.stringMatching(/^task-task-concurrent-1-/),
      })
    );

    expect(executeTaskSpy).toHaveBeenCalledTimes(2);
    expect((service as any).runningTaskCounts.get(task.id)).toBe(2);

    releaseFirst?.();
    releaseSecond?.();
    await Promise.resolve();
    await Promise.resolve();

    expect((service as any).runningTaskCounts.has(task.id)).toBe(false);
  });
});

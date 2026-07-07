/// <reference types="jest" />

import { ReadableStream, TransformStream, WritableStream } from 'stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

Object.assign(globalThis, {
  ReadableStream,
  WritableStream,
  TransformStream,
  MessageChannel,
  MessagePort,
});

const mockResolveWorkspaceScope = jest.fn();
const mockContainerResolve = jest.fn();

jest.mock('tsyringe', () => ({
  container: {
    resolve: (...args: unknown[]) => mockContainerResolve(...args),
    isRegistered: jest.fn(() => true),
    register: jest.fn(),
  },
  injectable: () => (target: unknown) => target,
  singleton: () => (target: unknown) => target,
  inject: () => () => {},
  delay: (factory: unknown) => factory,
}));

jest.mock('./workspace-scope', () => {
  const actual = jest.requireActual('./workspace-scope') as Record<string, unknown>;
  return {
    ...actual,
    resolveWorkspaceScope: (...args: unknown[]) => mockResolveWorkspaceScope(...args),
  };
});

jest.mock('../../../../task/task-scheduler-service', () => ({
  getConfiguredTaskAgentId: (task: any) => task?.sequence?.tool?.config?.agentId,
  TaskSchedulerService: class MockTaskSchedulerService {},
}));

jest.mock('../../../../agent/agent-management-service', () => ({
  AgentManagementService: class AgentManagementService {},
}));

import { TaskTool } from './task-tool';

describe('TaskTool', () => {
  beforeEach(() => {
    mockResolveWorkspaceScope.mockReset();
    mockContainerResolve.mockReset();
  });

  it('creates tasks in the current agent workspace when no explicit workspace is provided', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });

    const agentManagementService = {
      getAgent: jest.fn().mockResolvedValue({
        id: 'workspace-agent',
        managedSource: {
          workspaceId: 'workspace-agent-home',
        },
      }),
    };

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      if (token?.name === 'AgentManagementService') {
        return agentManagementService;
      }
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });

    const taskService = {
      listTasks: jest.fn().mockResolvedValue([]),
      createTask: jest.fn().mockImplementation(async payload => ({
        id: 'task-123',
        status: payload.status || 'draft',
        ...payload,
      })),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'create',
        name: 'Agent-created task',
        status: 'draft',
        trigger: [],
      },
      {
        agentId: 'workspace-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(agentManagementService.getAgent).toHaveBeenCalledWith('workspace-agent', {
      skipProviderHydration: true,
    });
    expect(taskService.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Agent-created task',
        workspaceId: 'workspace-agent-home',
        source: 'workspace:workspace-agent-home',
      })
    );
  });

  it('keeps an explicit workspace override when provided', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'explicit-workspace',
      defaultWorkspaceId: 'explicit-workspace',
    });

    const agentManagementService = {
      getAgent: jest.fn(),
    };

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      if (token?.name === 'AgentManagementService') {
        return agentManagementService;
      }
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });

    const taskService = {
      listTasks: jest.fn().mockResolvedValue([]),
      createTask: jest.fn().mockImplementation(async payload => ({
        id: 'task-456',
        status: payload.status || 'draft',
        ...payload,
      })),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'create',
        workspaceId: 'explicit-workspace',
        name: 'Explicit workspace task',
        status: 'draft',
        trigger: [],
      },
      {
        agentId: 'workspace-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(agentManagementService.getAgent).not.toHaveBeenCalled();
    expect(taskService.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'explicit-workspace',
        source: 'workspace:explicit-workspace',
      })
    );
  });

  it('attaches continuation guidance when creating overlapping work', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'aglit',
      defaultWorkspaceId: 'aglit',
    });

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });

    const taskService = {
      listTasks: jest.fn().mockResolvedValue([
        {
          id: 'task-iphone-bridge',
          ticketId: 'AGLI-9',
          workspaceId: 'aglit',
          name: 'Repair host iOS bridge binding',
          description: 'Make physical iPhone validation reachable from the VM.',
          categories: ['Mobile'],
          status: 'active',
          trigger: [],
          sequence: { tool: { id: 'node', type: 'call-tool', config: {} } },
          createdAt: '2026-07-06T10:00:00.000Z',
          updatedAt: new Date().toISOString(),
        },
      ]),
      createTask: jest.fn().mockImplementation(async payload => ({
        id: 'task-new-mobile',
        status: payload.status || 'draft',
        ...payload,
      })),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'create',
        workspaceId: 'aglit',
        name: 'Validate mobile landscape proof',
        description: 'Check the stream rotation path.',
        categories: ['Mobile'],
        status: 'draft',
        trigger: [],
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result?.continuationCandidates?.[0]).toEqual(
      expect.objectContaining({
        taskId: 'task-iphone-bridge',
        ticketId: 'AGLI-9',
      })
    );
    expect((result._meta as any)?.result?.continuationGuidance).toContain(
      'Existing unfinished work may already cover this'
    );
  });

  it('defaults task runs to normal approval mode when autoApproveTools is omitted', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });

    const scheduler = {
      runTaskNow: jest.fn().mockResolvedValue({
        runId: 'run-123',
        sessionId: 'session-123',
      }),
    };

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      if (token?.name === 'TaskSchedulerService') {
        return scheduler;
      }
      if (token?.name === 'AgentManagementService') {
        return { getAgent: jest.fn() };
      }
      return scheduler;
    });

    const taskService = {
      getTask: jest.fn().mockResolvedValue({
        id: 'task-autopilot-default',
        name: 'Autopilot Task',
        sequence: {
          tool: {
            config: {},
          },
        },
      }),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'run',
        taskId: 'task-autopilot-default',
      },
      {
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(scheduler.runTaskNow).toHaveBeenCalledWith(
      'task-autopilot-default',
      expect.objectContaining({
        runtime: expect.objectContaining({
          taskExecution: {
            autoApproveTools: false,
          },
        }),
      })
    );
  });

  it('preserves explicit task autopilot metadata', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });

    const scheduler = {
      runTaskNow: jest.fn().mockResolvedValue({
        runId: 'run-123',
        sessionId: 'session-123',
      }),
    };

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      if (token?.name === 'TaskSchedulerService') {
        return scheduler;
      }
      if (token?.name === 'AgentManagementService') {
        return { getAgent: jest.fn() };
      }
      return scheduler;
    });

    const taskService = {
      getTask: jest.fn().mockResolvedValue({
        id: 'task-explicit-autopilot',
        name: 'Explicit Autopilot Task',
        sequence: {
          tool: {
            config: {
              toolId: 'p1_chat',
              agentId: 'root-agent',
              metadata: {
                taskExecution: {
                  autoApproveTools: true,
                },
              },
            },
          },
        },
      }),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'run',
        taskId: 'task-explicit-autopilot',
      },
      {
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(scheduler.runTaskNow).toHaveBeenCalledWith(
      'task-explicit-autopilot',
      expect.objectContaining({
        runtime: expect.objectContaining({
          taskExecution: {
            autoApproveTools: true,
          },
        }),
      })
    );
  });

  it('does not inherit top-level sessionId for explicit create-chat task runs', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });

    const scheduler = {
      runTaskNow: jest.fn().mockResolvedValue({
        runId: 'run-create-chat',
        sessionId: 'run-create-chat',
      }),
    };

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      if (token?.name === 'TaskSchedulerService') {
        return scheduler;
      }
      if (token?.name === 'AgentManagementService') {
        return { getAgent: jest.fn() };
      }
      return scheduler;
    });

    const taskService = {
      getTask: jest.fn().mockResolvedValue({
        id: 'task-create-chat',
        name: 'Create Chat Task',
        sequence: {
          tool: {
            type: 'call-tool',
            config: {
              toolId: 'p1_chat',
              agentId: 'configured-agent',
              arguments: {
                action: 'send_message',
                message: 'Start work',
                create_session_id: '{{workflow.runId}}',
                await_final_message: false,
              },
            },
          },
        },
      }),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'run',
        taskId: 'task-create-chat',
        sessionId: 'run-create-chat',
      },
      {
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    const [, runOptions] = scheduler.runTaskNow.mock.calls[0] ?? [];
    expect(JSON.stringify(runOptions.runtime?.toolExecutionContext ?? {})).not.toContain(
      'sessionId'
    );
  });

  it('returns the task sequence agent for task runs', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });

    const scheduler = {
      runTaskNow: jest.fn().mockResolvedValue({
        runId: 'run-123',
        sessionId: 'session-123',
      }),
    };

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      if (token?.name === 'TaskSchedulerService') {
        return scheduler;
      }
      if (token?.name === 'AgentManagementService') {
        return { getAgent: jest.fn() };
      }
      return scheduler;
    });

    const taskService = {
      getTask: jest.fn().mockResolvedValue({
        id: 'task-configured-agent',
        name: 'Configured Agent Task',
        sequence: {
          tool: {
            config: {
              toolId: 'p1_chat',
              agentId: 'configured-agent',
              arguments: {},
            },
          },
        },
      }),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'run',
        taskId: 'task-configured-agent',
      },
      {
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result?.agentId).toBe('configured-agent');
    const [, runOptions] = scheduler.runTaskNow.mock.calls[0] ?? [];
    expect(runOptions).toEqual(expect.objectContaining({ triggerSource: 'manual' }));
    expect(JSON.stringify(runOptions)).not.toContain('agentId');
  });

  it('resolves a matching unfinished task before creating duplicate work', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'aglit',
      defaultWorkspaceId: 'aglit',
    });

    const toolsProvider = {
      executeTool: jest.fn().mockResolvedValue({
        isError: false,
        content: [],
        _meta: { sessionId: 'session-kb' },
      }),
    };

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      if (token?.name === 'ToolsProviderService') {
        return toolsProvider;
      }
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });

    const taskService = {
      listTasks: jest.fn().mockResolvedValue([
        {
          id: 'task-kb',
          ticketId: 'AGLIT-42',
          chatSessionId: 'session-kb',
          workspaceId: 'aglit',
          name: 'Implement workspace knowledge base task continuity',
          description: 'Add PRD and sequence diagram context for Aglit agents.',
          categories: ['Knowledge', 'Tasks'],
          status: 'active',
          trigger: [],
          sequence: {
            tool: {
              id: 'node',
              type: 'call-tool',
              config: { agentId: 'aglit-agle-agent' },
            },
          },
          createdAt: '2026-07-06T10:00:00.000Z',
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'task-stream',
          workspaceId: 'aglit',
          name: 'Fix desktop stream reconnect flicker',
          description: 'Repair WebRTC reconnection behavior.',
          categories: ['Stream'],
          status: 'active',
          trigger: [],
          sequence: { tool: { id: 'node', type: 'call-tool', config: {} } },
          createdAt: '2026-07-06T10:00:00.000Z',
          updatedAt: new Date().toISOString(),
        },
      ]),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'continue',
        workspaceId: 'aglit',
        objective: 'Build the workspace knowledge base and keep PRDs associated with tasks',
        categories: ['Knowledge', 'Tasks'],
        message: 'Please continue the workspace KB and PRD work.',
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result).toEqual(
      expect.objectContaining({
        decision: 'continued',
        selectedTaskId: 'task-kb',
        selectedTicketId: 'AGLIT-42',
        selectedChatSessionId: 'session-kb',
        followUpQueued: true,
      })
    );
    expect(toolsProvider.executeTool).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agent_id: 'aglit-agle-agent',
        session_id: 'session-kb',
        message: 'Please continue the workspace KB and PRD work.',
        completion_mode: 'queued',
      }),
      expect.any(Object)
    );
  });

  it('prefers an explicit current task id even when objective text is weak', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });

    const taskService = {
      listTasks: jest.fn().mockResolvedValue([
        {
          id: 'task-current',
          ticketId: 'DEF-7',
          chatSessionId: 'session-current',
          workspaceId: 'default-workspace',
          name: 'Repair canary rollout validation',
          description: 'Continue managed device validation.',
          categories: ['Deploy'],
          status: 'paused',
          trigger: [],
          sequence: { tool: { id: 'node', type: 'call-tool', config: {} } },
          createdAt: '2026-07-01T10:00:00.000Z',
          updatedAt: '2026-07-02T10:00:00.000Z',
        },
      ]),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'continue',
        objective: 'do it',
        currentTaskId: 'DEF-7',
        sendFollowUp: false,
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result).toEqual(
      expect.objectContaining({
        decision: 'continued',
        selectedTaskId: 'task-current',
        selectedTicketId: 'DEF-7',
      })
    );
  });

  it('returns create_new when no unfinished task matches', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });

    const taskService = {
      listTasks: jest.fn().mockResolvedValue([
        {
          id: 'task-old',
          workspaceId: 'default-workspace',
          name: 'Fix unrelated billing export',
          description: 'Completed old accounting export task.',
          categories: ['Billing'],
          status: 'completed',
          trigger: [],
          sequence: { tool: { id: 'node', type: 'call-tool', config: {} } },
          createdAt: '2026-07-01T10:00:00.000Z',
          updatedAt: '2026-07-02T10:00:00.000Z',
        },
      ]),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'continue',
        objective: 'Implement workspace knowledge graph task context',
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result).toEqual(
      expect.objectContaining({
        decision: 'create_new',
        candidates: [],
      })
    );
  });

  it('returns related completed tasks as scope guardrails without continuing them', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'aglit',
      defaultWorkspaceId: 'aglit',
    });

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });

    const taskService = {
      listTasks: jest.fn().mockResolvedValue([
        {
          id: 'task-robot-icon',
          ticketId: 'AGLE-466',
          workspaceId: 'aglit',
          name: 'Render robot icon in task card previews',
          description:
            'Show the robot icon before task-card update messages without changing unrelated headers, New Chat buttons, live stream layout, task columns, or global navigation.',
          categories: ['UI', 'Tasks'],
          status: 'completed',
          trigger: [],
          sequence: { tool: { id: 'node', type: 'call-tool', config: {} } },
          createdAt: '2026-07-06T10:00:00.000Z',
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'task-stream-clicks',
          ticketId: 'AGLE-424',
          workspaceId: 'aglit',
          name: 'P0 Fix WebRTC Iris Windows Stream Clicks',
          description: 'Repair unrelated stream click behavior.',
          categories: ['Stream'],
          status: 'active',
          trigger: [],
          sequence: { tool: { id: 'node', type: 'call-tool', config: {} } },
          createdAt: '2026-07-06T10:00:00.000Z',
          updatedAt: new Date().toISOString(),
        },
      ]),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'continue',
        workspaceId: 'aglit',
        objective:
          'Task cards should show robot icon before update messages; do not change stream layout or global header.',
        categories: ['UI', 'Tasks'],
        sendFollowUp: false,
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result?.candidates ?? []).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ taskId: 'task-robot-icon' })])
    );
    expect((result._meta as any)?.result?.relatedCompletedTasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          taskId: 'task-robot-icon',
          ticketId: 'AGLE-466',
          status: 'completed',
        }),
      ])
    );
    expect((result._meta as any)?.result?.scopeGuidance).toContain('AGLE-466');
  });
});

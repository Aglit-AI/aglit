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
        description: 'Continue the mobile QA work.',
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
        description: 'Continue the mobile QA work.',
        workspaceId: 'workspace-agent-home',
        source: 'workspace:workspace-agent-home',
        sequence: expect.objectContaining({
          tool: expect.objectContaining({
            type: 'call-tool',
            config: expect.objectContaining({
              toolId: 'p1_chat',
              agentId: 'workspace-agent',
              arguments: expect.objectContaining({
                action: 'send_message',
                message: 'Agent-created task\n\nContinue the mobile QA work.',
                create_session_id: '{{workflow.sessionId}}',
              }),
              metadata: expect.objectContaining({
                taskExecution: expect.objectContaining({
                  autoApproveTools: true,
                }),
              }),
            }),
          }),
        }),
      })
    );
  });

  it('repairs legacy root-agent placeholder chat sequences when updating task objectives', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'workspace-agent-home',
      defaultWorkspaceId: 'workspace-agent-home',
    });

    const existingTask = {
      id: 'task-legacy-placeholder',
      name: 'Old placeholder task',
      description: '',
      status: 'active',
      workspaceId: 'workspace-agent-home',
      sequence: {
        tool: {
          id: 'legacy-node',
          type: 'call-tool',
          label: 'Create chat',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            arguments: {
              action: 'send_message',
              message: 'Describe the task that should be performed.',
              create_session_id: '{{workflow.sessionId}}',
            },
          },
        },
      },
    };

    const taskService = {
      getTask: jest.fn().mockResolvedValue(existingTask),
      updateTask: jest.fn().mockImplementation(async (_id, updates) => ({
        ...existingTask,
        ...updates,
      })),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'update',
        taskId: 'task-legacy-placeholder',
        description: 'Continue the physical iPhone QA work.',
      },
      {
        agentId: 'aglit-agle-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(taskService.updateTask).toHaveBeenCalledWith(
      'task-legacy-placeholder',
      expect.objectContaining({
        description: 'Continue the physical iPhone QA work.',
        sequence: expect.objectContaining({
          tool: expect.objectContaining({
            type: 'call-tool',
            config: expect.objectContaining({
              toolId: 'p1_chat',
              agentId: 'aglit-agle-agent',
              arguments: expect.objectContaining({
                action: 'send_message',
                message: 'Old placeholder task\n\nContinue the physical iPhone QA work.',
                create_session_id: '{{workflow.sessionId}}',
              }),
            }),
          }),
        }),
      })
    );
  });

  it('prefers the current agent workspace over the default workspace fallback', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'default-workspace',
      defaultWorkspaceId: 'default-workspace',
      workspaceIdSource: 'default',
    });

    const agentManagementService = {
      getAgent: jest.fn().mockResolvedValue({
        id: 'workspace-agent',
        managedSource: {
          workspaceId: 'agent-workspace',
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
        id: 'task-789',
        status: payload.status || 'draft',
        ...payload,
      })),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'create',
        name: 'Agent workspace task',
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
        workspaceId: 'agent-workspace',
        source: 'workspace:agent-workspace',
      })
    );
  });

  it('keeps an explicit workspace override when provided', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'explicit-workspace',
      defaultWorkspaceId: 'explicit-workspace',
      workspaceIdSource: 'explicit',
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

  it('resolves task ticket ids for task lookups inside workspace scope', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'aglit',
      defaultWorkspaceId: 'aglit',
      workspaceIdSource: 'explicit',
    });

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });

    const taskService = {
      getTask: jest.fn().mockResolvedValue(null),
      resolveTaskByTicketId: jest.fn().mockResolvedValue({
        id: 'task-agle-501',
        ticketId: 'AGLE-501',
        workspaceId: 'aglit',
        name: 'Fix mobile fullscreen desktop stream landscape',
        description: 'Finish physical iPhone validation.',
        categories: [],
        status: 'active',
        trigger: [],
        sequence: { tool: { id: 'node', type: 'call-tool', config: {} } },
        createdAt: '2026-07-07T18:00:00.000Z',
        updatedAt: '2026-07-07T19:00:00.000Z',
      }),
      getTaskRunList: jest.fn().mockResolvedValue({ runs: [] }),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'get',
        workspaceId: 'aglit',
        taskId: 'AGLE-501',
      },
      { agentId: 'aglit-agle-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(taskService.getTask).toHaveBeenCalledWith('AGLE-501');
    expect(taskService.resolveTaskByTicketId).toHaveBeenCalledWith('AGLE-501', 'aglit');
    expect((result._meta as any)?.result?.task).toEqual(
      expect.objectContaining({
        id: 'task-agle-501',
        ticketId: 'AGLE-501',
      })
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

});

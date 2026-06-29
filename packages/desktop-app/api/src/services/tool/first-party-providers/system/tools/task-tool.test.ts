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
});

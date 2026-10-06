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
const mockGetManagedWorkspaceDeviceAssignments = jest.fn();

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

jest.mock('../../../../workspace/workspace-service', () => {
  const actual = jest.requireActual('../../../../workspace/workspace-service') as Record<
    string,
    unknown
  >;
  return {
    ...actual,
    getManagedWorkspaceDeviceAssignments: (...args: unknown[]) =>
      mockGetManagedWorkspaceDeviceAssignments(...args),
  };
});

jest.mock('../../../../task/task-scheduler-service', () => ({
  getConfiguredTaskAgentId: (task: any) => task?.sequence?.tool?.config?.agentId,
  TaskSchedulerService: class TaskSchedulerService {},
}));

jest.mock('../../../../agent/agent-management-service', () => ({
  AgentManagementService: class AgentManagementService {},
}));

import { TaskTool } from './task-tool';

describe('signed teammate ordinary task reads', () => {
  beforeEach(() => jest.clearAllMocks());
  it('reads an ordinary UUID without a delegation replica and cannot rebind its ticket', async () => {
    const taskId = '04d5773e-972c-4d0c-af4a-b749a3669815';
    const task = {
      id: taskId,
      name: 'Existing task',
      status: 'active',
      workspaceId: 'workspace',
      sequence: { tool: { config: { agentId: 'agle' } } },
    };
    const getTaskForLifecycle = jest.fn(async () => task);
    const getDelegatedTaskForExecution = jest.fn(async () => null);
    const linkDelegatedTaskExecution = jest.fn();
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'workspace',
      workspaceIdSource: 'session',
    });
    mockContainerResolve.mockReturnValue({});
    const service = {
      getTaskForLifecycle,
      getDelegatedTaskForExecution,
      linkDelegatedTaskExecution,
      attachCanonicalProgress: jest.fn(async (tasks: unknown[]) => tasks),
    };
    const tool = new TaskTool(service as any, {} as any);
    const context = {
      agentId: 'agle',
      sessionId: 'signed-control',
      employeeTaskDelegation: {
        version: 1,
        managerEmployeeId: 'mike',
        employeeId: 'agle',
        sourceDeviceId: 'mike-device',
        targetDeviceId: 'agle-device',
        workspaceId: 'workspace',
        agentId: 'agle',
        originSessionId: 'source-chat',
        employeeTaskId: taskId,
        requestId: 'read',
        canonicalTicketId: 'AGLI-99',
        canonicalTicketNumber: 99,
      },
    } as any;
    const result = await tool.execute({ action: 'get', taskId } as any, context);
    if (result.isError) throw new Error(JSON.stringify(result));
    expect(result).toMatchObject({ isError: false });
    expect(getTaskForLifecycle).toHaveBeenCalledWith(taskId, 'workspace');
    expect(getDelegatedTaskForExecution).not.toHaveBeenCalled();
    expect(linkDelegatedTaskExecution).not.toHaveBeenCalled();
    getTaskForLifecycle.mockResolvedValue({ ...task, workspaceId: 'foreign' });
    expect((await tool.execute({ action: 'get', taskId } as any, context)).isError).toBe(true);
    expect(linkDelegatedTaskExecution).not.toHaveBeenCalled();
    getDelegatedTaskForExecution.mockImplementation(async () => task as any);
    const collision = await tool.execute({ action: 'create', name: 'Collision' } as any, context);
    expect(collision.isError).toBe(true);
    expect(JSON.stringify(collision)).toContain('Task already exists');
    expect(linkDelegatedTaskExecution).not.toHaveBeenCalled();
  });
});

describe('local task continuation sender handoff', () => {
  it.each(['agent', 'human'])(
    'preserves %s provenance while retaining the original run',
    async kind => {
      const task = { id: 'task-2568', name: 'Projects', status: 'active' };
      const continueTaskRun = jest.fn(async () => ({
        runId: 'original-run',
        sessionId: 'task-chat',
        agentId: 'mike',
      }));
      mockContainerResolve.mockImplementation((token: { name?: string }) => {
        if (token?.name === 'TaskSchedulerService') return { continueTaskRun };
        if (token?.name === 'AgentManagementService')
          return { getAgent: jest.fn(async () => ({ name: 'Mike' })) };
        return {};
      });
      const tool = new TaskTool({} as any, {} as any) as any;
      tool.findContinuationCandidates = jest.fn(async () => [
        {
          taskId: task.id,
          ticketId: 'AGLI-2568',
          chatSessionId: 'task-chat',
          agentId: 'mike',
          name: 'Projects',
          reasons: [],
          status: 'active',
        },
      ]);
      tool.findRelatedCompletedTasks = jest.fn(async () => []);
      tool.resolveAccessibleTask = jest.fn(async () => task);
      const context = {
        id: 'caller-tool',
        agentId: 'mike',
        sessionId: 'parent-monitor',
        metadata:
          kind === 'human'
            ? { userInitiated: true, remoteAuth: { userEmail: 'allen@aglit.ai' } }
            : { requestedByEmail: 'allen@aglit.ai' },
      };
      const result = await tool.continueTask(
        {
          action: 'continue',
          task_id: task.id,
          session_id: 'task-chat',
          run_id: 'original-run',
          objective: 'Continue same task',
          employee_instructions: 'Bounded oversight: continue the exact existing run.',
        },
        context
      );
      expect(result.isError).toBe(false);
      expect(continueTaskRun).toHaveBeenCalledWith(task, {
        sessionId: 'task-chat',
        runId: 'original-run',
        message: 'Bounded oversight: continue the exact existing run.',
        focus: false,
        ...(kind === 'agent'
          ? { author: { kind: 'agent', id: 'mike', displayName: 'Mike' } }
          : { userMetadata: { userInitiated: true, remoteAuth: { userEmail: 'allen@aglit.ai' } } }),
      });
    }
  );
});

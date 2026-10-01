/// <reference types="jest" />
import { ReadableStream, TransformStream, WritableStream } from 'stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
Object.assign(globalThis, {
  ReadableStream,
  TransformStream,
  WritableStream,
  MessageChannel,
  MessagePort,
});
const mockResolveWorkspaceScope = jest.fn();
const mockContainerResolve = jest.fn();
const mockAssignments = jest.fn();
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
jest.mock('./workspace-scope', () => ({
  ...jest.requireActual('./workspace-scope'),
  resolveWorkspaceScope: (...args: unknown[]) => mockResolveWorkspaceScope(...args),
}));
jest.mock('../../../../workspace/workspace-service', () => ({
  ...jest.requireActual('../../../../workspace/workspace-service'),
  getManagedWorkspaceDeviceAssignments: (...args: unknown[]) => mockAssignments(...args),
}));
jest.mock('../../../../task/task-scheduler-service', () => ({
  getConfiguredTaskAgentId: (task: any) => task?.sequence?.tool?.config?.agentId,
  TaskSchedulerService: class TaskSchedulerService {},
}));
jest.mock('../../../../agent/agent-management-service', () => ({
  AgentManagementService: class AgentManagementService {},
}));
import { TaskTool } from './task-tool';

const root = {
  id: 'legacy',
  name: 'Legacy task',
  status: 'completed',
  ticketNumber: 631,
  trigger: [],
  sequence: { tool: { config: { agentId: 'owner-agent' } } },
};
const project = {
  id: 'project',
  name: 'Mobile Launch',
  kind: 'project',
  workspaceId: 'team-a',
  sequence: { tool: { config: { agentId: 'owner-agent' } } },
};
const setup = (projectRecord: unknown = project, strict = false) => {
  mockResolveWorkspaceScope.mockResolvedValue({
    workspaceId: 'team-a',
    workspaceIdSource: 'session',
    defaultWorkspaceId: 'team-a',
  });
  mockAssignments.mockResolvedValue([]);
  mockContainerResolve.mockImplementation(() => ({}));
  const service = {
    getTaskForExecution: jest.fn().mockResolvedValue(root),
    getTaskForLifecycle: jest.fn(async id =>
      id === root.id ? root : id === project.id ? projectRecord : null
    ),
    assignTaskToProject: jest
      .fn()
      .mockResolvedValue({ ...root, workspaceId: 'team-a', parentTaskId: project.id }),
    updateTask: jest.fn(),
  };
  return {
    service,
    tool: new TaskTool(service as any, {} as any),
    args: {
      action: 'update',
      taskId: root.id,
      parentTaskId: project.id,
      strict_workspace_scope: strict,
    },
  };
};
beforeEach(() => {
  jest.clearAllMocks();
});

it('uses authenticated accessible project context for metadata-only legacy adoption', async () => {
  const { service, tool, args } = setup();
  const result = await tool.execute(args, {
    agentId: 'owner-agent',
    sessionId: 'owner-session',
  } as any);
  expect(result.isError).toBe(false);
  expect(service.assignTaskToProject).toHaveBeenCalledWith(root.id, project.id, 'team-a');
  expect(service.updateTask).not.toHaveBeenCalled();
});

it.each([null, { ...project, workspaceId: 'team-b' }])(
  'does not adopt to an inaccessible or foreign project',
  async foreignProject => {
    const { service, tool, args } = setup(foreignProject);
    expect(
      (await tool.execute(args, { agentId: 'owner-agent', sessionId: 'owner-session' } as any))
        .isError
    ).toBe(true);
    expect(service.assignTaskToProject).not.toHaveBeenCalled();
    expect(service.updateTask).not.toHaveBeenCalled();
  }
);

it('retains strict workspace denial for an unscoped legacy task', async () => {
  const { service, tool, args } = setup(project, true);
  expect(
    (await tool.execute(args, { agentId: 'owner-agent', sessionId: 'owner-session' } as any))
      .isError
  ).toBe(true);
  expect(service.assignTaskToProject).not.toHaveBeenCalled();
});

it('does not use project identifiers to bypass local employee ownership', async () => {
  const { service, tool, args } = setup();
  mockAssignments.mockResolvedValue([{ agentId: 'other-agent', managerEmployeeId: 'manager' }]);
  expect(
    (await tool.execute(args, { agentId: 'other-agent', sessionId: 'other-session' } as any))
      .isError
  ).toBe(true);
  expect(service.assignTaskToProject).not.toHaveBeenCalled();
  expect(service.updateTask).not.toHaveBeenCalled();
});

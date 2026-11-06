/// <reference types="jest" />
import { ReadableStream, WritableStream, TransformStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
Object.assign(globalThis, {
  ReadableStream,
  WritableStream,
  TransformStream,
  MessageChannel,
  MessagePort,
});
const mockResolve = jest.fn();
jest.mock('tsyringe', () => ({
  container: {
    resolve: (...args: unknown[]) => mockResolve(...args),
    isRegistered: () => true,
    register: jest.fn(),
  },
  injectable: () => (target: unknown) => target,
  singleton: () => (target: unknown) => target,
  inject: () => () => {},
  delay: (factory: unknown) => factory,
}));
jest.mock('../workspace/workspace-service', () => ({
  ...jest.requireActual('../workspace/workspace-service'),
  getManagedWorkspaceDeviceAssignments: async () => [],
}));
jest.mock('../tool/first-party-providers/system/tools/workspace-scope', () => ({
  ...jest.requireActual('../tool/first-party-providers/system/tools/workspace-scope'),
  resolveWorkspaceScope: async () => ({ workspaceId: 'workspace-a', workspaceIdSource: 'session' }),
}));
jest.mock('./task-scheduler-service', () => ({
  getConfiguredTaskEmployeeId: (task: any) => task?.sequence?.tool?.config?.employeeId,
  TaskSchedulerService: class TaskSchedulerService {},
}));
jest.mock('../agent/employee-management-service', () => ({
  EmployeeManagementService: class EmployeeManagementService {},
}));
import { TaskTool } from '../tool/first-party-providers/system/tools/task-tool';

const artifact = { title: 'Result', url: 'https://example.com/result', kind: 'link' };
describe('completion results isolation and acceptance', () => {
  beforeEach(() => {
    mockResolve.mockReset();
    mockResolve.mockReturnValue({ getAgent: jest.fn() });
  });
  it('does not expose or mutate a task absent from the authenticated device store', async () => {
    const service = {
      getTaskForLifecycle: jest.fn().mockResolvedValue(null),
      updateTask: jest.fn(),
    };
    const tool = new TaskTool(service as any, {} as any);
    const result = await (tool as any).updateTask({
      taskId: 'foreign',
      completion_artifacts: [artifact],
    });
    expect(result.isError).toBe(true);
    expect(service.updateTask).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('peer@example.test');
    expect(JSON.stringify(result)).not.toContain(artifact.url);
  });
  it('maps results on the canonical task without changing requester identity', async () => {
    const task = {
      id: 'owned',
      workspaceId: 'workspace-a',
      status: 'active',
      trigger: [],
      requestedByEmail: 'owner@example.test',
    };
    const service = {
      getTaskForLifecycle: jest.fn().mockResolvedValue(task),
      updateTask: jest.fn().mockResolvedValue({ ...task, completionArtifacts: [artifact] }),
    };
    const tool = new TaskTool(service as any, {} as any);
    const result = await (tool as any).updateTask({
      taskId: 'owned',
      completion_artifacts: [artifact],
    });
    expect(result.isError ? result : null).toBeNull();
    expect(service.updateTask).toHaveBeenCalledWith(
      'owned',
      { completionArtifacts: [artifact] },
      undefined
    );
  });
  it('does not let links replace employee completion required for manager acceptance', async () => {
    const task = {
      id: 'delegated',
      workspaceId: 'workspace-a',
      status: 'active',
      trigger: [],
      delegatedExecution: {
        role: 'manager',
        managerEmployeeId: 'manager',
        employeeId: 'employee',
        reportedStatus: 'running',
      },
    };
    const service = {
      getTaskForExecution: jest.fn().mockResolvedValue(task),
      updateTask: jest.fn(),
    };
    const tool = new TaskTool(service as any, {} as any);
    const result = await tool.execute(
      {
        action: 'update',
        taskId: task.id,
        status: 'completed',
        completion_artifacts: [artifact],
      } as any,
      { employeeId: 'manager', sessionId: 'manager-session' } as any
    );
    expect(result.isError).toBe(true);
    expect(service.updateTask).not.toHaveBeenCalled();
  });
});

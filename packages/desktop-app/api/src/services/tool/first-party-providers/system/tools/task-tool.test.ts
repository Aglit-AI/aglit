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
import * as callerChatHistory from '../../../../chat/chat-history-service';

describe('canonical project progress authorization', () => {
  beforeEach(() => jest.clearAllMocks());
  it('rejects missing authentication, delegated authority and unknown inputs before reading storage', async () => {
    const getTaskForLifecycle = jest.fn();
    const tool = new TaskTool({ getTaskForLifecycle } as any, {} as any);
    const request = { action: 'record_project_progress', task_id: 'project', operation: 'declare_scope',
      evidence_id: 'proof', deliverable_ids: [] };
    for (const [args, context] of [
      [request, undefined],
      [request, { agentId: 'manager', sessionId: 'session', employeeTaskDelegation: {} }],
      [{ ...request, workspaceId: 'claimed' }, { agentId: 'manager', sessionId: 'session' }],
    ]) expect((await tool.execute(args as any, context as any)).isError).toBe(true);
    expect(getTaskForLifecycle).not.toHaveBeenCalled();
    expect(mockContainerResolve).not.toHaveBeenCalled();
    expect(mockResolveWorkspaceScope).not.toHaveBeenCalled();
  });
  it('rejects default workspace and configured employees without manager authority', async () => {
    const getTaskForLifecycle = jest.fn();
    const put = jest.fn();
    mockContainerResolve.mockReturnValue({ put });
    const tool = new TaskTool({ getTaskForLifecycle } as any, {} as any);
    const request = { action: 'record_project_progress', task_id: 'project', operation: 'declare_scope',
      evidence_id: 'proof', deliverable_ids: [] };
    const context = { agentId: 'employee', sessionId: 'session' } as any;
    mockResolveWorkspaceScope.mockResolvedValue({ workspaceId: 'default', workspaceIdSource: 'default' });
    expect((await tool.execute(request, context)).isError).toBe(true);
    mockResolveWorkspaceScope.mockResolvedValue({ workspaceId: 'workspace', workspaceIdSource: 'session' });
    mockGetManagedWorkspaceDeviceAssignments.mockResolvedValue([{ agentId: 'employee', managerEmployeeId: 'manager' }]);
    expect((await tool.execute(request, context)).isError).toBe(true);
    expect(getTaskForLifecycle).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
});

describe('TaskTool', () => {
  it('returns the canonical original-chat link only after workspace-authorized lookup', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({ workspaceId: 'workspace', workspaceIdSource: 'session' });
    const task = { id: 'task-link', name: 'Original conversation', status: 'active', workspaceId: 'workspace',
      chatSessionId: 'original-session', trigger: [], sequence: { steps: [] },
      delegatedExecution: { role: 'manager', employeeDeviceId: 'original-device', employeeAgentId: 'original-agent' },
      createdAt: '2026-10-03T00:00:00Z', updatedAt: '2026-10-03T00:00:00Z' };
    const service = { getTaskForLifecycle: jest.fn().mockResolvedValue(task),
      attachCanonicalProgress: jest.fn(async (rows: any[]) => rows) };
    const tool = new TaskTool(service as any, {} as any);
    const read = () => tool.execute({ action: 'get', taskId: task.id }, { agentId: 'manager', sessionId: 'caller-chat' } as any);
    const result = await read();
    expect(result.isError).toBe(false);
    expect(result._meta.result.chatLink).toBe('/employees/original-device/chats/task-link?workspaceId=workspace');
    expect(JSON.stringify(result.content)).toContain('Open original task chat');
    service.getTaskForLifecycle.mockResolvedValue({ ...task, chatSessionId: undefined });
    expect((await read())._meta.result.chatLink).toBeNull();
    service.getTaskForLifecycle.mockResolvedValue(task);
    mockResolveWorkspaceScope.mockResolvedValue({ workspaceId: 'foreign', workspaceIdSource: 'session' });
    const denied = await read();
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied)).not.toContain('/employees/original-device');
  });

  it('forwards attention updates through the authorized canonical update', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({ workspaceId: 'workspace', defaultWorkspaceId: 'workspace' });
    const task = { id: 'attention-task', name: 'Finish proof', status: 'active', workspaceId: 'workspace', trigger: [], sequence: { tool: { id: 'chat', type: 'call-tool', config: { toolId: 'p1_chat', agentId: 'manager', arguments: {} } } } };
    const updateTask = jest.fn(async (_id, updates) => ({ ...task, ...updates }));
    const tool = new TaskTool({ getTaskForLifecycle: jest.fn().mockResolvedValue(task), getTaskForExecution: jest.fn().mockResolvedValue(task), getTask: jest.fn().mockResolvedValue(task), updateTask } as any, {} as any, { sendTaskUpdatedPushNotification: jest.fn() } as any);
    for (const reason of ['Owner: attach working proof and mark complete', null]) {
      const result = await tool.execute({ action: 'update', taskId: task.id, attention_reason: reason }, { agentId: 'manager' } as any);
      if (result.isError) throw new Error(JSON.stringify(result));
      expect(updateTask).toHaveBeenLastCalledWith(task.id, { attentionReason: reason }, undefined);
    }
  });

  it('keeps delegated manager attention local and rejects a foreign manager or mixed execution edit', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({ workspaceId: 'workspace', defaultWorkspaceId: 'workspace' });
    const task = { id: 'manager-gap', status: 'completed', workspaceId: 'workspace', delegatedExecution: { role: 'manager', managerAgentId: 'manager', employeeId: 'employee', taskId: 'employee-task' } };
    const updateTask = jest.fn(async (_id, updates) => ({ ...task, ...updates }));
    const tool = new TaskTool({ getTaskForLifecycle: jest.fn().mockResolvedValue(task), updateTask } as any, {} as any, { sendTaskUpdatedPushNotification: jest.fn() } as any);
    const args = { action: 'update', taskId: task.id, attention_reason: 'Owner: fix proof and complete' };
    const accepted = await tool.execute(args, { agentId: 'manager' } as any);
    if (accepted.isError) throw new Error(JSON.stringify(accepted));
    expect(updateTask).toHaveBeenCalledWith(task.id, { attentionReason: args.attention_reason }, undefined);
    updateTask.mockClear();
    expect((await tool.execute(args, { agentId: 'foreign' } as any)).isError).toBe(true);
    expect((await tool.execute({ ...args, description: 'Edit employee work' }, { agentId: 'manager' } as any)).isError).toBe(true);
    expect(updateTask).not.toHaveBeenCalled();
  });

  it('filters attention before scoped pagination and preserves the reason in summaries', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({ workspaceId: 'workspace', workspaceIdSource: 'session', defaultWorkspaceId: 'workspace' });
    const base = { status: 'active', workspaceId: 'workspace', trigger: [], sequence: { tool: { id: 'chat', type: 'call-tool', config: {} } }, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' };
    const tasks = [{ ...base, id: 'gap', attentionReason: 'Owner: fix acceptance and mark complete' }, { ...base, id: 'clean', attentionReason: null }, { ...base, id: 'foreign', workspaceId: 'foreign', attentionReason: 'private gap' }];
    const queryTaskList = jest.fn(async (rows: any[]) => ({ page: rows.slice(0, 1), total: rows.length, hasMore: rows.length > 1 }));
    mockContainerResolve.mockImplementation((token: any) => token?.name === 'FileStorageManager' ? { queryTaskList } : token?.name === 'AgentManagementService' ? { getAgent: jest.fn() } : {});
    const tool = new TaskTool({ listTasks: jest.fn().mockResolvedValue(tasks), projectTaskPageExecution: jest.fn(async rows => rows), attachCanonicalProgress: jest.fn(async rows => rows) } as any, {} as any);
    const result = await tool.execute({ action: 'list', needs_attention: true, summary_only: true, strict_workspace_scope: true, limit: 1 }, { agentId: 'root-agent' } as any);
    if (result.isError) throw new Error(JSON.stringify(result));
    expect(queryTaskList.mock.calls[0][0].map(row => row.id)).toEqual(['gap']);
    expect(result._meta.result.tasks).toEqual([expect.objectContaining({ id: 'gap', attentionReason: tasks[0].attentionReason })]);
  });

  it('reads a listed historical Completed record without executable admission and denies foreign scope', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({ workspaceId: 'workspace', workspaceIdSource: 'session' });
    const task = { id: 'historical-completed', name: 'Extension diagnostics', status: 'completed',
      delegatedExecution: { role: 'manager', managerAgentId: 'manager', employeeId: 'missing-mirror' },
      workspaceId: 'workspace', trigger: [], sequence: { steps: [] },
      createdAt: '2026-10-03T00:00:00Z', updatedAt: '2026-10-03T00:00:00Z' };
    const progress = { percentageComplete: null, reason: 'original_acceptance_scope_unavailable' };
    const taskService = {
      getTaskForLifecycle: jest.fn().mockResolvedValue(task),
      getTaskForExecution: jest.fn().mockResolvedValue(null),
      attachCanonicalProgress: jest.fn(async (tasks: any[]) => tasks.map(row => ({ ...row, percentageComplete: null, progress }))),
    };
    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute({ action: 'get', taskId: task.id }, { agentId: 'manager', sessionId: 'manager-chat' } as any);
    expect(result.isError).toBe(false);
    expect(result._meta.result.task).toEqual(expect.objectContaining({ id: task.id, status: 'completed', percentageComplete: null, progress }));
    expect(taskService.getTaskForLifecycle).toHaveBeenCalledWith(task.id, 'workspace');
    expect(taskService.getTaskForExecution).not.toHaveBeenCalled();
    taskService.attachCanonicalProgress.mockClear();
    mockResolveWorkspaceScope.mockResolvedValue({ workspaceId: 'other-workspace', workspaceIdSource: 'session' });
    const denied = await tool.execute({ action: 'get', taskId: task.id }, { agentId: 'manager', sessionId: 'manager-chat' } as any);
    expect(denied.isError).toBe(true);
    expect(taskService.attachCanonicalProgress).not.toHaveBeenCalled();
  });

  it('opts an authorized existing hourly task into its persistent report chat without replacing its sequence', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({ workspaceId: 'workspace-report', defaultWorkspaceId: 'workspace-report' });
    const existingTask = { id: 'hourly-task', name: 'Team Standup', status: 'active', workspaceId: 'workspace-report',
      chatSessionId: 'existing-chat', sequence: { tool: { id: 'report', type: 'call-tool', config: {
        toolId: 'p1_chat', agentId: 'manager', arguments: { action: 'send_message', message: 'Review outcomes.' },
      } } } };
    const taskService = { getTaskForExecution: jest.fn().mockResolvedValue(existingTask), getTask: jest.fn().mockResolvedValue(existingTask), updateTask: jest.fn().mockImplementation(async (_id, updates) => ({ ...existingTask, ...updates })) };
    const tool = new TaskTool(taskService as any, {} as any, { sendTaskUpdatedPushNotification: jest.fn().mockResolvedValue(undefined) } as any);
    const result = await tool.execute({ action: 'update', taskId: existingTask.id, reportHandoffPolicy: 'hourly_persistent_chat' }, { agentId: 'manager' } as any);
    if (result.isError) throw new Error(JSON.stringify(result));
    expect(result.isError).toBe(false);
    expect(taskService.updateTask).toHaveBeenCalledWith(existingTask.id, { reportHandoffPolicy: 'hourly_persistent_chat' }, undefined);
    expect(existingTask.chatSessionId).toBe('existing-chat');
  });

  it('resolves Project references before filtered pagination without exposing foreign ancestry', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'managed-workspace',
      workspaceIdSource: 'session',
      defaultWorkspaceId: 'managed-workspace',
    });
    const project = {
      id: 'project',
      name: 'Authorized Project',
      kind: 'project',
      workspaceId: 'managed-workspace',
      status: 'draft',
    };
    const parent = {
      id: 'ordinary-parent',
      name: 'Retired parent',
      chatSessionId: 'parent-session',
      parentTaskId: project.id,
      workspaceId: 'managed-workspace',
      status: 'completed',
    };
    const child = {
      id: 'child',
      name: 'Original child',
      parentTaskId: 'parent-session',
      workspaceId: 'managed-workspace',
      status: 'paused',
      trigger: [],
      sequence: { tool: { id: 'chat', type: 'call-tool', config: {} } },
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-01T00:00:00Z',
    };
    const denied = {
      ...project,
      id: 'denied-project',
      name: 'Foreign Project',
      workspaceId: 'other-workspace',
    };
    const missing = { ...child, id: 'unresolved', parentTaskId: denied.id };
    const queryTaskList = jest.fn().mockImplementation(async (tasks: any[]) => ({
      page: tasks.filter(task => task.id === child.id || task.id === missing.id),
      total: 2,
      hasMore: false,
    }));
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return { queryTaskList };
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      return {};
    });
    const originals = [project, parent, child, denied, missing];
    const before = JSON.stringify(originals);
    const tool = new TaskTool(
      { listTasks: jest.fn().mockResolvedValue(originals),
        projectTaskPageExecution: jest.fn(async (rows: any[]) => rows),
        attachCanonicalProgress: jest.fn(async (rows: any[]) => rows),
      } as any,
      {} as any
    );
    const result = await tool.execute(
      { action: 'list', kind: 'task', limit: 2, strict_workspace_scope: true },
      { agentId: 'root-agent' } as any
    );
    expect(result.isError).toBe(false);
    expect((result._meta?.result as any).tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: child.id,
          parentTaskId: 'parent-session',
          projectReference: {
            status: 'project',
            parentKind: 'task',
            parentId: parent.id,
            projectId: project.id,
            projectName: project.name,
          },
        }),
        expect.objectContaining({ id: missing.id, projectReference: { status: 'unavailable' } }),
      ])
    );
    expect(JSON.stringify(originals)).toBe(before);
    expect(queryTaskList.mock.calls[0][0]).not.toContain(project);
    expect(queryTaskList.mock.calls[0][0]).not.toContain(denied);
  });

  it('resolves exact Project references through authorized original aliases without listing all tasks', async () => {
    const project = {
      id: 'project',
      kind: 'project',
      name: 'Authorized Project',
      workspaceId: 'managed-workspace',
    };
    const parent = {
      id: 'parent',
      kind: 'task',
      parentTaskId: project.id,
      workspaceId: 'managed-workspace',
    };
    const child = {
      id: 'child',
      name: 'Original child',
      status: 'paused',
      parentTaskId: 'legacy-parent-alias',
      workspaceId: 'managed-workspace',
      trigger: [],
      sequence: { tool: { id: 'chat', type: 'call-tool', config: {} } },
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-01T00:00:00Z',
    };
    const listTasks = jest.fn();
    const tool = new TaskTool({ listTasks, attachCanonicalProgress: jest.fn(async (rows: any[]) => rows) } as any, {} as any);
    const resolve = jest
      .fn()
      .mockImplementation(
        async (id: string) =>
          (({ child, 'legacy-parent-alias': parent, project }) as any)[id] ?? null
      );
    (tool as any).resolveAccessibleTask = resolve;
    const result = await (tool as any).getTask({ taskId: child.id });
    expect(result.isError).toBe(false);
    expect((result._meta?.result as any).task).toMatchObject({
      id: child.id,
      parentTaskId: 'legacy-parent-alias',
      projectReference: {
        status: 'project',
        parentId: parent.id,
        parentKind: 'task',
        projectId: project.id,
      },
    });
    expect(listTasks).not.toHaveBeenCalled();
    expect(resolve.mock.calls.map(call => call[0])).toEqual([
      'child',
      'legacy-parent-alias',
      'project',
    ]);
  });
  it.each(['employee-agent', 'other-agent', undefined])(
    'limits participant mutation to the task owner: %s',
    async callerAgentId => {
      const addSessionParticipantEmail = jest
        .fn()
        .mockResolvedValue(['owner@example.com', 'qa@example.com']);
      const task = {
        id: 'owned-task',
        name: 'Owned task',
        status: 'active',
        workspaceId: 'managed-workspace',
        chatSessionId: 'owned-chat',
        trigger: [],
        sequence: { tool: { config: { agentId: 'employee-agent' } } },
      };
      mockResolveWorkspaceScope.mockResolvedValue({
        workspaceId: 'managed-workspace',
        workspaceIdSource: 'session',
        defaultWorkspaceId: 'managed-workspace',
      });
      mockContainerResolve.mockImplementation((token: { name?: string }) =>
        token?.name === 'ChatHistoryService' ? { addSessionParticipantEmail } : {}
      );
      const tool = new TaskTool(
        { getTaskForExecution: jest.fn().mockResolvedValue(task) } as any,
        {} as any
      );
      (tool as any).resolveAccessibleTask = jest.fn().mockResolvedValue(task);
      const result = await tool.execute(
        { action: 'add_participant', task_id: task.id, email: 'qa@example.com' },
        { agentId: callerAgentId, sessionId: 'caller-chat' } as any
      );
      if (callerAgentId === 'employee-agent') {
        expect(result.isError).toBe(false);
        expect(addSessionParticipantEmail).toHaveBeenCalledWith(
          'employee-agent',
          'owned-chat',
          'qa@example.com'
        );
      } else {
        expect(result.isError).toBe(true);
        expect(addSessionParticipantEmail).not.toHaveBeenCalled();
      }
    }
  );

  beforeEach(() => {
    mockResolveWorkspaceScope.mockReset();
    mockContainerResolve.mockReset();
    mockGetManagedWorkspaceDeviceAssignments.mockReset();
    mockGetManagedWorkspaceDeviceAssignments.mockResolvedValue([]);
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      if (token?.name === 'TaskSchedulerService') {
        return { stopTaskForTerminalStatus: jest.fn().mockResolvedValue(undefined) };
      }
      return {};
    });
  });

  it('allows an employee agent to resume the task owned by its current chat session', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'managed-workspace',
      workspaceIdSource: 'session',
      defaultWorkspaceId: 'managed-workspace',
    });
    mockGetManagedWorkspaceDeviceAssignments.mockResolvedValue([
      {
        employeeId: 'employee',
        agentId: 'employee-agent',
        managerEmployeeId: 'manager',
      },
    ]);
    const resumeTaskRun = jest.fn().mockResolvedValue(null);
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      if (token?.name === 'TaskSchedulerService') return { resumeTaskRun };
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      return {};
    });
    const task = {
      id: 'owned-task',
      name: 'Owned task',
      status: 'paused',
      workspaceId: 'managed-workspace',
      chatSessionId: 'owned-session',
      trigger: [],
      sequence: { steps: [] },
    };
    const taskService = {
      getTaskForExecution: jest.fn().mockResolvedValue(task),
    };
    const tool = new TaskTool(taskService as any, {} as any);

    const result = await tool.execute(
      { action: 'resume', task_id: task.id } as any,
      { agentId: 'employee-agent', sessionId: task.chatSessionId } as any
    );

    expect(result.isError).toBe(false);
    expect(resumeTaskRun).toHaveBeenCalledWith(task, undefined);
  });

  it('keeps employee task resume denied outside the owning chat session', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'managed-workspace',
      workspaceIdSource: 'session',
      defaultWorkspaceId: 'managed-workspace',
    });
    mockGetManagedWorkspaceDeviceAssignments.mockResolvedValue([
      {
        employeeId: 'employee',
        agentId: 'employee-agent',
        managerEmployeeId: 'manager',
      },
    ]);
    const resumeTaskRun = jest.fn();
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      if (token?.name === 'TaskSchedulerService') return { resumeTaskRun };
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      return {};
    });
    const task = {
      id: 'other-task',
      name: 'Other task',
      status: 'paused',
      workspaceId: 'managed-workspace',
      chatSessionId: 'other-session',
      trigger: [],
      sequence: { steps: [] },
    };
    const taskService = {
      getTaskForExecution: jest.fn().mockResolvedValue(task),
    };
    const tool = new TaskTool(taskService as any, {} as any);

    const result = await tool.execute(
      { action: 'resume', task_id: task.id } as any,
      { agentId: 'employee-agent', sessionId: 'current-session' } as any
    );

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('belongs to your manager');
    expect(resumeTaskRun).not.toHaveBeenCalled();
  });

  it('returns an existing delegated run identity on an exact task read', async () => {
    const task = {
      id: 'et-existing',
      name: 'Existing employee task',
      status: 'active',
      workspaceId: 'managed-workspace',
      delegatedExecution: { role: 'employee' },
      trigger: [],
      sequence: { steps: [] },
    };
    const taskService = {
      attachCanonicalProgress: jest.fn(async (rows: any[]) => rows),
      listTaskRuns: jest.fn().mockResolvedValue([
        {
          id: 'already-running',
          chatSessionId: 'employee-session',
          startedAt: '2026-09-29T22:00:00Z',
        },
      ]),
    };
    const tool = new TaskTool(taskService as any, {} as any);
    (tool as any).resolveAccessibleTask = jest.fn().mockResolvedValue(task);

    const result = await (tool as any).getTask({ taskId: task.id });

    expect(result.isError).toBe(false);
    expect(result._meta.result).toEqual(
      expect.objectContaining({
        action: 'get',
        runId: 'already-running',
        sessionId: 'employee-session',
      })
    );
    expect(taskService.listTaskRuns).toHaveBeenCalledWith(task.id);
  });

  it('keeps lifecycle reads separate from executable task admission', async () => {
    const lifecycleTask = {
      id: 'legacy-task',
      name: 'Legacy task',
      status: 'active',
      workspaceId: 'workspace-agent-home',
      trigger: [],
      sequence: { steps: [] },
    };
    const executableTask = {
      ...lifecycleTask,
      sequence: {
        tool: {
          id: 'execute-task',
          type: 'call-tool',
          config: { toolId: 'p1_chat', agentId: 'root-agent', arguments: {} },
        },
      },
    };
    const taskService = {
      getTaskForLifecycle: jest.fn().mockResolvedValue(lifecycleTask),
      getTaskForExecution: jest.fn().mockResolvedValue(executableTask),
    };
    const tool = new TaskTool(taskService as any, {} as any);
    const args = { workspaceId: 'workspace-agent-home' } as any;

    await expect((tool as any).resolveAccessibleTask('legacy-task', args)).resolves.toBe(
      lifecycleTask
    );
    await expect(
      (tool as any).resolveAccessibleTask('legacy-task', args, { requireExecutable: true })
    ).resolves.toBe(executableTask);
    expect(taskService.getTaskForLifecycle).toHaveBeenCalledTimes(1);
    expect(taskService.getTaskForExecution).toHaveBeenCalledTimes(1);
  });

  it('stops provider ownership when an update makes a task terminal', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'workspace-agent-home',
      defaultWorkspaceId: 'workspace-agent-home',
    });
    const stopTaskForTerminalStatus = jest.fn().mockResolvedValue({
      cancelRequested: true,
      providerTerminated: true,
      runReconciled: true,
    });
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      if (token?.name === 'TaskSchedulerService') return { stopTaskForTerminalStatus };
      return {};
    });
    const existingTask = {
      id: 'task-terminal-update',
      name: 'Terminal task',
      status: 'active',
      workspaceId: 'workspace-agent-home',
      trigger: [],
    };
    const taskService = {
      getTaskForExecution: jest.fn().mockResolvedValue(existingTask),
      getTask: jest.fn().mockResolvedValue(existingTask),
      updateTask: jest.fn().mockResolvedValue({ ...existingTask, status: 'completed' }),
    };
    const tool = new TaskTool(taskService as any, {} as any);

    const result = await tool.execute(
      { action: 'update', taskId: existingTask.id, status: 'completed' } as any,
      { agentId: 'root-agent', workspaceId: 'workspace-agent-home' } as any
    );

    expect(result.isError).toBe(false);
    expect(stopTaskForTerminalStatus).toHaveBeenCalledWith(
      expect.objectContaining({ id: existingTask.id, status: 'completed' }),
      { callerSessionId: undefined }
    );
    expect(taskService.updateTask).toHaveBeenCalledWith(
      existingTask.id,
      expect.objectContaining({ status: 'completed' }),
      undefined
    );
    expect(taskService.updateTask.mock.invocationCallOrder[0]).toBeLessThan(
      stopTaskForTerminalStatus.mock.invocationCallOrder[0]
    );
  });

  it('does not finalize an existing paused run when promoting Project metadata', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'workspace-agent-home',
      defaultWorkspaceId: 'workspace-agent-home',
    });
    const stopTaskForTerminalStatus = jest.fn();
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      if (token?.name === 'TaskSchedulerService') return { stopTaskForTerminalStatus };
      return {};
    });
    const existingTask = {
      id: 'paused-project-promotion',
      name: 'Original work',
      status: 'paused',
      latestRunStatus: 'running',
      latestRunChatSessionId: 'existing-chat',
      workspaceId: 'workspace-agent-home',
      trigger: [],
    };
    const promotedTask = { ...existingTask, kind: 'project' };
    const taskService = {
      getTaskForExecution: jest.fn().mockResolvedValue(existingTask),
      getTask: jest.fn().mockResolvedValue(existingTask),
      updateTask: jest.fn().mockResolvedValue(promotedTask),
    };
    const tool = new TaskTool(taskService as any, {} as any);

    const result = await tool.execute(
      { action: 'update', taskId: existingTask.id, kind: 'project' } as any,
      { agentId: 'root-agent', workspaceId: 'workspace-agent-home' } as any
    );

    expect(result.isError).toBe(false);
    expect(taskService.updateTask).toHaveBeenCalledWith(
      existingTask.id,
      expect.objectContaining({ kind: 'project' }),
      undefined
    );
    expect(promotedTask.latestRunStatus).toBe('running');
    expect(promotedTask.latestRunChatSessionId).toBe('existing-chat');
    expect(stopTaskForTerminalStatus).not.toHaveBeenCalled();
  });

  it('preserves terminal cleanup when the post-completion reviewer fails to run', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'workspace-agent-home',
      defaultWorkspaceId: 'workspace-agent-home',
    });
    const stopTaskForTerminalStatus = jest.fn();
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      if (token?.name === 'TaskSchedulerService') return { stopTaskForTerminalStatus };
      return {};
    });
    const existingTask = {
      id: 'task-proof-rejected',
      name: 'Verify reconnect workflow',
      status: 'active',
      workspaceId: 'workspace-agent-home',
      trigger: [],
    };
    const taskService = {
      getTaskForExecution: jest.fn().mockResolvedValue(existingTask),
      getTask: jest.fn().mockResolvedValue(existingTask),
      updateTask: jest.fn().mockResolvedValue({ ...existingTask, status: 'completed' }),
    };
    const verifyTaskCompleted = jest
      .fn()
      .mockRejectedValue(new Error('A screen recording is required for this workflow.'));
    const tool = new (TaskTool as any)(
      taskService as any,
      {} as any,
      undefined,
      verifyTaskCompleted
    );

    const result = await tool.execute(
      { action: 'update', taskId: existingTask.id, status: 'completed' } as any,
      { agentId: 'root-agent', workspaceId: 'workspace-agent-home' } as any
    );

    expect(result.isError).toBe(false);
    expect(stopTaskForTerminalStatus).toHaveBeenCalledWith(
      expect.objectContaining({ id: existingTask.id, status: 'completed' }),
      { callerSessionId: undefined }
    );
  });

  it('allows an authorized owning session to update task status independently of replying', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'workspace-agent-home',
      defaultWorkspaceId: 'workspace-agent-home',
    });
    const existingTask = {
      id: 'task-owning-session-terminal-update',
      name: 'Owning session task',
      status: 'active',
      workspaceId: 'workspace-agent-home',
      chatSessionId: 'task-owning-session',
      trigger: [],
    };
    const taskService = {
      getTaskForExecution: jest.fn().mockResolvedValue(existingTask),
      getTask: jest.fn().mockResolvedValue(existingTask),
      updateTask: jest.fn().mockResolvedValue({ ...existingTask, status: 'completed' }),
    };
    const tool = new TaskTool(taskService as any, {} as any);

    const result = await tool.execute(
      {
        action: 'update',
        taskId: existingTask.id,
        status: 'completed',
        _contextSessionId: existingTask.chatSessionId,
      } as any,
      { agentId: 'root-agent', workspaceId: 'workspace-agent-home' } as any
    );

    expect(result.isError).toBe(false);
    expect(taskService.updateTask).toHaveBeenCalled();
  });

  it('fails get when the resolved task data is empty instead of returning a successful empty object', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: undefined,
    });
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      if (token?.name === 'AgentManagementService') {
        return { getAgent: jest.fn() };
      }
      return {};
    });

    const taskService = {
      getTaskForExecution: jest.fn().mockResolvedValue({}),
      getTask: jest.fn().mockResolvedValue({}),
    };
    const tool = new TaskTool(taskService as any, {} as any);

    const result = await tool.execute(
      {
        action: 'get',
        taskId: 'task-empty-under-load',
      },
      {
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(true);
    const resultContent = result.content as Array<{ text?: string }> | undefined;
    expect(resultContent?.[0]?.text).not.toContain('\"task\":{}');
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
        chatSessionId: 'new-task-session',
      })),
    };

    const sendTaskCreatedPushNotification = jest.fn().mockResolvedValue(undefined);
    const tool = new TaskTool(
      taskService as any,
      {} as any,
      {
        sendTaskCreatedPushNotification,
      } as any
    );
    const result = await tool.execute(
      {
        action: 'create',
        name: 'Agent-created task',
        description: 'Continue the mobile QA work.',
        requestedByEmail: 'Owner@aglit.ai',
        x_aglit_ai_tool_reason: 'Track the requested mobile QA follow-up.',
        status: 'draft',
        trigger: [],
      } as any,
      {
        agentId: 'workspace-agent',
        sessionId: 'creating-session',
        publicApiAccessToken: 'create-request-token',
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
        requestedByEmail: 'owner@aglit.ai',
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
      }),
      undefined
    );
    expect(taskService.createTask.mock.calls[0]?.[0]).not.toHaveProperty('chatSessionId');
    expect(sendTaskCreatedPushNotification).toHaveBeenCalledWith(
      'workspace-agent',
      'Aglit AI',
      'task-123',
      'Agent-created task',
      expect.objectContaining({
        workspaceId: 'workspace-agent-home',
        sessionId: 'new-task-session',
        toolReason: 'Track the requested mobile QA follow-up.',
        allowedNotificationRecipientEmails: ['owner@aglit.ai'],
        accessToken: 'create-request-token',
      })
    );
  });

  it.each([
    [
      '  Inspect the Chrome route and report proof.  ',
      'Inspect the Chrome route and report proof.',
    ],
    ['   ', 'Audit proof\n\nConfirm the employee handoff.'],
  ])('delivers the delegated first message for handoff %j', async (delegationMessage, expected) => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'managed-workspace',
      defaultWorkspaceId: 'managed-workspace',
      workspaceIdSource: 'explicit',
    });
    mockGetManagedWorkspaceDeviceAssignments.mockResolvedValue([
      { employeeId: 'manager', agentId: 'manager-agent' },
    ]);
    const createTask = jest.fn().mockRejectedValue(new Error('Captured creation payload'));
    const tool = new TaskTool(
      { createTask, getDelegatedTaskForExecution: jest.fn().mockResolvedValue(null) } as any,
      {} as any
    );
    const delegation = {
      managerEmployeeId: 'manager',
      employeeId: 'employee',
      workspaceId: 'managed-workspace',
      employeeTaskId: 'delegated-task',
      agentId: 'employee-agent',
    };

    await tool.execute(
      {
        action: 'create',
        name: 'Audit proof',
        description: 'Confirm the employee handoff.',
        delegation_message: delegationMessage,
        status: 'active',
        trigger: [],
      } as any,
      { agentId: 'employee-agent', employeeTaskDelegation: delegation } as any
    );

    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        sequence: expect.objectContaining({
          tool: expect.objectContaining({
            config: expect.objectContaining({
              arguments: expect.objectContaining({ message: expected }),
              metadata: expect.objectContaining({
                employeeTaskDelegation: delegation,
                employeeTaskHandoff: expect.objectContaining({ message: delegationMessage }),
              }),
            }),
          }),
        }),
      }),
      expect.anything()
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

    const sendTaskUpdatedPushNotification = jest.fn().mockResolvedValue(undefined);
    const tool = new TaskTool(
      taskService as any,
      {} as any,
      {
        sendTaskUpdatedPushNotification,
      } as any
    );
    const result = await tool.execute(
      {
        action: 'update',
        taskId: 'task-legacy-placeholder',
        description: 'Continue the physical iPhone QA work.',
      },
      {
        agentId: 'aglit-agle-agent',
        publicApiAccessToken: 'update-request-token',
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
    expect(sendTaskUpdatedPushNotification).not.toHaveBeenCalled();
  });

  it('keeps generated chat execution prompts aligned with updated task objectives', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'workspace-agent-home',
      defaultWorkspaceId: 'workspace-agent-home',
    });
    const existingTask = {
      id: 'task-generated-chat',
      name: 'Validate notifications',
      description: 'Use the old deployment state.',
      status: 'active',
      workspaceId: 'workspace-agent-home',
      sequence: {
        tool: {
          id: 'task-chat-node',
          type: 'call-tool',
          label: 'Continue task',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: {
              action: 'send_message',
              message: 'Validate notifications\n\nUse the old deployment state.',
              create_session_id: '{{workflow.sessionId}}',
              provider: 'aglit',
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
        taskId: existingTask.id,
        description: 'Use the deployed generation and finish physical E2E.',
      },
      { agentId: 'aglit-agle-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(taskService.updateTask).toHaveBeenCalledWith(
      existingTask.id,
      expect.objectContaining({
        description: 'Use the deployed generation and finish physical E2E.',
        sequence: expect.objectContaining({
          tool: expect.objectContaining({
            config: expect.objectContaining({
              agentId: 'aglit-agle-agent',
              arguments: expect.objectContaining({
                message:
                  'Validate notifications\n\nUse the deployed generation and finish physical E2E.',
                create_session_id: '{{workflow.sessionId}}',
              }),
            }),
          }),
        }),
      })
    );
  });

  it('keeps task status changes silent so respond_to_user owns completion notifications', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'workspace-agent-home',
      defaultWorkspaceId: 'workspace-agent-home',
    });
    const existingTask = {
      id: 'task-standalone-completion',
      name: 'Finish standalone work',
      description: 'Complete the requested work.',
      status: 'active',
      workspaceId: 'workspace-agent-home',
      sequence: {
        tool: {
          id: 'run-work',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'aglit-agle-agent',
            arguments: { action: 'send_message', message: 'Finish the work.' },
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
    const sendTaskUpdatedPushNotification = jest.fn().mockResolvedValue(undefined);
    const tool = new TaskTool(
      taskService as any,
      {} as any,
      {
        sendTaskUpdatedPushNotification,
      } as any
    );

    const result = await tool.execute(
      { action: 'update', taskId: existingTask.id, status: 'completed' },
      {
        agentId: 'aglit-agle-agent',
        publicApiAccessToken: 'completion-token',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(sendTaskUpdatedPushNotification).not.toHaveBeenCalled();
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

  it('passes normalized notification recipient settings into created tasks', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: 'explicit-workspace',
      defaultWorkspaceId: 'explicit-workspace',
      workspaceIdSource: 'explicit',
    });

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') {
        return {};
      }
      if (token?.name === 'AgentManagementService') {
        return { getAgent: jest.fn() };
      }
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });

    const taskService = {
      listTasks: jest.fn().mockResolvedValue([]),
      createTask: jest.fn().mockImplementation(async payload => ({
        id: 'task-457',
        status: payload.status || 'draft',
        ...payload,
      })),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'create',
        workspaceId: 'explicit-workspace',
        name: 'Recipient-aware task',
        status: 'draft',
        trigger: [],
        requestedByEmail: ' Allen@Aglit.AI ',
        allowedNotificationRecipientEmails: [' TEAM@AGLIT.AI ', 'allen@aglit.ai'],
      },
      {
        agentId: 'workspace-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(taskService.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        requestedByEmail: 'allen@aglit.ai',
        allowedNotificationRecipientEmails: ['team@aglit.ai', 'allen@aglit.ai'],
      })
    );
  });

  it.each([
    [{ requestedByEmail: 'Owner@aglit.ai' }, undefined, undefined, 'owner@aglit.ai'],
    [{ remoteAuth: { userEmail: 'Owner@aglit.ai' } }, undefined, undefined, 'owner@aglit.ai'],
    [{}, 'Owner@aglit.ai', undefined, 'owner@aglit.ai'],
    [{ requestedByEmail: 'owner@aglit.ai' }, undefined, 'Other@aglit.ai', 'other@aglit.ai'],
    [{}, undefined, undefined, undefined],
  ])(
    'inherits task requester from trusted caller %j',
    async (config, taskEmail, explicitEmail, expected) => {
      mockResolveWorkspaceScope.mockResolvedValue({
        workspaceId: 'workspace',
        defaultWorkspaceId: 'workspace',
        workspaceIdSource: 'explicit',
      });
      const readConfig = jest
        .spyOn(callerChatHistory, 'readSessionConfig')
        .mockReturnValue(config as any);
      const taskService = {
        listTasks: jest.fn().mockResolvedValue([]),
        resolveTaskBySessionId: jest.fn().mockResolvedValue({ requestedByEmail: taskEmail }),
        createTask: jest
          .fn()
          .mockImplementation(async payload => ({ id: 'child-task', ...payload })),
      };
      try {
        const tool = new TaskTool(taskService as any, {} as any);
        const result = await tool.execute(
          {
            action: 'create',
            name: 'Create requested result',
            status: 'draft',
            trigger: [],
            requestedByEmail: explicitEmail,
          },
          { agentId: 'caller-agent', sessionId: 'caller-session' } as any
        );
        expect(result.isError).toBe(false);
        expect(taskService.createTask).toHaveBeenCalledWith(
          expect.objectContaining({ requestedByEmail: expected })
        );
      } finally {
        readConfig.mockRestore();
      }
    }
  );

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

  it('honors focus=false for OS focus without adding a task chat opt-out flag', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });

    const scheduler = {
      runTaskNow: jest.fn().mockResolvedValue({
        runId: 'run-background',
        sessionId: 'session-background',
      }),
    };

    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      if (token?.name === 'TaskSchedulerService') return scheduler;
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      return scheduler;
    });

    const taskService = {
      getTaskForExecution: jest.fn().mockResolvedValue({
        id: 'task-background-run',
        name: 'Background task',
        sequence: { tool: { config: {} } },
      }),
    };

    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'run',
        taskId: 'task-background-run',
        focus: false,
        message: 'Investigate the newly reported regression.',
      },
      { agentId: 'root-agent' } as any
    );

    expect(result).toEqual(expect.objectContaining({ isError: false }));
    expect(scheduler.runTaskNow).toHaveBeenCalledWith(
      'task-background-run',
      expect.objectContaining({
        runtime: expect.objectContaining({
          taskExecution: expect.not.objectContaining({ openWindowedChat: expect.anything() }),
          toolExecutionContext: expect.objectContaining({ suppressDesktopFocus: true }),
          toolArguments: expect.objectContaining({
            message: 'Investigate the newly reported regression.',
          }),
        }),
      })
    );
  });

  it('does not turn stored notification recipients into email reply context for a manual run', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });

    const scheduler = {
      runTaskNow: jest.fn().mockResolvedValue({
        runId: 'run-234',
        sessionId: 'session-234',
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
      getTaskForExecution: jest.fn().mockResolvedValue({
        id: 'task-recipient-run',
        name: 'Run recipient-aware task',
        status: 'active',
        workspaceId: 'default-workspace',
        requestedByEmail: 'stored-requester@example.com',
        allowedNotificationRecipientEmails: ['stored-member@example.com'],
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
        taskId: 'task-recipient-run',
      },
      {
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(scheduler.runTaskNow).toHaveBeenCalledWith(
      'task-recipient-run',
      expect.objectContaining({ triggerSource: 'manual' })
    );
    const runOptions = scheduler.runTaskNow.mock.calls[0]?.[1];
    expect(runOptions).not.toHaveProperty('runtime.toolExecutionContext.requestedByEmail');
    expect(runOptions).not.toHaveProperty('runtime.toolExecutionContext.remoteAuth');
    expect(runOptions).not.toHaveProperty(
      'runtime.toolExecutionContext.allowedNotificationRecipientEmails'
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

  it('never reuses the caller session for a task run and returns structured recovery state', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });
    const scheduler = {
      runTaskNow: jest.fn().mockResolvedValue({
        runId: 'scoped-run',
        sessionId: 'scoped-task-session',
      }),
    };
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      if (token?.name === 'TaskSchedulerService') return scheduler;
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      return scheduler;
    });
    const taskService = {
      getTask: jest.fn().mockResolvedValue({
        id: 'task-scoped-run',
        name: 'Scoped task',
        sequence: {
          tool: {
            type: 'call-tool',
            config: { toolId: 'p1_terminal', arguments: { action: 'execute' } },
          },
        },
      }),
    };
    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'run',
        taskId: 'task-scoped-run',
        sessionId: 'root-conversation-with-unrelated-history',
      },
      { agentId: 'root-agent', sessionId: 'root-conversation-with-unrelated-history' } as any
    );

    expect(result.isError).toBe(false);
    const [, runOptions] = scheduler.runTaskNow.mock.calls[0] ?? [];
    expect(JSON.stringify(runOptions)).not.toContain('root-conversation-with-unrelated-history');
    expect((result._meta as any)?.result).toMatchObject({
      status: 'started',
      completionPending: true,
      taskId: 'task-scoped-run',
      runId: 'scoped-run',
      sessionId: 'scoped-task-session',
      recovery: {
        tool: 'p1_task',
        action: 'get_run',
        taskId: 'task-scoped-run',
        runId: 'scoped-run',
      },
    });
  });

  it('returns compact run status without internal execution graphs or logs', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });
    const run = {
      id: 'existing-run',
      taskId: 'existing-task',
      status: 'running',
      startedAt: '2026-09-09T17:28:19.061Z',
      actionSnapshot: { workflowContext: { nodes: { large: 'x'.repeat(10000) } } },
      triggerSnapshot: { internal: 'not needed for status' },
      logs: [{ message: 'internal execution details' }],
      chatSessionId: 'existing-session',
      errorDetails: 'e'.repeat(1500),
    };
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      if (token?.name === 'ChatHistoryService') return { getConversationById: jest.fn() };
      if (token?.name === 'DurableTaskRuntimeStore')
        return { get: jest.fn().mockResolvedValue(null) };
      throw new Error(`Unexpected container token: ${token?.name}`);
    });
    const tool = new TaskTool(
      {
        getTaskForExecution: jest
          .fn()
          .mockResolvedValue({ id: 'existing-task', name: 'Review employee work', sequence: {} }),
        getTask: jest
          .fn()
          .mockResolvedValue({ id: 'existing-task', name: 'Review employee work', sequence: {} }),
        getTaskRunDetail: jest
          .fn()
          .mockResolvedValue({ success: true, taskId: 'existing-task', run }),
      } as any,
      {} as any
    );
    const result = await tool.execute(
      { action: 'get_run', taskId: 'existing-task', runId: 'existing-run' },
      { agentId: 'root-agent', sessionId: 'manager-chat' } as any
    );
    expect(result).toMatchObject({ isError: false });
    expect((result._meta as any)?.result.run).toEqual({
      id: run.id,
      taskId: run.taskId,
      status: run.status,
      startedAt: run.startedAt,
      chatSessionId: run.chatSessionId,
      errorDetails: 'e'.repeat(1200),
    });
    expect(JSON.stringify((result._meta as any)?.result.run)).not.toContain('workflowContext');
    expect(JSON.stringify((result._meta as any)?.result.run).length).toBeLessThan(1600);
    expect((result._meta as any)?.result.run.run).toBeUndefined();
    expect((result._meta as any)?.result.task).toEqual({
      name: 'Review employee work',
      status: 'active',
    });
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
      getTask: jest.fn().mockResolvedValue(null),
      resolveTaskByTicketId: jest.fn().mockResolvedValue({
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
      }),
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
        task_id: 'DEF-7',
        send_follow_up: false,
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

  it('continues the latest non-cancelled historical session and repairs the task binding', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });
    const continueTaskRun = jest.fn().mockResolvedValue({
      runId: 'original-run',
      sessionId: 'original-task-session',
      agentId: 'root-agent',
    });
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      if (token?.name === 'TaskSchedulerService') return { continueTaskRun };
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      return {};
    });
    const task = {
      id: 'task-interrupted',
      ticketId: 'DEF-8',
      chatSessionId: 'cancelled-fresh-session',
      workspaceId: 'default-workspace',
      name: 'Finish interrupted validation',
      status: 'active',
      trigger: [],
      sequence: {
        tool: { id: 'node', type: 'call-tool', config: { agentId: 'root-agent' } },
      },
      createdAt: '2026-07-01T10:00:00.000Z',
      updatedAt: '2026-07-02T10:00:00.000Z',
    } as any;
    const taskService = {
      listTasks: jest.fn().mockResolvedValue([task]),
      listTaskRuns: jest.fn().mockResolvedValue([
        {
          id: 'fresh-run',
          status: 'cancelled',
          chatSessionId: 'cancelled-fresh-session',
        },
        {
          id: 'original-run',
          status: 'failed',
          chatSessionId: 'original-task-session',
        },
      ]),
      getTaskForExecution: jest.fn().mockResolvedValue(task),
      updateTask: jest.fn().mockResolvedValue({ ...task, chatSessionId: 'original-task-session' }),
    };
    const tool = new TaskTool(taskService as any, {} as any);

    const result = await tool.execute(
      {
        action: 'continue',
        objective: 'finish it',
        task_id: 'DEF-8',
        session_id: 'original-task-session',
        run_id: 'original-run',
        send_follow_up: true,
        focus: false,
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result?.selectedChatSessionId).toBe('original-task-session');
    expect((result._meta as any)?.result).toEqual(
      expect.objectContaining({
        selectedTaskId: 'task-interrupted',
        selectedTaskName: 'Finish interrupted validation',
        followUpMessageSent: 'finish it',
      })
    );
    const previewText = Array.isArray(result.content)
      ? result.content.map(item => ('text' in item ? item.text : '')).join('\n')
      : '';
    expect(previewText).toContain('Matched task: Finish interrupted validation');
    expect(previewText).toContain('Task ID: task-interrupted');
    expect(previewText).toContain('Follow-up sent: "finish it"');
    expect(continueTaskRun).toHaveBeenCalledWith(
      expect.objectContaining({ id: task.id }),
      expect.objectContaining({
        sessionId: 'original-task-session',
        runId: 'original-run',
        message: 'finish it',
        focus: false,
      })
    );
  });

  it('queues employee_instructions while showing only user_summary', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });
    const continueTaskRun = jest.fn().mockResolvedValue({
      runId: 'original-run',
      sessionId: 'original-task-session',
      agentId: 'root-agent',
    });
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      if (token?.name === 'TaskSchedulerService') return { continueTaskRun };
      if (token?.name === 'AgentManagementService') return { getAgent: jest.fn() };
      return {};
    });
    const internals =
      '[INSTRUCTIONS] Immediately p1_system speak. Owner deploy-20260916-072325 PID 78506.';
    const task = {
      id: 'task-interrupted',
      ticketId: 'DEF-8',
      chatSessionId: 'original-task-session',
      workspaceId: 'default-workspace',
      name: 'Finish interrupted validation',
      status: 'active',
      trigger: [],
      sequence: {
        tool: { id: 'node', type: 'call-tool', config: { agentId: 'root-agent' } },
      },
      createdAt: '2026-07-01T10:00:00.000Z',
      updatedAt: '2026-07-02T10:00:00.000Z',
    } as any;
    const taskService = {
      listTasks: jest.fn().mockResolvedValue([task]),
      listTaskRuns: jest.fn().mockResolvedValue([
        {
          id: 'original-run',
          status: 'failed',
          chatSessionId: 'original-task-session',
        },
      ]),
      getTaskForExecution: jest.fn().mockResolvedValue(task),
      updateTask: jest.fn().mockResolvedValue(task),
    };
    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'continue',
        objective: 'finish it',
        task_id: 'DEF-8',
        session_id: 'original-task-session',
        run_id: 'original-run',
        user_summary: 'Continue on Grok and show the original chat working.',
        employee_instructions: internals,
        send_follow_up: true,
        focus: false,
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result?.followUpMessageSent).toBe(
      'Continue on Grok and show the original chat working.'
    );
    const previewText = Array.isArray(result.content)
      ? result.content.map(item => ('text' in item ? item.text : '')).join('\n')
      : '';
    expect(previewText).toContain('Continue on Grok and show the original chat working.');
    expect(previewText).not.toContain('p1_system');
    expect(previewText).not.toContain('deploy-20260916');
    expect(continueTaskRun).toHaveBeenCalledWith(
      expect.objectContaining({ id: task.id }),
      expect.objectContaining({
        message: internals,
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

  it('refuses to create a replacement when an explicit continuation id does not match', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });
    const taskService = {
      getTask: jest.fn().mockResolvedValue(null),
      listTasks: jest.fn().mockResolvedValue([]),
    };
    const tool = new TaskTool(taskService as any, {} as any);

    const result = await tool.execute(
      {
        action: 'continue',
        objective: 'Resume the canonical task',
        task_id: 'missing-task',
        session_id: 'missing-session',
        send_follow_up: false,
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result).toEqual(
      expect.objectContaining({
        decision: 'needs_review',
        candidates: [],
        rationale: expect.stringContaining('refusing to create a replacement task'),
      })
    );
  });

  it('uses the bounded fast task list path by default for list actions', async () => {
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
          id: 'task-fast-list',
          workspaceId: 'default-workspace',
          name: 'Bounded list validation',
          description: 'Ensure task listing avoids deep run hydration.',
          categories: ['Validation'],
          status: 'active',
          trigger: [],
          sequence: { tool: { id: 'node', type: 'call-tool', config: {} } },
          createdAt: '2026-07-01T10:00:00.000Z',
          updatedAt: '2026-07-02T10:00:00.000Z',
          latestRun: {
            id: 'run-heavy',
            actionSnapshot: { logs: ['detail that belongs in get/get_run'] },
          },
          latestRunStatus: 'running',
        },
      ]),
    };
    const tool = new TaskTool(taskService as any, {} as any);
    const result = await tool.execute(
      {
        action: 'list',
      },
      { agentId: 'root-agent' } as any
    );
    expect(result.isError).toBe(false);
    expect(taskService.listTasks).toHaveBeenCalledWith(
      expect.objectContaining({
        includeLatestRuns: false,
        includeFastRunState: false,
        includeSessionMetadata: false,
      })
    );
    expect(result._meta?.result).toMatchObject({
      total: 1,
      hasMore: false,
    });
    expect((result._meta?.result as any).tasks[0]).toMatchObject({
      id: 'task-fast-list',
      latestRunStatus: 'running',
    });
    expect((result._meta?.result as any).tasks[0].latestRun).toBeUndefined();
  });

  it('paginates task lists before materializing output', async () => {
    mockResolveWorkspaceScope.mockResolvedValue({
      workspaceId: undefined,
      defaultWorkspaceId: 'default-workspace',
    });
    mockContainerResolve.mockImplementation((token: { name?: string }) => {
      if (token?.name === 'FileStorageManager') return {};
      throw new Error(`Unexpected container token: ${token?.name || 'unknown'}`);
    });
    const taskService = {
      listTasks: jest.fn().mockResolvedValue(
        Array.from({ length: 75 }, (_, index) => ({
          id: `task-${index}`,
          workspaceId: 'default-workspace',
          name: `Task ${index}`,
          status: 'active',
          trigger: [],
          sequence: { tool: { id: 'node', type: 'call-tool', config: {} } },
          createdAt: '2026-07-01T10:00:00.000Z',
          updatedAt: '2026-07-02T10:00:00.000Z',
        }))
      ),
    };
    const tool = new TaskTool(taskService as any, {} as any);

    const first = await tool.execute({ action: 'list', limit: 20 }, {
      agentId: 'root-agent',
    } as any);
    expect(first._meta?.result).toMatchObject({
      total: 75,
      hasMore: true,
      nextCursor: 'offset:20',
    });
    expect((first._meta?.result as any).tasks).toHaveLength(20);

    const second = await tool.execute({ action: 'list', limit: 20, cursor: 'offset:20' }, {
      agentId: 'root-agent',
    } as any);
    expect((second._meta?.result as any).tasks.map((task: { id: string }) => task.id)).toEqual(
      Array.from({ length: 20 }, (_, index) => `task-${index + 20}`)
    );
  });
});

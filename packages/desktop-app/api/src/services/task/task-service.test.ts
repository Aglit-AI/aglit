/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

import { FileStorageManager } from '../core/file-storage-manager';
import { getAgentSessionPath } from '../chat/session-path-resolver';
import * as teamEnergyService from '../provider/team-energy-service';
import * as delegatedRepairMonitor from './delegated-repair-monitor';
import { invalidateManagedResourcesSnapshotCache } from '../workspace/workspace-service';
import * as workspaceService from '../workspace/workspace-service';
import type { TaskService as TaskServiceType } from './task-service';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TaskService } = require('./task-service') as typeof import('./task-service');

const createEmailTask = (overrides: Record<string, unknown> = {}) => {
  const now = new Date().toISOString();
  return {
    id: 'task-default',
    name: 'Email task',
    description: '',
    status: 'active',
    trigger: [{ type: 'email' }],
    sequence: {
      tool: {
        id: 'node-1',
        type: 'call-tool',
        config: {
          toolId: 'p1_chat',
          agentId: 'root-agent',
          arguments: {
            action: 'send_message',
            agent_id: 'root-agent',
            message: 'Process inbound email',
          },
        },
      },
    },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as any;
};

const writeBundledWorkspace = (
  root: string,
  input: { directory: string; workspaceId: string; taskId: string; taskIdPrefix?: string }
) => {
  const defaultsRoot = path.join(root, input.directory);
  for (const subdir of ['agents', 'tasks', 'tools', 'skills', 'widgets']) {
    fs.mkdirSync(path.join(defaultsRoot, subdir), { recursive: true });
  }

  fs.writeFileSync(
    path.join(defaultsRoot, 'metadata.json'),
    JSON.stringify(
      {
        workspaceId: input.workspaceId,
        slug: input.directory,
        ...(input.taskIdPrefix ? { taskIdPrefix: input.taskIdPrefix } : {}),
        version: '1.0.0',
        displayName: input.directory,
        companyId: `${input.directory}.test`,
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(defaultsRoot, 'agents', 'user-agents.json'),
    JSON.stringify(
      [
        {
          id: 'assistant',
          name: `${input.directory} Assistant`,
          toolIds: [],
        },
      ],
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(defaultsRoot, 'tasks', 'tasks.json'),
    JSON.stringify(
      [
        {
          id: input.taskId,
          task: createEmailTask({
            id: input.taskId,
            name: input.taskId,
            sequence: {
              tool: {
                id: 'node-1',
                type: 'call-tool',
                config: {
                  toolId: 'p1_chat',
                  agentId: 'assistant',
                  arguments: {
                    action: 'send_message',
                    agent_id: 'assistant',
                    message: 'Process inbound email',
                  },
                },
              },
            },
          }),
        },
      ],
      null,
      2
    ),
    'utf8'
  );
};

describe('TaskService email trigger runtime state', () => {
  const originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
  const originalSuppressLogs = process.env.AGLIT_SUPPRESS_STORAGE_LOGS;
  const originalBundledRoot = process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT;
  const originalDeployGenerationId = process.env.AGLIT_DEPLOY_GENERATION_ID;
  const originalManagedDevice = process.env.AGLIT_MANAGED_DEVICE;
  const originalManagedWorkspaceIds = process.env.AGLIT_MANAGED_WORKSPACE_IDS;
  const originalManagedDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;
  let tempRoot: string;
  let storageManager: FileStorageManager;
  let taskService: TaskServiceType;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-task-service-'));
    process.env.AGLIT_USER_DATA_PATH = tempRoot;
    process.env.AGLIT_SUPPRESS_STORAGE_LOGS = '1';
    storageManager = new FileStorageManager();
    invalidateManagedResourcesSnapshotCache(storageManager);
    taskService = new TaskService(storageManager);
  });

  afterEach(async () => {
    if (originalUserDataPath === undefined) {
      delete process.env.AGLIT_USER_DATA_PATH;
    } else {
      process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
    }
    if (originalSuppressLogs === undefined) {
      delete process.env.AGLIT_SUPPRESS_STORAGE_LOGS;
    } else {
      process.env.AGLIT_SUPPRESS_STORAGE_LOGS = originalSuppressLogs;
    }
    if (originalBundledRoot === undefined) {
      delete process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT;
    } else {
      process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = originalBundledRoot;
    }
    if (originalDeployGenerationId === undefined) {
      delete process.env.AGLIT_DEPLOY_GENERATION_ID;
    } else {
      process.env.AGLIT_DEPLOY_GENERATION_ID = originalDeployGenerationId;
    }
    if (originalManagedDevice === undefined) {
      delete process.env.AGLIT_MANAGED_DEVICE;
    } else {
      process.env.AGLIT_MANAGED_DEVICE = originalManagedDevice;
    }
    if (originalManagedWorkspaceIds === undefined) {
      delete process.env.AGLIT_MANAGED_WORKSPACE_IDS;
    } else {
      process.env.AGLIT_MANAGED_WORKSPACE_IDS = originalManagedWorkspaceIds;
    }
    if (originalManagedDeviceId === undefined) {
      delete process.env.AGLIT_MANAGED_DEVICE_ID;
    } else {
      process.env.AGLIT_MANAGED_DEVICE_ID = originalManagedDeviceId;
    }
    invalidateManagedResourcesSnapshotCache(storageManager);
    await storageManager.dispose();
    fs.rmSync(tempRoot, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('reconciles the final completed todo into the dashboard task state', async () => {
    const sessionId = 'todo-completion-session';
    const task = await taskService.createTask({
      chatSessionId: sessionId, name: 'Finish checklist', status: 'active', trigger: [],
      sequence: createEmailTask().sequence,
    } as any);
    const sessionPath = getAgentSessionPath(storageManager, 'root-agent', sessionId, { ensureDirectory: true });
    const todoPath = path.join(sessionPath, 'todo-list.json');
    fs.writeFileSync(todoPath, JSON.stringify({ items: [{ id: 'todo-1', type: 'todo', status: 'pending' }] }));
    expect(await taskService.reconcileChatSessionTaskTodos(sessionId, 'root-agent')).toBeNull();
    fs.writeFileSync(todoPath, JSON.stringify({ items: [{ id: 'todo-1', type: 'todo', status: 'completed' }] }));
    expect(await taskService.reconcileChatSessionTaskTodos(sessionId, 'wrong-agent')).toBeNull();
    expect(await taskService.reconcileChatSessionTaskTodos(sessionId, 'root-agent'))
      .toMatchObject({ id: task.id, status: 'completed', resolution: 'completed' });
    expect((await taskService.listTasks()).find(row => row.id === task.id)?.status).toBe('completed');
    expect(await taskService.reconcileChatSessionTaskTodos(sessionId, 'root-agent')).toBeNull();
  });

  it('persists chat completion in the managed runtime overlay without a shadow local task', async () => {
    const taskId = 'managed-chat-completion';
    const sessionId = 'managed-chat-completion-session';
    const bundleRoot = path.join(tempRoot, 'managed-chat-completion-workspace');
    writeBundledWorkspace(bundleRoot, { directory: 'aglit-workspace', workspaceId: 'ws_aglit', taskId });
    const sourcePath = path.join(bundleRoot, 'aglit-workspace/tasks/tasks.json');
    const sourceBefore = fs.readFileSync(sourcePath, 'utf8');
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
    invalidateManagedResourcesSnapshotCache(storageManager);
    await taskService.updateTask(taskId, { chatSessionId: sessionId });
    await taskService.syncChatSessionTaskMetadata(sessionId, {
      status: 'completed', resolution: 'completed', resolutionNote: 'Reviewed original evidence.',
    });
    expect((await taskService.listTasks()).find(row => row.id === taskId))
      .toMatchObject({ status: 'completed', resolutionNote: 'Reviewed original evidence.' });
    expect(await storageManager.get('managed-task-runtime', `runtime:${taskId}`))
      .toMatchObject({ status: 'completed', resolution: 'completed' });
    expect(await storageManager.get('tasks', `task:${taskId}`)).toBeFalsy();
    expect(fs.readFileSync(sourcePath, 'utf8')).toBe(sourceBefore);
  });

  it.each([false, true])('persists attention lifecycle for managed=%s without losing holds', async managed => {
    let taskId = 'attention-lifecycle';
    let sourcePath: string | undefined;
    let sourceBefore: string | undefined;
    if (managed) {
      const bundleRoot = path.join(tempRoot, 'attention-workspace');
      writeBundledWorkspace(bundleRoot, { directory: 'aglit-workspace', workspaceId: 'ws_aglit', taskId });
      sourcePath = path.join(bundleRoot, 'aglit-workspace/tasks/tasks.json');
      sourceBefore = fs.readFileSync(sourcePath, 'utf8');
      process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
      process.env.AGLIT_MANAGED_DEVICE = '1';
      process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
      invalidateManagedResourcesSnapshotCache(storageManager);
    } else {
      taskId = (await taskService.createTask({ name: 'Review outcome', status: 'active', trigger: [], sequence: createEmailTask().sequence } as any)).id;
    }
    const reason = 'Owner: attach working acceptance proof, then mark complete.';
    await taskService.updateTask(taskId, { status: 'completed', resolution: 'completed', resolutionNote: 'Prior completion' });
    const reopenedUpdate = await taskService.updateTask(taskId, { attentionReason: ` ${reason} ` });
    expect(reopenedUpdate).toMatchObject({ status: 'active', attentionReason: reason });
    expect(reopenedUpdate.resolution).toBeUndefined();
    expect(reopenedUpdate.resolutionNote).toBeUndefined();
    const reopened = (await taskService.listTasks()).find(row => row.id === taskId)!;
    expect(reopened.attentionReason).toBe(reason);
    expect(reopened.resolution).toBeUndefined();
    expect(reopened.resolutionNote).toBeUndefined();
    await taskService.updateTask(taskId, { status: 'paused' });
    expect(await taskService.updateTask(taskId, { attentionReason: null }))
      .toMatchObject({ status: 'paused', attentionReason: null });
    await taskService.updateTask(taskId, { attentionReason: reason });
    expect((await taskService.listTasks()).find(row => row.id === taskId))
      .toMatchObject({ status: 'paused', attentionReason: reason });
    expect(await taskService.updateTask(taskId, { status: 'completed', resolution: 'completed' }))
      .toMatchObject({ status: 'completed', attentionReason: null });
    if (managed) {
      expect(await storageManager.get('managed-task-runtime', `runtime:${taskId}`))
        .toMatchObject({ status: 'completed', attentionReason: null });
      expect(await storageManager.get('tasks', `task:${taskId}`)).toBeFalsy();
      expect(fs.readFileSync(sourcePath!, 'utf8')).toBe(sourceBefore);
    }
  });

  it.each([' ', 'x'.repeat(2001), 42])('rejects invalid attention before changing task state', async attentionReason => {
    const task = await taskService.createTask({ name: 'Validate review gap', status: 'active', trigger: [], sequence: createEmailTask().sequence } as any);
    await expect(taskService.updateTask(task.id, { status: 'completed', attentionReason } as any)).rejects.toThrow('Invalid task attentionReason');
    expect((await taskService.listTasks()).find(row => row.id === task.id)?.status).toBe('active');
  });

  it('lets an authenticated employee task allocate its canonical ticket', async () => {
    const taskId = `et-${'a'.repeat(40)}`;
    const task = await taskService.createTask(
      {
        name: 'Initialize delegated work',
        workspaceId: 'ws_aglit',
        status: 'draft',
      } as any,
      {
        taskId,
        delegatedExecution: {
          role: 'employee',
          managerEmployeeId: 'manager-employee',
          managerDeviceId: 'manager-device',
          managerAgentId: 'manager-agent',
          employeeId: 'employee',
          employeeDeviceId: 'employee-device',
          employeeAgentId: 'employee-agent',
          taskId,
          originSessionId: 'manager-session',
        },
      }
    );

    expect(task.id).toBe(taskId);
    expect(task.ticketId).toMatch(/^[A-Z][A-Z0-9]*-[1-9][0-9]*$/);
    expect(task.ticketNumber).toBeGreaterThan(0);
    expect((await taskService.getTaskForLifecycle(taskId, 'ws_aglit'))?.id).toBe(taskId);
    expect((await taskService.getTaskForExecution(taskId, 'ws_aglit'))?.id).toBe(taskId);
  });

  it('provisions and persists one canonical chat before a new workspace report runs', async () => {
    process.env.AGLIT_MANAGED_DEVICE_ID = 'new-workspace-manager-device';
    const task = await taskService.createTask({
      name: 'Team stand-up',
      workspaceId: 'new-workspace',
      status: 'active',
      reportHandoffPolicy: 'hourly_persistent_chat',
      trigger: [{ type: 'time', frequency: 'hourly', startDate: '2026-10-01', timeOfDay: '09:00', timezone: 'America/Los_Angeles' }],
      sequence: { tool: { id: 'report', type: 'call-tool', config: {
        toolId: 'p1_chat', agentId: 'new-workspace-manager',
        arguments: { action: 'send_message', message: 'Report progress.' },
      } } },
    } as any);

    expect(task.chatSessionId).toBeTruthy();
    const sessionPath = getAgentSessionPath(storageManager, 'new-workspace-manager', task.chatSessionId!, {
      ensureDirectory: false,
    });
    const config = JSON.parse(fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8'));
    expect(config).toMatchObject({ taskId: task.id, workspaceId: 'new-workspace', sessionId: task.chatSessionId });
    expect(fs.existsSync(path.join(sessionPath, 'timeline', 'manifest.json'))).toBe(true);
    expect((await taskService.getTaskForExecution(task.id, 'new-workspace'))?.chatSessionId).toBe(task.chatSessionId);
    await taskService.updateTask(task.id, { name: 'Team stand-up — Oct 1, 2026, 9:00 AM PDT' });
    const refreshed = await taskService.getTaskForExecution(task.id, 'new-workspace');
    expect(refreshed).toMatchObject({ name: 'Team stand-up', chatSessionId: task.chatSessionId });
    const refreshedConfig = JSON.parse(fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8'));
    expect(refreshedConfig).toMatchObject({ title: 'Team stand-up', defaultStarred: true });
    expect((await taskService.getTaskForLifecycle(task.id))?.name).toBe('Team stand-up');
  });

  it('persists task complexity, defaults low, and preserves it on unrelated updates', async () => {
    const task = await taskService.createTask({
      name: 'Bound an outcome',
      status: 'paused',
    } as any);
    expect(task.complexity).toBe('low');
    await taskService.updateTask(task.id, { complexity: 'medium' });
    await taskService.updateTask(task.id, { description: 'Keep the accepted scope' });
    expect((await taskService.getTaskForExecution(task.id))?.complexity).toBe('medium');
    await taskService.updateTask(task.id, { complexity: 'high' });
    expect((await taskService.getTaskForExecution(task.id))?.complexity).toBe('high');
    await expect(taskService.updateTask(task.id, { complexity: 'extreme' } as any)).rejects.toThrow(
      'Task complexity'
    );
    expect((await taskService.getTaskForExecution(task.id))?.complexity).toBe('high');
  });

  it('persists custom header icons and clears them without changing task identity', async () => {
    const task = await taskService.createTask({ name:'Review milestones', status:'draft', icon:'rocket' } as any);
    expect(task.icon).toBe('rocket');
    await taskService.updateTask(task.id,{description:'Same task'});
    expect((await taskService.getTaskForExecution(task.id))?.icon).toBe('rocket');
    await taskService.updateTask(task.id,{icon:'meeting'} as any);
    expect((await taskService.getTaskForExecution(task.id))?.icon).toBe('meeting');
    await expect(taskService.updateTask(task.id,{icon:'unknown'} as any)).rejects.toThrow('Invalid task icon');
    expect((await taskService.getTaskForExecution(task.id))?.icon).toBe('meeting');
    await taskService.updateTask(task.id,{icon:null} as any);
    expect((await taskService.getTaskForExecution(task.id))?.icon).toBeUndefined();
  });

  it('creates a persisted chat for a draft task without starting a run', async () => {
    const task = await taskService.createTask({ name: 'Prepare proposal', status: 'draft' } as any);
    expect(task.chatSessionId).toBeTruthy();
    expect((await taskService.getTaskForExecution(task.id))?.chatSessionId).toBe(
      task.chatSessionId
    );
    const config = JSON.parse(
      fs.readFileSync(
        path.join(
          tempRoot,
          'agents',
          'root-agent',
          'sessions',
          task.chatSessionId!,
          'session-config.json'
        ),
        'utf8'
      )
    );
    expect(config).toMatchObject({
      sessionId: task.chatSessionId,
      taskId: task.id,
      agentId: 'root-agent',
      title: task.name,
    });
    expect(await taskService.listTaskRuns(task.id)).toEqual([]);
    expect(task.lastRunAt).toBeUndefined();
  });

  it('persists project identity and keeps child association separate from the project chat', async () => {
    const project = await taskService.createTask({
      name: 'Improve onboarding',
      kind: 'project',
      workspaceId: 'ws_projects',
      status: 'draft',
    } as any);
    expect(project.kind).toBe('project');
    expect(project.projectColor).toBe('#6366F1');
    expect(project.chatSessionId).toBeTruthy();
    const projectConfig = JSON.parse(
      fs.readFileSync(
        path.join(
          tempRoot,
          'agents',
          'root-agent',
          'sessions',
          project.chatSessionId!,
          'session-config.json'
        ),
        'utf8'
      )
    );
    expect(projectConfig).toMatchObject({
      agentId: 'root-agent',
      taskId: project.id,
      workspaceId: 'ws_projects',
      title: project.name,
    });

    const child = await taskService.createTask({
      name: 'Ship onboarding checklist',
      workspaceId: 'ws_projects',
      parentTaskId: project.id,
    } as any);
    expect(child.parentTaskId).toBe(project.id);
    expect(child.chatSessionId).toBeTruthy();
    expect(child.chatSessionId).not.toBe(project.chatSessionId);
    await taskService.updateTask(child.id, { parentTaskId: null } as any);
    expect((await taskService.getTaskForExecution(child.id))?.parentTaskId).toBeUndefined();
    expect((await taskService.getTaskForExecution(project.id))?.chatSessionId).toBe(
      project.chatSessionId
    );
  });

  it('rejects cross-workspace projects and self-parenting before persistence', async () => {
    const project = await taskService.createTask({
      name: 'Improve onboarding',
      kind: 'project',
      workspaceId: 'ws_one',
    } as any);
    await expect(
      taskService.createTask({
        name: 'Foreign child',
        workspaceId: 'ws_two',
        parentTaskId: project.id,
      } as any)
    ).rejects.toThrow('same workspace');
    await expect(taskService.updateTask(project.id, { parentTaskId: project.id })).rejects.toThrow(
      'Projects cannot be child tasks'
    );
    await expect(
      taskService.createTask({
        name: 'Unknown parent',
        workspaceId: 'ws_one',
        parentTaskId: 'missing-project',
      } as any)
    ).rejects.toThrow('Parent task not found');
    const child = await taskService.createTask({
      name: 'Unassigned child',
      workspaceId: 'ws_one',
    } as any);
    await expect(
      taskService.updateTask(child.id, { parentTaskId: 'missing-project' })
    ).rejects.toThrow('Parent task not found');
    expect((await taskService.getTaskForExecution(child.id))?.parentTaskId).toBeUndefined();
  });

  it('persists weekly planning membership independently of execution and clears to Backlog', async () => {
    const task = await taskService.createTask({
      name: 'Plan release',
      workspaceId: 'ws_cycles',
      cycleStartDate: '2026-09-28',
      trigger: [],
    } as any);
    expect(task.cycleStartDate).toBe('2026-09-28');
    expect(task.trigger).toEqual([]);
    await taskService.updateTask(task.id, { description: 'Keep planning' });
    expect((await taskService.getTaskForExecution(task.id))?.cycleStartDate).toBe('2026-09-28');
    await taskService.updateTask(task.id, { cycleStartDate: null });
    expect((await taskService.getTaskForExecution(task.id))?.cycleStartDate).toBeUndefined();
    await expect(taskService.updateTask(task.id, { cycleStartDate: '2026-09-29' })).rejects.toThrow(
      'Monday'
    );
    await expect(taskService.updateTask(task.id, { cycleStartDate: '2026-02-30' })).rejects.toThrow(
      'Monday'
    );
    expect((await taskService.getTaskForExecution(task.id))?.cycleStartDate).toBeUndefined();
    await expect(
      taskService.createTask({
        name: 'Project cannot cycle',
        kind: 'project',
        cycleStartDate: '2026-09-28',
      } as any)
    ).rejects.toThrow('Projects cannot belong to a cycle');
  });

  it('preserves the preallocated task chat on project promotion', async () => {
    const task = await taskService.createTask({
      name: 'Plan onboarding',
      workspaceId: 'ws_one',
    } as any);
    expect(task.chatSessionId).toBeTruthy();
    const project = await taskService.updateTask(task.id, { kind: 'project' });
    expect(project.chatSessionId).toBe(task.chatSessionId);
    expect(
      fs.existsSync(
        path.join(
          tempRoot,
          'agents',
          'root-agent',
          'sessions',
          project.chatSessionId!,
          'session-config.json'
        )
      )
    ).toBe(true);
    expect(
      (await taskService.updateTask(task.id, { description: 'Retain chat' })).chatSessionId
    ).toBe(project.chatSessionId);
    expect((await taskService.openProjectChat(project.id)).chatSessionId).toBe(
      project.chatSessionId
    );
    await expect(taskService.openProjectChat('not-a-project')).rejects.toThrow('Project not found');
  });

  it('reuses one chat allocation for concurrent legacy Project opens', async () => {
    const task = await taskService.createTask({
      name: 'Legacy Project',
      workspaceId: 'ws_one',
    } as any);
    await storageManager.put('tasks', `task:${task.id}`, {
      ...task,
      kind: 'project',
      chatSessionId: undefined,
    });

    const [first, second] = await Promise.all([
      taskService.openProjectChat(task.id),
      taskService.openProjectChat(task.id),
    ]);
    expect(first.chatSessionId).toBeTruthy();
    expect(second.chatSessionId).toBe(first.chatSessionId);
    expect((await taskService.getTaskForExecution(task.id))?.chatSessionId).toBe(
      first.chatSessionId
    );
    expect((await taskService.openProjectChat(task.id)).chatSessionId).toBe(first.chatSessionId);
    expect(
      fs.existsSync(
        path.join(
          tempRoot,
          'agents',
          'root-agent',
          'sessions',
          first.chatSessionId!,
          'session-config.json'
        )
      )
    ).toBe(true);
  });

  it('accepts only a signed external project assertion for an employee-owned task', async () => {
    const employee = await taskService.createTask({
      name: 'Employee child',
      workspaceId: 'ws_one',
    } as any);
    const trustedProject = { id: 'manager-project', workspaceId: 'ws_one' };
    await expect(
      taskService.updateTask(employee.id, { parentTaskId: trustedProject.id }, trustedProject)
    ).rejects.toThrow('Parent task not found');
    const delegated = await taskService.createTask(
      { name: 'Delegated child', workspaceId: 'ws_one' } as any,
      {
        taskId: 'et-0123456789abcdef0123456789abcdef01234567',
        delegatedExecution: {
          role: 'employee',
          managerEmployeeId: 'manager',
          managerDeviceId: 'manager-device',
          managerAgentId: 'manager-agent',
          employeeId: 'employee',
          employeeDeviceId: 'employee-device',
          employeeAgentId: 'employee-agent',
          taskId: 'et-0123456789abcdef0123456789abcdef01234567',
          originSessionId: 'manager-session',
        },
      }
    );
    await expect(
      taskService.updateTask(
        delegated.id,
        { parentTaskId: trustedProject.id },
        { ...trustedProject, workspaceId: 'ws_other' }
      )
    ).rejects.toThrow('Parent task not found');
    expect(
      (
        await taskService.updateTask(
          delegated.id,
          { parentTaskId: trustedProject.id },
          trustedProject
        )
      ).parentTaskId
    ).toBe(trustedProject.id);
  });

  it('invalidates a cached next run when a schedule changes', async () => {
    const firstTrigger = [
      {
        type: 'time',
        frequency: 'daily',
        startDate: '2026-10-01',
        timeOfDay: '09:00',
        timezone: 'America/Los_Angeles',
      },
    ];
    const task = await taskService.createTask({
      name: 'Daily audit',
      trigger: firstTrigger,
    } as any);
    const cached = await taskService.updateTask(task.id, {
      nextRunAt: '2026-10-02T16:00:00.000Z',
    });
    expect(cached.nextRunAt).toBe('2026-10-02T16:00:00.000Z');
    const changed = await taskService.updateTask(task.id, {
      trigger: [{ ...firstTrigger[0], timeOfDay: '10:00' }],
    } as any);
    expect(changed.nextRunAt).toBeUndefined();
    const unchanged = await taskService.updateTask(task.id, {
      nextRunAt: '2026-10-02T17:00:00.000Z',
      trigger: changed.trigger,
    });
    expect(unchanged.nextRunAt).toBe('2026-10-02T17:00:00.000Z');
  });

  it('creates and resolves delegated identities without hydrating managed task snapshots', async () => {
    const workspaceService =
      require('../workspace/workspace-service') as typeof import('../workspace/workspace-service');
    const snapshot = jest
      .spyOn(workspaceService, 'getManagedResourcesSnapshot')
      .mockRejectedValue(new Error('unrelated managed task snapshot is unavailable'));
    const taskId = 'et-0123456789abcdef0123456789abcdef01234567';
    const task = await taskService.createTask(
      {
        name: 'Exact delegated task',
        workspaceId: 'workspace',
        status: 'draft',
        trigger: [],
        sequence: {
          tool: {
            id: 'task-chat-delegated',
            type: 'call-tool',
            config: {
              toolId: 'p1_chat',
              agentId: 'employee-agent',
              arguments: {
                action: 'send_message',
                message: 'Report the result.',
                create_session_id: '{{workflow.sessionId}}',
                await_final_message: true,
              },
            },
          },
        },
      } as any,
      {
        taskId,
        ticketId: 'AGLI-508',
        ticketNumber: 508,
        delegatedExecution: {
          role: 'employee',
          managerEmployeeId: 'manager',
          managerDeviceId: 'manager-device',
          managerAgentId: 'manager-agent',
          employeeId: 'employee',
          employeeDeviceId: 'employee-device',
          employeeAgentId: 'employee-agent',
          taskId,
          originSessionId: 'manager-session',
        },
      }
    );

    expect(task.id).toBe(taskId);
    await expect(taskService.getDelegatedTaskForExecution(taskId)).resolves.toMatchObject({
      id: taskId,
      ticketId: 'AGLI-508',
    });
    expect(snapshot).not.toHaveBeenCalled();
    await expect(
      taskService.createTask({ name: 'Duplicate' } as any, {
        taskId,
        ticketId: 'AGLI-508',
        ticketNumber: 508,
        delegatedExecution: task.delegatedExecution!,
      })
    ).rejects.toThrow('Delegated task identity is invalid or already exists');
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('normalizes legacy completed run statuses to succeeded at the storage boundary', async () => {
    const task = await taskService.createTask({
      name: 'Normalize completed run',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    const runId = 'legacy-completed-run';
    const runsDatabase = `task-runs/${task.id}`;
    await storageManager.put(runsDatabase, `run:${runId}`, {
      id: runId,
      taskId: task.id,
      status: 'completed',
      startedAt: '2026-08-08T16:00:00.000Z',
      chatSessionId: 'session-completed',
      logs: [],
      storageVersion: 2,
    });

    await expect(taskService.getTaskRun(task.id, runId)).resolves.toMatchObject({
      id: runId,
      status: 'succeeded',
    });
    await expect(storageManager.get(runsDatabase, `run:${runId}`)).resolves.toMatchObject({
      status: 'succeeded',
    });
    await expect(
      taskService.recordTaskRun(task.id, {
        id: 'new-invalid-completed-run',
        status: 'completed',
      } as any)
    ).resolves.toMatchObject({ status: 'succeeded' });
  });

  it('records a resumed run under its persisted task owner despite a cross-agent session collision', async () => {
    const task = await taskService.createTask(createEmailTask({ id: 'owner-collision-task' }));
    const sessionId = 'shared-owner-session';
    for (const agentId of ['root-agent', 'other-agent']) {
      const sessionPath = getAgentSessionPath(storageManager, agentId, sessionId, {
        ensureDirectory: true,
      });
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify({ agentId, sessionId })
      );
    }
    const run = {
      id: 'owner-collision-run',
      chatSessionId: sessionId,
      startedAt: '2026-10-03T00:00:00.000Z',
    };
    await taskService.recordTaskRun(task.id, { ...run, status: 'cancelled' });
    await taskService.recordTaskRun(task.id, { ...run, status: 'running' });
    const runs = await taskService.listTaskRuns(task.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ ...run, taskId: task.id, status: 'running' });
  });

  it('rejects a session whose recorded owner conflicts with the persisted task owner before recording a run', async () => {
    const task = await taskService.createTask(createEmailTask({ id: 'owner-conflict-task' }));
    const sessionId = 'conflicting-owner-session';
    const sessionPath = getAgentSessionPath(storageManager, 'root-agent', sessionId, {
      ensureDirectory: true,
    });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ agentId: 'other-agent', sessionId })
    );
    await expect(
      taskService.recordTaskRun(task.id, {
        id: 'owner-conflict-run',
        status: 'running',
        chatSessionId: sessionId,
        actionSnapshot: {
          workflowContext: { results: { chat: { _meta: { agentId: 'other-agent' } } } },
        },
      })
    ).rejects.toThrow('Session ownership conflicts with the requested agent');
    expect(await taskService.listTaskRuns(task.id)).toHaveLength(0);
  });

  it('retains ambiguity rejection when the persisted task has no configured owner', async () => {
    const task = await taskService.createTask({
      name: 'Unowned legacy task',
      status: 'active',
    } as any);
    await storageManager.put('tasks', `task:${task.id}`, { ...task, sequence: undefined });
    const sessionId = 'unowned-shared-session';
    for (const agentId of ['first-agent', 'second-agent']) {
      const sessionPath = getAgentSessionPath(storageManager, agentId, sessionId, {
        ensureDirectory: true,
      });
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify({ agentId, sessionId })
      );
    }
    await expect(
      taskService.recordTaskRun(task.id, {
        id: 'unowned-run',
        status: 'running',
        chatSessionId: sessionId,
      })
    ).rejects.toThrow('Ambiguous session ownership; specify agentId');
    expect(await taskService.listTaskRuns(task.id)).toHaveLength(0);
  });

  it('converges a legacy cancelled durable row after recording successful run truth', async () => {
    const task = await taskService.createTask({
      name: 'Converge successful run',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    const runId = 'legacy-cancelled-durable-run';
    await storageManager.taskRuntime('run.enqueue', {
      id: runId,
      taskId: task.id,
      sessionId: 'session-success',
      triggerKind: 'manual',
      triggerKey: runId,
      priority: 0,
      availableAt: Date.now(),
      enqueuedAt: Date.now(),
    });
    await storageManager.taskRuntime('run.set-state', { runId, state: 'cancelled' });

    await taskService.recordTaskRun(task.id, {
      id: runId,
      taskId: task.id,
      status: 'succeeded',
      startedAt: '2026-08-08T16:00:00.000Z',
      finishedAt: '2026-08-08T16:01:00.000Z',
      chatSessionId: 'session-success',
      logs: [],
    });

    await expect(storageManager.taskRuntime('run.get', { runId })).resolves.toMatchObject({
      id: runId,
      state: 'succeeded',
      session_id: 'session-success',
    });
  });

  it('does not rewrite task timestamps for an identical terminal run record', async () => {
    const task = await taskService.createTask({
      name: 'Idempotent terminal run',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    const terminalRun = {
      id: 'idempotent-terminal-run',
      taskId: task.id,
      status: 'succeeded' as const,
      startedAt: '2026-08-08T16:00:00.000Z',
      finishedAt: '2026-08-08T16:01:00.000Z',
      chatSessionId: 'session-idempotent-terminal-run',
      summary: 'Done once.',
      logs: [],
    };

    await taskService.recordTaskRun(task.id, terminalRun);
    const afterFirstWrite = await taskService.getTask(task.id);
    await taskService.recordTaskRun(task.id, terminalRun);
    const afterSecondWrite = await taskService.getTask(task.id);

    expect(afterSecondWrite?.updatedAt).toBe(afterFirstWrite?.updatedAt);
  });

  it('does not retain the cancelled run detail when the same run resumes', async () => {
    const task = await taskService.createTask({
      name: 'Resume paused verification',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    const run = {
      id: 'resumed-verification-run',
      startedAt: '2026-09-07T10:00:00.000Z',
      chatSessionId: 'resumed-verification-session',
    };
    await taskService.recordTaskRun(task.id, {
      ...run,
      status: 'cancelled',
      finishedAt: '2026-09-07T10:01:00.000Z',
    });
    await taskService.recordTaskRun(task.id, { ...run, status: 'running' });

    const executionTask = await taskService.getTaskForExecution(task.id);
    expect(executionTask?.latestRunStatus).toBe('running');
    expect(executionTask?.latestRun).toBeUndefined();
    const detail = await taskService.getTask(task.id);
    expect(detail?.latestRun).toMatchObject({ id: run.id, status: 'running' });
    expect((detail?.latestRun as { finishedAt?: string } | undefined)?.finishedAt).toBeUndefined();

    // Existing installations can still contain the old hydrated projection.
    await storageManager.put('tasks', `task:${task.id}`, {
      ...executionTask,
      latestRun: { ...run, status: 'cancelled' },
    });
    expect((await taskService.getTaskForLifecycle(task.id))?.latestRun).toBeUndefined();
    expect((await taskService.getTaskForExecution(task.id))?.latestRun).toBeUndefined();
    const fastTasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const fastTask = fastTasks.find(candidate => candidate.id === task.id);
    expect(fastTask?.latestRunStatus).toBe('running');
    expect(fastTask?.latestRun).toBeUndefined();

    // A writer needs the definition, never the hydrated UI detail/list path.
    const detailRead = jest.spyOn(taskService, 'getTask');
    await taskService.recordTaskRun(task.id, {
      ...run,
      status: 'running',
      summary: 'Continue physical verification',
    });
    expect(detailRead).not.toHaveBeenCalled();
    const stored = await storageManager.get('tasks', `task:${task.id}`);
    expect((stored as any).latestRun).toBeUndefined();
  });

  it('limits bundled managed workspace tasks to the current device workspace ids', async () => {
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-managed-workspaces-'));
    writeBundledWorkspace(bundleRoot, {
      directory: 'current-workspace',
      workspaceId: 'ws_managed_current',
      taskId: 'task-current',
    });
    const currentTaskPath = path.join(bundleRoot, 'current-workspace', 'tasks', 'tasks.json');
    const currentTemplates = JSON.parse(fs.readFileSync(currentTaskPath, 'utf8')) as Array<{
      task: Record<string, unknown>;
    }>;
    delete currentTemplates[0].task.createdAt;
    delete currentTemplates[0].task.updatedAt;
    fs.writeFileSync(currentTaskPath, JSON.stringify(currentTemplates, null, 2), 'utf8');
    writeBundledWorkspace(bundleRoot, {
      directory: 'other-workspace',
      workspaceId: 'ws_managed_other',
      taskId: 'task-other',
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_managed_current';

    const tasks = await taskService.listTasks();

    expect(tasks.map(task => task.id)).toEqual(['task-current']);
    expect((tasks[0] as any).managedSource?.workspaceId).toBe('ws_managed_current');
    expect(tasks[0]).toMatchObject({
      createdAt: '1970-01-01T00:00:00.000Z',
      updatedAt: '1970-01-01T00:00:00.000Z',
    });
  });

  it('deduplicates background provider quota refreshes and records live windows', async () => {
    const fetchQuota = jest.spyOn(teamEnergyService, 'fetchTeamEnergySummary').mockResolvedValue({
      poolName: 'Default team pool',
      allocatedLabel: '3 team shares',
      availableShares: 2,
      totalShares: 3,
      fiveHour: {
        label: '5 hour',
        usedPercent: 81,
        remainingLabel: '19% remaining',
        resetAt: '2026-07-26T02:14:11.000Z',
      },
      weekly: {
        label: 'Weekly',
        usedPercent: null,
        remainingLabel: null,
        resetAt: null,
      },
      generatedAt: '2026-07-19T13:40:00.000Z',
    });
    const recordQuota = jest.spyOn(delegatedRepairMonitor, 'recordDelegatedRepairProviderQuota');

    (taskService as any).refreshDelegatedRepairProviderQuota();
    const refreshPromise = (taskService as any).providerQuotaRefreshPromise as Promise<void>;
    (taskService as any).refreshDelegatedRepairProviderQuota();
    await refreshPromise;

    expect(fetchQuota).toHaveBeenCalledTimes(1);
    expect(recordQuota).toHaveBeenCalledWith('codex', [
      expect.objectContaining({ label: '5 hour', usedPercent: 81 }),
      expect.objectContaining({ label: 'Weekly', usedPercent: null }),
    ]);
  });

  it('does not duplicate a stuck task list computation after caller timeouts', async () => {
    jest.useFakeTimers();
    try {
      const computeListTasks = jest
        .spyOn(taskService as any, 'computeListTasks')
        .mockReturnValue(new Promise(() => undefined));

      const firstList = taskService.listTasks().then(
        () => null,
        error => error as Error
      );

      await jest.advanceTimersByTimeAsync(15_000);
      await expect(firstList).resolves.toEqual(
        expect.objectContaining({
          message: expect.stringContaining('Timed out refreshing task list cache'),
        })
      );

      (taskService as any).clearTaskListCache();
      const secondList = taskService.listTasks().then(
        () => null,
        error => error as Error
      );
      await jest.advanceTimersByTimeAsync(15_000);
      await expect(secondList).resolves.toEqual(
        expect.objectContaining({
          message: expect.stringContaining('Timed out refreshing task list cache'),
        })
      );
      expect(computeListTasks).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('bounds concurrent fast run state hydration', async () => {
    let active = 0;
    let maxActive = 0;
    jest.spyOn(taskService as any, 'attachFastRunState').mockImplementation(async (task: any) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active -= 1;
      return task;
    });
    const tasks = Array.from({ length: 24 }, (_, index) => ({ id: `task-${index}` }));

    const hydrated = await (taskService as any).attachFastRunStates(tasks);

    expect(hydrated).toEqual(tasks);
    expect(maxActive).toBe(8);
  });

  it('projects a stale running durable run as terminal when the canonical task is completed', async () => {
    const runningRun = {
      id: 'stale-completed-run',
      taskId: 'completed-task',
      status: 'running',
      startedAt: '2026-07-16T16:27:03.324Z',
      summary: 'Task is still running.',
      logs: [],
    };
    jest
      .spyOn(taskService as any, 'listTaskRunsForCanonicalTaskId')
      .mockResolvedValue([runningRun]);

    const projected = await (taskService as any).attachFastRunState({
      id: 'completed-task',
      name: 'Completed task',
      status: 'completed',
      resolution: 'completed',
      lastRunAt: '2026-07-16T16:34:05.501Z',
    });
    const fullyHydrated = await (taskService as any).attachLatestRun({
      id: 'completed-task',
      name: 'Completed task',
      status: 'completed',
      resolution: 'completed',
      lastRunAt: '2026-07-16T16:34:05.501Z',
    });

    expect(projected.latestRunStatus).toBe('succeeded');
    expect(projected.latestRunFinishedAt).toBe('2026-07-16T16:34:05.501Z');
    expect(fullyHydrated.latestRun.status).toBe('succeeded');
    expect(fullyHydrated.latestRunStatus).toBe('succeeded');
    expect(fullyHydrated.latestRunFinishedAt).toBe('2026-07-16T16:34:05.501Z');
    expect(runningRun.status).toBe('running');
  });

  it('shows a running run only after an explicit task continuation reactivates the task', async () => {
    const task = await taskService.createTask({
      name: 'Explicit continuation',
      status: 'completed',
      resolution: 'completed',
      workspaceId: 'ws_aglit',
    } as any);
    const runningRun = {
      id: 'explicit-continuation-run',
      taskId: task.id,
      status: 'running',
      startedAt: '2026-07-16T16:27:03.324Z',
      logs: [],
    };
    jest
      .spyOn(taskService as any, 'listTaskRunsForCanonicalTaskId')
      .mockResolvedValue([runningRun]);

    const terminalProjection = await (taskService as any).attachFastRunState(task);
    expect(terminalProjection.latestRunStatus).toBe('succeeded');

    const reactivated = await taskService.updateTask(task.id, { status: 'active' });
    const activeProjection = await (taskService as any).attachFastRunState(reactivated);
    expect(activeProjection.status).toBe('active');
    expect(activeProjection.resolution).toBeUndefined();
    expect(activeProjection.latestRunStatus).toBe('running');
  });

  it('persists managed task waiting state and clears it on continuation without editing its source', async () => {
    const taskId = 'managed-standup-continuation';
    const bundleRoot = path.join(tempRoot, 'managed-continuation-workspace');
    writeBundledWorkspace(bundleRoot, {
      directory: 'aglit-workspace', workspaceId: 'ws_aglit', taskId,
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
    invalidateManagedResourcesSnapshotCache(storageManager);
    const sourcePath = path.join(bundleRoot, 'aglit-workspace/tasks/tasks.json');
    const sourceBefore = fs.readFileSync(sourcePath, 'utf8');
    const condition = { taskIds: ['existing-dependency'] };

    await taskService.updateTask(taskId, {
      status: 'paused', nextRunAt: null, chatSessionId: 'existing-standup-chat',
      waitingReason: 'Await existing dependency', waitingResourceKey: 'physical_iphone:phone',
      waitingCondition: condition,
    } as any);
    expect(await taskService.getTask(taskId)).toEqual(expect.objectContaining({
      status: 'paused', chatSessionId: 'existing-standup-chat',
      waitingReason: 'Await existing dependency', waitingCondition: condition,
    }));
    const resumed = await taskService.updateTask(taskId, {
      status: 'active', nextRunAt: null,
      waitingReason: null, waitingResourceKey: null, waitingCondition: null,
    } as any);
    expect(resumed).toEqual(expect.objectContaining({
      status: 'active', chatSessionId: 'existing-standup-chat',
      waitingReason: null, waitingResourceKey: null, waitingCondition: null,
    }));
    expect(await taskService.getTask(taskId)).toEqual(expect.objectContaining({
      status: 'active', waitingCondition: null, chatSessionId: 'existing-standup-chat',
    }));
    const runtimeBefore = await storageManager.get('managed-task-runtime', `runtime:${taskId}`);
    await expect(taskService.updateTask(taskId, {
      description: 'Replace source criteria', waitingReason: 'Forbidden mixed update',
    } as any)).rejects.toThrow('read-only');
    expect(await storageManager.get('managed-task-runtime', `runtime:${taskId}`)).toEqual(runtimeBefore);
    await expect(taskService.updateTask(taskId, {
      status: 'paused', waitingCondition: ['invalid-condition'],
    } as any)).rejects.toThrow('Invalid task waitingCondition');
    expect(await storageManager.get('managed-task-runtime', `runtime:${taskId}`)).toEqual(runtimeBefore);
    expect(fs.readFileSync(sourcePath, 'utf8')).toBe(sourceBefore);
    expect(await storageManager.get('tasks', `task:${taskId}`)).toBeFalsy();
  });

  it('uses the agent name when no team ticket prefix is configured', async () => {
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-agent-ticket-'));
    writeBundledWorkspace(bundleRoot, {
      directory: 'maya-agent',
      workspaceId: 'ws_aglit',
      taskId: 'managed-smoke-task',
      taskIdPrefix: 'WRNG',
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
    invalidateManagedResourcesSnapshotCache(storageManager);

    const task = await taskService.createTask({
      name: 'Agent fallback ticket',
      status: 'active',
      workspaceId: 'ws_aglit',
      sequence: {
        tool: {
          id: 'node-1',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            agentId: 'assistant',
            arguments: { action: 'send_message', message: 'Test' },
          },
        },
      },
    } as any);

    expect((task as any).ticketId).toBe('MAYA-1');
  });

  it('allocates fallback task tickets atomically when no agent is assigned', async () => {
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ticket-workspaces-'));
    writeBundledWorkspace(bundleRoot, {
      directory: 'aglit-workspace',
      workspaceId: 'ws_aglit',
      taskId: 'managed-smoke-task',
      taskIdPrefix: 'AGLE',
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
    invalidateManagedResourcesSnapshotCache(storageManager);

    const tasks = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        taskService.createTask({
          name: `Concurrent task ${index + 1}`,
          status: 'active',
          workspaceId: 'ws_aglit',
        } as any)
      )
    );

    expect(tasks.map(task => (task as any).ticketId).sort()).toEqual([
      'TASK-1',
      'TASK-2',
      'TASK-3',
      'TASK-4',
      'TASK-5',
    ]);
    expect(tasks.map(task => (task as any).ticketNumber).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  it('preserves a Demo Team ticket number and resolves its old label as an alias', async () => {
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-demo-ticket-'));
    writeBundledWorkspace(bundleRoot, {
      directory: 'aglit-workspace',
      workspaceId: 'ws_aglit',
      taskId: 'managed-smoke-task',
      taskIdPrefix: 'AGLI',
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
    invalidateManagedResourcesSnapshotCache(storageManager);
    const teamPrefix = jest
      .spyOn(workspaceService, 'getManagedWorkspaceTeamTicketPrefix')
      .mockResolvedValue('DEMO');
    try {
      const old = createEmailTask({
        id: 'brian-arkansas',
        name: 'Arkansas tax permit portal QA',
        workspaceId: 'ws_aglit',
        ticketId: 'AGLI-10',
        ticketNumber: 10,
        sequence: {
          tool: {
            id: 'node-1',
            type: 'call-tool',
            config: {
              toolId: 'p1_chat',
              agentId: 'aglit-brian-agent',
              arguments: { action: 'send_message', message: 'Test Arkansas' },
            },
          },
        },
      });
      await storageManager.put('tasks', 'task:brian-arkansas', old);
      const updated = await taskService.updateTask(old.id, { description: 'Review proof' });
      expect(updated.ticketId).toBe('DEMO-10');
      expect((updated as any).previousTicketIds).toContain('AGLI-10');
      expect((await taskService.resolveTaskByTicketId('AGLI-10'))?.id).toBe(old.id);
    } finally {
      teamPrefix.mockRestore();
    }
  });

  it('does not reuse a ticket id already claimed under the same prefix by another counter', async () => {
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ticket-prefixes-'));
    writeBundledWorkspace(bundleRoot, {
      directory: 'aglit-workspace',
      workspaceId: 'ws_aglit',
      taskId: 'managed-smoke-task',
      taskIdPrefix: 'AGLE',
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
    invalidateManagedResourcesSnapshotCache(storageManager);

    await storageManager.put('tasks', 'task:foreign-counter-task', {
      id: 'foreign-counter-task',
      name: 'Task created through another workspace counter',
      description: '',
      status: 'active',
      workspaceId: 'ws_other',
      ticketId: 'TASK-41',
      ticketNumber: 41,
      trigger: [],
      sequence: { tool: {} },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const task = await taskService.createTask({
      name: 'Next Agle task',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);

    expect((task as any).ticketId).toBe('TASK-42');
    expect((task as any).ticketNumber).toBe(42);
  });

  it('does not reuse a legacy ticket id when the numeric field was never persisted', async () => {
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-legacy-ticket-prefixes-'));
    writeBundledWorkspace(bundleRoot, {
      directory: 'aglit-workspace',
      workspaceId: 'ws_aglit',
      taskId: 'managed-smoke-task',
      taskIdPrefix: 'AGLE',
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
    invalidateManagedResourcesSnapshotCache(storageManager);

    await storageManager.put('tasks', 'task:legacy-counter-task', {
      id: 'legacy-counter-task',
      name: 'Legacy task missing numeric ticket field',
      description: '',
      status: 'active',
      workspaceId: 'ws_other',
      ticketId: 'TASK-41',
      trigger: [],
      sequence: { tool: {} },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const task = await taskService.createTask({
      name: 'Next Agle task after legacy record',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);

    expect((task as any).ticketId).toBe('TASK-42');
    expect((task as any).ticketNumber).toBe(42);
  });

  it('preserves requested active status when creating a task with the default sequence', async () => {
    const task = await taskService.createTask({
      name: 'Fix mobile employee switch remote-session decrypt state',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);

    expect(task.status).toBe('active');
    expect(task.trigger).toEqual([
      expect.objectContaining({
        type: 'time',
        frequency: 'once',
        runOnNextAvailability: true,
      }),
    ]);

    const persisted = await taskService.getTask(task.id);
    expect(persisted?.status).toBe('active');
    expect((persisted?.trigger?.[0] as any)?.runOnNextAvailability).toBe(true);
  });

  it('normalizes and persists the task notification recipient', async () => {
    const task = await taskService.createTask({
      name: 'Validate tax certificate portals',
      status: 'active',
      workspaceId: 'ws_thrshld',
      requestedByEmail: '  Allen@Aglit.AI  ',
    } as any);

    expect((task as any).requestedByEmail).toBe('allen@aglit.ai');
    expect(((await taskService.getTask(task.id)) as any)?.requestedByEmail).toBe('allen@aglit.ai');
  });
  it('normalizes and persists allowed notification recipients with the requester locked in', async () => {
    const task = await taskService.createTask({
      name: 'Coordinate canary deploy review',
      status: 'active',
      workspaceId: 'ws_aglit',
      requestedByEmail: '  Allen@Aglit.AI  ',
      allowedNotificationRecipientEmails: [
        'allen@aglit.ai',
        ' ALLEN@AGLIT.AI ',
        'allen@aglit.ai',
      ],
    } as any);

    expect((task as any).allowedNotificationRecipientEmails).toEqual([
      'allen@aglit.ai',
      'allen@aglit.ai',
    ]);
    expect(
      ((await taskService.getTask(task.id)) as any)?.allowedNotificationRecipientEmails
    ).toEqual(['allen@aglit.ai', 'allen@aglit.ai']);
  });
  it('rejects explicit notification recipients when the requester is missing', async () => {
    await expect(
      taskService.createTask({
        name: 'Route completion notifications',
        status: 'active',
        workspaceId: 'ws_aglit',
        allowedNotificationRecipientEmails: ['allen@aglit.ai'],
      } as any)
    ).rejects.toThrow(
      'requestedByEmail is required when allowedNotificationRecipientEmails is provided.'
    );
  });

  it('reads a task for execution without hydrating stale run state', async () => {
    const task = await taskService.createTask({
      name: 'Relaunch stalled Iris task',
      status: 'active',
      workspaceId: 'ws_thrshld',
      trigger: [{ type: 'manual' }],
    } as any);
    const attachLatestRun = jest
      .spyOn(taskService as any, 'attachLatestRun')
      .mockRejectedValue(new Error('stale timeline hydration'));

    await expect(taskService.getTaskForExecution(task.id)).resolves.toMatchObject({ id: task.id });
    expect(attachLatestRun).not.toHaveBeenCalled();
  });

  it('keeps a legacy non-executable task addressable for lifecycle updates', async () => {
    const taskId = 'legacy-lifecycle-task';
    const legacyTask = createEmailTask({
      id: taskId,
      workspaceId: 'ws_aglit',
      sequence: { steps: [] },
    });
    await storageManager.put('tasks', `task:${taskId}`, legacyTask);

    await expect(taskService.getTaskForExecution(taskId, 'ws_aglit')).resolves.toBeNull();
    await expect(taskService.getTaskForLifecycle(taskId, 'ws_aglit')).resolves.toMatchObject({
      id: taskId,
      status: 'active',
    });
    await expect(taskService.updateTask(taskId, { status: 'completed' })).resolves.toMatchObject({
      id: taskId,
      status: 'completed',
    });
  });

  it('repairs an auto-generated chat objective from the current task record before execution', async () => {
    const task = await taskService.createTask({
      name: 'Validate mobile notifications',
      description: 'Confirm the physical iPhone receives task progression updates.',
      status: 'active',
      workspaceId: 'ws_aglit',
      trigger: [{ type: 'manual' }],
      sequence: {
        tool: {
          id: 'task-chat-stale-objective',
          type: 'call-tool',
          label: 'Continue task',
          description: 'Send the task objective to the owning agent.',
          config: {
            toolId: 'p1_chat',
            agentId: 'root-agent',
            arguments: {
              action: 'send_message',
              message: 'Push an unrelated old commit.',
              create_session_id: '{{workflow.sessionId}}',
            },
          },
        },
      },
    } as any);

    const executable = await taskService.getTaskForExecution(task.id);

    expect((executable as any)?.sequence.tool.config.arguments.message).toBe(
      'Validate mobile notifications\n\nConfirm the physical iPhone receives task progression updates.'
    );
  });

  it('reads an exact bundled task directly without waiting for a workspace snapshot', async () => {
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-bundled-execution-task-'));
    writeBundledWorkspace(bundleRoot, {
      directory: 'thrshld-ai-aglit-workspace',
      workspaceId: 'ws_thrshld',
      taskId: 'thrshld-tax-smoke',
    });
    const taskFile = path.join(bundleRoot, 'thrshld-ai-aglit-workspace', 'tasks', 'tasks.json');
    const templates = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as Array<{
      task: Record<string, unknown>;
    }>;
    delete templates[0].task.createdAt;
    delete templates[0].task.updatedAt;
    fs.writeFileSync(taskFile, JSON.stringify(templates, null, 2), 'utf8');
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;

    await expect(
      taskService.getTaskForExecution('thrshld-tax-smoke', 'ws_thrshld')
    ).resolves.toMatchObject({
      id: 'thrshld-tax-smoke',
      workspaceId: 'ws_thrshld',
      name: 'thrshld-tax-smoke',
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
  });

  it('preserves bundled workspace scope for an hourly report lookup without a caller override', async () => {
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-hourly-report-scope-'));
    writeBundledWorkspace(bundleRoot, {
      directory: 'manager-workspace',
      workspaceId: 'ws_manager_report',
      taskId: 'manager-hourly-report',
    });
    const taskFile = path.join(bundleRoot, 'manager-workspace', 'tasks', 'tasks.json');
    const templates = JSON.parse(fs.readFileSync(taskFile, 'utf8'));
    templates[0].task.reportHandoffPolicy = 'hourly_persistent_chat';
    templates[0].task.trigger = [
      {
        type: 'time',
        frequency: 'hourly',
        startDate: '2026-10-01',
        timeOfDay: '09:00',
        timezone: 'America/Los_Angeles',
      },
    ];
    fs.writeFileSync(taskFile, JSON.stringify(templates), 'utf8');
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    const provision = jest
      .spyOn(taskService as any, 'provisionManagedHourlyReportChat')
      .mockImplementation(async (task: any) => task);
    await expect(taskService.getTaskForExecution('manager-hourly-report')).resolves.toMatchObject({
      id: 'manager-hourly-report',
      workspaceId: 'ws_manager_report',
      reportHandoffPolicy: 'hourly_persistent_chat',
    });
    expect(provision).toHaveBeenCalledTimes(1);
    provision.mockRestore();
  });

  it('does not overwrite a persisted canonical manager replica with a colliding bundled employee task', async () => {
    const taskId = `et-${'a'.repeat(40)}`;
    const manager = createEmailTask({
      id: taskId,
      workspaceId: 'ws_manager',
      delegatedExecution: {
        role: 'manager',
        taskId,
        managerEmployeeId: 'manager',
        managerDeviceId: 'manager-device',
        managerAgentId: 'manager-agent',
        employeeId: 'employee',
        employeeDeviceId: 'employee-device',
        employeeAgentId: 'employee-agent',
        originSessionId: 'manager-session',
      },
      sequence: {
        tool: {
          id: 'delegate-task',
          type: 'call-tool',
          config: {
            toolId: 'p1_employee',
            agentId: 'manager-agent',
            arguments: { action: 'run', employee_id: 'employee', taskId },
          },
        },
      },
    });
    await storageManager.put('tasks', `task:${taskId}`, manager);
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-delegation-collision-'));
    writeBundledWorkspace(bundleRoot, {
      directory: 'employee-workspace',
      workspaceId: 'ws_employee',
      taskId,
    });
    const taskFile = path.join(bundleRoot, 'employee-workspace', 'tasks', 'tasks.json');
    const templates = JSON.parse(fs.readFileSync(taskFile, 'utf8'));
    templates[0].task.delegatedExecution = { role: 'employee', taskId };
    fs.writeFileSync(taskFile, JSON.stringify(templates), 'utf8');
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;

    expect(
      (await taskService.getTaskForExecution(taskId, 'ws_manager'))?.delegatedExecution?.role
    ).toBe('manager');
    expect(
      (await taskService.getTaskForLifecycle(taskId, 'ws_manager'))?.delegatedExecution?.role
    ).toBe('manager');
    const writes = jest.spyOn(storageManager, 'put');
    expect(await taskService.getTaskForExecution(taskId, 'ws_employee')).toBeNull();
    expect(await taskService.getTaskForLifecycle(taskId, 'ws_employee')).toBeNull();
    expect(
      writes.mock.calls.some(([database, key]) => database === 'tasks' && key === `task:${taskId}`)
    ).toBe(false);
    writes.mockRestore();
    const updated = await taskService.updateTask(taskId, { parentTaskId: null });
    expect(updated.delegatedExecution?.role).toBe('manager');
    expect(
      (await storageManager.get<any>('tasks', `task:${taskId}`))?.delegatedExecution?.role
    ).toBe('manager');

    for (const change of [
      { delegatedExecution: { ...manager.delegatedExecution, role: 'employee' } },
      { delegatedExecution: { ...manager.delegatedExecution, taskId: 'wrong-task' } },
      {
        sequence: {
          ...manager.sequence,
          tool: {
            ...manager.sequence.tool,
            config: {
              ...manager.sequence.tool.config,
              agentId: 'wrong-agent',
            },
          },
        },
      },
      {
        sequence: {
          ...manager.sequence,
          tool: {
            ...manager.sequence.tool,
            config: {
              ...manager.sequence.tool.config,
              arguments: {
                ...manager.sequence.tool.config.arguments,
                employee_id: 'wrong-employee',
              },
            },
          },
        },
      },
      {
        sequence: {
          ...manager.sequence,
          tool: {
            ...manager.sequence.tool,
            config: {
              ...manager.sequence.tool.config,
              arguments: {
                ...manager.sequence.tool.config.arguments,
                action: 'list',
              },
            },
          },
        },
      },
      {
        sequence: {
          ...manager.sequence,
          tool: {
            ...manager.sequence.tool,
            config: {
              ...manager.sequence.tool.config,
              arguments: {
                ...manager.sequence.tool.config.arguments,
                taskId: 'wrong-task',
              },
            },
          },
        },
      },
    ]) {
      await storageManager.put('tasks', `task:${taskId}`, { ...manager, ...change });
      const deniedWrites = jest.spyOn(storageManager, 'put');
      const changedExecution = (change as { delegatedExecution?: { role?: string } })
        .delegatedExecution;
      const validIdentity =
        !changedExecution ||
        (changedExecution.role === 'manager' &&
          (change as { delegatedExecution?: { taskId?: string } }).delegatedExecution?.taskId ===
            taskId);
      if (validIdentity) {
        expect((await taskService.getTaskForLifecycle(taskId, 'ws_manager'))?.name).toBe(
          manager.name
        );
      } else {
        expect(await taskService.getTaskForLifecycle(taskId, 'ws_manager')).toBeNull();
      }
      expect(await taskService.getTaskForExecution(taskId, 'ws_manager')).toBeNull();
      expect(deniedWrites).not.toHaveBeenCalled();
      deniedWrites.mockRestore();
    }
    await storageManager.put('tasks', `task:${taskId}`, {
      ...manager,
      schemaVersion: 0,
      sequence: {
        ...manager.sequence,
        tool: {
          ...manager.sequence.tool,
          config: {
            ...manager.sequence.tool.config,
            arguments: { ...manager.sequence.tool.config.arguments, unknownLegacyField: true },
          },
        },
      },
    });
    const migrationWrites = jest.spyOn(storageManager, 'put');
    expect((await taskService.getTaskForLifecycle(taskId, 'ws_manager'))?.name).toBe(manager.name);
    expect(await taskService.getTaskForExecution(taskId, 'ws_manager')).toBeNull();
    expect(migrationWrites).not.toHaveBeenCalled();
    migrationWrites.mockRestore();
  });

  it('caches immutable bundled tasks until the package generation changes', async () => {
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-bundled-task-cache-'));
    const directory = 'cached-workspace';
    const taskId = 'cached-task';
    writeBundledWorkspace(bundleRoot, {
      directory,
      workspaceId: 'ws_cached',
      taskId,
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_DEPLOY_GENERATION_ID = 'generation-a';
    const taskFile = path.join(bundleRoot, directory, 'tasks', 'tasks.json');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const readFileSync = jest.spyOn(require('fs'), 'readFileSync');

    const first = await taskService.getTaskForExecution(taskId, 'ws_first');
    const readsAfterColdLookup = readFileSync.mock.calls.filter(([filePath]) =>
      String(filePath).endsWith(path.join(directory, 'tasks', 'tasks.json'))
    ).length;
    const second = await taskService.getTaskForExecution(taskId, 'ws_second');
    const readsAfterWarmLookup = readFileSync.mock.calls.filter(([filePath]) =>
      String(filePath).endsWith(path.join(directory, 'tasks', 'tasks.json'))
    ).length;

    expect(first).toMatchObject({ id: taskId, name: taskId, workspaceId: 'ws_first' });
    expect(second).toMatchObject({ id: taskId, name: taskId, workspaceId: 'ws_second' });
    expect(second).not.toBe(first);
    expect(readsAfterColdLookup).toBe(1);
    expect(readsAfterWarmLookup).toBe(readsAfterColdLookup);

    (first as any).sequence.tool.config.arguments.message = 'mutated by caller';
    const warmLookupCount = 250;
    const warmStartedAt = Date.now();
    for (let index = 0; index < warmLookupCount; index += 1) {
      const warm = await taskService.getTaskForExecution(taskId, 'ws_benchmark');
      expect((warm as any).sequence.tool.config.arguments.message).toBe('Process inbound email');
    }
    const warmElapsedMs = Date.now() - warmStartedAt;
    expect(warmElapsedMs).toBeLessThan(5_000);
    expect(
      readFileSync.mock.calls.filter(([filePath]) =>
        String(filePath).endsWith(path.join(directory, 'tasks', 'tasks.json'))
      )
    ).toHaveLength(readsAfterColdLookup);
    console.info(
      `[TaskServiceCacheBenchmark] ${warmLookupCount} warm lookups in ${warmElapsedMs}ms`
    );

    const templates = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as Array<{
      task: { name: string };
    }>;
    templates[0].task.name = 'task from generation b';
    fs.writeFileSync(taskFile, JSON.stringify(templates, null, 2), 'utf8');

    await expect(taskService.getTaskForExecution(taskId, 'ws_cached')).resolves.toMatchObject({
      name: taskId,
    });
    process.env.AGLIT_DEPLOY_GENERATION_ID = 'generation-b';
    await expect(taskService.getTaskForExecution(taskId, 'ws_cached')).resolves.toMatchObject({
      name: 'task from generation b',
      workspaceId: 'ws_cached',
    });
  });

  it('clears completed resolution metadata when a task is reopened', async () => {
    const task = await taskService.createTask({
      name: 'Retry interrupted deployment',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.updateTask(task.id, {
      status: 'completed',
      resolution: 'completed',
      resolutionNote: 'Previously reported complete.',
    } as any);

    const reopened = await taskService.updateTask(task.id, { status: 'active' });

    expect(reopened.status).toBe('active');
    expect((reopened as any).resolution).toBeUndefined();
    expect((reopened as any).resolutionNote).toBeUndefined();
    const persisted = await taskService.getTask(task.id);
    expect((persisted as any)?.resolution).toBeUndefined();
    expect((persisted as any)?.resolutionNote).toBeUndefined();
  });

  it('does not infer the default placeholder prompt as a task title', () => {
    expect(
      (taskService as any).buildChatTaskTitleFromMessage(
        'Describe the task that should be performed.'
      )
    ).toBeUndefined();
  });

  it('keeps a chat-session task sequence scoped to the owning agent', async () => {
    await taskService.ensureTaskForChatSession({
      sessionId: 'agle-owned-chat-session',
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
      workspaceId: 'ws_aglit',
      title: 'Restore mobile new-chat stream',
    });

    const task = (await taskService.resolveTaskBySessionId('agle-owned-chat-session')) as any;
    expect(task.sequence.tool.config.agentId).toBe('aglit-agle-agent');
    expect(task.sequence.tool.config.arguments.message).toBe('Restore mobile new-chat stream');
    expect(task.sequence.tool.config.arguments.message).not.toBe(
      'Describe the task that should be performed.'
    );
  });

  it('links scheduler-created chat sessions to the source task instead of creating a duplicate task', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'scheduled-chat-session',
      name: 'Fix focused live stream selection',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);

    const metadata = await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'scheduled-chat-session',
      agentId: 'aglit-agle-agent',
      workspaceId: 'ws_aglit',
      title: 'Fix focused live stream selection',
    });

    expect(metadata).toEqual(
      expect.objectContaining({
        taskId: sourceTask.id,
        ticketId: (sourceTask as any).ticketId,
        workspaceId: 'ws_aglit',
      })
    );

    const updatedTask = await taskService.getTask(sourceTask.id);
    expect((updatedTask as any)?.chatSessionId).toBe('scheduled-chat-session');
    expect((updatedTask as any)?.sequence.tool.config.agentId).toBe('aglit-agle-agent');
    expect((updatedTask as any)?.sequence.tool.config.arguments.message).toBe(
      'Fix focused live stream selection'
    );
    const tasks = await taskService.listTasks();
    expect(
      tasks.filter(task => (task as any).chatSessionId === 'scheduled-chat-session')
    ).toHaveLength(1);
  });

  it('completes a linked chat task on final response and reopens it on new user input', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'tracked-chat-lifecycle-session',
      name: 'Fix tracked chat lifecycle',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'tracked-chat-lifecycle-session',
      agentId: 'root-agent',
      workspaceId: 'ws_aglit',
      title: 'Fix tracked chat lifecycle',
    });

    const completed = await taskService.syncChatSessionTaskMetadata(
      'tracked-chat-lifecycle-session',
      {
        latestUpdate: 'The fix is deployed and verified.',
        status: 'completed',
        resolution: 'completed',
        resolutionNote: 'Completed when the tracked chat responded to the user.',
      }
    );

    expect(completed).toEqual(
      expect.objectContaining({
        status: 'completed',
        resolution: 'completed',
        resolutionNote: 'Completed when the tracked chat responded to the user.',
        description: 'The fix is deployed and verified.',
      })
    );

    const reopened = await taskService.syncChatSessionTaskMetadata(
      'tracked-chat-lifecycle-session',
      {
        latestUpdate: 'Please make one follow-up adjustment.',
        status: 'active',
        resolution: null,
        resolutionNote: null,
      }
    );

    expect(reopened).toEqual(
      expect.objectContaining({
        status: 'active',
        description: 'The fix is deployed and verified.',
      })
    );
    expect((reopened as any)?.resolution).toBeUndefined();
    expect((reopened as any)?.resolutionNote).toBeUndefined();
  });

  it('preserves an explicit task objective when chat progress text changes', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'explicit-objective-session',
      name: 'Preserve managed rollover safety',
      description: 'Require healthy main, remote, capture, identity, and public alias gates.',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'explicit-objective-session',
      agentId: 'aglit-agle-agent',
      workspaceId: 'ws_aglit',
      title: 'Temporary provider checkpoint',
    });

    const updated = await taskService.syncChatSessionTaskMetadata('explicit-objective-session', {
      title: 'Unrelated chat title',
      latestUpdate: 'Still waiting for the provider to drain.',
      status: 'active',
    });

    expect(updated).toEqual(
      expect.objectContaining({
        name: 'Preserve managed rollover safety',
        description: 'Require healthy main, remote, capture, identity, and public alias gates.',
      })
    );
  });

  it('atomically completes the linked task on the exact respond_to_user handoff', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'tracked-chat-response-session',
      name: 'Fix tracked chat completion semantics',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'tracked-chat-response-session',
      agentId: 'root-agent',
      workspaceId: 'ws_aglit',
      title: 'Fix tracked chat completion semantics',
    });

    const updated = await taskService.applyChatSessionTaskLifecycleEvent(
      'tracked-chat-response-session',
      'respond_to_user',
      'USB authorization is still required.'
    );

    expect(updated).toEqual(
      expect.objectContaining({
        status: 'completed',
        resolution: 'completed',
        resolutionNote: 'USB authorization is still required.',
        description: 'USB authorization is still required.',
      })
    );
  });

  it('keeps an email-triggered task active after the agent replies', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'email-response-session',
      name: 'Handle Milly email',
      status: 'active',
      workspaceId: 'ws_aglit',
      trigger: [
        {
          type: 'email',
          provider: 'gmail',
          mailbox: 'allen@aglit.ai',
          to: 'milly@aglit.ai',
        },
      ],
    } as any);
    await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'email-response-session',
      agentId: 'aglit-milly-agent',
      workspaceId: 'ws_aglit',
      title: sourceTask.name,
    });

    const updated = await taskService.applyChatSessionTaskLifecycleEvent(
      'email-response-session',
      'respond_to_user',
      'Received and acknowledged — Milly'
    );

    expect(updated?.status).toBe('active');
    expect(updated?.resolution).toBeUndefined();
  });

  it('does not reopen a completed task for an ordinary chat follow-up', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'completed-chat-follow-up-session',
      name: 'Keep terminal chat task closed',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'completed-chat-follow-up-session',
      agentId: 'aglit-agle-agent',
      workspaceId: 'ws_aglit',
      title: sourceTask.name,
    });
    await taskService.applyChatSessionTaskLifecycleEvent(
      'completed-chat-follow-up-session',
      'respond_to_user',
      'The original work is complete.'
    );

    const updated = await taskService.applyChatSessionTaskLifecycleEvent(
      'completed-chat-follow-up-session',
      'user_message',
      'Acknowledge this continuation without resuming the task.'
    );

    expect(updated).toEqual(
      expect.objectContaining({
        status: 'completed',
        resolution: 'completed',
      })
    );
  });

  it('reopens a terminal chat task for an explicit resumed provider turn', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'explicit-resumed-chat-session',
      name: 'Continue the original Codex session',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'explicit-resumed-chat-session',
      agentId: 'aglit-agle-agent',
      workspaceId: 'ws_aglit',
      title: sourceTask.name,
    });
    await taskService.applyChatSessionTaskLifecycleEvent(
      'explicit-resumed-chat-session',
      'respond_to_user',
      'The first turn is complete.'
    );

    const updated = await taskService.applyChatSessionTaskLifecycleEvent(
      'explicit-resumed-chat-session',
      'session_resumed',
      'Continue the same Codex session.'
    );

    expect(updated).toEqual(
      expect.objectContaining({
        status: 'active',
      })
    );
    expect((updated as any)?.waitingReason).toBeUndefined();
    expect((updated as any)?.resolution).toBeUndefined();
    expect((updated as any)?.resolutionNote).toBeUndefined();
  });

  it.each([
    ['todo_added', 'The agent added unfinished work to this task.'],
    ['approval_requested', 'Waiting for approval: Deploy Mac canary'],
  ] as const)(
    'reopens a terminal chat task when %s proves work is still unfinished',
    async (event, latestUpdate) => {
      const sessionId = `reactivate-completed-task-${event}`;
      const sourceTask = await taskService.createTask({
        chatSessionId: sessionId,
        name: 'Finish the corrected browser-control task',
        status: 'active',
        workspaceId: 'ws_aglit',
      } as any);
      await taskService.ensureTaskForChatSession({
        taskId: sourceTask.id,
        sessionId,
        agentId: 'aglit-agle-agent',
        workspaceId: 'ws_aglit',
        title: sourceTask.name,
      });
      await taskService.applyChatSessionTaskLifecycleEvent(
        sessionId,
        'respond_to_user',
        'The earlier response incorrectly completed the task.'
      );

      const updated = await taskService.applyChatSessionTaskLifecycleEvent(
        sessionId,
        event,
        latestUpdate
      );

      expect(updated).toEqual(
        expect.objectContaining({
          status: 'active',
        })
      );
      expect((updated as any)?.waitingReason).toBeUndefined();
      expect((updated as any)?.resolution).toBeUndefined();
      expect((updated as any)?.resolutionNote).toBeUndefined();
    }
  );

  it('pauses a chat task when clarification is requested', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'clarification-chat-session',
      name: 'Wait for deployment scope',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'clarification-chat-session',
      agentId: 'aglit-agle-agent',
      workspaceId: 'ws_aglit',
      title: sourceTask.name,
    });

    const updated = await taskService.applyChatSessionTaskLifecycleEvent(
      'clarification-chat-session',
      'request_clarification',
      'Which managed device should receive the rollout?'
    );

    expect(updated).toEqual(
      expect.objectContaining({
        status: 'paused',
        waitingReason: 'Which managed device should receive the rollout?',
      })
    );
    expect((updated as any)?.resolution).toBeUndefined();
    expect((updated as any)?.resolutionNote).toBeUndefined();
  });

  it('closes a manually stopped chat-session task as cancelled instead of leaving it active', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'manually-stopped-chat-session',
      name: 'Run bounded native search probe',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'manually-stopped-chat-session',
      agentId: 'aglit-agle-agent',
      workspaceId: 'ws_aglit',
      title: 'Run bounded native search probe',
    });

    const updated = await taskService.applyChatSessionTaskLifecycleEvent(
      'manually-stopped-chat-session',
      'session_stopped',
      'Session stopped during production incident recovery.'
    );

    expect(updated).toEqual(
      expect.objectContaining({
        status: 'completed',
        resolution: 'cancelled',
        resolutionNote: 'Session stopped during production incident recovery.',
      })
    );
  });
  it('preserves a paused task when provider teardown reports session stopped', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'paused-provider-session',
      name: 'Verify physical stream control',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'paused-provider-session',
      agentId: 'aglit-agle-agent',
      workspaceId: 'ws_aglit',
      title: sourceTask.name,
    });
    await taskService.updateTask(sourceTask.id, { status: 'paused' });

    const updated = await taskService.applyChatSessionTaskLifecycleEvent(
      'paused-provider-session',
      'session_stopped',
      'Session stopped by user before completion.'
    );

    expect(updated?.status).toBe('paused');
    const persisted = await taskService.getTask(sourceTask.id);
    expect(persisted?.status).toBe('paused');
    expect(persisted?.resolution).toBeUndefined();
  });

  it('does not apply session lifecycle events when several tasks share the session', async () => {
    const first = await taskService.createTask({
      name: 'First shared-session objective',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    const second = await taskService.createTask({
      name: 'Second shared-session objective',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    for (const task of [first, second]) {
      await taskService.ensureTaskForChatSession({
        taskId: task.id,
        sessionId: 'shared-native-session',
        agentId: 'aglit-agle-agent',
        workspaceId: 'ws_aglit',
        title: task.name,
      });
    }

    const updated = await taskService.applyChatSessionTaskLifecycleEvent(
      'shared-native-session',
      'session_stopped',
      'Only one objective was stopped.'
    );

    expect(updated).toBeNull();
    expect((await taskService.getTask(first.id))?.status).toBe('active');
    expect((await taskService.getTask(second.id))?.status).toBe('active');
  });

  it('uses the durable task binding when several tasks share the session', async () => {
    const first = await taskService.createTask({
      name: 'Historical shared-session objective',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    const current = await taskService.createTask({
      name: 'Current shared-session objective',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    for (const task of [first, current]) {
      await taskService.ensureTaskForChatSession({
        taskId: task.id,
        sessionId: 'durably-bound-shared-session',
        agentId: 'aglit-agle-agent',
        workspaceId: 'ws_aglit',
        title: task.name,
      });
    }
    const sessionDir = path.join(tempRoot, 'sessions', 'durably-bound-shared-session');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify({ taskId: current.id }),
      'utf8'
    );

    const resolved = await taskService.resolveTaskBySessionId('durably-bound-shared-session');
    const completed = await taskService.applyChatSessionTaskLifecycleEvent(
      'durably-bound-shared-session',
      'session_stopped',
      'Current objective stopped.'
    );

    expect(resolved?.id).toBe(current.id);
    expect(completed?.id).toBe(current.id);
    expect(completed?.status).toBe('completed');
    expect((completed as any)?.resolution).toBe('cancelled');
    expect((await taskService.getTask(first.id))?.status).toBe('active');
  });

  it('uses the durable task binding when the task has no direct chat-session field', async () => {
    const task = await taskService.createTask({
      name: 'Scheduled task run objective',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    const sessionDir = path.join(tempRoot, 'sessions', 'scheduled-task-run-session');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify({ taskId: task.id }),
      'utf8'
    );

    const completed = await taskService.applyChatSessionTaskLifecycleEvent(
      'scheduled-task-run-session',
      'respond_to_user',
      'Scheduled task run completed.'
    );

    expect(completed?.id).toBe(task.id);
    expect(completed?.status).toBe('completed');
    expect((completed as any)?.resolution).toBe('completed');
    expect((await taskService.getTask(task.id))?.status).toBe('completed');
  });

  it('keeps ordinary list and get reads free of storage mutations and sync log writes', async () => {
    const task = await taskService.createTask({
      name: 'Read-only lifecycle projection',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    const putSpy = jest.spyOn(storageManager, 'put');
    const deleteSpy = jest.spyOn(storageManager, 'delete');
    process.env.AGLIT_TASK_SERVICE_DEBUG_LOG = '1';
    process.env.AGLIT_USER_DATA_PATH = tempRoot;
    try {
      const listed = await taskService.listTasks();
      const detail = await taskService.getTask(task.id);
      expect(listed.some(candidate => candidate.id === task.id)).toBe(true);
      expect(detail?.id).toBe(task.id);
      expect(putSpy).not.toHaveBeenCalled();
      expect(deleteSpy).not.toHaveBeenCalled();
      const source = fs.readFileSync(require.resolve('./task-service'), 'utf8');
      const loggerSource = source.slice(
        source.indexOf('function appendTaskServiceDebugLog'),
        source.indexOf('type ManagedTaskRuntimeState')
      );
      expect(loggerSource).not.toMatch(/\b(?:mkdirSync|appendFileSync|writeFileSync)\b/);
    } finally {
      delete process.env.AGLIT_TASK_SERVICE_DEBUG_LOG;
      delete process.env.AGLIT_USER_DATA_PATH;
      putSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it('checkpoints legacy task migration in bounded batches', async () => {
    const now = new Date().toISOString();
    for (let index = 0; index < 25; index += 1) {
      const id = `legacy-${String(index).padStart(2, '0')}`;
      await storageManager.put('tasks', id, {
        id,
        name: id,
        status: 'active',
        trigger: [],
        sequence: { tool: { id: 'node', type: 'call-tool', config: { toolId: 'p1_chat' } } },
        createdAt: now,
        updatedAt: now,
      } as any);
    }

    await taskService.runTaskTruthReconciliationMaintenance({ limit: 10 });
    expect((await storageManager.list('tasks', 'task:legacy-')).length).toBe(10);
    expect(await storageManager.get<any>('task-maintenance', 'truth-reconciliation:v7')).toEqual(
      expect.objectContaining({ legacyProcessed: 10 })
    );

    await taskService.runTaskTruthReconciliationMaintenance({ limit: 10 });
    expect((await storageManager.list('tasks', 'task:legacy-')).length).toBe(20);
    expect(await storageManager.get<any>('task-maintenance', 'truth-reconciliation:v7')).toEqual(
      expect.objectContaining({ legacyProcessed: 20 })
    );

    await taskService.runTaskTruthReconciliationMaintenance({ limit: 10 });
    expect((await storageManager.list('tasks', 'task:legacy-')).length).toBe(25);
    expect(await storageManager.get<any>('task-maintenance', 'truth-reconciliation:v7')).toEqual(
      expect.objectContaining({
        legacyProcessed: 25,
        legacyCompletedAt: expect.any(String),
      })
    );
  });

  it('checkpoints orphan runtime pruning in bounded batches', async () => {
    await storageManager.put('task-maintenance', 'truth-reconciliation:v7', {
      version: 3,
      legacyCompletedAt: new Date().toISOString(),
    });
    for (let index = 0; index < 25; index += 1) {
      await storageManager.put('managed-task-runtime', `runtime:orphan-${index}`, {
        updatedAt: new Date().toISOString(),
      });
    }

    await taskService.runTaskTruthReconciliationMaintenance({ limit: 10 });
    expect((await storageManager.list('managed-task-runtime', 'runtime:')).length).toBe(15);
    expect(await storageManager.get<any>('task-maintenance', 'truth-reconciliation:v7')).toEqual(
      expect.objectContaining({ runtimeProcessed: 10 })
    );

    await taskService.runTaskTruthReconciliationMaintenance({ limit: 10 });
    expect((await storageManager.list('managed-task-runtime', 'runtime:')).length).toBe(5);
    expect(await storageManager.get<any>('task-maintenance', 'truth-reconciliation:v7')).toEqual(
      expect.objectContaining({ runtimeProcessed: 20 })
    );

    await taskService.runTaskTruthReconciliationMaintenance({ limit: 10 });
    expect(await storageManager.list('managed-task-runtime', 'runtime:')).toHaveLength(0);
    expect(await storageManager.get<any>('task-maintenance', 'truth-reconciliation:v7')).toEqual(
      expect.objectContaining({
        runtimeProcessed: 25,
        runtimePrunedAt: expect.any(String),
      })
    );
  });

  it('reopens code-backed managed task runs with unresolved agent-scoped todos', async () => {
    const taskId = 'managed-unresolved-task';
    const sessionId = 'task-managed-unresolved-task-existing-run';
    const bundleRoot = path.join(tempRoot, 'managed-truth-workspaces');
    writeBundledWorkspace(bundleRoot, {
      directory: 'aglit-workspace',
      workspaceId: 'ws_aglit',
      taskId,
      taskIdPrefix: 'AGLE',
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
    invalidateManagedResourcesSnapshotCache(storageManager);
    await taskService.updateTask(taskId, { status: 'active' });
    await storageManager.put('managed-task-runtime', `runtime:${taskId}`, {
      status: 'active',
      updatedAt: new Date().toISOString(),
    });

    const sessionDir = path.join(tempRoot, 'agents', 'assistant', 'sessions', sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'todo-list.json'),
      JSON.stringify({ items: [{ id: 'todo-pending', type: 'todo', status: 'pending' }] }),
      'utf8'
    );
    await taskService.recordTaskRun(taskId, {
      id: 'managed-existing-run',
      taskId,
      chatSessionId: sessionId,
      status: 'succeeded',
      startedAt: '2026-08-03T17:18:24.259Z',
      finishedAt: '2026-08-03T18:46:09.225Z',
      summary: 'Closed its provider turn with unresolved todos.',
      actionSnapshot: {
        workflowContext: {
          nodes: {
            chat: {
              result: {
                _meta: {
                  agentId: 'assistant',
                  sessionId,
                  awaitFinalMessageBlockedByUnresolvedTodos: true,
                },
              },
            },
          },
        },
      },
    } as any);

    const beforeMaintenance = await taskService.getTask(taskId);
    expect(beforeMaintenance).toEqual(
      expect.objectContaining({
        id: taskId,
        status: 'active',
        latestRunStatus: 'succeeded',
        todoSummary: expect.objectContaining({ allResolved: false }),
      })
    );

    let maintenance = { processed: 0, reconciled: 0, completed: false };
    for (let pass = 0; pass < 10 && !maintenance.completed; pass += 1) {
      const result = await taskService.runTaskTruthReconciliationMaintenance({ limit: 10 });
      maintenance = {
        processed: maintenance.processed + result.processed,
        reconciled: maintenance.reconciled + result.reconciled,
        completed: result.completed,
      };
    }
    const [run] = await taskService.listTaskRuns(taskId);

    expect(maintenance).toEqual(
      expect.objectContaining({ processed: 1, reconciled: 1, completed: true })
    );
    expect(run).toEqual(
      expect.objectContaining({
        id: 'managed-existing-run',
        status: 'running',
        summary: 'Task "managed-unresolved-task" is recovering its unresolved todos.',
      })
    );
    expect(run.finishedAt).toBeUndefined();
  }, 30_000);

  it('backfills every running run whose workflow already ended in failure', async () => {
    const task = await taskService.createTask({
      name: 'Reconcile terminal workflow failures',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    for (const [index, finishedAt] of [
      '2026-07-23T02:35:07.229Z',
      '2026-07-23T04:25:20.765Z',
    ].entries()) {
      await taskService.recordTaskRun(task.id, {
        id: `terminal-failure-run-${index}`,
        status: 'running',
        startedAt: '2026-07-23T02:23:05.661Z',
        actionSnapshot: {
          workflowContext: {
            nodes: {
              chat: {
                id: 'chat',
                status: 'failed',
                finishedAt,
                metadata: {
                  chatAwaitFinalMessageTimedOut: true,
                },
              },
            },
          },
        },
      } as any);
    }

    const firstPass = await taskService.runTaskTruthReconciliationMaintenance({ limit: 10 });
    const runs = await taskService.listTaskRuns(task.id);

    expect(firstPass.reconciled).toBe(2);
    expect(runs).toHaveLength(2);
    expect(runs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'terminal-failure-run-0',
          status: 'failed',
          finishedAt: '2026-07-23T02:35:07.229Z',
        }),
        expect.objectContaining({
          id: 'terminal-failure-run-1',
          status: 'failed',
          finishedAt: '2026-07-23T04:25:20.765Z',
        }),
      ])
    );

    const secondPass = await taskService.runTaskTruthReconciliationMaintenance({ limit: 10 });
    expect(secondPass.reconciled).toBe(0);
  });

  it('never reopens a completed task during checkpointed maintenance', async () => {
    const task = await taskService.createTask({
      name: 'Reconcile failed completion',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.recordTaskRun(task.id, {
      id: 'failed-reconciliation-run',
      status: 'failed',
      startedAt: '2026-07-22T10:00:00.000Z',
      finishedAt: '2026-07-22T10:01:00.000Z',
      errorDetails: 'Every requested tool call failed.',
    });
    await taskService.updateTask(task.id, {
      status: 'completed',
      resolution: 'completed',
      resolutionNote: 'Incorrect legacy completion.',
    } as any);

    const beforeMaintenance = (await taskService.listTasks()).find(
      candidate => candidate.id === task.id
    );
    expect(beforeMaintenance?.status).toBe('completed');

    const maintenance = await taskService.runTaskTruthReconciliationMaintenance();
    const reconciled = (await taskService.listTasks()).find(candidate => candidate.id === task.id);

    expect(maintenance.reconciled).toBe(0);
    expect(reconciled).toEqual(
      expect.objectContaining({
        status: 'completed',
        latestRunStatus: 'failed',
      })
    );
    expect((reconciled as any)?.resolution).toBe('completed');
    expect((reconciled as any)?.lifecycleReconciliationHistory).toBeUndefined();
    const persisted = await storageManager.get<any>('tasks', `task:${task.id}`);
    expect(persisted).toEqual(
      expect.objectContaining({
        status: 'completed',
        resolution: 'completed',
      })
    );
  });

  it('preserves completed chat tasks after a reconciled late respond_to_user handoff', async () => {
    const task = await taskService.createTask({
      name: 'Late canonical handoff',
      status: 'active',
      source: 'chat-session',
      workspaceId: 'ws_aglit',
    } as any);
    await taskService.recordTaskRun(task.id, {
      id: 'late-terminal-handoff-run',
      status: 'succeeded',
      startedAt: '2026-07-22T10:00:00.000Z',
      finishedAt: '2026-07-22T10:01:00.000Z',
      summary: 'Reached respond_to_user after the initial await window.',
      actionSnapshot: {
        workflowContext: {
          nodes: {
            'chat-node': {
              status: 'succeeded',
              result: {
                isError: false,
                _meta: {
                  completionMode: 'finalized',
                  awaitFinalMessageBlockedByUnresolvedTodos: true,
                  lateTerminalHandoffAction: 'respond_to_user',
                },
              },
            },
          },
        },
      },
    });
    await taskService.updateTask(task.id, {
      status: 'completed',
      resolution: 'completed',
      resolutionNote: 'Production proof persisted.',
    } as any);

    const maintenance = await taskService.runTaskTruthReconciliationMaintenance();
    const persisted = await storageManager.get<any>('tasks', `task:${task.id}`);

    expect(maintenance.reconciled).toBe(0);
    expect(persisted).toEqual(
      expect.objectContaining({
        status: 'completed',
        resolution: 'completed',
      })
    );
    expect(persisted.lifecycleReconciliationHistory).toBeUndefined();
  });

  it('preserves a valid public task id when a chat task is repaired into a workspace scope', async () => {
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ticket-repair-workspaces-'));
    writeBundledWorkspace(bundleRoot, {
      directory: 'aglit-workspace',
      workspaceId: 'ws_aglit',
      taskId: 'managed-smoke-task',
      taskIdPrefix: 'AGLE',
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
    invalidateManagedResourcesSnapshotCache(storageManager);

    const sourceTask = await taskService.createTask({
      chatSessionId: 'repaired-aglit-chat-session',
      name: 'Debug mobile app',
      status: 'active',
    } as any);
    expect((sourceTask as any).ticketId).toBe('TASK-1');

    const metadata = await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'repaired-aglit-chat-session',
      agentId: 'aglit-agle-agent',
      workspaceId: 'ws_aglit',
      title: 'Debug mobile app',
    });

    expect(metadata).toEqual(
      expect.objectContaining({
        taskId: sourceTask.id,
        ticketId: 'TASK-1',
        ticketNumber: 1,
        workspaceId: 'ws_aglit',
      })
    );

    const repairedTask = (await taskService.getTask(sourceTask.id)) as any;
    expect(repairedTask.ticketId).toBe('TASK-1');
    expect(repairedTask.ticketNumber).toBe(1);
    expect(repairedTask.previousTicketIds).toBeUndefined();
    await expect(taskService.resolveTaskByTicketId('TASK-1', 'ws_aglit')).resolves.toEqual(
      expect.objectContaining({ id: sourceTask.id, ticketId: 'TASK-1' })
    );
  });

  it('preserves an existing ticket when managed workspace metadata is temporarily unavailable', async () => {
    const sourceTask = await taskService.createTask({
      chatSessionId: 'stable-ticket-chat-session',
      name: 'Preserve stable workspace ticket',
      status: 'active',
    } as any);
    await storageManager.put('tasks', `task:${sourceTask.id}`, {
      ...sourceTask,
      workspaceId: 'ws_temporarily_unavailable',
      ticketId: 'AGLE-41',
      ticketNumber: 41,
    } as any);

    const metadata = await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'stable-ticket-chat-session',
      agentId: 'aglit-agle-agent',
      workspaceId: 'ws_temporarily_unavailable',
      title: 'Preserve stable workspace ticket',
    });

    expect(metadata).toEqual(
      expect.objectContaining({
        taskId: sourceTask.id,
        ticketId: 'AGLE-41',
        ticketNumber: 41,
      })
    );
    await expect(taskService.getTask(sourceTask.id)).resolves.toEqual(
      expect.objectContaining({ ticketId: 'AGLE-41', ticketNumber: 41 })
    );
  });

  it('reissues malformed tickets when a chat task is repaired into a workspace scope', async () => {
    const bundleRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'aglit-malformed-ticket-repair-workspaces-')
    );
    writeBundledWorkspace(bundleRoot, {
      directory: 'aglit-workspace',
      workspaceId: 'ws_aglit',
      taskId: 'managed-smoke-task',
      taskIdPrefix: 'AGLE',
    });
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'ws_aglit';
    invalidateManagedResourcesSnapshotCache(storageManager);

    const sourceTask = await taskService.createTask({
      chatSessionId: 'malformed-ticket-repaired-aglit-chat-session',
      name: 'Debug malformed ticket repair',
      status: 'active',
    } as any);
    await storageManager.put('tasks', `task:${sourceTask.id}`, {
      ...sourceTask,
      ticketId: 'send+message_2',
      ticketNumber: 1,
    } as any);

    const metadata = await taskService.ensureTaskForChatSession({
      taskId: sourceTask.id,
      sessionId: 'malformed-ticket-repaired-aglit-chat-session',
      agentId: 'aglit-agle-agent',
      workspaceId: 'ws_aglit',
      title: 'Debug malformed ticket repair',
    });

    expect(metadata).toEqual(
      expect.objectContaining({
        taskId: sourceTask.id,
        ticketId: 'AGLE-1',
        ticketNumber: 1,
        workspaceId: 'ws_aglit',
      })
    );

    const repairedTask = (await taskService.getTask(sourceTask.id)) as any;
    expect(repairedTask.ticketId).toBe('AGLE-1');
    expect(repairedTask.previousTicketIds).toEqual(['send+message_2']);
  });

  it('does not promote a draft task from chat timeline activity during list reads', async () => {
    const timelineDir = path.join(tempRoot, 'sessions', 'delegated-chat-session', 'timeline');
    fs.mkdirSync(timelineDir, { recursive: true });
    fs.writeFileSync(
      path.join(timelineDir, 'chunk-000000.jsonl'),
      `${JSON.stringify({
        role: 'user',
        content: 'Continue delegated Agle repair',
        timestamp: '2026-06-24T00:15:11.525Z',
      })}\n`,
      'utf8'
    );
    const task = await taskService.createTask({
      name: 'Continue delegated Agle repair',
      status: 'draft',
      workspaceId: 'ws_aglit',
      chatSessionId: 'delegated-chat-session',
    } as any);

    await storageManager.put('tasks', `task:${task.id}`, {
      ...task,
      status: 'draft',
      trigger: [],
    });

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: false,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;
    const persisted = (await storageManager.get('tasks', `task:${task.id}`)) as any;

    expect(normalized.status).toBe('draft');
    expect(normalized.chatSessionId).toBe('delegated-chat-session');
    expect(persisted.status).toBe('draft');
  });

  it('keeps durable succeeded run state despite newer agent-scoped session activity', async () => {
    const sessionId = 'agle-queued-launch-session';
    const timelineDir = path.join(
      tempRoot,
      'agents',
      'aglit-agle-agent',
      'sessions',
      sessionId,
      'timeline'
    );
    fs.mkdirSync(timelineDir, { recursive: true });
    fs.writeFileSync(
      path.join(timelineDir, 'chunk-000000.jsonl'),
      `${JSON.stringify({
        role: 'assistant',
        content: 'I am still validating the delegated task and have not finished all gates yet.',
        timestamp: '2026-07-01T15:05:36.889Z',
      })}\n`,
      'utf8'
    );

    const task = await taskService.createTask({
      name: 'P0 delegated stream repair',
      status: 'active',
      workspaceId: 'ws_aglit',
      chatSessionId: sessionId,
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-30',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
        },
      ],
    } as any);
    await taskService.recordTaskRun(task.id, {
      id: 'queued-launch-run',
      taskId: task.id,
      status: 'succeeded',
      startedAt: '2026-06-30T23:51:12.730Z',
      finishedAt: '2026-06-30T23:51:14.792Z',
      summary: 'Executed 1 workflow node successfully.',
      actionSnapshot: {
        workflowContext: {
          taskId: task.id,
          taskName: task.name,
          runId: 'queued-launch-run',
          sessionId: 'queued-launch-run',
          trigger: task.trigger,
          triggerSource: 'manual',
          results: {
            node: {
              isError: false,
              content: [{ type: 'text', text: `Chat request queued. Session ID: ${sessionId}` }],
              _meta: {
                agentId: 'aglit-agle-agent',
                sessionId,
                completionMode: 'queued',
              },
            },
          },
          nodes: {
            node: {
              type: 'call-tool',
              status: 'succeeded',
              result: {
                isError: false,
                content: [{ type: 'text', text: `Chat request queued. Session ID: ${sessionId}` }],
                _meta: {
                  agentId: 'aglit-agle-agent',
                  sessionId,
                  completionMode: 'queued',
                },
              },
            },
          },
          logs: [],
        },
      },
      logs: [],
    } as any);

    const tasks = await taskService.listTasks({
      includeLatestRuns: true,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;
    const persisted = (await storageManager.get('tasks', `task:${task.id}`)) as any;

    expect(normalized.status).toBe('active');
    expect(normalized.latestRunStatus).toBe('succeeded');
    expect(normalized.latestRunChatSessionId).toBe(sessionId);
    expect(normalized.recentPreviewLatestKind).toBeUndefined();
    expect(persisted.status).toBe('active');
  });

  it('does not complete a task from agent-scoped handoff evidence during list reads', async () => {
    const sessionId = 'agle-queued-launch-complete-session';
    const timelineDir = path.join(
      tempRoot,
      'agents',
      'aglit-agle-agent',
      'sessions',
      sessionId,
      'timeline'
    );
    fs.mkdirSync(timelineDir, { recursive: true });
    fs.writeFileSync(
      path.join(timelineDir, 'chunk-000000.jsonl'),
      `${JSON.stringify({
        role: 'tool',
        tool_name: 'p1_system',
        content: 'Task complete.',
        arguments: {
          action: 'respond_to_user',
          message: 'All delegated validation gates passed.',
        },
        timestamp: '2026-07-01T15:25:36.889Z',
      })}\n`,
      'utf8'
    );

    const task = await taskService.createTask({
      name: 'P0 delegated stream repair complete',
      status: 'active',
      workspaceId: 'ws_aglit',
      chatSessionId: sessionId,
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-30',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
        },
      ],
    } as any);
    await taskService.recordTaskRun(task.id, {
      id: 'queued-launch-complete-run',
      taskId: task.id,
      status: 'succeeded',
      startedAt: '2026-06-30T23:51:12.730Z',
      finishedAt: '2026-06-30T23:51:14.792Z',
      summary: 'Executed 1 workflow node successfully.',
      actionSnapshot: {
        workflowContext: {
          taskId: task.id,
          taskName: task.name,
          runId: 'queued-launch-complete-run',
          sessionId: 'queued-launch-complete-run',
          trigger: task.trigger,
          triggerSource: 'manual',
          results: {
            node: {
              isError: false,
              content: [{ type: 'text', text: `Chat request queued. Session ID: ${sessionId}` }],
              _meta: {
                agentId: 'aglit-agle-agent',
                sessionId,
                completionMode: 'queued',
              },
            },
          },
          nodes: {
            node: {
              type: 'call-tool',
              status: 'succeeded',
              result: {
                isError: false,
                content: [{ type: 'text', text: `Chat request queued. Session ID: ${sessionId}` }],
                _meta: {
                  agentId: 'aglit-agle-agent',
                  sessionId,
                  completionMode: 'queued',
                },
              },
            },
          },
          logs: [],
        },
      },
      logs: [],
    } as any);

    const tasks = await taskService.listTasks({
      includeLatestRuns: true,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;
    const persisted = (await storageManager.get('tasks', `task:${task.id}`)) as any;

    expect(normalized.status).toBe('active');
    expect(normalized.latestRunStatus).toBe('succeeded');
    expect(normalized.latestRunChatSessionId).toBe(sessionId);
    expect(normalized.recentPreviewLatestKind).toBeUndefined();
    expect(persisted.status).toBe('active');
  });

  it('does not promote empty chat-backed draft tasks as active progress', async () => {
    const task = await taskService.createTask({
      name: 'Empty delegated Agle shell',
      status: 'draft',
      workspaceId: 'ws_aglit',
      chatSessionId: 'empty-delegated-chat-session',
    } as any);

    await storageManager.put('tasks', `task:${task.id}`, {
      ...task,
      status: 'draft',
      trigger: [],
    });

    const timelineDir = path.join(tempRoot, 'sessions', 'empty-delegated-chat-session', 'timeline');
    fs.mkdirSync(timelineDir, { recursive: true });
    fs.writeFileSync(path.join(timelineDir, 'chunk-000000.jsonl'), '', 'utf8');

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: false,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;
    const persisted = (await storageManager.get('tasks', `task:${task.id}`)) as any;

    expect(normalized.status).toBe('draft');
    expect(persisted.status).toBe('draft');
  });

  it('reads legacy array task-run stores so failed tasks can be retried', async () => {
    const task = await taskService.createTask({
      name: 'Legacy task runs',
      status: 'draft',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-23',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
    } as any);
    const runDir = path.join(tempRoot, 'task-runs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, `${task.id}.json`),
      JSON.stringify([
        {
          id: 'old-run',
          taskId: task.id,
          status: 'failed',
          startedAt: '2026-06-24T00:15:11.525Z',
          finishedAt: '2026-06-24T00:15:21.344Z',
          summary: 'Provider quota or rate limit reached',
        },
        {
          id: 'new-run',
          taskId: task.id,
          status: 'failed',
          startedAt: '2026-06-24T03:27:51.464Z',
          finishedAt: '2026-06-24T03:33:52.265Z',
          summary: 'Task "Legacy task runs" is running.',
        },
      ]),
      'utf8'
    );

    const runs = await taskService.listTaskRuns(task.id);

    expect(runs.map(run => run.id)).toEqual(['new-run', 'old-run']);
  });

  it('hydrates lightweight run state from durable runs when base task metadata is stale', async () => {
    const task = await taskService.createTask({
      name: 'Hydrate latest run state',
      status: 'active',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-23',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
    } as any);
    await storageManager.put('tasks', `task:${task.id}`, {
      ...task,
      lastRunAt: undefined,
      updatedAt: task.updatedAt,
    });
    const runDir = path.join(tempRoot, 'task-runs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, `${task.id}.json`),
      JSON.stringify([
        {
          id: 'completed-run',
          taskId: task.id,
          status: 'succeeded',
          startedAt: '2026-06-24T00:15:11.525Z',
          finishedAt: '2026-06-24T00:15:21.344Z',
          summary: 'Task completed.',
        },
      ]),
      'utf8'
    );
    const resolveCanonicalTaskId = jest.spyOn(taskService as any, 'resolveCanonicalTaskId');
    const storageList = jest.spyOn(storageManager, 'list');

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const hydrated = tasks.find(candidate => candidate.id === task.id) as any;

    expect(hydrated.latestRunStatus).toBe('succeeded');
    expect(hydrated.lastRunAt).toBe('2026-06-24T00:15:21.344Z');
    expect(resolveCanonicalTaskId).not.toHaveBeenCalled();
    expect(storageList).not.toHaveBeenCalledWith(`task-runs/${task.id}`, 'run:');
  });

  it('skips run-store reads for draft chat shells on the fast task list path', async () => {
    const task = await taskService.createTask({
      name: 'Draft chat shell',
      status: 'draft',
      workspaceId: 'ws_aglit',
      chatSessionId: 'draft-chat-shell',
    } as any);

    await storageManager.put('tasks', `task:${task.id}`, {
      ...task,
      status: 'draft',
      trigger: [],
    });
    const listTaskRuns = jest.spyOn(taskService, 'listTaskRuns');

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;

    expect(normalized.status).toBe('draft');
    expect(listTaskRuns).not.toHaveBeenCalledWith(task.id);
  });

  it('does not enqueue storage reads when an active task has no run file', async () => {
    const task = await taskService.createTask({
      name: 'Active task without runs',
      status: 'active',
      workspaceId: 'ws_aglit',
    } as any);
    const storageList = jest.spyOn(storageManager, 'list');

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });

    expect(tasks.some(candidate => candidate.id === task.id)).toBe(true);
    expect(storageList).not.toHaveBeenCalledWith(`task-runs/${task.id}`, 'run:');
  });

  it('does not mutate explicit completion during list reads', async () => {
    const task = await taskService.createTask({
      name: 'Failed latest run normalization',
      status: 'active',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-23',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
    } as any);
    await storageManager.put('tasks', `task:${task.id}`, {
      ...task,
      status: 'completed',
      latestRunStatus: 'failed',
    });
    const runDir = path.join(tempRoot, 'task-runs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, `${task.id}.json`),
      JSON.stringify([
        {
          id: 'failed-run',
          taskId: task.id,
          status: 'failed',
          startedAt: '2026-06-24T00:15:11.525Z',
          finishedAt: '2026-06-24T00:15:21.344Z',
          summary: 'Provider transport closed.',
          errorDetails: 'transport closed',
        },
      ]),
      'utf8'
    );

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;
    const persisted = (await storageManager.get('tasks', `task:${task.id}`)) as any;

    expect(normalized.status).toBe('completed');
    expect(normalized.latestRunStatus).toBe('failed');
    expect(persisted.status).toBe('completed');
    expect(persisted.lifecycleReconciliationHistory).toBeUndefined();
  });

  it('does not complete a succeeded chat task run without user handoff or resolved todos', async () => {
    const task = await taskService.createTask({
      name: 'Succeeded without terminal evidence',
      status: 'active',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-23',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
    } as any);
    await storageManager.put('tasks', `task:${task.id}`, {
      ...task,
      status: 'active',
      latestRunStatus: 'succeeded',
    });
    const runDir = path.join(tempRoot, 'task-runs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, `${task.id}.json`),
      JSON.stringify([
        {
          id: 'succeeded-without-handoff',
          taskId: task.id,
          status: 'succeeded',
          startedAt: '2026-06-24T00:15:11.525Z',
          finishedAt: '2026-06-24T00:15:21.344Z',
          summary: 'Tool returned success before terminal handoff.',
        },
      ]),
      'utf8'
    );

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;

    expect(normalized.status).toBe('active');
    expect(normalized.latestRunStatus).toBe('succeeded');
  });

  it('keeps durable succeeded state when its chat session receives newer activity', async () => {
    const task = await taskService.createTask({
      name: 'Resume completed session',
      status: 'active',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      trigger: [],
    } as any);
    const sessionId = 'resumed-succeeded-session';
    const finishedAt = '2026-06-24T00:15:21.344Z';
    const timelineDir = path.join(tempRoot, 'sessions', sessionId, 'timeline');
    fs.mkdirSync(timelineDir, { recursive: true });
    fs.writeFileSync(
      path.join(timelineDir, 'chunk-000000.jsonl'),
      `${JSON.stringify({
        role: 'user',
        content: 'Continue with the remaining acceptance criteria.',
        timestamp: '2026-06-24T00:16:00.000Z',
      })}\n`,
      'utf8'
    );
    const runDir = path.join(tempRoot, 'task-runs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, `${task.id}.json`),
      JSON.stringify([
        {
          id: 'previously-succeeded-run',
          taskId: task.id,
          chatSessionId: sessionId,
          status: 'succeeded',
          startedAt: '2026-06-24T00:15:11.525Z',
          finishedAt,
          summary: 'Executed 1 workflow node successfully.',
        },
      ]),
      'utf8'
    );

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;

    expect(normalized.status).toBe('active');
    expect(normalized.latestRunStatus).toBe('succeeded');
    expect(normalized.latestRunFinishedAt).toBe(finishedAt);
    expect(normalized.latestRunSummary).toBe('Executed 1 workflow node successfully.');
  });

  it('does not complete a task from structured final-message metadata during list reads', async () => {
    const task = await taskService.createTask({
      name: 'Succeeded with structured final message',
      status: 'active',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-23',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
    } as any);
    const runDir = path.join(tempRoot, 'task-runs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, `${task.id}.json`),
      JSON.stringify([
        {
          id: 'succeeded-with-structured-final-message',
          taskId: task.id,
          status: 'succeeded',
          startedAt: '2026-06-24T00:15:11.525Z',
          finishedAt: '2026-06-24T00:15:21.344Z',
          summary: 'Chat finalized.',
          actionSnapshot: {
            workflowContext: {
              nodes: {
                'node-1': {
                  result: {
                    isError: false,
                    content: [{ type: 'text', text: 'Done.' }],
                    _meta: {
                      awaitFinalMessage: true,
                      completionMode: 'finalized',
                      finalMessage: 'Done.',
                    },
                  },
                },
              },
            },
          },
        },
      ]),
      'utf8'
    );

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;
    const persisted = (await storageManager.get('tasks', `task:${task.id}`)) as any;

    expect(normalized.status).toBe('active');
    expect(persisted.status).toBe('active');
  });

  it('keeps blocked final-message chat task runs active', async () => {
    const task = await taskService.createTask({
      name: 'Succeeded but blocked final message',
      status: 'active',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-23',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
    } as any);
    const runDir = path.join(tempRoot, 'task-runs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, `${task.id}.json`),
      JSON.stringify([
        {
          id: 'succeeded-with-blocked-final-message',
          taskId: task.id,
          status: 'succeeded',
          startedAt: '2026-06-24T00:15:11.525Z',
          finishedAt: '2026-06-24T00:15:21.344Z',
          summary: 'Chat could not finalize.',
          actionSnapshot: {
            workflowContext: {
              nodes: {
                'node-1': {
                  result: {
                    isError: false,
                    content: [{ type: 'text', text: 'Cannot finalize: todos remain.' }],
                    _meta: {
                      awaitFinalMessage: true,
                      completionMode: 'finalized',
                      finalMessage: 'Cannot finalize: todos remain.',
                      awaitFinalMessageBlockedByUnresolvedTodos: true,
                    },
                  },
                },
              },
            },
          },
        },
      ]),
      'utf8'
    );

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;

    expect(normalized.status).toBe('active');
    expect(normalized.latestRunStatus).toBe('succeeded');
  });

  it('does not complete from plain delegated assistant text without structured handoff', async () => {
    const task = await taskService.createTask({
      name: 'Delegated assistant text is not terminal evidence',
      status: 'active',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-23',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
    } as any);
    const sessionId = 'delegated-assistant-session';
    const sessionDir = path.join(tempRoot, 'agents', 'aglit-agle-agent', 'sessions', sessionId);
    fs.mkdirSync(path.join(sessionDir, 'timeline'), { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify({
        awaitingUserMessage: true,
        respondedAt: '2026-06-24T00:15:21.344Z',
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionDir, 'timeline', 'chunk-000000.jsonl'),
      `${JSON.stringify({
        role: 'assistant',
        content: 'I am not deploy-ready yet. Validation gates are still failing.',
        timestamp: '2026-06-24T00:15:21.344Z',
      })}\n`,
      'utf8'
    );
    const runDir = path.join(tempRoot, 'task-runs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, `${task.id}.json`),
      JSON.stringify([
        {
          id: 'wrapper-run-id',
          taskId: task.id,
          chatSessionId: sessionId,
          status: 'succeeded',
          startedAt: '2026-06-24T00:15:11.525Z',
          finishedAt: '2026-06-24T00:15:21.344Z',
          summary: 'Queued delegated session.',
        },
      ]),
      'utf8'
    );

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;

    expect(normalized.status).toBe('active');
    expect(normalized.latestRunStatus).toBe('succeeded');
  });

  it('does not complete a task from durable respond_to_user evidence during list reads', async () => {
    const task = await taskService.createTask({
      name: 'Succeeded with handoff',
      status: 'active',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-23',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
    } as any);
    const runId = 'succeeded-with-handoff';
    const timelineDir = path.join(tempRoot, 'sessions', runId, 'timeline');
    fs.mkdirSync(timelineDir, { recursive: true });
    fs.writeFileSync(
      path.join(timelineDir, 'chunk-000000.jsonl'),
      `${JSON.stringify({
        role: 'tool',
        tool_name: 'p1_system',
        content: 'Done',
        arguments: { action: 'respond_to_user' },
        timestamp: '2026-06-24T00:15:21.344Z',
      })}\n`,
      'utf8'
    );
    const runDir = path.join(tempRoot, 'task-runs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, `${task.id}.json`),
      JSON.stringify([
        {
          id: runId,
          taskId: task.id,
          status: 'succeeded',
          startedAt: '2026-06-24T00:15:11.525Z',
          finishedAt: '2026-06-24T00:15:21.344Z',
          summary: 'Reached respond_to_user.',
        },
      ]),
      'utf8'
    );

    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;
    const persisted = (await storageManager.get('tasks', `task:${task.id}`)) as any;

    expect(normalized.status).toBe('active');
    expect(persisted.status).toBe('active');
  });

  it('never reopens explicit completion from unresolved todo projections', async () => {
    const task = await taskService.createTask({
      name: 'Succeeded with unfinished todos',
      status: 'active',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      trigger: [
        {
          type: 'time',
          frequency: 'once',
          startDate: '2026-06-23',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
          runOnNextAvailability: true,
        },
      ],
    } as any);
    const runId = 'succeeded-with-unresolved-todos';
    const todoSummary = {
      total: 2,
      completed: 1,
      cancelled: 0,
      pending: 1,
      inProgress: 0,
      processing: 0,
      allResolved: false,
      unresolvedIds: ['todo-2'],
    };
    await storageManager.put('tasks', `task:${task.id}`, {
      ...task,
      status: 'completed',
      latestRunStatus: 'succeeded',
      todoSummary,
    });
    const timelineDir = path.join(tempRoot, 'sessions', runId, 'timeline');
    fs.mkdirSync(timelineDir, { recursive: true });
    fs.writeFileSync(
      path.join(timelineDir, 'chunk-000000.jsonl'),
      `${JSON.stringify({
        role: 'tool',
        tool_name: 'p1_system',
        content: 'Done',
        arguments: { action: 'respond_to_user' },
        timestamp: '2026-06-24T00:15:21.344Z',
      })}\n`,
      'utf8'
    );
    const runDir = path.join(tempRoot, 'task-runs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, `${task.id}.json`),
      JSON.stringify([
        {
          id: runId,
          taskId: task.id,
          status: 'succeeded',
          startedAt: '2026-06-24T00:15:11.525Z',
          finishedAt: '2026-06-24T00:15:21.344Z',
          summary: 'Reached respond_to_user with unfinished todos.',
        },
      ]),
      'utf8'
    );

    const beforeMaintenance = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    expect(beforeMaintenance.find(candidate => candidate.id === task.id)?.status).toBe('completed');
    await taskService.runTaskTruthReconciliationMaintenance();
    const tasks = await taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: true,
    });
    const normalized = tasks.find(candidate => candidate.id === task.id) as any;
    const persisted = (await storageManager.get('tasks', `task:${task.id}`)) as any;

    expect(normalized.status).toBe('completed');
    expect(persisted.status).toBe('completed');
    expect(persisted.lifecycleReconciliationHistory).toBeUndefined();
  });

  it('does not attribute one shared native session todo list to multiple tasks', async () => {
    const sharedSessionId = 'shared-native-codex-session';
    const first = await taskService.createTask({
      name: 'First native objective',
      status: 'completed',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      chatSessionId: sharedSessionId,
    } as any);
    const second = await taskService.createTask({
      name: 'Second native objective',
      status: 'completed',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      chatSessionId: sharedSessionId,
    } as any);
    const sessionDir = path.join(tempRoot, 'sessions', sharedSessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'todo-list.json'),
      JSON.stringify({
        items: [
          { id: 'todo-first', type: 'todo', status: 'completed' },
          { id: 'todo-second', type: 'todo', status: 'pending' },
        ],
      }),
      'utf8'
    );

    const tasks = await taskService.listTasks({ includeLatestRuns: false });
    expect((tasks.find(task => task.id === first.id) as any).todoSummary).toBeUndefined();
    expect((tasks.find(task => task.id === second.id) as any).todoSummary).toBeUndefined();

    const firstDetail = await taskService.getTask(first.id);
    const secondDetail = await taskService.getTask(second.id);
    expect((firstDetail as any).todoSummary).toBeUndefined();
    expect((secondDetail as any).todoSummary).toBeUndefined();
  });

  it('migrates legacy processed email ids into the stable default router runtime key', async () => {
    const legacyTask = createEmailTask({
      id: '411d2c67-210d-41ad-b69e-681d8c341d60',
      name: 'Aglit Email Trigger Smoke',
    });
    const routerTask = createEmailTask({
      id: 'dd76e7b5-9a90-41f7-af9c-53239dab9b1c',
      name: 'Default Email Router',
      isSystemTask: true,
      systemTaskKey: 'default-email-router',
    });

    await storageManager.put('tasks', 'task:411d2c67-210d-41ad-b69e-681d8c341d60', legacyTask);
    await storageManager.put('tasks', 'task:dd76e7b5-9a90-41f7-af9c-53239dab9b1c', routerTask);
    await storageManager.put('task-email-runtime', 'email:411d2c67-210d-41ad-b69e-681d8c341d60', {
      processedMessageIds: ['legacy-1', 'legacy-2'],
      updatedAt: '2026-04-24T01:00:00.000Z',
    });
    await storageManager.put('task-email-runtime', 'email:dd76e7b5-9a90-41f7-af9c-53239dab9b1c', {
      processedMessageIds: ['router-1'],
      updatedAt: '2026-04-25T01:00:00.000Z',
    });

    const processedIds = await taskService.getProcessedEmailMessageIds(
      'dd76e7b5-9a90-41f7-af9c-53239dab9b1c'
    );

    expect(processedIds).toEqual(['router-1', 'legacy-1', 'legacy-2']);
    expect(
      await storageManager.get('task-email-runtime', 'email:system:default-email-router')
    ).toEqual({
      processedMessageIds: ['router-1', 'legacy-1', 'legacy-2'],
      updatedAt: '2026-04-25T01:00:00.000Z',
    });
    expect(
      await storageManager.get('task-email-runtime', 'email:411d2c67-210d-41ad-b69e-681d8c341d60')
    ).toBeNull();
    expect(
      await storageManager.get('task-email-runtime', 'email:dd76e7b5-9a90-41f7-af9c-53239dab9b1c')
    ).toBeNull();
  });

  it('stores new processed ids under the stable default router runtime key', async () => {
    const routerTask = createEmailTask({
      id: 'dd76e7b5-9a90-41f7-af9c-53239dab9b1c',
      name: 'Default Email Router',
      isSystemTask: true,
      systemTaskKey: 'default-email-router',
    });

    await storageManager.put('tasks', 'task:dd76e7b5-9a90-41f7-af9c-53239dab9b1c', routerTask);

    await taskService.markEmailMessageProcessed(
      'dd76e7b5-9a90-41f7-af9c-53239dab9b1c',
      'message-123'
    );

    expect(
      await storageManager.get('task-email-runtime', 'email:system:default-email-router')
    ).toEqual(
      expect.objectContaining({
        processedMessageIds: ['message-123'],
      })
    );
    expect(
      await storageManager.get('task-email-runtime', 'email:dd76e7b5-9a90-41f7-af9c-53239dab9b1c')
    ).toBeNull();
  });
});

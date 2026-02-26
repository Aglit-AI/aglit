/**
 * Unified Task Tool - Consolidated automation task management
 * Combines: create_or_update_task, delete_task, list_tasks, view_task
 *
 * Actions:
 * - create: Create a new automation task
 * - update: Update an existing automation task
 * - delete: Delete an automation task
 * - clone: Clone an automation task
 * - list: List all automation tasks
 * - get: Get a single automation task
 */

import {
  CallToolResult,
  CreateTaskRequest,
  Task,
  TaskRunDetail,
  TaskStatus,
  UpdateTaskRequest,
} from '@aglit-ai/types';

import { TaskService } from '../../../../task/task-service';
import { TaskSchedulerService } from '../../../../task/task-scheduler-service';
import { TaskWebhookService } from '../../../../task/task-webhook-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { container } from 'tsyringe';

type TaskAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'clone'
  | 'list'
  | 'get'
  | 'run'
  | 'cancel'
  | 'list_runs'
  | 'get_run'
  | 'record_run'
  | 'get_config'
  | 'enable'
  | 'disable'
  | 'list_api_keys'
  | 'create_api_key'
  | 'rename_api_key'
  | 'delete_api_key';

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

/**
 * Deep merge utility that:
 * - Merges objects recursively
 * - Uses null to explicitly remove/unset fields
 * - Overrides only the deepest level (leaf values)
 * - Arrays are replaced, not merged
 */
function deepMergeWithNull<T extends Record<string, any>>(
  base: T,
  updates: Record<string, any>
): T {
  const result = { ...base };

  for (const [key, value] of Object.entries(updates)) {
    if (value === null) {
      delete (result as any)[key];
    } else if (
      value !== undefined &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value !== null &&
      typeof (result as any)[key] === 'object' &&
      !Array.isArray((result as any)[key]) &&
      (result as any)[key] !== null
    ) {
      (result as any)[key] = deepMergeWithNull((result as any)[key], value);
    } else if (value !== undefined) {
      (result as any)[key] = value;
    }
  }

  return result;
}

export class TaskTool extends BaseTool {
  constructor(
    private readonly taskService: TaskService,
    private readonly taskWebhookService: TaskWebhookService
  ) {
    super();
  }

  get id(): string {
    return 'p1_task';
  }

  get displayName(): string {
    return 'Task';
  }

  get description(): string {
    return 'Unified automation task management. Actions: create, update, delete, clone, list, get, run, and webhook config.';
  }

  get shortDescription(): string {
    return 'Manage automation tasks and webhook config';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { action } = args;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: create, update, delete, clone, list, get, run'
      );
    }

    try {
      const typedAction = action as TaskAction;

      // Exhaustive switch ensures all actions are handled
      switch (typedAction) {
        case 'create':
          return await this.createTask(args);
        case 'update':
          return await this.updateTask(args);
        case 'delete':
          return await this.deleteTask(args);
        case 'clone':
          return await this.cloneTask(args);
        case 'list':
          return await this.listTasks(args);
        case 'get':
          return await this.getTask(args);
        case 'run':
          return await this.runTask(args);
        case 'cancel':
          return await this.cancelTask(args);
        case 'list_runs':
          return await this.listTaskRuns(args);
        case 'get_run':
          return await this.getTaskRun(args);
        case 'record_run':
          return await this.recordTaskRun(args);
        case 'get_config':
          return await this.getWebhookConfig();
        case 'enable':
          return await this.enableWebhook();
        case 'disable':
          return await this.disableWebhook();
        case 'list_api_keys':
          return await this.listWebhookApiKeys();
        case 'create_api_key':
          return await this.createWebhookApiKey(args);
        case 'rename_api_key':
          return await this.renameWebhookApiKey(args);
        case 'delete_api_key':
          return await this.deleteWebhookApiKey(args);
        default:
          // TypeScript will error here if any TaskAction is not handled
          return assertNever(typedAction);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to execute task ${action}: ${message}`);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CREATE
  // ─────────────────────────────────────────────────────────────

  private async createTask(args: Record<string, any>): Promise<CallToolResult> {
    const { name, description, categories, status, trigger, sequence } = args;

    if (!name) {
      return this.createErrorResult('name is required for creating a new task.');
    }

    const payload: CreateTaskRequest = {
      name: String(name),
      description: description ? String(description) : undefined,
      categories: Array.isArray(categories) ? categories.map(String) : undefined,
      status: status as TaskStatus | undefined,
      trigger,
      sequence,
    };

    const task = await this.taskService.createTask(payload);
    return this.createSuccessResult(
      { success: true, action: 'create', task },
      `Task created (${task.status}): ${task.name} [${task.id}]`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // UPDATE
  // ─────────────────────────────────────────────────────────────

  private async updateTask(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId, ...updates } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for update action');
    }

    const existingTask = await this.taskService.getTask(taskId);
    if (!existingTask) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    // Filter out action from updates
    const { action: _, ...cleanUpdates } = updates;

    const updateRequest: UpdateTaskRequest = {};
    if (cleanUpdates.name !== undefined) updateRequest.name = String(cleanUpdates.name);
    if (cleanUpdates.description !== undefined)
      updateRequest.description = String(cleanUpdates.description);
    if (Array.isArray(cleanUpdates.categories))
      updateRequest.categories = cleanUpdates.categories.map(String);
    if (cleanUpdates.status !== undefined) updateRequest.status = cleanUpdates.status as TaskStatus;
    if (cleanUpdates.trigger !== undefined) updateRequest.trigger = cleanUpdates.trigger;
    if (cleanUpdates.sequence !== undefined) updateRequest.sequence = cleanUpdates.sequence;
    if (cleanUpdates.nextRunAt !== undefined) {
      updateRequest.nextRunAt =
        cleanUpdates.nextRunAt === null ? null : String(cleanUpdates.nextRunAt);
    }

    if (Object.keys(updateRequest).length === 0) {
      return this.createErrorResult('Provide at least one field to update.');
    }

    const task = await this.taskService.updateTask(taskId, updateRequest);
    return this.createSuccessResult(
      { success: true, action: 'update', task },
      `Task updated (${task.status}): ${task.name} [${task.id}]`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // DELETE
  // ─────────────────────────────────────────────────────────────

  private async deleteTask(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for delete action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    await this.taskService.deleteTask(taskId);
    return this.createSuccessResult(
      { success: true, action: 'delete', taskId },
      `Task deleted: ${task.name || taskId}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // CLONE
  // ─────────────────────────────────────────────────────────────

  private async cloneTask(args: Record<string, any>): Promise<CallToolResult> {
    const { cloneFrom, ...overrides } = args;

    if (!cloneFrom) {
      return this.createErrorResult('cloneFrom is required for clone action');
    }

    const sourceTask = await this.taskService.getTask(cloneFrom);
    if (!sourceTask) {
      return this.createErrorResult(`Source task not found: ${cloneFrom}`);
    }

    // Filter out action from overrides
    const { action: _, ...cleanOverrides } = overrides;

    const mergedConfig = deepMergeWithNull(
      {
        name: sourceTask.name,
        description: sourceTask.description,
        categories: sourceTask.categories,
        status: sourceTask.status,
        trigger: sourceTask.trigger,
        sequence: sourceTask.sequence,
      },
      {
        ...cleanOverrides,
        name: cleanOverrides.name ?? `${sourceTask.name} (Copy)`,
      }
    );

    const payload: CreateTaskRequest = {
      name: String(mergedConfig.name),
      description: mergedConfig.description ? String(mergedConfig.description) : undefined,
      categories: Array.isArray(mergedConfig.categories)
        ? mergedConfig.categories.map(String)
        : undefined,
      status: (cleanOverrides.status ?? sourceTask.status) as TaskStatus | undefined,
      trigger: mergedConfig.trigger,
      sequence: mergedConfig.sequence,
    };

    const task = await this.taskService.createTask(payload);
    return this.createSuccessResult(
      { success: true, action: 'clone', task, clonedFrom: cloneFrom },
      `Task cloned (${task.status}): ${task.name} [${task.id}]\nCloned from: ${sourceTask.name} [${cloneFrom}]`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // LIST
  // ─────────────────────────────────────────────────────────────

  private async listTasks(args: Record<string, any>): Promise<CallToolResult> {
    const statusFilter = args.status as TaskStatus | undefined;
    const search = typeof args.search === 'string' ? args.search.toLowerCase().trim() : '';

    const tasks = await this.taskService.listTasks();
    const filtered = tasks.filter(task => {
      const matchesStatus = statusFilter ? task.status === statusFilter : true;
      if (!matchesStatus) return false;
      if (!search) return true;
      return (
        (task.name || '').toLowerCase().includes(search) ||
        (task.description || '').toLowerCase().includes(search)
      );
    });

    return this.createSuccessResult(
      { success: true, action: 'list', tasks: filtered },
      this.formatListSummary(filtered)
    );
  }

  // ─────────────────────────────────────────────────────────────
  // GET
  // ─────────────────────────────────────────────────────────────

  private async getTask(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for get action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    return this.createSuccessResult(
      { success: true, action: 'get', task },
      this.formatTaskSummary(task)
    );
  }

  // ─────────────────────────────────────────────────────────────
  // RUN
  // ─────────────────────────────────────────────────────────────

  private async runTask(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for run action');
    }

    const scheduler = container.resolve(TaskSchedulerService);
    const triggerSource = args.triggerSource === 'scenario' ? 'scenario' : 'manual';

    const topLevelAgentId =
      typeof args.agentId === 'string' && args.agentId.trim().length > 0
        ? args.agentId.trim()
        : undefined;
    const topLevelSessionId =
      typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
        ? args.sessionId.trim()
        : undefined;
    const topLevelProvider =
      typeof args.provider === 'string' && args.provider.trim().length > 0
        ? args.provider.trim()
        : undefined;

    const baseToolArguments =
      args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
        ? (args.arguments as Record<string, unknown>)
        : undefined;
    const toolArguments = {
      ...(baseToolArguments ?? {}),
      ...(topLevelProvider ? { provider: topLevelProvider } : {}),
    };
    const executionContext =
      args.executionContext &&
      typeof args.executionContext === 'object' &&
      !Array.isArray(args.executionContext)
        ? (args.executionContext as Record<string, unknown>)
        : undefined;

    const runtime = {
      ...(toolArguments ? { toolArguments } : {}),
      toolExecutionContext: {
        ...(typeof executionContext?.agentId === 'string'
          ? { agentId: executionContext.agentId }
          : {}),
        ...(typeof executionContext?.sessionId === 'string'
          ? { sessionId: executionContext.sessionId }
          : {}),
        ...(typeof executionContext?.userHidden === 'boolean'
          ? { userHidden: executionContext.userHidden }
          : {}),
        ...(typeof executionContext?.hiddenFromConversation === 'boolean'
          ? { hiddenFromConversation: executionContext.hiddenFromConversation }
          : {}),
        ...(typeof executionContext?.suppressDesktopFocus === 'boolean'
          ? { suppressDesktopFocus: executionContext.suppressDesktopFocus }
          : {}),
        ...(topLevelAgentId ? { agentId: topLevelAgentId } : {}),
        ...(topLevelSessionId ? { sessionId: topLevelSessionId } : {}),
      },
    };

    const hasToolArguments = Object.keys(toolArguments).length > 0;
    const hasRuntimeContext = Object.keys(runtime.toolExecutionContext).length > 0;

    const runResult = await scheduler.runTaskNow(taskId, {
      triggerSource,
      ...(args.eventPayload !== undefined || args.eventType !== undefined
        ? {
            triggerEvent: {
              eventType: typeof args.eventType === 'string' ? args.eventType : undefined,
              payload: args.eventPayload,
            },
          }
        : {}),
      ...(hasToolArguments || hasRuntimeContext
        ? {
            runtime: {
              ...(hasToolArguments ? { toolArguments } : {}),
              ...(hasRuntimeContext ? { toolExecutionContext: runtime.toolExecutionContext } : {}),
            },
          }
        : {}),
    });

    const run = await this.taskService.getTaskRunDetail(taskId, runResult.runId);

    return this.createSuccessResult({
      success: true,
      action: 'run',
      taskId,
      runId: runResult.runId,
      run: run?.run,
    });
  }

  // ─────────────────────────────────────────────────────────────
  // CANCEL
  // ─────────────────────────────────────────────────────────────

  private async cancelTask(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for cancel action');
    }

    const scheduler = container.resolve(TaskSchedulerService);
    const cancelled = scheduler.requestCancel(taskId);

    return this.createSuccessResult({
      success: true,
      action: 'cancel',
      taskId,
      cancelled,
    });
  }

  // ─────────────────────────────────────────────────────────────
  // RUNS
  // ─────────────────────────────────────────────────────────────

  private async listTaskRuns(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for list_runs action');
    }

    const runs = await this.taskService.getTaskRunList(taskId);
    return this.createSuccessResult({
      success: true,
      action: 'list_runs',
      taskId,
      runs: runs.runs ?? runs,
    });
  }

  private async getTaskRun(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId, runId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for get_run action');
    }
    if (!runId) {
      return this.createErrorResult('runId is required for get_run action');
    }

    const run = await this.taskService.getTaskRunDetail(taskId, runId);
    if (!run) {
      return this.createErrorResult(`Task run not found: ${taskId}/${runId}`);
    }

    return this.createSuccessResult({
      success: true,
      action: 'get_run',
      taskId,
      run,
    });
  }

  private async recordTaskRun(args: Record<string, any>): Promise<CallToolResult> {
    const { taskId, run } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for record_run action');
    }
    if (!run || typeof run !== 'object') {
      return this.createErrorResult('run payload is required for record_run action');
    }

    const payload = run as Partial<TaskRunDetail> & { status: TaskRunDetail['status'] };
    if (!payload.status) {
      return this.createErrorResult('run.status is required for record_run action');
    }

    const recorded = await this.taskService.recordTaskRun(taskId, payload);
    return this.createSuccessResult({
      success: true,
      action: 'record_run',
      taskId,
      run: recorded,
    });
  }

  private async getWebhookConfig(): Promise<CallToolResult> {
    const config = await this.taskWebhookService.getConfig();
    return this.createSuccessResult({ success: true, ...config });
  }

  private async enableWebhook(): Promise<CallToolResult> {
    const config = await this.taskWebhookService.enable();
    return this.createSuccessResult({ success: true, ...config });
  }

  private async disableWebhook(): Promise<CallToolResult> {
    const config = await this.taskWebhookService.disable();
    return this.createSuccessResult({ success: true, ...config });
  }

  private async listWebhookApiKeys(): Promise<CallToolResult> {
    const keys = await this.taskWebhookService.listApiKeys();
    return this.createSuccessResult({ success: true, keys });
  }

  private async createWebhookApiKey(args: Record<string, any>): Promise<CallToolResult> {
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (!name) {
      return this.createErrorResult('name is required to create an API key');
    }
    const key = await this.taskWebhookService.createApiKey(name);
    return this.createSuccessResult({ success: true, key });
  }

  private async renameWebhookApiKey(args: Record<string, any>): Promise<CallToolResult> {
    const keyId = typeof args.keyId === 'string' ? args.keyId.trim() : '';
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (!keyId) {
      return this.createErrorResult('keyId is required to rename an API key');
    }
    if (!name) {
      return this.createErrorResult('name is required to rename an API key');
    }
    const key = await this.taskWebhookService.renameApiKey(keyId, name);
    return this.createSuccessResult({ success: true, key });
  }

  private async deleteWebhookApiKey(args: Record<string, any>): Promise<CallToolResult> {
    const keyId = typeof args.keyId === 'string' ? args.keyId.trim() : '';
    if (!keyId) {
      return this.createErrorResult('keyId is required to delete an API key');
    }
    const deleted = await this.taskWebhookService.deleteApiKey(keyId);
    return this.createSuccessResult({ success: true, deleted });
  }

  // ─────────────────────────────────────────────────────────────
  // HELPERS
  // ─────────────────────────────────────────────────────────────

  private formatListSummary(tasks: Task[]): string {
    if (tasks.length === 0) {
      return 'No tasks matched the requested filters.';
    }

    const describeSchedule = (triggers?: Record<string, any>[]) => {
      const timeTrigger = Array.isArray(triggers)
        ? triggers.find(trigger => trigger?.type === 'time')
        : null;
      if (timeTrigger?.timeOfDay) {
        return `${timeTrigger.frequency || 'once'} @ ${timeTrigger.timeOfDay}`;
      }
      if (timeTrigger?.frequency) {
        return timeTrigger.frequency;
      }
      if (Array.isArray(triggers) && triggers.length > 0) {
        return triggers[0]?.type || 'custom trigger';
      }
      return 'custom trigger';
    };

    const lines = tasks.map(task => {
      const schedule = describeSchedule(task.trigger as Record<string, any>[]);
      return `- ${task.name || 'Untitled task'} (${task.status}) - ${schedule} [${task.id}]`;
    });

    return ['Tasks found:', ...lines].join('\n');
  }

  private formatTaskSummary(task: Task): string {
    const timeTrigger = Array.isArray(task.trigger)
      ? (task.trigger.find(trigger => trigger?.type === 'time') as Record<string, any> | undefined)
      : undefined;
    const schedule = timeTrigger?.timeOfDay
      ? `${timeTrigger.frequency || 'once'} @ ${timeTrigger.timeOfDay} ${timeTrigger.timezone || 'UTC'}`
      : timeTrigger?.frequency || 'custom trigger';

    return [
      `Task: ${task.name || task.id} (${task.status})`,
      task.description ? `Description: ${task.description}` : undefined,
      `Schedule: ${schedule}`,
      `Next run: ${task.nextRunAt || 'unscheduled'}`,
      `Categories: ${(task.categories || []).join(', ') || 'none'}`,
    ]
      .filter(Boolean)
      .join('\n');
  }
}

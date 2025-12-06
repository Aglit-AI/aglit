import { CallToolResult, CreateTaskRequest, ExtendedJSONSchema, TaskStatus, UpdateTaskRequest } from '@aglit-ai/types';
import taskConfigSchema from '@aglit-ai/types/schema/task-config.schema.json';

import { TaskService } from '../../../../task/task-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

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

/**
 * Unified tool for creating or updating automation tasks.
 *
 * - If `taskId` is provided and the task exists, updates it
 * - If `taskId` is not provided, creates a new task
 * - If `cloneFrom` is provided, clones from that task and applies overrides
 * - Uses deep merge: nested objects are merged recursively, null removes fields
 */
export class CreateOrUpdateTaskTool extends BaseTool {
  constructor(private readonly taskService: TaskService) {
    super();
  }

  private readonly schema: ExtendedJSONSchema = (() => {
    const clone = JSON.parse(JSON.stringify(taskConfigSchema)) as ExtendedJSONSchema;
    // Add cloneFrom field
    (clone.properties as Record<string, any>).cloneFrom = {
      type: 'string',
      description: 'ID of a task to clone from. The new task will inherit settings from this task with your overrides applied.',
    };
    clone.required = [];
    return clone;
  })();

  get id(): string {
    return 'p1_system_create_or_update_task';
  }

  get description(): string {
    return 'Create a new automation task or update an existing one. If taskId is provided and exists, updates that task. If cloneFrom is provided, creates a new task based on the source task. Uses deep merge: nested objects are merged recursively, null removes fields.';
  }

  get shortDescription(): string {
    return 'Create or update an automation task';
  }

  get categories(): string[] {
    return ['System'];
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return this.schema;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.validateArgs(args);
      const { taskId, cloneFrom, ...configFields } = args;

      if (taskId) {
        // Update existing task
        return await this.updateTask(taskId, configFields);
      } else if (cloneFrom) {
        // Clone from existing task
        return await this.cloneTask(cloneFrom, configFields);
      } else {
        // Create new task
        return await this.createTask(configFields);
      }
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private async createTask(config: Record<string, any>): Promise<CallToolResult> {
    if (!config.name) {
      return this.createErrorResult('name is required for creating a new task.');
    }

    const payload: CreateTaskRequest = {
      name: String(config.name),
      description: config.description ? String(config.description) : undefined,
      categories: Array.isArray(config.categories) ? config.categories.map(String) : undefined,
      status: config.status as TaskStatus | undefined,
      trigger: config.trigger,
      sequence: config.sequence,
    };

    const task = await this.taskService.createTask(payload);
    return this.createSuccessResult(
      { success: true, operation: 'created', task },
      `Task created (${task.status}): ${task.name} [${task.id}]`
    );
  }

  private async updateTask(taskId: string, updates: Record<string, any>): Promise<CallToolResult> {
    // Get existing task for merge
    const existingTask = await this.taskService.getTask(taskId);
    if (!existingTask) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    // Build update request
    const updateRequest: UpdateTaskRequest = {};

    if (updates.name !== undefined) updateRequest.name = String(updates.name);
    if (updates.description !== undefined) updateRequest.description = String(updates.description);
    if (Array.isArray(updates.categories)) updateRequest.categories = updates.categories.map(String);
    if (updates.status !== undefined) updateRequest.status = updates.status as TaskStatus;
    if (updates.trigger !== undefined) updateRequest.trigger = updates.trigger;
    if (updates.sequence !== undefined) updateRequest.sequence = updates.sequence;
    if (updates.nextRunAt !== undefined) {
      updateRequest.nextRunAt = updates.nextRunAt === null ? null : String(updates.nextRunAt);
    }

    if (Object.keys(updateRequest).length === 0) {
      return this.createErrorResult('Provide at least one field to update.');
    }

    const task = await this.taskService.updateTask(taskId, updateRequest);
    return this.createSuccessResult(
      { success: true, operation: 'updated', task },
      `Task updated (${task.status}): ${task.name} [${task.id}]`
    );
  }

  private async cloneTask(sourceTaskId: string, overrides: Record<string, any>): Promise<CallToolResult> {
    const sourceTask = await this.taskService.getTask(sourceTaskId);
    if (!sourceTask) {
      return this.createErrorResult(`Source task not found: ${sourceTaskId}`);
    }

    // Deep merge source with overrides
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
        ...overrides,
        name: overrides.name ?? `${sourceTask.name} (Copy)`,
      }
    );

    const payload: CreateTaskRequest = {
      name: String(mergedConfig.name),
      description: mergedConfig.description ? String(mergedConfig.description) : undefined,
      categories: Array.isArray(mergedConfig.categories) ? mergedConfig.categories.map(String) : undefined,
      status: (overrides.status ?? sourceTask.status) as TaskStatus | undefined,
      trigger: mergedConfig.trigger,
      sequence: mergedConfig.sequence,
    };

    const task = await this.taskService.createTask(payload);
    return this.createSuccessResult(
      { success: true, operation: 'cloned', task, clonedFrom: sourceTaskId },
      `Task cloned (${task.status}): ${task.name} [${task.id}]\nCloned from: ${sourceTask.name} [${sourceTaskId}]`
    );
  }
}

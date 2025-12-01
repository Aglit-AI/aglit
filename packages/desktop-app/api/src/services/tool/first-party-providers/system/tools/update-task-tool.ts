import { CallToolResult, ExtendedJSONSchema, TaskStatus, UpdateTaskRequest } from '@aglit-ai/types';
import taskConfigSchema from '@aglit-ai/types/schema/task-config.schema.json';

import { TaskService } from '../../../../task/task-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

export class UpdateTaskTool extends BaseTool {
  constructor(private readonly taskService: TaskService) {
    super();
  }

  private readonly schema: ExtendedJSONSchema = (() => {
    const clone = JSON.parse(JSON.stringify(taskConfigSchema)) as ExtendedJSONSchema;
    clone.required = ['taskId'];
    return clone;
  })();

  get id(): string {
    return 'p1_system_update_task';
  }

  get description(): string {
    return 'Update the metadata, schedule, or workflow for an existing automation task.';
  }

  get shortDescription(): string {
    return 'Update an automation task';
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
      const taskId = String(args.taskId);

      const updates: UpdateTaskRequest = {};
      if (args.name !== undefined) updates.name = String(args.name);
      if (args.description !== undefined) updates.description = String(args.description);
      if (Array.isArray(args.categories)) updates.categories = args.categories.map(String);
      if (args.status !== undefined) updates.status = args.status as TaskStatus;
      if (args.trigger !== undefined) updates.trigger = args.trigger;
      if (args.sequence !== undefined) updates.sequence = args.sequence;
      if (args.nextRunAt !== undefined) {
        updates.nextRunAt = args.nextRunAt === null ? null : String(args.nextRunAt);
      }

      if (Object.keys(updates).length === 0) {
        return this.createErrorResult('Provide at least one field to update.');
      }

      const task = await this.taskService.updateTask(taskId, updates);
      return this.createSuccessResult(
        { task },
        `Task updated (${task.status}): ${task.name} [${task.id}]`
      );
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }
}

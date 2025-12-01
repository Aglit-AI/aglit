import { CallToolResult, CreateTaskRequest, ExtendedJSONSchema, TaskStatus } from '@aglit-ai/types';
import taskConfigSchema from '@aglit-ai/types/schema/task-config.schema.json';

import { TaskService } from '../../../../task/task-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

export class CreateTaskTool extends BaseTool {
  constructor(private readonly taskService: TaskService) {
    super();
  }

  private readonly schema: ExtendedJSONSchema = (() => {
    const clone = JSON.parse(JSON.stringify(taskConfigSchema)) as ExtendedJSONSchema;
    clone.required = ['name'];
    return clone;
  })();

  get id(): string {
    return 'p1_system_create_task';
  }

  get description(): string {
    return 'Create a new automation task with a time-based trigger and ask-LLM workflow.';
  }

  get shortDescription(): string {
    return 'Create an automation task';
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
      const payload: CreateTaskRequest = {
        name: String(args.name),
        description: args.description ? String(args.description) : undefined,
        categories: Array.isArray(args.categories) ? args.categories.map(String) : undefined,
        status: args.status as TaskStatus | undefined,
        trigger: args.trigger,
        sequence: args.sequence,
      };

      const task = await this.taskService.createTask(payload);
      return this.createSuccessResult(
        { task },
        `Task created (${task.status}): ${task.name} [${task.id}]`
      );
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }
}

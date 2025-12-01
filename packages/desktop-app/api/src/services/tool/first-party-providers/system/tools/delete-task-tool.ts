import { TaskService } from '../../../../task/task-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

export class DeleteTaskTool extends BaseTool {
  constructor(private readonly taskService: TaskService) {
    super();
  }

  get id(): string {
    return 'p1_system_delete_task';
  }

  get description(): string {
    return 'Delete an automation task and its historical run records.';
  }

  get shortDescription(): string {
    return 'Delete an automation task';
  }

  get categories(): string[] {
    return ['System'];
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        taskId: {
          type: 'string',
          description: 'ID of the task to delete.',
        },
      },
      required: ['taskId'],
    };
  }

  async execute(args: Record<string, any>, _context?: ToolExecutionContext) {
    try {
      this.validateArgs(args);
      const taskId = String(args.taskId);
      const task = await this.taskService.getTask(taskId);
      if (!task) {
        return this.createErrorResult(`Task not found: ${taskId}`);
      }

      await this.taskService.deleteTask(taskId);
      return this.createSuccessResult(
        { deleted: true, taskId },
        `Task deleted: ${task.name || taskId}`
      );
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }
}

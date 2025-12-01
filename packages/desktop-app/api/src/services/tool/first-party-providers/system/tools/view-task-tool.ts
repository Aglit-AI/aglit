import { Task } from '@aglit-ai/types';

import { TaskService } from '../../../../task/task-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

export class ViewTaskTool extends BaseTool {
  constructor(private readonly taskService: TaskService) {
    super();
  }

  get id(): string {
    return 'p1_system_view_task';
  }

  get description(): string {
    return 'Fetch a single automation task by ID and return the full configuration.';
  }

  get shortDescription(): string {
    return 'View a specific task';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        taskId: {
          type: 'string',
          description: 'The ID of the task to retrieve.',
        },
      },
      required: ['taskId'],
    };
  }

  async execute(args: Record<string, any>, _context?: ToolExecutionContext) {
    try {
      this.validateArgs(args);
      const task = await this.taskService.getTask(String(args.taskId));
      if (!task) {
        return this.createErrorResult(`Task not found: ${args.taskId}`);
      }

      return this.createSuccessResult({ task }, this.formatSummary(task));
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private formatSummary(task: Task): string {
    const trigger = task.trigger as Record<string, any>;
    const schedule = trigger?.timeOfDay
      ? `${trigger.frequency || 'once'} @ ${trigger.timeOfDay} ${trigger.timezone || 'UTC'}`
      : trigger?.frequency || 'custom trigger';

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

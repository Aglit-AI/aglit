import { Task, TaskStatus } from '@aglit-ai/types';

import { TaskService } from '../../../../task/task-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

export class ListTasksTool extends BaseTool {
  constructor(private readonly taskService: TaskService) {
    super();
  }

  get id(): string {
    return 'p1_system_list_tasks';
  }

  get description(): string {
    return 'List all automation tasks along with their status, schedule, and identifiers.';
  }

  get shortDescription(): string {
    return 'List automation tasks';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        status: {
          type: 'string',
          enum: ['draft', 'active', 'paused'],
          description: 'Optional status filter.',
        },
        search: {
          type: 'string',
          description: 'Optional text filter applied to name or description.',
        },
      },
      required: [],
    };
  }

  async execute(args: Record<string, any>, _context?: ToolExecutionContext) {
    try {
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

      return this.createSuccessResult({ tasks: filtered }, this.formatSummary(filtered));
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private formatSummary(tasks: Task[]): string {
    if (tasks.length === 0) {
      return 'No tasks matched the requested filters.';
    }

    const lines = tasks.map(task => {
      const schedule = (task.trigger as any)?.timeOfDay
        ? `${(task.trigger as any).frequency || 'once'} @ ${(task.trigger as any).timeOfDay}`
        : (task.trigger as any)?.frequency || 'custom trigger';
      return `• ${task.name || 'Untitled task'} (${task.status}) — ${schedule} [${task.id}]`;
    });

    return ['Tasks found:', ...lines].join('\n');
  }
}

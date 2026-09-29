import { container } from 'tsyringe';

import type { Trigger, TriggerState } from './trigger';

export class LocalTaskTrigger implements Trigger {
  private constructor(
    private readonly taskService: import('../task/task-service').TaskService,
    private readonly taskId: string
  ) {}

  static async create(sessionId: string, taskId: string): Promise<LocalTaskTrigger> {
    const { TaskService } = await import('../task/task-service');
    const taskService = container.resolve(TaskService);
    const parent = await taskService.resolveTaskBySessionId(sessionId);
    const target = await taskService.getTask(taskId);
    if (!parent || !target || target.parentTaskId !== parent.id) {
      throw new Error('Task wait requires a child task of this session.');
    }
    return new LocalTaskTrigger(taskService, taskId);
  }

  async check(): Promise<TriggerState> {
    const status = (await this.taskService.getTask(this.taskId))?.status ?? 'missing';
    if (status === 'missing') throw new Error(`Task not found: ${this.taskId}`);
    return {
      triggered: ['completed', 'failed', 'cancelled', 'error'].includes(status),
      status,
    };
  }
}

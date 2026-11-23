import { container } from 'tsyringe';

import type { Trigger, TriggerState } from './trigger';

/** Namespaces whose committed writes can change a task's status (as the task change stream). */
const TASK_STATUS_NAMESPACES = ['tasks', 'managed-task-runtime'] as const;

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

  /** SQLite commit notifications: the wait re-reads the task only after a write. */
  async subscribe(onChange: () => void): Promise<() => void> {
    const { FileStorageManager } = await import('../core/file-storage-manager');
    const storage = container.resolve(FileStorageManager);
    const releases: Array<() => void> = [];
    try {
      for (const namespace of TASK_STATUS_NAMESPACES) {
        releases.push(await storage.subscribeNamespace(namespace, onChange));
      }
    } catch (error) {
      releases.forEach(release => release());
      throw error;
    }
    return () => releases.splice(0).forEach(release => release());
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

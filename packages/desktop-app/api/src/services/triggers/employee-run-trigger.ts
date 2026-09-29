import type { ToolExecutionContext } from '../tool/tool-provider-types';
import type { Trigger, TriggerState } from './trigger';

export class EmployeeRunTrigger implements Trigger {
  private attempt = 0;

  constructor(
    private readonly employeeId: string,
    private readonly taskId: string,
    private readonly runId: string,
    private readonly context: ToolExecutionContext
  ) {}

  async check(): Promise<TriggerState> {
    const { executeEmployeeTaskOperation } = await import('../devices/employee-task-dispatch');
    const result = await executeEmployeeTaskOperation(
      { action: 'get_run', employee_id: this.employeeId, taskId: this.taskId, runId: this.runId },
      { ...this.context, id: `${this.context.id ?? 'task-wait'}:${this.attempt++}` }
    );
    if (result.isError) {
      const content = Array.isArray(result.content)
        ? (result.content as Array<{ type?: string; text?: string }>)
        : [];
      const message = content.find(item => item.type === 'text')?.text;
      throw new Error(message || 'Employee task status check failed.');
    }
    const detail = result._meta?.result as { run?: { status?: string } } | undefined;
    const status = detail?.run?.status;
    if (!status) throw new Error('Employee task status is unavailable.');
    return {
      triggered: ['succeeded', 'failed', 'cancelled'].includes(status),
      status,
    };
  }
}

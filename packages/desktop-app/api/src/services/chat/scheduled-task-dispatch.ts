import type { MessageOrigin, Task } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../tool/tool-provider-types';

const SCHEDULED_TASK_ORIGIN = Symbol('scheduler-owned-task-origin');
type ScheduledOrigin = Omit<MessageOrigin, 'deviceId'>;
type DispatchContext = ToolExecutionContext & { [SCHEDULED_TASK_ORIGIN]?: ScheduledOrigin };

/** Scheduler-only provenance. JSON metadata and tool arguments cannot mint this marker. */
export function withScheduledTaskDispatch(
  context: ToolExecutionContext,
  task: Task,
  agentId: string | null,
  sessionId: string | undefined
): ToolExecutionContext {
  if (!agentId || !sessionId || sessionId === 'hidden' || !task.workspaceId) return context;
  return {
    ...context,
    [SCHEDULED_TASK_ORIGIN]: Object.freeze({
      agentId,
      sessionId,
      workspaceId: task.workspaceId,
      kind: task.kind === 'project' ? 'project' : 'task',
      title: task.name,
      taskId: task.id,
      ...(task.ticketId ? { ticketId: task.ticketId } : {}),
    }),
  } as DispatchContext;
}

export function getScheduledTaskOrigin(context?: ToolExecutionContext): ScheduledOrigin | undefined {
  return (context as DispatchContext | undefined)?.[SCHEDULED_TASK_ORIGIN];
}
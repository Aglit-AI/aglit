import type { MessageOrigin, Task } from '@aglit-ai/types';

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** Inputs are read from the sending session, never receiving-task metadata or tool arguments. */
export function buildMessageOrigin(
  identity: { employeeId: string; sessionId: string; deviceId: string },
  config: Record<string, unknown>,
  task?: Task | null
): MessageOrigin | undefined {
  if (config.employeeId !== identity.employeeId) return undefined;
  const sessionTask =
    task && config.taskId === task.id && task.chatSessionId === identity.sessionId ? task : null;
  if (!text(config.title) && !sessionTask) return undefined;
  const boundTask = sessionTask;
  return {
    ...identity,
    kind: boundTask ? (boundTask.kind === 'project' ? 'project' : 'task') : 'chat',
    title: (text(boundTask?.name) ?? text(config.title) ?? 'Untitled chat').slice(0, 300),
    ...(boundTask
      ? { taskId: boundTask.id, ...(boundTask.ticketId ? { ticketId: boundTask.ticketId } : {}) }
      : {}),
  };
}

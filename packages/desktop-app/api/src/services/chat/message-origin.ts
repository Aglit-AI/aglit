import type { MessageOrigin, Task } from '@aglit-ai/types';

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** Inputs are read from the sending session, never receiving-task metadata or tool arguments. */
export function buildMessageOrigin(
  identity: { agentId: string; sessionId: string; deviceId: string },
  config: Record<string, unknown>,
  task?: Task | null
): MessageOrigin | undefined {
  if (config.agentId !== identity.agentId) return undefined;
  const sessionTask =
    task && config.taskId === task.id && task.chatSessionId === identity.sessionId ? task : null;
  const workspaceId = text(config.workspaceId) ?? text(sessionTask?.workspaceId);
  if (!workspaceId) return undefined;
  const boundTask = sessionTask?.workspaceId === workspaceId ? sessionTask : null;
  return {
    ...identity,
    workspaceId,
    kind: boundTask ? (boundTask.kind === 'project' ? 'project' : 'task') : 'chat',
    title: (text(boundTask?.name) ?? text(config.title) ?? 'Untitled chat').slice(0, 300),
    ...(boundTask
      ? { taskId: boundTask.id, ...(boundTask.ticketId ? { ticketId: boundTask.ticketId } : {}) }
      : {}),
  };
}

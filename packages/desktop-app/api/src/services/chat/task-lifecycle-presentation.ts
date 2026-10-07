import type { Task, ToolResultMeta } from '@aglit-ai/types';
import { getTaskLifecycleActor, type TaskLifecycleActor } from './task-lifecycle-context';
import { appendSessionTimelineEntry } from './session-timeline-log';

type Event = NonNullable<ToolResultMeta['taskLifecycle']>;

export function buildTaskLifecycleEvent(
  task: Task,
  previousStatus: Task['status'] | undefined,
  actor?: TaskLifecycleActor
): Event | undefined {
  const action = previousStatus === undefined ? 'created' :
    task.status !== previousStatus && task.status === 'paused' ? 'paused' :
    task.status !== previousStatus && task.status === 'completed' ? 'completed' : undefined;
  if (!action) return undefined;
  const origin = actor?.origin;
  const source = origin?.workspaceId === task.workspaceId ? origin : undefined;
  return {
    eventId: `${task.id}:${action}:${task.updatedAt}`,
    action,
    actorLabel: actor?.kind === 'user' ? 'User' : source?.ticketId ?? actor?.label ?? 'System',
    taskId: task.id,
    ...(task.ticketId ? { ticketId: task.ticketId } : {}),
    ...(source ? { navigation: {
      kind: 'chat' as const,
      path: `/devices/${encodeURIComponent(source.deviceId)}/workspaces/${encodeURIComponent(source.workspaceId)}/chats/${encodeURIComponent(source.sessionId)}`,
      sessionId: source.sessionId,
      agentId: source.agentId,
      deviceId: source.deviceId,
      workspaceId: source.workspaceId,
    } } : {}),
  };
}

/** Called only after the canonical task transition commits. Never infers the actor from requester. */
export function persistTaskLifecycleEvent(
  task: Task,
  previousStatus: Task['status'] | undefined,
  resolvePath: (agentId: string, sessionId: string) => string
) {
  const event = buildTaskLifecycleEvent(task, previousStatus, getTaskLifecycleActor());
  const agentId = task.sequence?.tool?.config?.agentId;
  if (!event || !agentId || !task.chatSessionId) return;
  return appendSessionTimelineEntry(resolvePath(agentId, task.chatSessionId), {
    role: 'system',
    content: `${event.actorLabel} ${event.action} this task`,
    timestamp: task.updatedAt,
    metadata: { source: 'task_lifecycle', messageType: 'message', taskLifecycle: event },
  });
}
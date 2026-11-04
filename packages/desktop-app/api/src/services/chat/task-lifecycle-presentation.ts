import { buildRemoteBrowserRoutePath, type Task, type ToolResultMeta } from '@aglit-ai/types';
import {
  getTaskLifecycleActor,
  getVerifiedTaskLifecycleSource,
  type TaskLifecycleActor,
} from './task-lifecycle-context';
import { appendSessionTimelineEntry } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';

type Event = NonNullable<ToolResultMeta['taskLifecycle']>;

export function buildTaskLifecycleEvent(
  task: Task,
  previousStatus: Task['status'] | undefined,
  actor?: TaskLifecycleActor
): Event | undefined {
  const action =
    previousStatus === undefined
      ? 'created'
      : task.status !== previousStatus && task.status === 'paused'
        ? 'paused'
        : task.status !== previousStatus && task.status === 'completed'
          ? 'completed'
          : undefined;
  if (!action) return undefined;
  // The canonical task store is the receiving runtime's team. Retired task fields
  // cannot select scope; only the execution's verified same-team source may link out.
  const source = getVerifiedTaskLifecycleSource(actor);
  return {
    eventId: `${task.id}:${action}:${task.updatedAt}`,
    action,
    actorLabel: actor?.kind === 'user' ? 'User' : (source?.ticketId ?? actor?.label ?? 'System'),
    taskId: task.id,
    ...(task.ticketId ? { ticketId: task.ticketId } : {}),
    ...(source
      ? {
          navigation: {
            kind: 'chat' as const,
            path: buildRemoteBrowserRoutePath('deviceChatSession', {
              employeeId: source.deviceId,
              sessionId: source.sessionId,
            }),
            sessionId: source.sessionId,
            agentId: source.agentId,
            deviceId: source.deviceId,
          },
        }
      : {}),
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

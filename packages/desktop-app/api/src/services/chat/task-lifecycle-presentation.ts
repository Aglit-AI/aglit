import { buildEmployeeChatPath, type Task, type ToolResultMeta } from '@aglit-ai/types';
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
  actor?: TaskLifecycleActor,
  completingEmployeeName?: string
): Event | undefined {
  if (previousStatus === undefined && task.reassignmentOrigin) return undefined;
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
    actorLabel: actor?.kind === 'user' ? actor.userEmail?.trim() || 'User' : actor?.label
      ? `${actor.label}${source?.ticketId ? ` (${source.ticketId})` : ''}`
      : action === 'completed' && completingEmployeeName?.trim() ? completingEmployeeName.trim() : 'System',
    taskId: task.id,
    ...(task.ticketId ? { ticketId: task.ticketId } : {}),
    ...(source
      ? {
          navigation: {
            kind: 'chat' as const,
            path: buildEmployeeChatPath(source.employeeId, {
              deviceId: source.deviceId,
              sessionId: source.sessionId,
            }),
            sessionId: source.sessionId,
            employeeId: source.employeeId,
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
  resolvePath: (employeeId: string, sessionId: string) => string,
  completingEmployeeName?: string
) {
  const event = buildTaskLifecycleEvent(task, previousStatus, getTaskLifecycleActor(), completingEmployeeName);
  const employeeId = task.sequence?.tool?.config?.employeeId;
  if (!event || !employeeId || !task.chatSessionId) return;
  return appendSessionTimelineEntry(resolvePath(employeeId, task.chatSessionId), {
    role: 'system',
    content: `${event.actorLabel} ${event.action} this task`,
    timestamp: task.updatedAt,
    metadata: { source: 'task_lifecycle', messageType: 'message', taskLifecycle: event },
  });
}

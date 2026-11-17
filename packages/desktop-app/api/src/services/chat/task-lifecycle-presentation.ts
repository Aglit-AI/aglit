import { buildEmployeeChatPath, type Task, type ToolResultMeta } from '@aglit-ai/types';
import {
  getTaskLifecycleActor,
  getVerifiedTaskLifecycleSource,
  resolveTaskLifecycleActor,
  type TaskLifecycleActor,
} from './task-lifecycle-context';
import { appendSessionTimelineEntry } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';

type Event = NonNullable<ToolResultMeta['taskLifecycle']>;

/** Enrich old automatic creation cards only when canonical controller records agree. */
export async function resolveHistoricalTaskCreationActor(
  input: { taskId: string; employeeId: string; sessionId: string },
  dependencies: {
    task(id: string): Promise<Task | null>;
    creator(task: Task): Promise<{ taskId: string; runId: string; sessionId: string; employeeId: string } | null>;
    employeeName(id: string): Promise<string | undefined>;
  }
): Promise<Pick<Event, 'actorLabel' | 'navigation'> | undefined> {
  const task = await dependencies.task(input.taskId);
  if (!task || task.id !== input.taskId || task.chatSessionId !== input.sessionId ||
      task.sequence?.tool?.config?.employeeId !== input.employeeId) return undefined;
  const source = await dependencies.creator(task);
  if (!source) return undefined;
  const root = await dependencies.task(source.taskId);
  if (!root || root.id !== source.taskId || root.chatSessionId !== source.sessionId ||
      root.sequence?.tool?.config?.employeeId !== source.employeeId) return undefined;
  const actor = await resolveTaskLifecycleActor(
    { id: source.runId, employeeId: source.employeeId, sessionId: source.sessionId },
    dependencies.employeeName
  );
  const event = buildTaskLifecycleEvent(task, undefined, actor);
  if (!event?.navigation) return undefined;
  return { actorLabel: event.actorLabel, navigation: event.navigation };
}

export function buildTaskLifecycleEvent(
  task: Task,
  previousStatus: Task['status'] | undefined,
  actor?: TaskLifecycleActor,
  completingEmployeeName?: string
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

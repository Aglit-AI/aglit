import type { P1ChatSessionContext, SessionConversation, Task } from '@aglit-ai/types';
import type { ChatRouteTarget } from './chatRouteTarget';

type SessionTaskIdentitySource = {
  id?: SessionConversation['id'];
  taskId?: SessionConversation['taskId'];
  sessionContext?: SessionConversation['sessionContext'] | P1ChatSessionContext;
};

const readRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readString = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const TASK_SESSION_ID_PATTERN =
  /^task-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-|$)/i;

export const taskIdFromSessionId = (sessionId: unknown): string =>
  readString(sessionId).match(TASK_SESSION_ID_PATTERN)?.[1] ?? '';

/** A stale/deleted optional task title is absent metadata, not a failed chat. */
export const isMissingTaskPresentation = (error: unknown): boolean =>
  typeof error === 'string' && /^Task not found: [^\r\n]+(?:\r?\n|$)/.test(error);

export const readPersistedTaskTitle = (task: unknown): string => {
  const record = readRecord(task);
  return readString(record?.name) || readString(record?.title);
};

export type PersistedTaskPresentationMetadata = {
  title: string;
  kind?: 'chat' | 'task' | 'project';
  icon?: Task['icon'];
  ticketLabel: string;
  requestedByEmail: string;
  participantEmails?: string[];
  reassignmentOrigin?: ChatRouteTarget;
  reassignmentTarget?: ChatRouteTarget;
  project?: { id: string; name: string; color: string; isSelf: boolean; icon?: Task['icon'] };
};

export const resolveTaskPresentationLookupId = ({
  taskId,
  sessionId,
}: {
  taskId?: string | null;
  sessionId?: string | null;
}): string => readString(taskId) || taskIdFromSessionId(sessionId);

const readReassignmentChat = (value: unknown): ChatRouteTarget | undefined => {
  const data = readRecord(value);
  const deviceId = readString(data?.deviceId);
  const employeeId = readString(data?.employeeId);
  const sessionId = readString(data?.sessionId);
  return deviceId && employeeId && sessionId ? { deviceId, employeeId, sessionId } : undefined;
};

export const readPersistedTaskPresentationMetadata = (
  task: unknown
): PersistedTaskPresentationMetadata => {
  const record = readRecord(task);
  const reassignment = readRecord(record?.reassignment);
  const reassignmentOrigin = readReassignmentChat(record?.reassignmentOrigin);
  const reassignmentTarget =
    reassignment?.status === 'committed' || reassignment?.status === 'completed'
      ? readReassignmentChat(reassignment.destination)
      : undefined;
  const reference = readRecord(record?.projectReference);
  const isProject = record?.kind === 'project';
  const projectId = isProject
    ? readString(record?.id)
    : reference?.status === 'project'
      ? readString(reference.projectId)
      : '';
  const projectName = isProject
    ? readPersistedTaskTitle(record)
    : reference?.status === 'project'
      ? readString(reference.projectName)
      : '';
  const projectColor = readString(isProject ? record?.projectColor : reference?.projectColor);
  return {
    title: readPersistedTaskTitle(record),
    ...(reassignmentOrigin ? { reassignmentOrigin } : {}),
    ...(reassignmentTarget ? { reassignmentTarget } : {}),
    ...(Array.isArray(record?.participantEmails)
      ? { participantEmails: record.participantEmails.filter((value): value is string => typeof value === 'string') }
      : {}),
    ...(record?.kind === 'project' || record?.kind === 'task' || record?.kind === 'chat' ? { kind: record.kind } : {}),
    ...(record?.icon ? { icon: record.icon as Task['icon'] } : {}),
    ticketLabel: readString(record?.ticketId) || readString(record?.ticket_id),
    requestedByEmail: (
      readString(record?.requestedByEmail) || readString(record?.requestedBy)
    ).toLowerCase(),
    ...(projectId && projectName
      ? {
          project: {
            id: projectId,
            name: projectName,
            color: /^#[0-9a-f]{6}$/i.test(projectColor) ? projectColor : '#6366f1',
            isSelf: isProject,
            ...((isProject ? record?.icon : reference?.projectIcon)
              ? { icon: (isProject ? record?.icon : reference?.projectIcon) as Task['icon'] }
              : {}),
          },
        }
      : {}),
  };
};

export const resolveSessionTaskId = (conversation?: SessionTaskIdentitySource | null): string => {
  const context = readRecord(conversation?.sessionContext);
  const contextTask = readRecord(context?.task);
  return (
    readString(conversation?.taskId) ||
    readString(context?.taskId) ||
    readString(context?.task_id) ||
    readString(contextTask?.id) ||
    readString(contextTask?.taskId) ||
    taskIdFromSessionId(conversation?.id)
  );
};

import type { P1ChatSessionContext, SessionConversation, SessionModelUsage, Task } from '@aglit-ai/types';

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

export type TaskCompletionStatus = 'completed' | 'cancelled';

export const readTaskCompletionStatus = (task: unknown): TaskCompletionStatus | undefined => {
  const record = readRecord(task);
  if (!record || record.kind === 'chat') return undefined;
  if (record.status === 'cancelled' || record.resolution === 'cancelled' ||
      record.resolution === 'duplicate' || record.resolution === 'wont_do') return 'cancelled';
  return record.status === 'completed' ? 'completed' : undefined;
};

export type PersistedTaskPresentationMetadata = {
  title: string;
  kind?: 'chat' | 'task';
  icon?: Task['icon'];
  status?: string;
  chatSessionId?: string;
  resolution?: string;
  ticketLabel: string;
  requestedByEmail: string;
  participantEmails?: string[];
  usage?: SessionModelUsage;
  settings?: { delegated: boolean; managed: boolean; accentColor: string };
};

export const resolveTaskPresentationLookupId = ({
  taskId,
  sessionId,
}: {
  taskId?: string | null;
  sessionId?: string | null;
}): string => readString(taskId) || taskIdFromSessionId(sessionId);

export const readPersistedTaskPresentationMetadata = (
  task: unknown,
  usage?: SessionModelUsage
): PersistedTaskPresentationMetadata => {
  const record = readRecord(task);
  const kind = record?.kind === 'project' ? 'task' : record?.kind;
  return {
    title: readPersistedTaskTitle(record),
    status: readString(record?.status),
    chatSessionId: readString(record?.chatSessionId) || undefined,
    resolution: readString(record?.resolution),
    ...(usage && kind !== 'chat' ? { usage } : {}),
    ...(Array.isArray(record?.participantEmails)
      ? { participantEmails: record.participantEmails.filter((value): value is string => typeof value === 'string') }
      : {}),
    ...(kind === 'task' || kind === 'chat' ? { kind } : {}),
    ...(kind !== 'chat' && record?.icon ? { icon: record.icon as Task['icon'] } : {}),
    ...(record && kind !== 'chat' ? { settings: {
      delegated: Boolean(record.delegatedExecution),
      managed: Boolean(record.managedSource || record.importSource || record.reportHandoffPolicy),
      accentColor: readString(record.projectColor),
    } } : {}),
    ticketLabel: readString(record?.ticketId) || readString(record?.ticket_id),
    requestedByEmail: (
      readString(record?.requestedByEmail) || readString(record?.requestedBy)
    ).toLowerCase(),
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

import type { P1ChatSessionContext, SessionConversation } from '@aglit-ai/types';

type SessionTaskIdentitySource = {
  taskId?: SessionConversation['taskId'];
  sessionContext?: SessionConversation['sessionContext'] | P1ChatSessionContext;
};

const readRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readString = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

export const readPersistedTaskTitle = (task: unknown): string => {
  const record = readRecord(task);
  return readString(record?.name) || readString(record?.title);
};

export const resolveSessionTaskId = (
  conversation?: SessionTaskIdentitySource | null
): string => {
  const context = readRecord(conversation?.sessionContext);
  const contextTask = readRecord(context?.task);
  return (
    readString(conversation?.taskId) ||
    readString(context?.taskId) ||
    readString(context?.task_id) ||
    readString(contextTask?.id) ||
    readString(contextTask?.taskId)
  );
};

import { create } from 'zustand';

type TaskScope = { deviceId: string; employeeId: string };
type TaskChatScope = TaskScope & { sessionId: string };
export type TaskChatReturn = { collection: TaskScope; chat: TaskChatScope };
const STORAGE_KEY = 'aglit:tasks:chat-return:v2';

const isScope = (value: unknown): value is TaskScope => {
  if (!value || typeof value !== 'object') return false;
  const scope = value as Partial<TaskScope>;
  return [scope.deviceId, scope.employeeId].every(
    field => typeof field === 'string' && field.trim().length > 0
  );
};

const isChatScope = (value: unknown): value is TaskChatScope =>
  isScope(value) &&
  'sessionId' in value &&
  typeof value.sessionId === 'string' &&
  value.sessionId.trim().length > 0;

function readReturnContext(): TaskChatReturn | null {
  try {
    if (typeof window === 'undefined') return null;
    const value = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || 'null');
    if (
      !value ||
      !isScope(value.collection) ||
      !isChatScope(value.chat)
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

/** Navigation context only; every destination still passes normal scope authorization. */
export function resolveTaskChatReturn(
  context: TaskChatReturn | null,
  chat: {
    deviceId?: string | null;
    employeeId?: string | null;
    sessionId?: string | null;
  }
): TaskScope | null {
  if (!context || !chat.sessionId) return null;
  return context.chat.deviceId === chat.deviceId &&
    context.chat.employeeId === chat.employeeId &&
    context.chat.sessionId === chat.sessionId
    ? context.collection
    : null;
}

export const useTaskChatReturnStore = create<{
  context: TaskChatReturn | null;
  setContext: (context: TaskChatReturn) => void;
}>(set => ({
  context: readReturnContext(),
  setContext: context => {
    try {
      if (typeof window !== 'undefined') {
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(context));
      }
    } catch {
      // Keep return navigation working in memory when storage is unavailable.
    }
    set({ context });
  },
}));

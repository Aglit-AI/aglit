import { create } from 'zustand';

type TaskScope = { deviceId: string; workspaceId: string; agentId: string };
type TaskChatScope = TaskScope & { sessionId: string };
export type TaskChatReturn = { collection: TaskScope; chat: TaskChatScope };
const STORAGE_KEY = 'aglit:tasks:chat-return:v1';

const isScope = (value: unknown): value is TaskScope => {
  if (!value || typeof value !== 'object') return false;
  const scope = value as Partial<TaskScope>;
  return [scope.deviceId, scope.workspaceId, scope.agentId].every(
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
      !isChatScope(value.chat) ||
      value.collection.workspaceId !== value.chat.workspaceId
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
    workspaceId?: string | null;
    agentId?: string | null;
    sessionId?: string | null;
  }
): TaskScope | null {
  if (!context || !chat.sessionId) return null;
  return context.chat.deviceId === chat.deviceId &&
    context.chat.workspaceId === chat.workspaceId &&
    context.chat.agentId === chat.agentId &&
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

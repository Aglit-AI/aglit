import { useQuery } from '@tanstack/react-query';
import { p1_todoTools } from '../../generated/tool-client';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { usePersistedTaskMetadata } from '../../hooks/usePersistedTaskTitle';
import { readTaskCompletionStatus } from '../../utils/persistedTaskTitle';
import { normalizeTodos } from '../chat/dialog/useChatTodo';
import type { TodoProps } from '../chat/shared/ChatInputPanel';


/** The chat's to-dos, loaded once per chat and shared by every card that shows them. */
function useChatTodos({ deviceId, employeeId, sessionId }: { deviceId: string; employeeId: string; sessionId: string }) {
  const identity = useTaskQueryIdentity(deviceId);
  return useQuery({
    queryKey: ['notification-chat-todos', identity.key, deviceId, employeeId, sessionId],
    enabled: identity.ready, staleTime: 30_000, retry: false,
    queryFn: async () => {
      const result = await p1_todoTools.todo({ action: 'view' }, 'Load session todos for a notification', {
        deviceId, employeeId, sessionId, source: 'user', userInitiated: true, persistExecution: false,
      });
      const data = result.success && result.data ? result.data as { todos?: unknown; items?: unknown } : null;
      const raw = Array.isArray(data?.todos) ? data.todos : data?.items;
      if (!Array.isArray(raw)) throw new Error('To-dos could not be loaded.');
      return normalizeTodos(raw);
    },
  });
}

/**
 * The chat's to-do button for a card's chat input, in the same place as in the chat
 * itself (beside send), so it never shifts the card's title. Absent when the chat has none.
 */
export function useNotificationTodo(scope: { deviceId: string; employeeId: string; sessionId: string; taskId?: string }): TodoProps | undefined {
  const todos = useChatTodos(scope);
  const { data: task } = usePersistedTaskMetadata({ ...scope, enabled: Boolean(scope.taskId) });
  const taskCompletionStatus = readTaskCompletionStatus(task);
  if (!taskCompletionStatus && !todos.data?.some(item => !item.type || item.type === 'todo')) return undefined;
  return {
    taskId: scope.taskId,
    taskCompletionStatus,
    queuedMessages: todos.data ?? [],
    dialogProps: { sessionId: scope.sessionId },
    onOpenDialogRequest: () => { void todos.refetch(); },
  };
}

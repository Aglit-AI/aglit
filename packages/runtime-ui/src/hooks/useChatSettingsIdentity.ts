import {
  selectScopedConversation,
  selectEmployeeConversation,
  useSessionConversationStore,
} from '../stores/sessionConversationStore';
import { resolveSessionTaskId, resolveTaskPresentationLookupId } from '../utils/persistedTaskTitle';
import { usePersistedTaskMetadata } from './usePersistedTaskTitle';

export function useChatSettingsIdentity(scope: {
  sessionId?: string | null;
  taskId?: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
}) {
  const conversation = useSessionConversationStore(state =>
    !scope.sessionId
      ? undefined
      : scope.employeeId
        ? selectScopedConversation(state.conversations, scope.sessionId, scope)
        : scope.deviceId
          ? selectEmployeeConversation(state.conversations, scope.sessionId, scope)
          : state.conversations[scope.sessionId]
  );
  const taskId = resolveTaskPresentationLookupId({
    taskId: scope.taskId || resolveSessionTaskId(conversation),
    sessionId: scope.sessionId,
  });
  const employeeId = scope.employeeId || conversation?.employeeId;
  const metadata = usePersistedTaskMetadata({ ...scope, employeeId, taskId });
  const persistedKind = metadata.data?.kind;
  const kind = persistedKind ?? (taskId ? 'task' : 'chat');
  const label = kind === 'task' ? 'Task' : 'Chat';
  return { kind, label, settingsLabel: `${label} settings`, taskId, employeeId,
    isLoading: metadata.isLoading, error: metadata.error, refetch: metadata.refetch };
}

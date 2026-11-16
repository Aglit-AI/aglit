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
  const kind =
    metadata.data?.kind || (metadata.data?.project?.isSelf ? 'project' : taskId ? 'task' : 'chat');
  const label = kind === 'project' ? 'Project' : kind === 'task' ? 'Task' : 'Chat';
  return { kind, label, settingsLabel: `${label} settings`, taskId, employeeId,
    isLoading: metadata.isLoading, error: metadata.error, refetch: metadata.refetch };
}

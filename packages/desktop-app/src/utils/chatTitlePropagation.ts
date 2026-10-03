import { useSessionConversationStore } from '../stores/sessionConversationStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';

export function propagateChatTitle(
  sessionId: string,
  agentId: string,
  title: string,
  taskId?: string | null,
  scope?: { deviceId?: string | null; workspaceId?: string | null }
) {
  const dock = useWebChatDockStore.getState();
  const owners = dock.chats.filter(
    chat =>
      chat.sessionId === sessionId &&
      chat.agentId === agentId &&
      (!scope || (chat.deviceId === scope.deviceId && chat.workspaceId === scope.workspaceId))
  );
  if (owners.length > 1) return;
  const owner = owners[0];
  const targetScope =
    scope ?? (owner ? { deviceId: owner.deviceId, workspaceId: owner.workspaceId } : undefined);
  const relatedChats =
    taskId && targetScope?.deviceId && targetScope.workspaceId
      ? dock.chats.filter(
          chat =>
            chat.taskId === taskId &&
            chat.deviceId === targetScope.deviceId &&
            chat.workspaceId === targetScope.workspaceId
        )
      : [];
  const targets = new Set([
    JSON.stringify([sessionId, agentId]),
    ...relatedChats.map(chat => JSON.stringify([chat.sessionId, chat.agentId])),
  ]);
  const matches = (
    id: string,
    ownerId: string,
    context?: { deviceId?: unknown; workspaceId?: unknown }
  ) =>
    targets.has(JSON.stringify([id, ownerId])) &&
    (!targetScope ||
      ((context?.deviceId ?? null) === (targetScope.deviceId ?? null) &&
        (context?.workspaceId ?? null) === (targetScope.workspaceId ?? null)));
  const patchContext = <T extends object>(context?: T) => ({
    ...context,
    titleSource: 'explicit' as const,
    ...(taskId ? { taskTitle: title, taskName: title } : {}),
  });
  const store = useSessionConversationStore.getState();
  for (const conversation of Object.values(store.conversations)) {
    if (matches(conversation.id, conversation.agentId, conversation.sessionContext)) {
      store.updateConversation(conversation.id, {
        ...conversation,
        title,
        sessionContext: patchContext(conversation.sessionContext),
      });
    }
  }
  useSessionHistoryStore.setState(state => ({
    summaries: state.summaries.map(summary =>
      matches(summary.id, summary.agentId, summary.sessionContext)
        ? { ...summary, title, sessionContext: patchContext(summary.sessionContext) }
        : summary
    ),
  }));
  for (const chat of dock.chats) {
    if (matches(chat.sessionId, chat.agentId, chat)) {
      dock.updateChat(chat, { title, hasExplicitTitle: true });
    }
  }
}

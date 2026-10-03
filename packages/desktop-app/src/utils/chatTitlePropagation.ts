import { useSessionConversationStore } from '../stores/sessionConversationStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';

export function propagateChatTitle(
  sessionId: string,
  agentId: string,
  title: string,
  taskId?: string | null
) {
  const dock = useWebChatDockStore.getState();
  const owner = dock.chats.find(chat => chat.sessionId === sessionId && chat.agentId === agentId);
  const relatedChats =
    taskId && owner?.deviceId && owner.workspaceId
      ? dock.chats.filter(
          chat =>
            chat.taskId === taskId &&
            chat.deviceId === owner.deviceId &&
            chat.workspaceId === owner.workspaceId
        )
      : [];
  const targets = new Set([
    JSON.stringify([sessionId, agentId]),
    ...relatedChats.map(chat => JSON.stringify([chat.sessionId, chat.agentId])),
  ]);
  const matches = (id: string, ownerId: string) => targets.has(JSON.stringify([id, ownerId]));
  const patchContext = <T extends object>(context?: T) => ({
    ...context,
    titleSource: 'explicit' as const,
    ...(taskId ? { taskTitle: title, taskName: title } : {}),
  });
  const store = useSessionConversationStore.getState();
  for (const conversation of Object.values(store.conversations)) {
    if (matches(conversation.id, conversation.agentId)) {
      store.updateConversation(conversation.id, {
        ...conversation,
        title,
        sessionContext: patchContext(conversation.sessionContext),
      });
    }
  }
  useSessionHistoryStore.setState(state => ({
    summaries: state.summaries.map(summary =>
      matches(summary.id, summary.agentId)
        ? { ...summary, title, sessionContext: patchContext(summary.sessionContext) }
        : summary
    ),
  }));
  for (const chat of dock.chats) {
    if (matches(chat.sessionId, chat.agentId)) {
      dock.updateChat(chat.sessionId, { title, hasExplicitTitle: true });
    }
  }
}

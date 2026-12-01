import type { SessionConversation } from '@aglit-ai/types';
import { useSessionConversationStore } from '../stores/sessionConversationStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';

export function propagateChatTitle(
  sessionId: string,
  employeeId: string,
  title: string,
  taskId?: string | null,
  scope?: { deviceId?: string | null },
  currentSession?: SessionConversation | null
) {
  const dock = useWebChatDockStore.getState();
  const owners = dock.chats.filter(
    chat =>
      chat.sessionId === sessionId &&
      chat.employeeId === employeeId &&
      (!scope || chat.deviceId === scope.deviceId)
  );
  if (owners.length > 1) return;
  const owner = owners[0];
  const targetScope =
    scope ?? (owner ? { deviceId: owner.deviceId } : undefined);
  const relatedChats =
    taskId && targetScope?.deviceId
      ? dock.chats.filter(
          chat =>
            chat.taskId === taskId &&
            chat.deviceId === targetScope.deviceId
        )
      : [];
  const targets = new Set([
    JSON.stringify([sessionId, employeeId]),
    ...relatedChats.map(chat => JSON.stringify([chat.sessionId, chat.employeeId])),
  ]);
  const matches = (
    id: string,
    ownerId: string,
    context?: { deviceId?: unknown }
  ) =>
    targets.has(JSON.stringify([id, ownerId])) &&
    (!targetScope ||
      (context?.deviceId ?? null) === (targetScope.deviceId ?? null));
  const patchContext = <T extends object>(context?: T) => ({
    ...context,
    titleSource: 'explicit' as const,
    ...(taskId ? { taskTitle: title, taskName: title } : {}),
  });
  const store = useSessionConversationStore.getState();
  const conversations = Object.values(store.conversations).filter(conversation =>
    matches(conversation.id, conversation.employeeId, conversation.sessionContext)
  );
  if (
    currentSession?.id === sessionId && currentSession.employeeId === employeeId &&
    matches(sessionId, employeeId, currentSession.sessionContext) &&
    !conversations.some(conversation => conversation.id === sessionId && conversation.employeeId === employeeId)
  ) {
    conversations.push(currentSession);
  }
  for (const conversation of conversations) {
    store.updateConversation(conversation.id, {
      ...conversation,
      title,
      sessionContext: patchContext(conversation.sessionContext),
    });
  }
  useSessionHistoryStore.setState(state => ({
    summaries: state.summaries.map(summary =>
      matches(summary.id, summary.employeeId, summary.sessionContext)
        ? { ...summary, title, sessionContext: patchContext(summary.sessionContext) }
        : summary
    ),
  }));
  for (const chat of dock.chats) {
    if (matches(chat.sessionId, chat.employeeId, chat)) {
      dock.updateChat(chat, { title, hasExplicitTitle: true });
    }
  }
}

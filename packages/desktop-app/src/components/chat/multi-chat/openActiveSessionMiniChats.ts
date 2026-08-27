import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { resolveMiniChatTitle, useWebChatDockStore } from '../../../stores/webChatDockStore';
import { resolveSessionTaskId } from '../../../utils/persistedTaskTitle';
import {
  participantsFromSession,
  requesterEmailFromSession,
} from '../../../utils/sessionParticipants';

export const OPEN_ACTIVE_SESSION_MINI_CHATS_EVENT = 'aglit:open-active-session-mini-chats';

const readContextString = (context: unknown, key: string): string | null => {
  if (!context || typeof context !== 'object') {
    return null;
  }
  const value = (context as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};

export const openActiveSessionMiniChats = (): number => {
  const streamingStore = useSessionStreamingStore.getState();
  const conversations = useSessionConversationStore.getState().conversations;
  const scope = useRemoteScopeStore.getState();
  const route = useRemoteRouteStore.getState();
  const chats = Object.entries(streamingStore.activeSessions)
    .filter(
      ([sessionId, entry]) =>
        streamingStore.isActive(sessionId) ||
        entry.status === 'active' ||
        entry.hasPendingApproval === true
    )
    .map(([sessionId, entry]) => {
      const conversation = conversations[sessionId];
      const sessionContext = conversation?.sessionContext;
      const agentId = conversation?.agentId?.trim() || entry.agentId?.trim() || 'root-agent';
      const agentName =
        conversation?.agentName?.trim() || entry.agentName?.trim() || agentId || 'Assistant';
      const taskId = resolveSessionTaskId(conversation);
      const resolvedTitle = resolveMiniChatTitle(
        conversation?.title || entry.title,
        sessionContext,
        { taskId, fallback: entry.title || agentName }
      );
      return {
        sessionId,
        agentId,
        title: resolvedTitle.title,
        hasExplicitTitle: resolvedTitle.hasExplicitTitle,
        participants: participantsFromSession({
          agentId,
          agentName,
          sessionContext,
        }),
        requestedByEmail: requesterEmailFromSession(sessionContext),
        taskId,
        ticketLabel: readContextString(sessionContext, 'ticketId'),
        workspaceId:
          readContextString(sessionContext, 'workspaceId') ||
          scope.workspaceId ||
          route.workspaceId,
        deviceId: readContextString(sessionContext, 'deviceId') || scope.deviceId || route.deviceId,
        returnView: 'new-chat' as const,
        minimized: false,
      };
    });

  useWebChatDockStore.getState().openChats(chats);
  return chats.length;
};

export const requestOpenActiveSessionMiniChats = (): void => {
  window.dispatchEvent(new CustomEvent(OPEN_ACTIVE_SESSION_MINI_CHATS_EVENT));
};

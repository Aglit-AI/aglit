import type { MiniChatDescriptor } from '../stores/webChatDockStore';

type ChatIdentity = Pick<MiniChatDescriptor, 'sessionId' | 'agentId' | 'deviceId' | 'workspaceId'>;

const matchesIdentity = (candidate: ChatIdentity, chat: ChatIdentity): boolean =>
  candidate.sessionId === chat.sessionId &&
  candidate.agentId === chat.agentId &&
  candidate.deviceId === chat.deviceId &&
  candidate.workspaceId === chat.workspaceId;

export const resolveAuthenticatedSwitchChat = ({
  chat,
  activeSessionId,
  routeDeviceId,
  workspaceId,
  authenticatedAgentId,
  isAuthenticated,
  hasCompletedInitialAuthValidation,
  savedChat,
  hydratedIdentity,
}: {
  chat: MiniChatDescriptor | null;
  activeSessionId: string | null;
  routeDeviceId: string | null;
  workspaceId: string | null;
  authenticatedAgentId: string | null;
  isAuthenticated: boolean;
  hasCompletedInitialAuthValidation: boolean;
  savedChat: MiniChatDescriptor | null;
  hydratedIdentity: ChatIdentity | null;
}): { chat: MiniChatDescriptor; authenticatedOwner: boolean } | null => {
  if (
    !isAuthenticated ||
    !hasCompletedInitialAuthValidation ||
    !chat?.sessionId ||
    chat.sessionId !== activeSessionId ||
    !chat.deviceId ||
    chat.deviceId !== routeDeviceId ||
    !chat.workspaceId ||
    chat.workspaceId !== workspaceId ||
    !chat.agentId ||
    chat.agentId !== authenticatedAgentId
  ) {
    return null;
  }
  const hydratedForSession = hydratedIdentity?.sessionId === activeSessionId;
  if (hydratedForSession && hydratedIdentity && !matchesIdentity(hydratedIdentity, chat))
    return null;
  const authenticatedOwner = Boolean(hydratedForSession);
  if (!authenticatedOwner && (!savedChat || !matchesIdentity(savedChat, chat))) return null;
  return { chat, authenticatedOwner };
};

export const retainChatOnEmployeeSwitch = (
  chat: MiniChatDescriptor | null,
  activeSessionId: string | null,
  nextDeviceId: string | null,
  openChat: (chat: MiniChatDescriptor) => void,
  nextWorkspaceId?: string | null
): void => {
  if (
    !chat?.deviceId?.trim() ||
    !chat.workspaceId?.trim() ||
    !activeSessionId ||
    chat.sessionId !== activeSessionId ||
    !nextDeviceId?.trim() ||
    (chat.deviceId === nextDeviceId && (!nextWorkspaceId || chat.workspaceId === nextWorkspaceId))
  ) {
    return;
  }
  openChat(chat);
};

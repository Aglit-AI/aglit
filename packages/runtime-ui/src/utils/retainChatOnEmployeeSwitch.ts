import type { MiniChatDescriptor } from '../stores/webChatDockStore';

type ChatIdentity = Pick<MiniChatDescriptor, 'sessionId' | 'employeeId' | 'deviceId'>;

const matchesIdentity = (candidate: ChatIdentity, chat: ChatIdentity): boolean =>
  candidate.sessionId === chat.sessionId &&
  candidate.employeeId === chat.employeeId &&
  candidate.deviceId === chat.deviceId;

export const resolveAuthenticatedSwitchChat = ({
  chat,
  activeSessionId,
  routeDeviceId,
  authenticatedEmployeeId,
  isAuthenticated,
  hasCompletedInitialAuthValidation,
  savedChat,
  hydratedIdentity,
}: {
  chat: MiniChatDescriptor | null;
  activeSessionId: string | null;
  routeDeviceId: string | null;
  authenticatedEmployeeId: string | null;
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
    !chat.employeeId ||
    chat.employeeId !== authenticatedEmployeeId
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
  openChat: (chat: MiniChatDescriptor) => void
): void => {
  if (
    !chat?.deviceId?.trim() ||
    !activeSessionId ||
    chat.sessionId !== activeSessionId ||
    !nextDeviceId?.trim() ||
    chat.deviceId === nextDeviceId
  ) {
    return;
  }
  openChat(chat);
};

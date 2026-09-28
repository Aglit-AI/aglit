import type { MiniChatDescriptor } from '../stores/webChatDockStore';

export const retainChatOnEmployeeSwitch = (
  chat: MiniChatDescriptor | null,
  activeSessionId: string | null,
  nextDeviceId: string | null,
  openChat: (chat: MiniChatDescriptor) => void
): void => {
  if (
    !chat?.deviceId?.trim() ||
    !chat.workspaceId?.trim() ||
    !activeSessionId ||
    chat.sessionId !== activeSessionId ||
    !nextDeviceId?.trim() ||
    chat.deviceId === nextDeviceId
  ) {
    return;
  }
  openChat(chat);
};

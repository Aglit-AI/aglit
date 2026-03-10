type OpenNewChat = (windowId: string) => Promise<unknown>;

export const runNewChatAction = async (windowId: string, openNewChat: OpenNewChat) =>
  openNewChat(windowId);

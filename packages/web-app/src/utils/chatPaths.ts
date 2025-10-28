export const buildUserChatPath = (agentId: string, sessionId?: string): string => {
  const encodedAgent = encodeURIComponent(agentId);
  if (sessionId && sessionId.trim().length > 0) {
    return `/agents/${encodedAgent}/chats/${encodeURIComponent(sessionId)}`;
  }
  return `/agents/${encodedAgent}/chats`;
};

export const buildUserChatUrl = (
  agentId: string,
  options?: { sessionId?: string; origin?: string }
): string => {
  const { sessionId, origin } = options ?? {};
  const path = buildUserChatPath(agentId, sessionId);
  if (origin) {
    return `${origin.replace(/\\/$/, '')}${path}`;
  }
  return path;
};

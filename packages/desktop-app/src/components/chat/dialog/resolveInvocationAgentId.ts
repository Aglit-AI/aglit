export const resolveInvocationAgentId = (
  ...candidates: Array<string | null | undefined>
): string | null => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
};

export const resolveSessionActionAgentId = (
  sessionId: string,
  conversation: { id: string; agentId?: string | null } | null | undefined,
  currentSession: { id: string; agentId?: string | null } | null | undefined,
  fallbackAgentId: string | null | undefined
): string | null =>
  resolveInvocationAgentId(
    conversation?.id === sessionId ? conversation.agentId : null,
    currentSession?.id === sessionId ? currentSession.agentId : null,
    fallbackAgentId
  );

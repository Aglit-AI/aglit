/** Resolve routing only within the authenticated device context.
 * An existing chat's explicit owner can differ from the device's current assistant.
 * These identifiers never replace backend authorization. */
export const resolveAuthenticatedConversationAgentId = (
  context: { deviceId?: string; resolvedAgentId?: string } | null,
  deviceId: string | null,
  existingChat?: {
    sessionId: string | null;
    descriptor?: {
      sessionId: string;
      agentId: string;
      deviceId?: string | null;
    };
  },
  selection?: {
    deviceId?: string | null;
    primaryAgentId?: string | null;
  } | null
): string | null => {
  const hasResolvedContext = context?.deviceId === deviceId;
  const hasAuthenticatedSelection =
    selection?.deviceId === deviceId;
  if (!deviceId || (!hasResolvedContext && !hasAuthenticatedSelection)) {
    return null;
  }
  const descriptor = existingChat?.descriptor;
  if (
    existingChat?.sessionId &&
    descriptor?.sessionId === existingChat.sessionId &&
    descriptor.deviceId === deviceId &&
    descriptor.agentId.trim()
  ) {
    return descriptor.agentId.trim();
  }
  if (existingChat?.sessionId) {
    return null;
  }
  return context?.resolvedAgentId?.trim() || selection?.primaryAgentId?.trim() || null;
};

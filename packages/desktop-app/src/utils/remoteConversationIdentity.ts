/** Resolve routing only within the authenticated device/workspace context.
 * An existing chat's explicit owner can differ from the device's current assistant.
 * These identifiers never replace backend authorization. */
export const resolveAuthenticatedConversationAgentId = (
  context: { deviceId?: string; workspaceId?: string; resolvedAgentId?: string } | null,
  deviceId: string | null,
  workspaceId: string | null,
  existingChat?: {
    sessionId: string | null;
    descriptor?: {
      sessionId: string;
      agentId: string;
      deviceId?: string | null;
      workspaceId?: string | null;
    };
  }
): string | null => {
  if (
    !deviceId ||
    !workspaceId ||
    context?.deviceId !== deviceId ||
    context.workspaceId !== workspaceId
  ) {
    return null;
  }
  const descriptor = existingChat?.descriptor;
  if (
    existingChat?.sessionId &&
    descriptor?.sessionId === existingChat.sessionId &&
    descriptor.deviceId === deviceId &&
    descriptor.workspaceId === workspaceId &&
    descriptor.agentId.trim()
  ) {
    return descriptor.agentId.trim();
  }
  if (existingChat?.sessionId) return null;
  return context.resolvedAgentId?.trim() || null;
};

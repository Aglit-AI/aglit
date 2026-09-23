/** The employee URL omits workspace identity; accept it only from matching authenticated context. */
export const resolveAuthenticatedConversationWorkspaceId = (
  context: { deviceId?: string; workspaceId?: string } | null,
  deviceId: string | null,
  routeWorkspaceId: string | null,
  selection?: { deviceId?: string | null; workspaceId?: string | null } | null
): string | null => {
  const workspaceId =
    (context?.deviceId === deviceId ? context.workspaceId?.trim() : '') ||
    (selection?.deviceId === deviceId ? selection.workspaceId?.trim() : '');
  if (!deviceId || !workspaceId) return null;
  if (routeWorkspaceId && routeWorkspaceId !== workspaceId) return null;
  return workspaceId;
};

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
  },
  selection?: {
    deviceId?: string | null;
    workspaceId?: string | null;
    primaryAgentId?: string | null;
  } | null
): string | null => {
  const hasResolvedContext = context?.deviceId === deviceId && context.workspaceId === workspaceId;
  const hasAuthenticatedSelection =
    selection?.deviceId === deviceId && selection.workspaceId === workspaceId;
  if (!deviceId || !workspaceId || (!hasResolvedContext && !hasAuthenticatedSelection)) {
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
  if (existingChat?.sessionId) {
    return selection?.primaryAgentId?.trim() || null;
  }
  return context?.resolvedAgentId?.trim() || selection?.primaryAgentId?.trim() || null;
};

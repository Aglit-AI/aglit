/** Use authenticated context only for the exact routed device and workspace.
 * Cached/injected agent IDs do not establish ownership of another scoped chat. */
export const resolveAuthenticatedConversationAgentId = (
  context: { deviceId?: string; workspaceId?: string; resolvedAgentId?: string } | null,
  deviceId: string | null,
  workspaceId: string | null
): string | null =>
  deviceId && workspaceId && context?.deviceId === deviceId && context.workspaceId === workspaceId
    ? context.resolvedAgentId?.trim() || null
    : null;

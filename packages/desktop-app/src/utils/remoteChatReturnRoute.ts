/** Keep all routing identity together when leaving a concrete conversation. */
export function buildRemoteChatReturnRoute(
  scope: {
    agentId?: string | null;
    deviceId?: string | null;
    workspaceId?: string | null;
  },
  view: "new-chat" | "tasks" = "new-chat",
) {
  const agentId = scope.agentId?.trim() || null;
  return {
    view,
    sessionId: null,
    mode: "text" as const,
    agentId,
    sessionInitAgentId: agentId,
    deviceId: scope.deviceId?.trim() || null,
    workspaceId: scope.workspaceId?.trim() || null,
  };
}

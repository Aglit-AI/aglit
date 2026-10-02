export interface RemoteChatPreloadScope {
  isAuthenticated: boolean;
  sessionId: string | null;
  deviceId: string | null;
  workspaceId: string | null;
  agentId: string | null;
  messageLimit: number;
  toolExecutionLimit: number;
  includeFullToolData: boolean;
  launchVersion: number;
}

// This identifies a completed, authenticated initial read, not an authorization grant.
// An ownerless discovery cannot reuse it until its response has validated the owner.
export function remoteChatPreloadScopeKey(scope: RemoteChatPreloadScope): string | null {
  if (
    !scope.isAuthenticated ||
    !scope.sessionId ||
    !scope.deviceId ||
    !scope.workspaceId ||
    !scope.agentId
  ) {
    return null;
  }
  return JSON.stringify([
    scope.sessionId,
    scope.deviceId,
    scope.workspaceId,
    scope.agentId,
    scope.messageLimit,
    scope.toolExecutionLimit,
    scope.includeFullToolData,
    scope.launchVersion,
  ]);
}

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

// Per mounted page: completion is a cache hint, never an authorization decision.
// In-flight reads remain independent; only an accepted response can prevent replay.
export class RemoteChatPreloadCoordinator {
  private completedScope: string | null = null;

  reset(): void {
    this.completedScope = null;
  }

  begin(scope: RemoteChatPreloadScope) {
    const key = remoteChatPreloadScopeKey(scope);
    if (key && key === this.completedScope) {
      return null;
    }
    this.reset();
    let cancelled = false;
    return {
      isCancelled: () => cancelled,
      cancel: () => {
        cancelled = true;
      },
      adopt: (accept: () => string | null): void => {
        if (cancelled) {
          return;
        }
        // Validation and store acceptance must finish before completion is recorded.
        const ownerAgentId = accept();
        if (!cancelled && ownerAgentId) {
          this.completedScope = remoteChatPreloadScopeKey({ ...scope, agentId: ownerAgentId });
        }
      },
    };
  }
}

export interface PendingApprovalEntry {
  toolExecutionId: string;
  agentId: string;
  toolName: string;
  resolvedToolId: string;
  arguments: Record<string, any>;
  sessionId?: string;
  sessionPath?: string;
  requestedAt: string;
}

const pendingApprovals = new Map<string, PendingApprovalEntry>();

export function registerPendingApproval(entry: PendingApprovalEntry): void {
  pendingApprovals.set(entry.toolExecutionId, entry);
}

export function getPendingApproval(toolExecutionId: string): PendingApprovalEntry | undefined {
  return pendingApprovals.get(toolExecutionId);
}

export function consumePendingApproval(toolExecutionId: string): PendingApprovalEntry | undefined {
  const entry = pendingApprovals.get(toolExecutionId);
  if (entry) {
    pendingApprovals.delete(toolExecutionId);
  }
  return entry;
}

export function listPendingApprovalsForSession(sessionId: string | undefined): PendingApprovalEntry[] {
  if (!sessionId) {
    return [];
  }
  return Array.from(pendingApprovals.values()).filter(entry => entry.sessionId === sessionId);
}

export function clearPendingApprovals(): void {
  pendingApprovals.clear();
}

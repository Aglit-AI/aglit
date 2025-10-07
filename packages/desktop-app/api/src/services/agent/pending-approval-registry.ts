import { SessionPausedAction } from '@aglit-ai/types';

export interface PendingApprovalEntry {
  toolExecutionId: string;
  agentId: string;
  toolName: string;
  resolvedToolId: string;
  arguments: Record<string, any>;
  sessionId?: string;
  sessionPath?: string;
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  resolvedAt?: string;
  message?: string;
}

const pendingApprovals = new Map<string, PendingApprovalEntry>();

export function registerPendingApproval(entry: PendingApprovalEntry): void {
  pendingApprovals.set(entry.toolExecutionId, {
    ...entry,
    status: entry.status ?? 'pending'
  });
}

export function getPendingApproval(toolExecutionId: string): PendingApprovalEntry | undefined {
  return pendingApprovals.get(toolExecutionId);
}

export function consumePendingApproval(
  toolExecutionId: string,
  resolution?: { status: 'approved' | 'rejected'; resolvedAt?: string; message?: string }
): PendingApprovalEntry | undefined {
  const entry = pendingApprovals.get(toolExecutionId);
  if (!entry) {
    return undefined;
  }

  pendingApprovals.delete(toolExecutionId);

  if (!resolution) {
    return entry;
  }

  return {
    ...entry,
    status: resolution.status,
    resolvedAt: resolution.resolvedAt ?? new Date().toISOString(),
    message: resolution.message
  };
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

export function toSessionPausedAction(entry: PendingApprovalEntry): SessionPausedAction {
  return {
    id: entry.toolExecutionId,
    type: 'tool',
    status: entry.status,
    createdAt: new Date(entry.requestedAt),
    updatedAt: entry.resolvedAt ? new Date(entry.resolvedAt) : undefined,
    agentId: entry.agentId,
    sessionId: entry.sessionId,
    tool: {
      name: entry.toolName,
      resolvedId: entry.resolvedToolId,
      arguments: entry.arguments
    },
    message: entry.message
  };
}

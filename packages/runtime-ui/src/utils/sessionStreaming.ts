import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { hasRemoteWorkspaceContext } from '../config/remote-runtime';
import { sseSubscriptionManager } from '../hooks/internal/sseSubscriptionManager';

export const isTaskBackedSessionId = (value?: string | null): boolean =>
  typeof value === 'string' && value.trim().toLowerCase().startsWith('task-');

const normalizeSessionAgentName = (employeeId: string, agentName?: string | null): string => {
  const normalizedName = agentName?.trim() || '';
  const normalizedEmployeeId = employeeId.trim();

  if (/^[a-z0-9-]+-lucas-agent$/i.test(normalizedName)) {
    return 'Lucas';
  }

  if (/^[a-z0-9-]+-lucas-agent$/i.test(normalizedEmployeeId)) {
    if (
      !normalizedName ||
      normalizedName === normalizedEmployeeId ||
      /\blucas agent\b/i.test(normalizedName)
    ) {
      return 'Lucas';
    }
  }

  if (/\blucas agent\b/i.test(normalizedName)) {
    return 'Lucas';
  }

  if (
    normalizedEmployeeId === 'root-agent' &&
    hasRemoteWorkspaceContext() &&
    (!normalizedName ||
      normalizedName === normalizedEmployeeId ||
      /^root(?:\s+agent)?$/i.test(normalizedName))
  ) {
    return 'Lucas';
  }

  return normalizedName || normalizedEmployeeId;
};

export const markOptimisticRemoteSessionActive = (
  sessionId: string,
  employeeId: string,
  agentName?: string | null
): void => {
  if (!sessionId || !employeeId) {
    return;
  }
  const storeState = useSessionStreamingStore.getState();
  storeState.clearLocalStoppedSession(sessionId);
  storeState.markSessionActive(sessionId, {
    employeeId,
    agentName: normalizeSessionAgentName(employeeId, agentName),
    lastActivity: Date.now(),
    isStreaming: true,
    prewarm: false,
    showInRecentConversations: true,
  });
};

/** Start an explicit send before mounting its chat; snapshots must retain this pending turn. */
export const beginOptimisticRemoteSessionTurn = (
  sessionId: string,
  employeeId: string,
  agentName?: string | null
): (() => void) => {
  const rollback = sseSubscriptionManager.beginLocalTurn(sessionId, employeeId);
  markOptimisticRemoteSessionActive(sessionId, employeeId, agentName);
  return rollback;
};

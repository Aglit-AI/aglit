import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { hasRemoteWorkspaceContext } from '../config/remote-runtime';
import { sseSubscriptionManager } from '../hooks/internal/sseSubscriptionManager';

export const isTaskBackedSessionId = (value?: string | null): boolean =>
  typeof value === 'string' && value.trim().toLowerCase().startsWith('task-');

const normalizeSessionAgentName = (agentId: string, agentName?: string | null): string => {
  const normalizedName = agentName?.trim() || '';
  const normalizedAgentId = agentId.trim();

  if (/^[a-z0-9-]+-lucas-agent$/i.test(normalizedName)) {
    return 'Lucas';
  }

  if (/^[a-z0-9-]+-lucas-agent$/i.test(normalizedAgentId)) {
    if (
      !normalizedName ||
      normalizedName === normalizedAgentId ||
      /\blucas agent\b/i.test(normalizedName)
    ) {
      return 'Lucas';
    }
  }

  if (/\blucas agent\b/i.test(normalizedName)) {
    return 'Lucas';
  }

  if (
    normalizedAgentId === 'root-agent' &&
    hasRemoteWorkspaceContext() &&
    (!normalizedName ||
      normalizedName === normalizedAgentId ||
      /^root(?:\s+agent)?$/i.test(normalizedName))
  ) {
    return 'Lucas';
  }

  return normalizedName || normalizedAgentId;
};

export const markOptimisticRemoteSessionActive = (
  sessionId: string,
  agentId: string,
  agentName?: string | null
): void => {
  if (!sessionId || !agentId) {
    return;
  }
  const storeState = useSessionStreamingStore.getState();
  storeState.clearLocalStoppedSession(sessionId);
  storeState.markSessionActive(sessionId, {
    agentId,
    agentName: normalizeSessionAgentName(agentId, agentName),
    lastActivity: Date.now(),
    isStreaming: true,
    prewarm: false,
    showInRecentConversations: true,
  });
};

/** Start an explicit send before mounting its chat; snapshots must retain this pending turn. */
export const beginOptimisticRemoteSessionTurn = (
  sessionId: string,
  agentId: string,
  agentName?: string | null
): (() => void) => {
  const rollback = sseSubscriptionManager.beginLocalTurn(sessionId, agentId);
  markOptimisticRemoteSessionActive(sessionId, agentId, agentName);
  return rollback;
};

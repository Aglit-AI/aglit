import { useSessionStreamingStore } from '../stores/sessionStreamingStore';

export const isTaskBackedSessionId = (value?: string | null): boolean =>
  typeof value === 'string' && value.trim().toLowerCase().startsWith('task-');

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
    agentName: agentName?.trim() || agentId,
    lastActivity: Date.now(),
    isStreaming: true,
    prewarm: false,
  });
};

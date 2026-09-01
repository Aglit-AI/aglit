import { useEffect } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { useDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';

export type UseLiveStreamReconcilePollParams = {
  isOpen: boolean;
  sessionId: string | null;
  currentSession: SessionConversation | null;
  storeSessionKey: string | null;
  storeSessionEnded: boolean;
  storeSessionStopped: boolean;
  agentId: string;
  resolvedAgentId: string | null | undefined;
  hydrateSessionLiveStreams: (
    agentId: string,
    sessionId: string,
    options?: { force?: boolean }
  ) => Promise<void>;
};

export const useLiveStreamReconcilePoll = ({
  isOpen,
  sessionId,
  currentSession,
  storeSessionKey,
  storeSessionEnded,
  storeSessionStopped,
  agentId,
  resolvedAgentId,
  hydrateSessionLiveStreams,
}: UseLiveStreamReconcilePollParams) => {
  const isDocumentVisible = useDocumentVisibility();
  useEffect(() => {
    if (!isDocumentVisible || !isOpen || storeSessionEnded || storeSessionStopped) {
      return;
    }
    const targetSessionId = sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
    const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgentId ?? null;
    if (!targetSessionId || !targetAgentId) {
      return;
    }

    const hasPlaceholderStreams = (): boolean => {
      const storeStreams = useLiveStreamStore.getState().streams[targetSessionId];
      if (!storeStreams) return false;
      const placeholders = ['window', 'app', 'stream', 'terminal'];
      return Object.values(storeStreams).some(
        s =>
          s.status === 'running' &&
          (placeholders.includes((s.windowName ?? '').toLowerCase()) ||
            !s.windowName ||
            s.windowName.trim() === '')
      );
    };

    const hasReconcilableStreams = (): boolean => {
      const storeStreams = useLiveStreamStore.getState().streams[targetSessionId];
      if (!storeStreams) {
        return false;
      }

      return Object.values(storeStreams).some(stream => {
        if (stream.status === 'error' || stream.status === 'ended') {
          return false;
        }
        return true;
      });
    };

    if (!hasReconcilableStreams()) {
      return;
    }

    const interval = window.setInterval(() => {
      if (!hasReconcilableStreams()) {
        return;
      }
      const shouldForce = hasPlaceholderStreams();
      void hydrateSessionLiveStreams(targetAgentId, targetSessionId, { force: shouldForce });
    }, 5000);

    return () => {
      window.clearInterval(interval);
    };
  }, [
    agentId,
    currentSession?.agentId,
    currentSession?.id,
    hydrateSessionLiveStreams,
    isDocumentVisible,
    isOpen,
    resolvedAgentId,
    sessionId,
    storeSessionEnded,
    storeSessionKey,
    storeSessionStopped,
  ]);
};

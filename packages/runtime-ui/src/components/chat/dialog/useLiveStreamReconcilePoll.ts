import { useEffect } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import type { SSEConnectionState } from '../../../hooks/internal/sseSubscriptionManager';
import { useDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';

export type UseLiveStreamReconcilePollParams = {
  isOpen: boolean;
  sessionId: string | null;
  currentSession: SessionConversation | null;
  storeSessionKey: string | null;
  storeSessionEnded: boolean;
  storeSessionStopped: boolean;
  employeeId: string;
  resolvedEmployeeId: string | null | undefined;
  sseConnectionState?: SSEConnectionState;
  hydrateSessionLiveStreams: (
    employeeId: string,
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
  employeeId,
  resolvedEmployeeId,
  sseConnectionState,
  hydrateSessionLiveStreams,
}: UseLiveStreamReconcilePollParams) => {
  const isDocumentVisible = useDocumentVisibility();
  useEffect(() => {
    if (!isDocumentVisible || !isOpen || storeSessionEnded || storeSessionStopped) {
      return;
    }
    // SSE is the steady-state source of live-stream updates. REST snapshot polling
    // cancels in-flight HTTP/2 streams and should only run while that subscription
    // is degraded or disconnected.
    if (sseConnectionState === 'connected') {
      return;
    }
    const targetSessionId = sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
    const targetEmployeeId = currentSession?.employeeId ?? employeeId ?? resolvedEmployeeId ?? null;
    if (!targetSessionId || !targetEmployeeId) {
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

    const reconcile = () => {
      if (!hasReconcilableStreams()) {
        return;
      }
      const shouldForce = hasPlaceholderStreams();
      void hydrateSessionLiveStreams(targetEmployeeId, targetSessionId, { force: shouldForce });
    };

    reconcile();
    const interval = window.setInterval(reconcile, 5000);

    return () => {
      window.clearInterval(interval);
    };
  }, [
    employeeId,
    currentSession?.employeeId,
    currentSession?.id,
    hydrateSessionLiveStreams,
    isDocumentVisible,
    isOpen,
    resolvedEmployeeId,
    sessionId,
    sseConnectionState,
    storeSessionEnded,
    storeSessionKey,
    storeSessionStopped,
  ]);
};

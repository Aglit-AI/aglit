import {
  useCallback,
  useEffect,
  useMemo,
} from 'react';

import type { LiveStream, SessionConversation } from '@aglit-ai/types';

type SessionContextEntry = {
  liveStreamSnapshots?: Record<string, LiveStream> | null;
};

export type UseChatDialogLiveStreamsViewParams = {
  liveStreamMap: Record<string, LiveStream> | null | undefined;
  sessionId: string | null;
  currentSession: SessionConversation | null;
  agentId: string | null | undefined;
  storeActiveSession: { status?: string } | undefined;
  storeSessionEnded: boolean;
  storeSessionStopped: boolean;
  applySnapshotsToLiveStreamStore: (
    sessionId: string,
    agentId: string,
    snapshots?: Record<string, LiveStream> | null,
    options?: { force?: boolean; assumeFinalized?: boolean }
  ) => void;
  sessionContextRef: { current: Record<string, SessionContextEntry> };
};

export const useChatDialogLiveStreamsView = (params: UseChatDialogLiveStreamsViewParams) => {
  const {
    liveStreamMap,
    sessionId,
    currentSession,
    agentId,
    storeActiveSession,
    storeSessionEnded,
    storeSessionStopped,
    applySnapshotsToLiveStreamStore,
    sessionContextRef,
  } = params;

  const resolveActivityTimestamp = useCallback((entry: LiveStream): number => {
    if (
      typeof entry.latestAnnotationTimestamp === 'number' &&
      Number.isFinite(entry.latestAnnotationTimestamp)
    ) {
      return entry.latestAnnotationTimestamp;
    }

    if (entry.annotations && entry.annotations.length > 0) {
      const latestAnnotation = entry.annotations[entry.annotations.length - 1];
      if (latestAnnotation && typeof latestAnnotation.timestamp === 'number') {
        return latestAnnotation.timestamp;
      }
    }

    if (typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)) {
      return entry.createdAt;
    }

    if (typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)) {
      return entry.timestamp;
    }

    if (typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)) {
      return entry.updatedAt;
    }

    return 0;
  }, []);

  const liveStreams = useMemo<LiveStream[]>(() => {
    const storeEntries = liveStreamMap ? (Object.values(liveStreamMap) as LiveStream[]) : [];
    if (storeEntries.length === 0) {
      return [];
    }
    return [...storeEntries].sort(
      (a, b) => resolveActivityTimestamp(b) - resolveActivityTimestamp(a)
    );
  }, [liveStreamMap, resolveActivityTimestamp]);

  useEffect(() => {
    const targetSessionId = sessionId ?? currentSession?.id ?? null;
    const targetAgentId = currentSession?.agentId ?? agentId ?? null;
    const snapshots = targetSessionId
      ? sessionContextRef.current[targetSessionId]?.liveStreamSnapshots
      : undefined;
    if (!targetSessionId || !targetAgentId || !snapshots) {
      return;
    }
    const isLiveSession = Boolean(storeActiveSession) && !storeSessionEnded && !storeSessionStopped;
    if (isLiveSession) {
      return;
    }
    applySnapshotsToLiveStreamStore(targetSessionId, targetAgentId, snapshots, {
      assumeFinalized: true,
    });
    if (sessionContextRef.current[targetSessionId]) {
      sessionContextRef.current[targetSessionId] = {
        ...sessionContextRef.current[targetSessionId],
        liveStreamSnapshots: undefined,
      };
    }
  }, [
    agentId,
    applySnapshotsToLiveStreamStore,
    currentSession?.agentId,
    currentSession?.id,
    sessionContextRef,
    sessionId,
    storeActiveSession,
    storeSessionEnded,
    storeSessionStopped,
  ]);

  return {
    liveStreams,
  };
};

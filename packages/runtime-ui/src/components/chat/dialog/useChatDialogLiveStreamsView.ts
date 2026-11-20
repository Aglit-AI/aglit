import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream, SessionConversation } from '@aglit-ai/types';
import { runtimeAPI } from '../../../api/runtime-api';
import {
  getVisualFrames,
  isDesktopStream,
  isFileStream,
  isStreamRunning,
  isTerminalStream,
} from '../../../stores/liveStreamStore';
import { collapseSessionFileActivityStreams } from '../live-stream/sessionFileActivityStream';
import {
  compareStreamThumbnailOrder,
  resolveStreamCreationTimestamp,
} from './useLiveStreamUIHelpers';

const EMPTY_PARTICIPANT_SESSIONS: readonly string[] = [];

type SessionContextEntry = {
  liveStreamSnapshots?: Record<string, LiveStream> | null;
};

const isResolvedChatSessionId = (value: string | null | undefined): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 && !trimmed.startsWith('pending-session-');
};

export const publicStreamMatchesSession = (
  stream: LiveStream,
  sessionId: string | null | undefined,
  handoffSessionId?: string | null,
  participantSessionIds: readonly string[] = []
): boolean => {
  if (!sessionId) {
    return true;
  }
  if (stream.sessionId === sessionId || participantSessionIds.includes(stream.sessionId)) {
    return true;
  }
  const normalizedHandoff =
    typeof handoffSessionId === 'string' && handoffSessionId.trim().length > 0
      ? handoffSessionId.trim()
      : '';
  if (normalizedHandoff && stream.sessionId === normalizedHandoff) {
    return true;
  }
  return false;
};

export const filterPublicStreamsForSession = (
  streams: LiveStream[],
  sessionId: string | null | undefined,
  handoffSessionId?: string | null,
  participantSessionIds: readonly string[] = []
): LiveStream[] =>
  streams.filter(stream =>
    publicStreamMatchesSession(stream, sessionId, handoffSessionId, participantSessionIds)
  );

export const mergeLiveStreamsWithRetainedVisuals = (
  currentStreams: LiveStream[],
  retainedVisualStreams: LiveStream[],
  retainDuringTransition: boolean
): LiveStream[] => {
  if (!retainDuringTransition || retainedVisualStreams.length === 0) {
    return currentStreams;
  }

  const mergedByIdentity = new Map<string, LiveStream>();
  currentStreams.forEach(stream => {
    mergedByIdentity.set(`${stream.sessionId ?? 'unknown-session'}:${stream.streamId}`, stream);
  });

  retainedVisualStreams.forEach(retainedStream => {
    const identity = `${retainedStream.sessionId ?? 'unknown-session'}:${retainedStream.streamId}`;
    const currentStream = mergedByIdentity.get(identity);
    if (!currentStream || (currentStream.targetAvailability !== 'unavailable' && !isStreamRunning(currentStream) && isStreamRunning(retainedStream))) {
      mergedByIdentity.set(identity, retainedStream);
    }
  });

  return Array.from(mergedByIdentity.values());
};

export type UseChatDialogLiveStreamsViewParams = {
  liveStreamMap: Record<string, LiveStream> | null | undefined;
  sessionId: string | null;
  handoffStreamSessionId?: string | null;
  participantSessionIds?: readonly string[];
  currentSession: SessionConversation | null;
  employeeId: string | null | undefined;
  deviceId?: string | null;
  isPublicLayout: boolean;
  storeActiveSession: { status?: string; isStreaming?: boolean } | undefined;
  storeSessionEnded: boolean;
  storeSessionStopped: boolean;
  applySnapshotsToLiveStreamStore: (
    sessionId: string,
    employeeId: string,
    snapshots?: Record<string, LiveStream> | null,
    options?: { force?: boolean; assumeFinalized?: boolean }
  ) => void;
  sessionContextRef: { current: Record<string, SessionContextEntry> };
};

export const useChatDialogLiveStreamsView = (params: UseChatDialogLiveStreamsViewParams) => {
  const {
    liveStreamMap,
    sessionId,
    handoffStreamSessionId = null,
    participantSessionIds = EMPTY_PARTICIPANT_SESSIONS,
    currentSession,
    employeeId,
    deviceId,
    isPublicLayout,
    storeActiveSession,
    storeSessionEnded,
    storeSessionStopped,
    applySnapshotsToLiveStreamStore,
    sessionContextRef,
  } = params;
  const [retainedPublicStreams, setRetainedPublicStreams] = useState<LiveStream[]>([]);
  const retainedPublicStreamSessionId = sessionId ?? currentSession?.id ?? null;

  const matchesRetainedPublicStreamSession = useCallback(
    (stream: LiveStream): boolean =>
      publicStreamMatchesSession(
        stream,
        retainedPublicStreamSessionId,
        handoffStreamSessionId,
        participantSessionIds
      ),
    [handoffStreamSessionId, retainedPublicStreamSessionId, participantSessionIds]
  );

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

  const storeLiveStreams = useMemo<LiveStream[]>(() => {
    const storeEntries = liveStreamMap ? (Object.values(liveStreamMap) as LiveStream[]) : [];
    if (storeEntries.length === 0) {
      return [];
    }
    return [...storeEntries].sort(
      (a, b) => resolveActivityTimestamp(b) - resolveActivityTimestamp(a)
    );
  }, [liveStreamMap, resolveActivityTimestamp]);

  useEffect(() => {
    if (storeLiveStreams.length === 0) {
      return;
    }
    const visualStoreStreams = storeLiveStreams.filter(
      stream => matchesRetainedPublicStreamSession(stream) && getVisualFrames(stream).length > 0
    );
    if (visualStoreStreams.length > 0) {
      setRetainedPublicStreams(visualStoreStreams);
    }
  }, [matchesRetainedPublicStreamSession, storeLiveStreams]);

  useEffect(() => {
    setRetainedPublicStreams(current => current.filter(matchesRetainedPublicStreamSession));
  }, [matchesRetainedPublicStreamSession]);

  const liveStreams = useMemo<LiveStream[]>(() => {
    const currentStreams = isPublicLayout
      ? filterPublicStreamsForSession(
          storeLiveStreams,
          retainedPublicStreamSessionId,
          handoffStreamSessionId,
          participantSessionIds
        )
      : storeLiveStreams;
    const retainedVisualStreams = filterPublicStreamsForSession(
      retainedPublicStreams,
      retainedPublicStreamSessionId,
      handoffStreamSessionId,
      participantSessionIds
    );
    const explicitlyInactive =
      storeSessionEnded ||
      storeSessionStopped ||
      storeActiveSession?.status === 'ended' ||
      storeActiveSession?.status === 'stopped';
    const retainDuringTransition = storeActiveSession?.isStreaming === true || !explicitlyInactive;

    return mergeLiveStreamsWithRetainedVisuals(
      currentStreams,
      retainedVisualStreams,
      retainDuringTransition
    );
  }, [
    handoffStreamSessionId,
    participantSessionIds,
    isPublicLayout,
    retainedPublicStreamSessionId,
    retainedPublicStreams,
    storeActiveSession?.isStreaming,
    storeActiveSession?.status,
    storeLiveStreams,
    storeSessionEnded,
    storeSessionStopped,
  ]);

  const resolveStreamEntryRecency = useCallback((entry: LiveStream): number => {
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
    if (typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)) {
      return entry.updatedAt;
    }
    if (typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)) {
      return entry.timestamp;
    }
    if (typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)) {
      return entry.createdAt;
    }
    return 0;
  }, []);

  const orderedStreams = useMemo(() => {
    const normalizeIdentityValue = (value: unknown): string | null => {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return String(Math.trunc(value));
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
      }
      return null;
    };

    const isBrowserLikeStream = (stream: LiveStream): boolean => {
      const streamType = typeof stream.type === 'string' ? stream.type.toLowerCase() : '';
      if (streamType === 'browser') {
        return true;
      }
      const appId = normalizeIdentityValue(stream.appId)?.toLowerCase() ?? '';
      return (
        appId.includes('chrome') ||
        appId.includes('safari') ||
        appId.includes('firefox') ||
        appId.includes('edge') ||
        appId.includes('brave') ||
        appId.includes('opera') ||
        appId.includes('browser')
      );
    };

    const resolveTabIdentity = (stream: LiveStream): string | null => {
      const rawTabId = normalizeIdentityValue(stream.tabId);
      if (rawTabId) {
        const tabMatch = rawTabId.match(/tab:(\d+)/i);
        return tabMatch?.[1] ?? rawTabId;
      }
      const rawWindowId = normalizeIdentityValue(stream.windowId);
      if (rawWindowId && /^\d+$/.test(rawWindowId) && isBrowserLikeStream(stream)) {
        return rawWindowId;
      }
      const rawStreamId =
        typeof stream.streamId === 'string' ? stream.streamId.trim() : String(stream.streamId);
      if (!rawStreamId) {
        return null;
      }
      const streamTabMatch = rawStreamId.match(/tab:(\d+)(?::|$)/i);
      if (streamTabMatch?.[1]) {
        return streamTabMatch[1];
      }
      if (/^\d+$/.test(rawStreamId) && isBrowserLikeStream(stream)) {
        return rawStreamId;
      }
      return null;
    };

    const resolveWindowIdentity = (stream: LiveStream): string | null => {
      const rawWindowId =
        typeof stream.windowId === 'string'
          ? stream.windowId.trim()
          : typeof stream.windowId === 'number'
            ? String(stream.windowId)
            : '';
      if (rawWindowId) {
        return `window:${rawWindowId}`;
      }
      const rawStreamId =
        typeof stream.streamId === 'string' ? stream.streamId.trim() : String(stream.streamId);
      if (!rawStreamId) {
        return null;
      }
      const windowMatch = rawStreamId.match(/window:(\d+)(?::|$)/i);
      if (windowMatch?.[1]) {
        return `window:${windowMatch[1]}`;
      }
      const directNumericMatch = rawStreamId.match(/^(\d+)$/);
      if (directNumericMatch?.[1]) {
        return `window:${directNumericMatch[1]}`;
      }
      return null;
    };

    const resolveAppIdentity = (stream: LiveStream): string | null => {
      const appId = normalizeIdentityValue(stream.appId);
      return appId ? appId.toLowerCase() : null;
    };

    const resolveBrowserUrlIdentity = (stream: LiveStream): string | null => {
      if (!isBrowserLikeStream(stream)) {
        return null;
      }
      const streamRecord = stream as LiveStream & { url?: unknown; tabUrl?: unknown };
      const candidates = [streamRecord.url, streamRecord.tabUrl];
      for (const candidate of candidates) {
        const rawUrl = normalizeIdentityValue(candidate);
        if (!rawUrl) {
          continue;
        }
        try {
          const normalizedUrl = new URL(rawUrl);
          normalizedUrl.hash = '';
          return normalizedUrl.toString();
        } catch {
          // Some persisted browser streams contain a non-standard but stable URL-like value.
          return rawUrl;
        }
      }
      return null;
    };

    const resolvePriorityIdentityKey = (stream: LiveStream): string | null => {
      if (isFileStream(stream)) {
        return null;
      }
      const appKey = resolveAppIdentity(stream);
      const streamFamily = isDesktopStream(stream)
        ? 'desktop'
        : isBrowserLikeStream(stream)
          ? 'browser'
          : 'app';
      // Native streams bind an exact saved target. Distinct targets may share a URL,
      // window, or legacy tab label; only repeated snapshots of this stream collapse.
      if (stream.captureTransport === 'native-screenshot-frames' && stream.streamId) {
        return `${streamFamily}:native:${stream.streamId}`;
      }
      // A browser tab keeps the same identity while it navigates. Prefer its stable tab id over
      // URL so loading, intermediate, and final snapshots collapse into one thumbnail instead of
      // accumulating a new stream card for every navigation state.
      const tabKey = resolveTabIdentity(stream);
      if (tabKey) {
        return `${streamFamily}:tab:${tabKey}`;
      }
      const browserUrlKey = resolveBrowserUrlIdentity(stream);
      if (browserUrlKey) {
        return `browser:url:${browserUrlKey}`;
      }
      const windowKey = resolveWindowIdentity(stream);
      if (windowKey) {
        return `${streamFamily}:${windowKey}`;
      }
      if (appKey) {
        return `${streamFamily}:app:${appKey}`;
      }
      return null;
    };

    const seenStreamKeys = new Set<string>();
    const dedupedStreams = liveStreams.filter(stream => {
      // Older chats can contain peripheral snapshots from before Console owned device control.
      if (stream.registeredDeviceId && isDesktopStream(stream) &&
          stream.streamId !== `device:${stream.registeredDeviceId}` &&
          stream.streamId !== `android:${stream.registeredDeviceId}` &&
          !stream.sessionId?.startsWith('stream-only-')) return false;
      const sessionKey = stream.sessionId ?? 'unknown-session';
      const streamKey = `${sessionKey}:${stream.streamId}`;
      if (seenStreamKeys.has(streamKey)) {
        return false;
      }
      seenStreamKeys.add(streamKey);
      return true;
    });

    const normalizedStreams: LiveStream[] = [];
    const identityKeyIndex = new Map<string, number>();
    dedupedStreams.forEach(stream => {
      const priorityKey = resolvePriorityIdentityKey(stream);
      const identityKey = priorityKey ? `${stream.sessionId}:${priorityKey}` : null;
      if (!identityKey) {
        normalizedStreams.push(stream);
        return;
      }
      const existingIndex = identityKeyIndex.get(identityKey);
      if (existingIndex === undefined) {
        identityKeyIndex.set(identityKey, normalizedStreams.length);
        normalizedStreams.push(stream);
        return;
      }
      const existingStream = normalizedStreams[existingIndex];
      const existingRecency = resolveStreamEntryRecency(existingStream);
      const candidateRecency = resolveStreamEntryRecency(stream);
      const existingFrames = existingStream.frames?.length ?? 0;
      const candidateFrames = stream.frames?.length ?? 0;
      const preferCandidate =
        (candidateFrames > existingFrames && candidateFrames > 0) ||
        (candidateFrames > 0 && existingFrames === 0) ||
        (candidateFrames === existingFrames && candidateRecency > existingRecency);
      if (preferCandidate) {
        normalizedStreams[existingIndex] = {
          ...stream,
          createdAt: Math.min(
            resolveStreamCreationTimestamp(existingStream),
            resolveStreamCreationTimestamp(stream)
          ),
        };
      }
    });

    return collapseSessionFileActivityStreams(normalizedStreams).sort(compareStreamThumbnailOrder);
  }, [liveStreams, resolveStreamEntryRecency]);

  const visualStreams = useMemo(() => {
    return orderedStreams.filter(stream => {
      if (isTerminalStream(stream) || isFileStream(stream)) return false;
      return (
        getVisualFrames(stream).length > 0 ||
        ((stream.registeredDeviceId || stream.captureTransport === 'native-screenshot-frames') &&
          isStreamRunning(stream))
      );
    });
  }, [orderedStreams]);

  const desktopStream = useMemo(() => {
    const candidates = orderedStreams.filter(
      stream => isDesktopStream(stream) && !stream.registeredDeviceId
    );
    if (candidates.length === 0) return null;
    return candidates.find(isStreamRunning) ?? candidates[0];
  }, [orderedStreams]);

  const hasNonDesktopVisualStream = orderedStreams.some(
    stream => !isDesktopStream(stream) && getVisualFrames(stream).length > 0
  );

  useEffect(() => {
    if (!isPublicLayout) {
      return;
    }
    const targetSessionId = sessionId ?? currentSession?.id ?? null;
    const targetEmployeeId = currentSession?.employeeId ?? employeeId ?? null;
    if (!isResolvedChatSessionId(targetSessionId) || !targetEmployeeId) {
      return;
    }

    if (hasNonDesktopVisualStream) {
      return;
    }

    let cancelled = false;
    void runtimeAPI
      .getLiveStreamState(targetSessionId, targetEmployeeId, deviceId)
      .then(state => {
        if (cancelled || !state || typeof state !== 'object') {
          return;
        }
        const snapshotEntries = Object.values(state);
        if (snapshotEntries.length === 0) {
          return;
        }
        applySnapshotsToLiveStreamStore(
          targetSessionId,
          targetEmployeeId,
          state as Record<string, LiveStream>,
          { force: true }
        );
      })
      .catch(error => {
        console.warn(
          '[useChatDialogLiveStreamsView] Failed to backfill public live streams:',
          error
        );
      });

    return () => {
      cancelled = true;
    };
  }, [
    employeeId,
    deviceId,
    applySnapshotsToLiveStreamStore,
    currentSession?.employeeId,
    currentSession?.id,
    isPublicLayout,
    hasNonDesktopVisualStream,
    sessionId,
  ]);

  useEffect(() => {
    const targetSessionId = sessionId ?? currentSession?.id ?? null;
    const targetEmployeeId = currentSession?.employeeId ?? employeeId ?? null;
    const snapshots = targetSessionId
      ? sessionContextRef.current[targetSessionId]?.liveStreamSnapshots
      : undefined;
    if (!isResolvedChatSessionId(targetSessionId) || !targetEmployeeId || !snapshots) {
      return;
    }
    applySnapshotsToLiveStreamStore(targetSessionId, targetEmployeeId, snapshots, {
      assumeFinalized: true,
    });
    if (sessionContextRef.current[targetSessionId]) {
      sessionContextRef.current[targetSessionId] = {
        ...sessionContextRef.current[targetSessionId],
        liveStreamSnapshots: undefined,
      };
    }
  }, [
    employeeId,
    applySnapshotsToLiveStreamStore,
    currentSession?.employeeId,
    currentSession?.id,
    sessionContextRef,
    sessionId,
  ]);

  return {
    liveStreams,
    orderedStreams,
    visualStreams,
    desktopStream,
  };
};

/**
 * useLiveStreamUI - Live Stream UI State Management
 *
 * Manages the UI state for live streams in the chat dialog:
 * - Active/expanded stream selection
 * - Event listeners for tool-triggered expand/collapse
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { useTypedTranslation } from '../../../i18n';
import {
  deriveStreamTargetHints,
  getVisualFrames,
  hasUniqueStreamTargetTuple,
  isFileStream,
  isTerminalStream,
  streamMatchesTargetTuple,
} from '../../../stores/liveStreamStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { executeTool } from '../../../hooks/useToolsAPI';
import {
  getWebRtcLiveStreamKey,
  requestWebRtcRetryForStream,
} from '../live-stream/webRtcLiveStreamState';

const LAST_ACTIVE_STREAM_STORAGE_PREFIX = 'aglit:last-live-stream:';
const WINDOWED_PERSISTED_RESTORE_MIN_WIDTH_PX = 1024;

interface UseLiveStreamUIOptions {
  /** Initial active stream ID (e.g., from URL params) */
  initialActiveStreamId?: string | null;
  /** Session ID for event listener scoping */
  sessionId: string | null;
  /** Agent ID for layout persistence key */
  agentId: string | null;
  /** Whether the parent dialog is open */
  isOpen: boolean;
  /** Available live streams */
  liveStreams: LiveStream[];
  /** Ordered live streams for recency-sensitive fallback selection */
  orderedStreams: LiveStream[];
  /** Visual-only stream subset */
  visualStreams: LiveStream[];
  /** Preferred desktop stream if available */
  desktopStream: LiveStream | null;
  /** Active session id used for stream selection filters */
  sessionIdForStreams: string | null;
  /** Timeline conversation id fallback when session id is not set */
  timelineSessionId: string | null;
  /** Store resolver for stream id lookup */
  getStreamFromStore: (sessionId: string, streamId: string) => LiveStream | null;
  /** Whether current surface is public layout */
  isPublicLayout: boolean;
  /** Whether dialog is rendered in overlay/windowed mode */
  windowed?: boolean;
  /** Whether launching new streams/actions is allowed */
  allowSessionActions: boolean;
  /** Fallback session id when stream-specific one is unavailable */
  fallbackSessionId: string | null;
  /** Ensure a session exists before opening a tool stream */
  ensureSessionForVoice: () => Promise<string | null>;
  /** Notify the user with transient informational messages */
  showInfo: (message: string) => void;
  /** Force-hydrate live stream snapshots when expanded stream has sparse frames */
  forceHydrateLiveStreams?: (
    targetSessionId?: string | null,
    targetAgentId?: string | null
  ) => void;
}

interface UseLiveStreamUIResult {
  /** Currently expanded/active stream ID */
  activeStreamId: string | null;
  /** Start frame timestamp for expanded stream (for timeline navigation) */
  expandedStreamStartFrame: number | null;
  /** Open/expand a stream */
  handleOpenLiveStream: (sessionId: string, streamId: string) => void;
  /** Close the active stream view */
  handleCloseLiveStream: () => void;
  /** Set active stream ID directly */
  setActiveStreamId: React.Dispatch<React.SetStateAction<string | null>>;
  /** Set expanded stream start frame */
  setExpandedStreamStartFrame: React.Dispatch<React.SetStateAction<number | null>>;
  /** Resolved visual stream used in public layout */
  publicSelectedVisualStream: LiveStream | null;
  /** Resolved stream for expanded desktop mirroring dialog */
  activeStream: LiveStream | null;
  /** Whether a public desktop stream start request is in-flight */
  startingPublicDesktopStream: boolean;
  /** Public desktop stream start error text */
  publicDesktopStreamError: string | null;
  /** Whether terminal mirroring dialog is open */
  terminalDialogOpen: boolean;
  /** Setter for terminal dialog open state */
  setTerminalDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  /** Open desktop mirroring stream */
  handleOpenComputer: () => Promise<void>;
  /** Open terminal mirroring dialog */
  handleOpenTerminal: () => Promise<void>;
}

const toIdentifierString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
};

const normalizeNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const resolveStreamEntryRecency = (entry: LiveStream): number => {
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
};

export function resolveOpenStreamState(
  streamId: string,
  liveStreams: Array<Pick<LiveStream, 'streamId'>>
): { activeStreamId: string | null; pendingStreamId: string | null } {
  const streamExists = liveStreams.some(stream => stream.streamId === streamId);
  if (streamExists) {
    return { activeStreamId: streamId, pendingStreamId: null };
  }
  return { activeStreamId: null, pendingStreamId: streamId };
}

export function resolvePendingStreamActivation(
  pendingStreamId: string | null,
  liveStreams: Array<Pick<LiveStream, 'streamId'>>
): string | null {
  if (!pendingStreamId) {
    return null;
  }
  const streamExists = liveStreams.some(stream => stream.streamId === pendingStreamId);
  return streamExists ? pendingStreamId : null;
}

export function getPersistedLastLiveStreamId(sessionId: string | null | undefined): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const normalizedSessionId = normalizeNonEmptyString(sessionId);
  if (!normalizedSessionId) {
    return null;
  }
  try {
    const value = window.localStorage.getItem(
      `${LAST_ACTIVE_STREAM_STORAGE_PREFIX}${normalizedSessionId}`
    );
    const normalized = normalizeNonEmptyString(value);
    return normalized ?? null;
  } catch {
    return null;
  }
}

export function persistLastLiveStreamId(
  sessionId: string | null | undefined,
  streamId: string | null | undefined
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const normalizedSessionId = normalizeNonEmptyString(sessionId);
  const normalizedStreamId = normalizeNonEmptyString(streamId);
  if (!normalizedSessionId || !normalizedStreamId) {
    return;
  }
  try {
    window.localStorage.setItem(
      `${LAST_ACTIVE_STREAM_STORAGE_PREFIX}${normalizedSessionId}`,
      normalizedStreamId
    );
  } catch {
    // Ignore storage write failures.
  }
}

export function useLiveStreamUI({
  initialActiveStreamId = null,
  sessionId,
  agentId,
  isOpen,
  liveStreams,
  orderedStreams,
  visualStreams,
  desktopStream,
  sessionIdForStreams,
  timelineSessionId,
  getStreamFromStore,
  isPublicLayout,
  windowed = false,
  allowSessionActions,
  fallbackSessionId,
  ensureSessionForVoice,
  showInfo,
  forceHydrateLiveStreams,
}: UseLiveStreamUIOptions): UseLiveStreamUIResult {
  const { t } = useTypedTranslation();
  const streamMessages = useMemo(
    () => ({
      desktopAccessUnavailable: t('chat.desktopMirroring.desktopAccessUnavailable'),
      unableStartDesktopStream: t('chat.desktopMirroring.unableStartDesktopStream'),
      unableStartDesktopStreamAskAgent: t('chat.desktopMirroring.unableStartDesktopStreamAskAgent'),
      noActiveSessionOpenComputer: t('chat.desktopMirroring.noActiveSessionOpenComputer'),
      desktopStreamDidNotStart: t('chat.desktopMirroring.desktopStreamDidNotStart'),
      noActiveSessionOpenTerminal: t('chat.terminalMirroring.noActiveSessionOpenTerminal'),
      terminalAccessUnavailable: t('chat.terminalMirroring.terminalAccessUnavailable'),
    }),
    [t]
  );
  const [activeStreamId, setActiveStreamId] = useState<string | null>(initialActiveStreamId);
  const [expandedStreamStartFrame, setExpandedStreamStartFrame] = useState<number | null>(null);
  const [terminalDialogOpen, setTerminalDialogOpen] = useState(false);
  const [startingPublicDesktopStream, setStartingPublicDesktopStream] = useState(false);
  const [publicDesktopStreamError, setPublicDesktopStreamError] = useState<string | null>(null);
  const publicDesktopAutostartSessionRef = useRef<string | null>(null);
  const pendingDesktopOpenRef = useRef(false);
  const pendingDesktopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipPersistedRestoreRef = useRef(false);
  const lastPersistedStreamRef = useRef<{ sessionId: string | null; streamId: string | null }>({
    sessionId: null,
    streamId: null,
  });
  const streamSelectionSessionId = useMemo(
    () => sessionIdForStreams ?? timelineSessionId ?? fallbackSessionId ?? sessionId ?? null,
    [fallbackSessionId, sessionId, sessionIdForStreams, timelineSessionId]
  );
  const voiceSessionKey = sessionIdForStreams ?? timelineSessionId ?? '';
  const pendingStreamClick = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.pendingStreamClick ?? null
  );
  const clearStreamClick = useVoiceSessionStore(state => state.clearStreamClick);
  const [isWindowWideEnoughForPersistedRestore, setIsWindowWideEnoughForPersistedRestore] =
    useState(() => {
      if (!windowed || typeof window === 'undefined') {
        return true;
      }
      return window.innerWidth >= WINDOWED_PERSISTED_RESTORE_MIN_WIDTH_PX;
    });

  const pendingExpandedStreamRef = useRef<string | null>(null);
  const openStreamOrQueue = useCallback(
    (streamId: string) => {
      const { activeStreamId: nextActiveStreamId, pendingStreamId } = resolveOpenStreamState(
        streamId,
        liveStreams
      );
      if (nextActiveStreamId) {
        pendingExpandedStreamRef.current = null;
        setActiveStreamId(nextActiveStreamId);
        return;
      }
      pendingExpandedStreamRef.current = pendingStreamId;
    },
    [liveStreams]
  );

  // Set active stream ID from prop when opening from overlay stream click
  useEffect(() => {
    if (initialActiveStreamId && isOpen) {
      openStreamOrQueue(initialActiveStreamId);
    }
  }, [initialActiveStreamId, isOpen, openStreamOrQueue]);

  // Reset transient stream UI state when selected session changes.
  useEffect(() => {
    pendingExpandedStreamRef.current = null;
    skipPersistedRestoreRef.current = false;
  }, [streamSelectionSessionId]);

  useEffect(() => {
    if (isOpen) {
      return;
    }
    skipPersistedRestoreRef.current = false;
  }, [isOpen]);

  useEffect(() => {
    if (!windowed || typeof window === 'undefined') {
      setIsWindowWideEnoughForPersistedRestore(true);
      return;
    }
    const handleResize = () => {
      setIsWindowWideEnoughForPersistedRestore(
        window.innerWidth >= WINDOWED_PERSISTED_RESTORE_MIN_WIDTH_PX
      );
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, [windowed]);

  // Clear activeStreamId if the stream is no longer available
  useEffect(() => {
    if (!activeStreamId) {
      return;
    }
    const streamExists = liveStreams.some(stream => stream.streamId === activeStreamId);
    if (!streamExists && liveStreams.length > 0) {
      // Stream was removed, clear selection
      setActiveStreamId(null);
    }
  }, [activeStreamId, liveStreams]);

  // Promote queued stream once it becomes available.
  useEffect(() => {
    const activatedStreamId = resolvePendingStreamActivation(
      pendingExpandedStreamRef.current,
      liveStreams
    );
    if (!activatedStreamId) {
      return;
    }
    setActiveStreamId(activatedStreamId);
    pendingExpandedStreamRef.current = null;
  }, [liveStreams]);

  useEffect(() => {
    const pendingStreamId = pendingExpandedStreamRef.current;
    if (!pendingStreamId) {
      return;
    }
    const match = orderedStreams.find(stream => stream.streamId === pendingStreamId);
    if (!match) {
      return;
    }
    setActiveStreamId(match.streamId);
    pendingExpandedStreamRef.current = null;
  }, [orderedStreams]);

  const publicSelectedVisualStream = useMemo(() => {
    const localSessionId = sessionIdForStreams ?? timelineSessionId ?? null;
    const findVisualStreamById = (streamId: string): LiveStream | null => {
      const match = orderedStreams.find(stream => {
        if (stream.streamId !== streamId) {
          return false;
        }
        if (localSessionId && stream.sessionId && stream.sessionId !== localSessionId) {
          return false;
        }
        return true;
      });
      if (!match || isTerminalStream(match) || isFileStream(match)) {
        return null;
      }
      return getVisualFrames(match).length > 0 ? match : null;
    };
    if (activeStreamId) {
      const activeVisualStream = findVisualStreamById(activeStreamId);
      if (activeVisualStream) {
        return activeVisualStream;
      }
    }
    if (desktopStream && getVisualFrames(desktopStream).length > 0) {
      return desktopStream;
    }
    return visualStreams[0] ?? null;
  }, [
    activeStreamId,
    desktopStream,
    orderedStreams,
    sessionIdForStreams,
    timelineSessionId,
    visualStreams,
  ]);

  const activeStream = useMemo(() => {
    if (!activeStreamId) {
      return null;
    }
    const localSessionId = sessionIdForStreams ?? timelineSessionId ?? null;
    const streamFromStore = localSessionId
      ? getStreamFromStore(localSessionId, activeStreamId)
      : null;
    const streamFromList = liveStreams.find(stream => {
      if (stream.streamId !== activeStreamId) {
        return false;
      }
      if (localSessionId && stream.sessionId && stream.sessionId !== localSessionId) {
        return false;
      }
      return true;
    });
    const selectedStream =
      streamFromStore ??
      streamFromList ??
      liveStreams.find(stream => stream.streamId === activeStreamId) ??
      null;
    if (!selectedStream) {
      return null;
    }
    if (isTerminalStream(selectedStream) || isFileStream(selectedStream)) {
      return selectedStream;
    }
    if (getVisualFrames(selectedStream).length > 0) {
      return selectedStream;
    }
    const visualCandidates = orderedStreams.filter(stream => {
      if (isTerminalStream(stream) || isFileStream(stream)) {
        return false;
      }
      if (getVisualFrames(stream).length === 0) {
        return false;
      }
      if (localSessionId && stream.sessionId && stream.sessionId !== localSessionId) {
        return false;
      }
      return true;
    });
    if (visualCandidates.length === 0) {
      return selectedStream;
    }
    const tupleHints = deriveStreamTargetHints(undefined, [
      {
        appId: selectedStream.appId,
        windowId: toIdentifierString(selectedStream.windowId),
        tabId: toIdentifierString(selectedStream.tabId),
      },
    ]);
    if (hasUniqueStreamTargetTuple(tupleHints)) {
      const tupleMatch = visualCandidates.find(candidate =>
        streamMatchesTargetTuple(candidate, tupleHints)
      );
      if (tupleMatch) {
        return tupleMatch;
      }
    }
    const selectedAppId = normalizeNonEmptyString(selectedStream.appId)?.toLowerCase();
    if (selectedAppId) {
      const sameAppCandidates = visualCandidates.filter(
        candidate => normalizeNonEmptyString(candidate.appId)?.toLowerCase() === selectedAppId
      );
      if (sameAppCandidates.length > 0) {
        return (
          [...sameAppCandidates].sort(
            (a, b) => resolveStreamEntryRecency(b) - resolveStreamEntryRecency(a)
          )[0] ?? selectedStream
        );
      }
    }
    return (
      [...visualCandidates].sort(
        (a, b) => resolveStreamEntryRecency(b) - resolveStreamEntryRecency(a)
      )[0] ?? selectedStream
    );
  }, [
    activeStreamId,
    getStreamFromStore,
    liveStreams,
    orderedStreams,
    sessionIdForStreams,
    timelineSessionId,
  ]);

  useEffect(() => {
    if (!activeStreamId || !activeStream) {
      return;
    }
    if (activeStream.streamId === activeStreamId) {
      return;
    }
    setActiveStreamId(activeStream.streamId);
  }, [activeStream, activeStreamId]);

  useEffect(() => {
    if (windowed && !isWindowWideEnoughForPersistedRestore) {
      return;
    }
    if (skipPersistedRestoreRef.current) {
      return;
    }
    if (!isOpen || activeStreamId || initialActiveStreamId) {
      return;
    }
    const restoreSessionId = normalizeNonEmptyString(streamSelectionSessionId);
    if (!restoreSessionId) {
      return;
    }
    const persistedStreamId = getPersistedLastLiveStreamId(restoreSessionId);
    if (!persistedStreamId) {
      return;
    }
    openStreamOrQueue(persistedStreamId);
  }, [
    activeStreamId,
    initialActiveStreamId,
    isOpen,
    isWindowWideEnoughForPersistedRestore,
    openStreamOrQueue,
    windowed,
    streamSelectionSessionId,
  ]);

  useEffect(() => {
    if (!streamSelectionSessionId || !activeStreamId) {
      return;
    }
    const previous = lastPersistedStreamRef.current;
    if (
      previous.sessionId === streamSelectionSessionId &&
      previous.streamId === activeStreamId
    ) {
      return;
    }
    persistLastLiveStreamId(streamSelectionSessionId, activeStreamId);
    lastPersistedStreamRef.current = {
      sessionId: streamSelectionSessionId,
      streamId: activeStreamId,
    };
  }, [activeStreamId, streamSelectionSessionId]);

  useEffect(() => {
    if (!activeStreamId || !sessionIdForStreams || !forceHydrateLiveStreams) {
      return;
    }
    const frameCount = activeStream?.frames?.length ?? 0;
    if (frameCount <= 1) {
      forceHydrateLiveStreams(sessionIdForStreams, agentId ?? null);
    }
  }, [
    activeStream?.frames?.length,
    activeStreamId,
    agentId,
    forceHydrateLiveStreams,
    sessionIdForStreams,
  ]);

  // Listen for live stream expand/collapse events from tools
  useEffect(() => {
    if (!sessionId) {
      return;
    }

    const handleEvent = (e: CustomEvent<{ type: string; streamId?: string | null }>) => {
      if (e.detail?.type === 'live_stream_expand' && e.detail.streamId) {
        openStreamOrQueue(e.detail.streamId);
      } else if (e.detail?.type === 'live_stream_collapse') {
        skipPersistedRestoreRef.current = true;
        setActiveStreamId(null);
        setExpandedStreamStartFrame(null);
        pendingExpandedStreamRef.current = null;
      }
    };

    const eventName = `aglit-session-event-${sessionId}`;
    window.addEventListener(eventName as any, handleEvent as any);

    return () => {
      window.removeEventListener(eventName as any, handleEvent as any);
    };
  }, [openStreamOrQueue, sessionId]);

  const handleOpenLiveStream = useCallback(
    (_sessionIdArg: string, streamId: string) => {
      openStreamOrQueue(streamId);
    },
    [openStreamOrQueue]
  );

  const handleCloseLiveStream = useCallback(() => {
    skipPersistedRestoreRef.current = true;
    setActiveStreamId(null);
    setExpandedStreamStartFrame(null);
  }, []);

  useEffect(() => {
    if (!pendingStreamClick) {
      return;
    }
    const targetSessionId = sessionIdForStreams ?? timelineSessionId ?? null;
    if (!targetSessionId) {
      return;
    }
    clearStreamClick(targetSessionId);
    handleOpenLiveStream(targetSessionId, pendingStreamClick);
  }, [
    clearStreamClick,
    handleOpenLiveStream,
    pendingStreamClick,
    sessionIdForStreams,
    timelineSessionId,
  ]);

  const resolveStreamSessionId = useCallback((): string | null => {
    return sessionIdForStreams ?? timelineSessionId ?? fallbackSessionId ?? null;
  }, [fallbackSessionId, sessionIdForStreams, timelineSessionId]);

  const startDesktopStream = useCallback(
    async ({
      targetSessionId,
      reason,
      announceErrors = true,
    }: {
      targetSessionId: string;
      reason: string;
      announceErrors?: boolean;
    }): Promise<boolean> => {
      if (!allowSessionActions) {
        if (isPublicLayout) {
          setPublicDesktopStreamError(streamMessages.desktopAccessUnavailable);
        }
        if (announceErrors) {
          showInfo(streamMessages.desktopAccessUnavailable);
        }
        return false;
      }

      if (isPublicLayout) {
        setStartingPublicDesktopStream(true);
        setPublicDesktopStreamError(null);
        requestWebRtcRetryForStream(
          getWebRtcLiveStreamKey(targetSessionId, desktopStream?.streamId ?? 'display-1')
        );
      }

      try {
        const result = await executeTool({
          toolName: 'p1_desktop',
          args: {
            action: 'view',
            appId: 'desktop',
            display: 1,
            visionMode: 'skip',
            fast: true,
            ...(isPublicLayout ? { streamTransport: 'webrtc' } : {}),
          },
          agentId: agentId ?? undefined,
          sessionId: targetSessionId,
          x_aglit_ai_tool_reason: reason,
          userInitiated: announceErrors,
        });

        if (!result.success) {
          const message = result.error || streamMessages.unableStartDesktopStream;
          if (isPublicLayout) {
            setPublicDesktopStreamError(message);
          }
          if (announceErrors) {
            showInfo(message);
          }
          return false;
        }

        if (isPublicLayout) {
          setPublicDesktopStreamError(null);
        }
        return true;
      } catch (error) {
        console.warn('[useLiveStreamUI] Failed to start desktop stream:', error);
        if (isPublicLayout) {
          setPublicDesktopStreamError(streamMessages.unableStartDesktopStreamAskAgent);
        }
        if (announceErrors) {
          showInfo(streamMessages.unableStartDesktopStreamAskAgent);
        }
        return false;
      } finally {
        if (isPublicLayout) {
          setStartingPublicDesktopStream(false);
        }
      }
    },
    [
      agentId,
      allowSessionActions,
      desktopStream?.streamId,
      isPublicLayout,
      showInfo,
      streamMessages.desktopAccessUnavailable,
      streamMessages.unableStartDesktopStream,
      streamMessages.unableStartDesktopStreamAskAgent,
    ]
  );

  useEffect(() => {
    if (!pendingDesktopOpenRef.current) return;
    if (!desktopStream) return;
    const targetSessionId =
      desktopStream.sessionId ??
      sessionIdForStreams ??
      timelineSessionId ??
      fallbackSessionId ??
      null;
    if (!targetSessionId) return;
    setActiveStreamId(desktopStream.streamId);
    pendingDesktopOpenRef.current = false;
    if (pendingDesktopTimeoutRef.current) {
      clearTimeout(pendingDesktopTimeoutRef.current);
      pendingDesktopTimeoutRef.current = null;
    }
  }, [desktopStream, fallbackSessionId, sessionIdForStreams, timelineSessionId]);

  useEffect(() => {
    return () => {
      if (pendingDesktopTimeoutRef.current) {
        clearTimeout(pendingDesktopTimeoutRef.current);
        pendingDesktopTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isPublicLayout) {
      return;
    }
    const targetSessionId = resolveStreamSessionId();
    if (!targetSessionId) {
      return;
    }
    if (desktopStream?.streamId) {
      if (!activeStreamId) {
        setActiveStreamId(desktopStream.streamId);
      }
      publicDesktopAutostartSessionRef.current = targetSessionId;
      return;
    }
    if (startingPublicDesktopStream) {
      return;
    }
    if (publicDesktopAutostartSessionRef.current === targetSessionId) {
      return;
    }
    publicDesktopAutostartSessionRef.current = targetSessionId;
    void startDesktopStream({
      targetSessionId,
      reason: 'UI: Auto-start remote workspace desktop stream',
      announceErrors: false,
    });
  }, [
    activeStreamId,
    desktopStream?.streamId,
    isPublicLayout,
    resolveStreamSessionId,
    setActiveStreamId,
    startDesktopStream,
    startingPublicDesktopStream,
  ]);

  const handleOpenComputer = useCallback(async () => {
    const targetSessionId = resolveStreamSessionId() ?? (await ensureSessionForVoice());
    if (!targetSessionId) {
      showInfo(streamMessages.noActiveSessionOpenComputer);
      return;
    }

    if (isPublicLayout) {
      if (desktopStream?.streamId) {
        setActiveStreamId(desktopStream.streamId);
        setPublicDesktopStreamError(null);
        return;
      }

      publicDesktopAutostartSessionRef.current = targetSessionId;
      await startDesktopStream({
        targetSessionId,
        reason: 'UI: Open computer stream',
        announceErrors: true,
      });
      return;
    }

    if (desktopStream?.streamId) {
      setActiveStreamId(desktopStream.streamId);
      return;
    }
    if (!allowSessionActions) {
      showInfo(streamMessages.desktopAccessUnavailable);
      return;
    }

    pendingDesktopOpenRef.current = true;
    if (pendingDesktopTimeoutRef.current) {
      clearTimeout(pendingDesktopTimeoutRef.current);
    }
    pendingDesktopTimeoutRef.current = setTimeout(() => {
      if (!pendingDesktopOpenRef.current) return;
      pendingDesktopOpenRef.current = false;
      showInfo(streamMessages.desktopStreamDidNotStart);
    }, 7000);
    const started = await startDesktopStream({
      targetSessionId,
      reason: 'UI: Open computer stream',
      announceErrors: true,
    });
    if (!started) {
      pendingDesktopOpenRef.current = false;
      if (pendingDesktopTimeoutRef.current) {
        clearTimeout(pendingDesktopTimeoutRef.current);
        pendingDesktopTimeoutRef.current = null;
      }
    }
  }, [
    allowSessionActions,
    desktopStream?.streamId,
    ensureSessionForVoice,
    isPublicLayout,
    resolveStreamSessionId,
    showInfo,
    startDesktopStream,
    streamMessages.desktopAccessUnavailable,
    streamMessages.desktopStreamDidNotStart,
    streamMessages.noActiveSessionOpenComputer,
  ]);

  const handleOpenTerminal = useCallback(async () => {
    const targetSessionId = resolveStreamSessionId() ?? (await ensureSessionForVoice());
    if (!targetSessionId) {
      showInfo(streamMessages.noActiveSessionOpenTerminal);
      return;
    }
    setTerminalDialogOpen(true);
    if (!allowSessionActions) {
      showInfo(streamMessages.terminalAccessUnavailable);
    }
  }, [
    allowSessionActions,
    ensureSessionForVoice,
    resolveStreamSessionId,
    showInfo,
    streamMessages.noActiveSessionOpenTerminal,
    streamMessages.terminalAccessUnavailable,
  ]);

  useEffect(() => {
    if (!windowed || !isOpen) {
      return;
    }

    const api = (
      window as {
        avatarOverlayAPI?: { closeStreamDock?: () => Promise<{ success: boolean }> };
      }
    ).avatarOverlayAPI;

    if (api?.closeStreamDock) {
      void api.closeStreamDock();
    }
  }, [isOpen, windowed]);

  return {
    activeStreamId,
    expandedStreamStartFrame,
    handleOpenLiveStream,
    handleCloseLiveStream,
    setActiveStreamId,
    setExpandedStreamStartFrame,
    publicSelectedVisualStream,
    activeStream,
    startingPublicDesktopStream,
    publicDesktopStreamError,
    terminalDialogOpen,
    setTerminalDialogOpen,
    handleOpenComputer,
    handleOpenTerminal,
  };
}

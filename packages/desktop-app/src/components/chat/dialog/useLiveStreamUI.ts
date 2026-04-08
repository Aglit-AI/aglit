/**
 * useLiveStreamUI - Live Stream UI State Management
 *
 * Manages the UI state for live streams in the chat dialog:
 * - Active/expanded stream selection
 * - Event listeners for tool-triggered expand/collapse
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { apiClient } from '../../../api/api-client';
import { useTypedTranslation } from '../../../i18n';
import {
  deriveStreamTargetHints,
  getVisualFrames,
  hasUniqueStreamTargetTuple,
  isDesktopStream,
  isFileStream,
  isStreamRunning,
  isTerminalStream,
  streamMatchesTargetTuple,
} from '../../../stores/liveStreamStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import {
  getWebRtcLiveStreamKey,
  requestWebRtcRetryForStream,
} from '../live-stream/webRtcLiveStreamState';

import {
  getPersistedLastLiveStreamId,
  normalizeNonEmptyString,
  persistLastLiveStreamId,
  resolveOpenStreamState,
  resolvePendingStreamActivation,
  resolveStreamEntryRecency,
  toIdentifierString,
  WINDOWED_PERSISTED_RESTORE_MIN_WIDTH_PX,
} from './useLiveStreamUIHelpers';

export {
  getPersistedLastLiveStreamId,
  persistLastLiveStreamId,
  resolveOpenStreamState,
  resolvePendingStreamActivation,
} from './useLiveStreamUIHelpers';

const PUBLIC_DESKTOP_STREAM_START_TIMEOUT_MS = 15_000;

interface UseLiveStreamUIOptions {
  initialActiveStreamId?: string | null;
  sessionId: string | null;
  agentId: string | null;
  isOpen: boolean;
  liveStreams: LiveStream[];
  orderedStreams: LiveStream[];
  visualStreams: LiveStream[];
  desktopStream: LiveStream | null;
  sessionIdForStreams: string | null;
  timelineSessionId: string | null;
  getStreamFromStore: (sessionId: string, streamId: string) => LiveStream | null;
  isPublicLayout: boolean;
  windowed?: boolean;
  allowSessionActions: boolean;
  fallbackSessionId: string | null;
  ensureSessionForVoice: () => Promise<string | null>;
  showInfo: (message: string) => void;
  forceHydrateLiveStreams?: (
    targetSessionId?: string | null,
    targetAgentId?: string | null
  ) => void;
}

interface UseLiveStreamUIResult {
  activeStreamId: string | null;
  expandedStreamStartFrame: number | null;
  handleOpenLiveStream: (sessionId: string, streamId: string) => void;
  handleCloseLiveStream: () => void;
  setActiveStreamId: Dispatch<SetStateAction<string | null>>;
  setExpandedStreamStartFrame: Dispatch<SetStateAction<number | null>>;
  publicSelectedVisualStream: LiveStream | null;
  activeStream: LiveStream | null;
  startingPublicDesktopStream: boolean;
  publicDesktopStreamError: string | null;
  terminalDialogOpen: boolean;
  setTerminalDialogOpen: Dispatch<SetStateAction<boolean>>;
  handleOpenComputer: () => Promise<void>;
  handleOpenTerminal: () => Promise<void>;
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
  const isResolvedSessionId = useCallback((value: string | null | undefined): value is string => {
    if (typeof value !== 'string') {
      return false;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 && !trimmed.startsWith('pending-session-');
  }, []);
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
  const [desktopStreamPinned, setDesktopStreamPinned] = useState(false);
  const publicDesktopAutostartSessionRef = useRef<string | null>(null);
  const publicDesktopHydrationSessionRef = useRef<string | null>(null);
  const publicDesktopStopKeyRef = useRef<string | null>(null);
  const pendingDesktopOpenRef = useRef(false);
  const pendingDesktopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressAutomaticPublicStreamSelectionRef = useRef(false);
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
      suppressAutomaticPublicStreamSelectionRef.current = false;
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
    suppressAutomaticPublicStreamSelectionRef.current = false;
    setDesktopStreamPinned(false);
    publicDesktopStopKeyRef.current = null;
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

  const scopedVisualCandidates = useMemo(() => {
    const localSessionId = sessionIdForStreams ?? timelineSessionId ?? null;
    return orderedStreams.filter(stream => {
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
  }, [orderedStreams, sessionIdForStreams, timelineSessionId]);

  const preferredPublicVisualStream = useMemo(() => {
    const nonDesktopRunningCandidates = scopedVisualCandidates.filter(
      stream => !isDesktopStream(stream) && isStreamRunning(stream)
    );
    if (nonDesktopRunningCandidates.length > 0) {
      return nonDesktopRunningCandidates[0] ?? null;
    }

    const nonDesktopCandidates = scopedVisualCandidates.filter(stream => !isDesktopStream(stream));
    if (nonDesktopCandidates.length > 0) {
      return nonDesktopCandidates[0] ?? null;
    }

    if (desktopStream && getVisualFrames(desktopStream).length > 0) {
      return desktopStream;
    }

    return scopedVisualCandidates[0] ?? null;
  }, [desktopStream, scopedVisualCandidates]);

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

    if (isPublicLayout && preferredPublicVisualStream) {
      return preferredPublicVisualStream;
    }

    if (desktopStream && getVisualFrames(desktopStream).length > 0) {
      return desktopStream;
    }
    return visualStreams[0] ?? null;
  }, [
    activeStreamId,
    desktopStreamPinned,
    desktopStream,
    isPublicLayout,
    orderedStreams,
    preferredPublicVisualStream,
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
    if (isDesktopStream(selectedStream) && (desktopStreamPinned || pendingDesktopOpenRef.current)) {
      return selectedStream;
    }
    if (!isDesktopStream(selectedStream)) {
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
    desktopStreamPinned,
    sessionIdForStreams,
    timelineSessionId,
  ]);

  const preferredPublicForegroundStreamId = useMemo(() => {
    if (!isPublicLayout || !desktopStreamPinned || !activeStream || !preferredPublicVisualStream) {
      return null;
    }
    if (!isDesktopStream(activeStream) || isDesktopStream(preferredPublicVisualStream)) {
      return null;
    }
    if (!isStreamRunning(preferredPublicVisualStream)) {
      return null;
    }
    if (preferredPublicVisualStream.streamId === activeStream.streamId) {
      return null;
    }
    return resolveStreamEntryRecency(preferredPublicVisualStream) >
      resolveStreamEntryRecency(activeStream)
      ? preferredPublicVisualStream.streamId
      : null;
  }, [
    activeStream,
    desktopStreamPinned,
    isPublicLayout,
    preferredPublicVisualStream,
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
    if (
      !isPublicLayout ||
      desktopStreamPinned ||
      suppressAutomaticPublicStreamSelectionRef.current ||
      activeStreamId ||
      !publicSelectedVisualStream?.streamId
    ) {
      return;
    }
    setActiveStreamId(publicSelectedVisualStream.streamId);
  }, [activeStreamId, desktopStreamPinned, isPublicLayout, publicSelectedVisualStream]);

  useEffect(() => {
    if (!preferredPublicForegroundStreamId) {
      return;
    }
    if (activeStreamId === preferredPublicForegroundStreamId) {
      return;
    }
    setActiveStreamId(preferredPublicForegroundStreamId);
  }, [activeStreamId, preferredPublicForegroundStreamId]);

  useEffect(() => {
    if (!desktopStreamPinned) {
      return;
    }
    if (pendingDesktopOpenRef.current || startingPublicDesktopStream) {
      return;
    }
    if (!desktopStream?.streamId || !isStreamRunning(desktopStream)) {
      setDesktopStreamPinned(false);
    }
  }, [desktopStream, desktopStreamPinned, startingPublicDesktopStream]);

  useEffect(() => {
    if (!desktopStreamPinned) {
      return;
    }
    if (preferredPublicVisualStream && !isDesktopStream(preferredPublicVisualStream)) {
      return;
    }
    if (!desktopStream?.streamId || !isStreamRunning(desktopStream)) {
      return;
    }
    if (activeStreamId === desktopStream.streamId) {
      return;
    }
    setActiveStreamId(desktopStream.streamId);
  }, [activeStreamId, desktopStream, desktopStreamPinned, preferredPublicVisualStream]);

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
    if (previous.sessionId === streamSelectionSessionId && previous.streamId === activeStreamId) {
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
        setDesktopStreamPinned(false);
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
      const matchingStream =
        orderedStreams.find(stream => stream.streamId === streamId) ??
        liveStreams.find(stream => stream.streamId === streamId) ??
        null;
      if (matchingStream) {
        setDesktopStreamPinned(isDesktopStream(matchingStream));
      } else if (desktopStream?.streamId === streamId) {
        setDesktopStreamPinned(true);
      } else {
        setDesktopStreamPinned(false);
      }
      openStreamOrQueue(streamId);
    },
    [desktopStream?.streamId, liveStreams, openStreamOrQueue, orderedStreams]
  );

  const handleCloseLiveStream = useCallback(() => {
    skipPersistedRestoreRef.current = true;
    suppressAutomaticPublicStreamSelectionRef.current = true;
    setActiveStreamId(null);
    setExpandedStreamStartFrame(null);
    setDesktopStreamPinned(false);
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

  const stopDesktopLiveStream = useCallback(
    async (targetSessionId: string, streamId: string): Promise<void> => {
      const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      if (!normalizedAgentId || !targetSessionId || !streamId) {
        if (!isPublicLayout) {
          return;
        }
      }
      await apiClient.call({
        method: 'POST',
        path: `/chats/${encodeURIComponent(targetSessionId)}/live-streams/desktop/stop`,
        body: {
          streamId,
          reason: 'ui_promoted_app_stream',
          ...(!isPublicLayout && normalizedAgentId ? { agentId: normalizedAgentId } : {}),
        },
      });
    },
    [agentId, isPublicLayout]
  );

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
      if (!isResolvedSessionId(targetSessionId)) {
        return false;
      }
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
        try {
          await getRuntimeAPI().checkAuth(targetSessionId);
        } catch (error) {
          console.warn('[useLiveStreamUI] Failed to refresh public auth before start:', error);
        }
        requestWebRtcRetryForStream(
          getWebRtcLiveStreamKey(targetSessionId, desktopStream?.streamId ?? 'display-1')
        );
      }

      try {
        const result = await apiClient.call<{
          success?: boolean;
          error?: string;
          streamId?: string;
        }>({
          method: 'POST',
          path: `/chats/${encodeURIComponent(targetSessionId)}/live-streams/desktop/start`,
          body: {
            displayId: 1,
            streamTransport: 'webrtc',
            reason,
            ...(!isPublicLayout && agentId ? { agentId } : {}),
          },
        });

        if (!result?.success) {
          const message = result.error || streamMessages.unableStartDesktopStream;
          if (isPublicLayout) {
            setPublicDesktopStreamError(message);
          }
          if (announceErrors) {
            showInfo(message);
          }
          return false;
        }

        if (result.streamId) {
          requestWebRtcRetryForStream(getWebRtcLiveStreamKey(targetSessionId, result.streamId));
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
      isResolvedSessionId,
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
    const desktopStreamFrameCount = desktopStream ? getVisualFrames(desktopStream).length : 0;
    const hasRunningDesktopStream = Boolean(desktopStream && isStreamRunning(desktopStream));
    const hasReadyDesktopStream = hasRunningDesktopStream && desktopStreamFrameCount > 0;
    const hasPreferredNonDesktopStream = Boolean(
      preferredPublicVisualStream && !isDesktopStream(preferredPublicVisualStream)
    );
    const publicPaneShowsDesktop = Boolean(
      (activeStream && isDesktopStream(activeStream)) ||
      (!activeStream && publicSelectedVisualStream && isDesktopStream(publicSelectedVisualStream))
    );
    if (
      desktopStream?.streamId &&
      hasPreferredNonDesktopStream &&
      !desktopStreamPinned &&
      hasRunningDesktopStream &&
      !publicPaneShowsDesktop
    ) {
      const stopKey = `${targetSessionId}:${desktopStream.streamId}`;
      if (publicDesktopStopKeyRef.current !== stopKey) {
        publicDesktopStopKeyRef.current = stopKey;
        void stopDesktopLiveStream(targetSessionId, desktopStream.streamId).catch(error => {
          console.warn(
            '[useLiveStreamUI] Failed to stop desktop stream after app promotion:',
            error
          );
          publicDesktopStopKeyRef.current = null;
        });
      }
      return;
    }
    if (
      hasRunningDesktopStream &&
      !hasReadyDesktopStream &&
      publicDesktopHydrationSessionRef.current !== targetSessionId
    ) {
      publicDesktopHydrationSessionRef.current = targetSessionId;
      forceHydrateLiveStreams?.(targetSessionId, agentId ?? null);
    }
    if (hasReadyDesktopStream && desktopStream?.streamId) {
      if (!activeStreamId) {
        setActiveStreamId(desktopStream.streamId);
      }
      publicDesktopHydrationSessionRef.current = targetSessionId;
      publicDesktopStopKeyRef.current = null;
    }
  }, [
    activeStreamId,
    activeStream,
    agentId,
    desktopStream?.streamId,
    desktopStream?.status,
    desktopStream?.frames,
    desktopStreamPinned,
    forceHydrateLiveStreams,
    isPublicLayout,
    publicSelectedVisualStream,
    preferredPublicVisualStream,
    resolveStreamSessionId,
    setActiveStreamId,
    stopDesktopLiveStream,
  ]);

  const handleOpenComputer = useCallback(async () => {
    const targetSessionId = resolveStreamSessionId() ?? (await ensureSessionForVoice());
    if (!targetSessionId) {
      return;
    }
    const desktopStreamId = desktopStream?.streamId ?? null;
    const desktopStreamIsShowing = Boolean(
      desktopStreamId &&
      (activeStreamId === desktopStreamId ||
        activeStream?.streamId === desktopStreamId ||
        (!activeStreamId && publicSelectedVisualStream?.streamId === desktopStreamId))
    );

    if (desktopStreamIsShowing) {
      suppressAutomaticPublicStreamSelectionRef.current = true;
      pendingDesktopOpenRef.current = false;
      if (pendingDesktopTimeoutRef.current) {
        clearTimeout(pendingDesktopTimeoutRef.current);
        pendingDesktopTimeoutRef.current = null;
      }
      setDesktopStreamPinned(false);
      setExpandedStreamStartFrame(null);
      setActiveStreamId(null);
      return;
    }

    suppressAutomaticPublicStreamSelectionRef.current = false;
    setDesktopStreamPinned(true);

    if (isPublicLayout) {
      if (
        desktopStream?.streamId &&
        isStreamRunning(desktopStream) &&
        getVisualFrames(desktopStream).length > 0
      ) {
        setActiveStreamId(desktopStream.streamId);
        setPublicDesktopStreamError(null);
        requestWebRtcRetryForStream(
          getWebRtcLiveStreamKey(targetSessionId, desktopStream.streamId)
        );
        return;
      }

      pendingDesktopOpenRef.current = true;
      if (pendingDesktopTimeoutRef.current) {
        clearTimeout(pendingDesktopTimeoutRef.current);
      }
      pendingDesktopTimeoutRef.current = setTimeout(() => {
        if (!pendingDesktopOpenRef.current) return;
        pendingDesktopOpenRef.current = false;
        setDesktopStreamPinned(false);
        showInfo(streamMessages.desktopStreamDidNotStart);
      }, PUBLIC_DESKTOP_STREAM_START_TIMEOUT_MS);
      publicDesktopAutostartSessionRef.current = targetSessionId;
      const started = await startDesktopStream({
        targetSessionId,
        reason: 'UI: Open computer stream',
        announceErrors: true,
      });
      if (!started) {
        pendingDesktopOpenRef.current = false;
        setDesktopStreamPinned(false);
        if (pendingDesktopTimeoutRef.current) {
          clearTimeout(pendingDesktopTimeoutRef.current);
          pendingDesktopTimeoutRef.current = null;
        }
      }
      return;
    }

    if (desktopStream?.streamId) {
      setActiveStreamId(desktopStream.streamId);
      requestWebRtcRetryForStream(getWebRtcLiveStreamKey(targetSessionId, desktopStream.streamId));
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
    }, PUBLIC_DESKTOP_STREAM_START_TIMEOUT_MS);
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
    activeStream,
    activeStreamId,
    allowSessionActions,
    desktopStream?.streamId,
    ensureSessionForVoice,
    isPublicLayout,
    publicSelectedVisualStream,
    resolveStreamSessionId,
    setPublicDesktopStreamError,
    setExpandedStreamStartFrame,
    showInfo,
    startDesktopStream,
    streamMessages.desktopAccessUnavailable,
    streamMessages.desktopStreamDidNotStart,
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

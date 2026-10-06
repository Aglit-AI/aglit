/**
 * useLiveStreamUI - Live Stream UI State Management
 *
 * Manages the UI state for live streams in the chat dialog:
 * - Active/expanded stream selection
 * - Event listeners for tool-triggered expand/collapse
 */
/* eslint-disable max-lines */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import { RuntimeApiEndpoint, WELL_KNOWN_APP_IDS, type LiveStream } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { getRemoteRuntime } from '../../../config/remote-runtime';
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
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { useFocusedLiveStreamStore } from '../../../stores/focusedLiveStreamStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { isRemoteScopedLocation } from '../../../utils/remoteScopedNavigation';
import {
  canRenderDesktopFramePreview,
  canRenderInLiveStreamSurface,
  isRunningDesktopLiveStream,
} from '../live-stream/liveStreamSurfaceEligibility';
import {
  createSessionFileActivityStreamId,
  isSessionFileActivityStream,
} from '../live-stream/sessionFileActivityStream';
import {
  getPublicEmptyStreamPollDelay,
  getPersistedLastLiveStreamId,
  getPublicRuntimeUnavailablePollDelay,
  isFreshPublicVisualStream,
  isPublicLiveStreamHoldActive,
  normalizeNonEmptyString,
  persistLastLiveStreamId,
  resolveOpenStreamState,
  resolvePendingStreamActivation,
  resolveStreamEntryRecency,
  shouldKeepDesktopStreamSurfaceMounted,
  shouldPollPublicLiveStreamState,
  toIdentifierString,
  usePreferredPublicVisualStream,
  WINDOWED_PERSISTED_RESTORE_MIN_WIDTH_PX,
} from './useLiveStreamUIHelpers';

export {
  getPersistedLastLiveStreamId,
  persistLastLiveStreamId,
  resolveOpenStreamState,
  resolvePendingStreamActivation,
} from './useLiveStreamUIHelpers';

const PUBLIC_DESKTOP_STREAM_START_TIMEOUT_MS = 20_000;

interface UseLiveStreamUIOptions {
  initialActiveStreamId?: string | null;
  sessionId: string | null;
  agentId: string | null;
  workspaceId?: string | null;
  isOpen: boolean;
  liveStreams: LiveStream[];
  orderedStreams: LiveStream[];
  visualStreams: LiveStream[];
  desktopStream: LiveStream | null;
  preferredTransitionDesktopStream?: LiveStream | null;
  getStreamFromStore: (sessionId: string, streamId: string) => LiveStream | null;
  isPublicLayout: boolean;
  enablePublicDesktopAutostart?: boolean;
  selectPublicDesktopAutostart?: boolean;
  preferTerminalOpen?: boolean;
  lockVisibleStreamSelection?: boolean;
  windowed?: boolean;
  allowSessionActions: boolean;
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
  publicPaneStream: LiveStream | null;
  activeStream: LiveStream | null;
  desktopStreamPinned: boolean;
  startingPublicDesktopStream: boolean;
  publicDesktopStreamError: string | null;
  terminalDialogOpen: boolean;
  setTerminalDialogOpen: Dispatch<SetStateAction<boolean>>;
  handleOpenComputer: (options?: {
    auto?: boolean;
    targetSessionId?: string | null;
  }) => Promise<void>;
  handleOpenTerminal: () => Promise<void>;
}

export function useLiveStreamUI({
  initialActiveStreamId = null,
  sessionId,
  agentId,
  workspaceId = null,
  isOpen,
  liveStreams,
  orderedStreams,
  visualStreams,
  desktopStream,
  preferredTransitionDesktopStream = null,
  getStreamFromStore,
  isPublicLayout,
  enablePublicDesktopAutostart = true,
  selectPublicDesktopAutostart = true,
  preferTerminalOpen = false,
  lockVisibleStreamSelection = false,
  windowed = false,
  allowSessionActions,
  ensureSessionForVoice,
  showInfo,
  forceHydrateLiveStreams,
}: UseLiveStreamUIOptions): UseLiveStreamUIResult {
  const isFreshPublicVisualStreamRef = useRef(isFreshPublicVisualStream);
  isFreshPublicVisualStreamRef.current = isFreshPublicVisualStream;
  const isUsablePublicPreferredStream = useCallback(
    (stream: LiveStream | null | undefined): stream is LiveStream => {
      if (!stream || !isFreshPublicVisualStreamRef.current(stream)) {
        return false;
      }
      if (isDesktopStream(stream)) {
        return isStreamRunning(stream);
      }
      return getVisualFrames(stream).length > 0;
    },
    []
  );

  const normalizePublicStateStream = useCallback(
    (
      snapshot: Record<string, unknown>,
      targetSessionId: string,
      targetAgentId: string
    ): LiveStream | null => {
      const streamId =
        (typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0
          ? snapshot.streamId.trim()
          : null) ??
        (typeof snapshot.windowId === 'string' && snapshot.windowId.trim().length > 0
          ? snapshot.windowId.trim()
          : null) ??
        (typeof snapshot.tabId === 'string' && snapshot.tabId.trim().length > 0
          ? snapshot.tabId.trim()
          : typeof snapshot.tabId === 'number' && Number.isFinite(snapshot.tabId)
            ? String(Math.trunc(snapshot.tabId))
            : null);
      const appId =
        typeof snapshot.appId === 'string' && snapshot.appId.trim().length > 0
          ? snapshot.appId.trim()
          : null;
      const appName =
        typeof snapshot.appName === 'string' && snapshot.appName.trim().length > 0
          ? snapshot.appName.trim()
          : null;
      if (!streamId || !appId || !appName) {
        return null;
      }
      const timestamp =
        typeof snapshot.timestamp === 'number' && Number.isFinite(snapshot.timestamp)
          ? snapshot.timestamp
          : Date.now();
      const normalizedStatus =
        snapshot.status === 'running' || snapshot.status === 'error' || snapshot.status === 'ended'
          ? snapshot.status
          : 'ended';
      return {
        streamId,
        registeredDeviceId:
          typeof snapshot.registeredDeviceId === 'string' && snapshot.registeredDeviceId.trim()
            ? snapshot.registeredDeviceId.trim()
            : undefined,
        desktopPlatform:
          typeof snapshot.desktopPlatform === 'string' ? snapshot.desktopPlatform : undefined,
        appId,
        appName,
        appIcon: typeof snapshot.appIcon === 'string' ? snapshot.appIcon : null,
        windowId:
          typeof snapshot.windowId === 'string' && snapshot.windowId.trim().length > 0
            ? snapshot.windowId
            : streamId,
        tabId:
          typeof snapshot.tabId === 'string'
            ? snapshot.tabId
            : typeof snapshot.tabId === 'number' && Number.isFinite(snapshot.tabId)
              ? String(Math.trunc(snapshot.tabId))
              : undefined,
        tabName: typeof snapshot.tabName === 'string' ? snapshot.tabName : undefined,
        windowName:
          typeof snapshot.windowName === 'string'
            ? snapshot.windowName
            : typeof snapshot.tabName === 'string'
              ? snapshot.tabName
              : '',
        timestamp,
        createdAt:
          typeof snapshot.createdAt === 'number' && Number.isFinite(snapshot.createdAt)
            ? snapshot.createdAt
            : timestamp,
        updatedAt:
          typeof snapshot.updatedAt === 'number' && Number.isFinite(snapshot.updatedAt)
            ? snapshot.updatedAt
            : timestamp,
        status: normalizedStatus,
        frames: Array.isArray(snapshot.frames) ? (snapshot.frames as LiveStream['frames']) : [],
        annotations: Array.isArray(snapshot.annotations)
          ? (snapshot.annotations as LiveStream['annotations'])
          : [],
        sessionId: targetSessionId,
        agentId: targetAgentId,
      };
    },
    []
  );
  const isResolvedSessionId = useCallback((value: string | null | undefined): value is string => {
    if (typeof value !== 'string') {
      return false;
    }
    const trimmed = value.trim();
    return (
      trimmed.length > 0 &&
      !trimmed.startsWith('pending-session-') &&
      !trimmed.startsWith('stream-only-')
    );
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
  const streamSelectionSessionId = sessionId;
  const selectedStreamIdForSession = useFocusedLiveStreamStore(state =>
    streamSelectionSessionId ? (state.selectedStreamIds[streamSelectionSessionId] ?? null) : null
  );
  const setSelectedStreamForSession = useFocusedLiveStreamStore(state => state.setSelectedStream);
  const clearSelectedStreamForSession = useFocusedLiveStreamStore(
    state => state.clearSelectedStream
  );
  const streamMatchesSelectionSession = useCallback(
    (stream: LiveStream | null | undefined): stream is LiveStream => {
      if (!stream) {
        return false;
      }
      if (!streamSelectionSessionId) {
        return true;
      }
      if (!stream.sessionId || stream.sessionId === streamSelectionSessionId) {
        return true;
      }
      return stream.sessionId.startsWith('stream-only-') && isDesktopStream(stream);
    },
    [streamSelectionSessionId]
  );
  const isReadyDesktopStream = useCallback(
    (stream: LiveStream | null | undefined): stream is LiveStream => {
      if (!isRunningDesktopLiveStream(stream)) {
        return false;
      }
      return !isPublicLayout || isFreshPublicVisualStream(stream);
    },
    [isPublicLayout]
  );
  const preferredInitialDesktopStream = useMemo(() => {
    if (!isPublicLayout || preferTerminalOpen || !preferredTransitionDesktopStream?.streamId) {
      return null;
    }
    if (!isDesktopStream(preferredTransitionDesktopStream)) {
      return null;
    }
    if (
      !isReadyDesktopStream(preferredTransitionDesktopStream) &&
      !canRenderDesktopFramePreview(preferredTransitionDesktopStream)
    ) {
      return null;
    }
    if (!streamMatchesSelectionSession(preferredTransitionDesktopStream)) {
      return null;
    }
    return preferredTransitionDesktopStream;
  }, [
    isPublicLayout,
    isReadyDesktopStream,
    preferTerminalOpen,
    preferredTransitionDesktopStream,
    streamMatchesSelectionSession,
  ]);
  const [activeStreamId, setActiveStreamId] = useState<string | null>(
    () =>
      selectedStreamIdForSession ??
      initialActiveStreamId ??
      preferredInitialDesktopStream?.streamId ??
      null
  );
  const [expandedStreamStartFrame, setExpandedStreamStartFrame] = useState<number | null>(null);
  const [terminalDialogOpen, setTerminalDialogOpen] = useState(() => preferTerminalOpen);
  const [startingPublicDesktopStream, setStartingPublicDesktopStream] = useState(false);
  const [publicDesktopStreamError, setPublicDesktopStreamError] = useState<string | null>(null);
  const [publicStatePreferredVisualStream, setPublicStatePreferredVisualStream] =
    useState<LiveStream | null>(null);
  const [pendingPublicPaneStream, setPendingPublicPaneStream] = useState<LiveStream | null>(
    () => preferredInitialDesktopStream
  );
  const [desktopStreamPinned, setDesktopStreamPinned] = useState(
    () => preferredInitialDesktopStream != null
  );
  const publicDesktopAutostartSessionRef = useRef<string | null>(null);
  const publicDesktopStartedSessionRef = useRef<string | null>(null);
  const publicDesktopHydrationSessionRef = useRef<string | null>(null);
  const publicDesktopAuthPrimedSessionRef = useRef<string | null>(null);
  const desktopStartInFlightRef = useRef<{
    key: string;
    promise: Promise<{ started: boolean; streamId: string | null }>;
  } | null>(null);
  const manualPublicStreamSelectionRef = useRef(false);
  const pendingDesktopOpenRef = useRef(false);
  const pendingDesktopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isPinnedDesktopStreamUsable = useCallback(
    (stream: LiveStream | null | undefined): stream is LiveStream => {
      // A desktop surface is user-owned UI state once opened. Provider/runtime status may
      // transition away from `running` during generation rollover, auth repair, or tunnel
      // recovery; keep the surface mounted (and its last frame visible) through that churn.
      return shouldKeepDesktopStreamSurfaceMounted({
        stream,
        isPublicLayout,
        desktopStreamPinned,
        pendingDesktopOpen: pendingDesktopOpenRef.current,
      });
    },
    [desktopStreamPinned, isPublicLayout]
  );

  useEffect(() => {
    if (!isPublicLayout || !preferTerminalOpen) {
      return;
    }
    setTerminalDialogOpen(true);
    setDesktopStreamPinned(false);
    setPendingPublicPaneStream(null);
    setActiveStreamId(current => {
      if (!current) {
        return current;
      }
      const targetSessionId = sessionId;
      const currentStream = targetSessionId ? getStreamFromStore(targetSessionId, current) : null;
      return currentStream && isDesktopStream(currentStream) ? null : current;
    });
  }, [getStreamFromStore, isPublicLayout, preferTerminalOpen, sessionId]);
  const suppressAutomaticPublicStreamSelectionRef = useRef(false);
  const skipPersistedRestoreRef = useRef(false);
  const missingActiveStreamTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPublicPaneStreamRef = useRef<LiveStream | null>(preferredInitialDesktopStream);
  const previousStreamSelectionSessionIdRef = useRef<string | null>(null);
  const lastPersistedStreamRef = useRef<{ sessionId: string | null; streamId: string | null }>({
    sessionId: null,
    streamId: null,
  });
  const voiceSessionKey = sessionId ?? '';
  const pendingStreamClick = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.pendingStreamClick ?? null
  );
  const clearStreamClick = useVoiceSessionStore(state => state.clearStreamClick);
  const pendingExpandedStreamRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isPublicLayout || preferTerminalOpen || !preferredTransitionDesktopStream?.streamId) {
      return;
    }
    if (!isDesktopStream(preferredTransitionDesktopStream)) {
      return;
    }
    if (
      !isReadyDesktopStream(preferredTransitionDesktopStream) &&
      !canRenderDesktopFramePreview(preferredTransitionDesktopStream)
    ) {
      return;
    }
    if (!streamMatchesSelectionSession(preferredTransitionDesktopStream)) {
      return;
    }

    lastPublicPaneStreamRef.current = preferredTransitionDesktopStream;
    setPendingPublicPaneStream(current =>
      current?.streamId === preferredTransitionDesktopStream.streamId
        ? current
        : preferredTransitionDesktopStream
    );
    setDesktopStreamPinned(true);
    setActiveStreamId(
      current => current ?? selectedStreamIdForSession ?? preferredTransitionDesktopStream.streamId
    );
  }, [
    isPublicLayout,
    isReadyDesktopStream,
    preferTerminalOpen,
    preferredTransitionDesktopStream,
    selectedStreamIdForSession,
    streamMatchesSelectionSession,
  ]);
  const findSelectableStreamById = useCallback(
    (streamId: string): LiveStream | null => {
      const localSessionId = streamSelectionSessionId;
      const streamFromStore = localSessionId ? getStreamFromStore(localSessionId, streamId) : null;
      if (streamFromStore && isFileStream(streamFromStore)) {
        const aggregateStreamId = createSessionFileActivityStreamId(
          streamFromStore.sessionId ?? localSessionId ?? 'unknown'
        );
        const aggregateStream =
          orderedStreams.find(stream => stream.streamId === aggregateStreamId) ?? null;
        if (aggregateStream) {
          return aggregateStream;
        }
      }
      return (
        orderedStreams.find(stream => stream.streamId === streamId) ??
        streamFromStore ??
        liveStreams.find(stream => stream.streamId === streamId) ??
        null
      );
    },
    [getStreamFromStore, liveStreams, orderedStreams, streamSelectionSessionId]
  );
  const openStreamOrQueue = useCallback(
    (streamId: string) => {
      suppressAutomaticPublicStreamSelectionRef.current = false;
      const storeStream = findSelectableStreamById(streamId);
      if (storeStream) {
        manualPublicStreamSelectionRef.current = true;
        setDesktopStreamPinned(isDesktopStream(storeStream));
        pendingExpandedStreamRef.current = null;
        setActiveStreamId(storeStream.streamId);
        return;
      }
      const { activeStreamId: nextActiveStreamId, pendingStreamId } = resolveOpenStreamState(
        streamId,
        orderedStreams
      );
      if (nextActiveStreamId) {
        pendingExpandedStreamRef.current = null;
        setActiveStreamId(nextActiveStreamId);
        return;
      }
      pendingExpandedStreamRef.current = pendingStreamId;
    },
    [findSelectableStreamById, orderedStreams]
  );

  // Set active stream ID from prop when opening from overlay stream click
  useEffect(() => {
    if (selectedStreamIdForSession) {
      setActiveStreamId(selectedStreamIdForSession);
    }
  }, [selectedStreamIdForSession]);

  useEffect(() => {
    if (initialActiveStreamId && isOpen) {
      manualPublicStreamSelectionRef.current = true;
      openStreamOrQueue(initialActiveStreamId);
    }
  }, [initialActiveStreamId, isOpen, openStreamOrQueue]);

  // Reset transient stream UI state only when the selected session changes.
  // Do not depend on pending stream placeholder updates here; those are part of
  // the bootstrap flow and should not tear down the active viewer.
  useEffect(() => {
    const previousStreamSelectionSessionId = previousStreamSelectionSessionIdRef.current;
    previousStreamSelectionSessionIdRef.current = streamSelectionSessionId;
    const preservePendingDesktopBootstrap =
      previousStreamSelectionSessionId == null &&
      streamSelectionSessionId != null &&
      (pendingDesktopOpenRef.current ||
        pendingPublicPaneStream?.sessionId === streamSelectionSessionId ||
        publicDesktopStartedSessionRef.current === streamSelectionSessionId);
    if (preservePendingDesktopBootstrap) {
      return;
    }
    pendingExpandedStreamRef.current = null;
    skipPersistedRestoreRef.current = false;
    suppressAutomaticPublicStreamSelectionRef.current = false;
    manualPublicStreamSelectionRef.current = false;
    if (missingActiveStreamTimeoutRef.current) {
      clearTimeout(missingActiveStreamTimeoutRef.current);
      missingActiveStreamTimeoutRef.current = null;
    }
    lastPublicPaneStreamRef.current = null;
    setPendingPublicPaneStream(null);
    setDesktopStreamPinned(false);
    setActiveStreamId(initialActiveStreamId ?? null);
    setExpandedStreamStartFrame(null);
    publicDesktopStartedSessionRef.current = null;
  }, [initialActiveStreamId, streamSelectionSessionId]);

  useEffect(() => {
    if (isOpen) {
      return;
    }
    skipPersistedRestoreRef.current = false;
  }, [isOpen]);

  // Clear activeStreamId if the stream is no longer available
  useEffect(() => {
    if (!activeStreamId) {
      if (missingActiveStreamTimeoutRef.current) {
        clearTimeout(missingActiveStreamTimeoutRef.current);
        missingActiveStreamTimeoutRef.current = null;
      }
      return;
    }
    const streamExists =
      orderedStreams.some(stream => stream.streamId === activeStreamId) ||
      liveStreams.some(stream => stream.streamId === activeStreamId);
    if (streamExists || liveStreams.length === 0) {
      if (missingActiveStreamTimeoutRef.current) {
        clearTimeout(missingActiveStreamTimeoutRef.current);
        missingActiveStreamTimeoutRef.current = null;
      }
      return;
    }
    if (!isPublicLayout) {
      setActiveStreamId(null);
      return;
    }
    if (pendingPublicPaneStream?.streamId === activeStreamId) {
      return;
    }
    if (
      desktopStreamPinned &&
      ((desktopStream?.streamId != null && desktopStream.streamId === activeStreamId) ||
        (lastPublicPaneStreamRef.current?.streamId != null &&
          lastPublicPaneStreamRef.current.streamId === activeStreamId &&
          isDesktopStream(lastPublicPaneStreamRef.current)))
    ) {
      return;
    }
    if (missingActiveStreamTimeoutRef.current) {
      return;
    }
    missingActiveStreamTimeoutRef.current = setTimeout(() => {
      missingActiveStreamTimeoutRef.current = null;
      setActiveStreamId(currentActiveStreamId => {
        if (!currentActiveStreamId || currentActiveStreamId !== activeStreamId) {
          return currentActiveStreamId;
        }
        const stillExists = liveStreams.some(stream => stream.streamId === currentActiveStreamId);
        return stillExists ? currentActiveStreamId : null;
      });
    }, 4_000);
  }, [
    activeStreamId,
    desktopStream?.streamId,
    desktopStreamPinned,
    isPublicLayout,
    liveStreams,
    orderedStreams,
    pendingPublicPaneStream,
  ]);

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
    const localSessionId = sessionId;
    return orderedStreams.filter(stream => {
      if (isTerminalStream(stream) || isFileStream(stream)) {
        return false;
      }
      if (
        getVisualFrames(stream).length === 0 &&
        !(stream.registeredDeviceId && isStreamRunning(stream))
      ) {
        return false;
      }
      if (localSessionId && stream.sessionId && stream.sessionId !== localSessionId) {
        return false;
      }
      return true;
    });
  }, [orderedStreams, sessionId]);

  const { preferredPublicVisualStream, publicToolHoldState } = usePreferredPublicVisualStream({
    isPublicLayout,
    scopedVisualCandidates,
    desktopStream,
    preserveDesktopStream: desktopStreamPinned || pendingDesktopOpenRef.current,
    resetKey: streamSelectionSessionId,
  });
  const effectivePreferredPublicVisualStream = useMemo(() => {
    if (isUsablePublicPreferredStream(publicStatePreferredVisualStream)) {
      return publicStatePreferredVisualStream;
    }
    return preferredPublicVisualStream;
  }, [
    isUsablePublicPreferredStream,
    preferredPublicVisualStream,
    publicStatePreferredVisualStream,
  ]);
  const hasUsableEffectivePreferredPublicVisualStream = isUsablePublicPreferredStream(
    effectivePreferredPublicVisualStream
  );
  const hasSelectedRenderablePublicStream = useMemo(
    () =>
      Boolean(
        activeStreamId &&
        orderedStreams.some(
          stream =>
            stream.streamId === activeStreamId &&
            !isTerminalStream(stream) &&
            !isFileStream(stream) &&
            canRenderInLiveStreamSurface(stream)
        )
      ),
    [activeStreamId, orderedStreams]
  );

  useEffect(() => {
    if (!isPublicLayout) {
      setPublicStatePreferredVisualStream(null);
      return;
    }
    const targetSessionId = sessionId;
    const targetAgentId =
      typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
    if (!targetSessionId || !targetAgentId) {
      return;
    }
    if (
      !shouldPollPublicLiveStreamState({
        isPublicLayout,
        hasUsablePreferredStream: hasUsableEffectivePreferredPublicVisualStream,
        hasSelectedRenderableStream: hasSelectedRenderablePublicStream,
      })
    ) {
      return;
    }

    let cancelled = false;
    let pollInFlight = false;
    let pollTimer: number | null = null;
    let runtimeUnavailableFailures = 0;
    let emptyPolls = 0;
    const scheduleNextPoll = (delayMs: number) => {
      if (cancelled) return;
      if (pollTimer != null) window.clearTimeout(pollTimer);
      pollTimer = window.setTimeout(() => {
        pollTimer = null;
        void poll();
      }, delayMs);
    };
    const poll = async () => {
      if (cancelled || pollInFlight) return;
      if (document.visibilityState === 'hidden') {
        // A restored background chat can otherwise poll forever even though it
        // cannot present a live stream. Visibility recovery below refreshes
        // immediately when the user returns to the tab.
        return;
      }
      pollInFlight = true;
      let nextDelayMs = 3_000;
      try {
        const state = await getRuntimeAPI().getLiveStreamState(
          targetSessionId,
          targetAgentId,
          workspaceId ?? undefined
        );
        if (cancelled || !state || typeof state !== 'object') {
          return;
        }
        const candidateStreams = Object.values(state)
          .map(entry =>
            entry && typeof entry === 'object'
              ? normalizePublicStateStream(
                  entry as Record<string, unknown>,
                  targetSessionId,
                  targetAgentId
                )
              : null
          )
          .filter((entry): entry is LiveStream => Boolean(entry))
          .filter(entry => !isTerminalStream(entry) && !isFileStream(entry))
          .sort((a, b) => resolveStreamEntryRecency(b) - resolveStreamEntryRecency(a));
        const preferred =
          candidateStreams.find(
            entry =>
              !isDesktopStream(entry) &&
              getVisualFrames(entry).length > 0 &&
              isFreshPublicVisualStreamRef.current(entry)
          ) ??
          candidateStreams.find(
            entry =>
              isDesktopStream(entry) &&
              isStreamRunning(entry) &&
              isFreshPublicVisualStreamRef.current(entry)
          ) ??
          null;
        if (!cancelled) {
          runtimeUnavailableFailures = 0;
          emptyPolls = preferred ? 0 : emptyPolls + 1;
          if (!preferred) {
            nextDelayMs = getPublicEmptyStreamPollDelay(emptyPolls);
          }
          console.log('[useLiveStreamUI] Public state preferred stream', {
            sessionId: targetSessionId,
            streamId: preferred?.streamId ?? null,
            appId: preferred?.appId ?? null,
            appName: preferred?.appName ?? null,
          });
          setPublicStatePreferredVisualStream(preferred ?? null);
        }
      } catch (error) {
        if (!cancelled) {
          const message = error instanceof Error ? error.message.toLowerCase() : String(error);
          if (message.includes('no healthy runtime generation is available')) {
            runtimeUnavailableFailures += 1;
            nextDelayMs = getPublicRuntimeUnavailablePollDelay(runtimeUnavailableFailures);
          } else {
            runtimeUnavailableFailures = 0;
            emptyPolls += 1;
            nextDelayMs = getPublicEmptyStreamPollDelay(emptyPolls);
            setPublicStatePreferredVisualStream(null);
          }
        }
      } finally {
        pollInFlight = false;
        scheduleNextPoll(nextDelayMs);
      }
    };

    const handleVisibilityChange = () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      emptyPolls = 0;
      scheduleNextPoll(0);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    void poll();
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (pollTimer != null) window.clearTimeout(pollTimer);
    };
  }, [
    agentId,
    hasSelectedRenderablePublicStream,
    hasUsableEffectivePreferredPublicVisualStream,
    isPublicLayout,
    normalizePublicStateStream,
    sessionId,
    workspaceId,
    isUsablePublicPreferredStream,
  ]);

  const publicSelectedVisualStream = useMemo(() => {
    const localSessionId = sessionId;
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
      if (!canRenderInLiveStreamSurface(match)) {
        return null;
      }
      // A manual app-stream selection must mount the viewer before its first persisted frame.
      // WebRTC is the primary path; requiring frame history here leaves the selected stream
      // permanently on the generic connecting surface even when the publisher is healthy.
      return match;
    };
    if (activeStreamId) {
      const activeVisualStream = findVisualStreamById(activeStreamId);
      if (activeVisualStream) {
        return activeVisualStream;
      }
    }

    if (isPublicLayout && effectivePreferredPublicVisualStream) {
      if (
        desktopStreamPinned &&
        isPinnedDesktopStreamUsable(desktopStream) &&
        (!effectivePreferredPublicVisualStream.streamId ||
          effectivePreferredPublicVisualStream.streamId !== desktopStream.streamId)
      ) {
        return desktopStream;
      }
      return effectivePreferredPublicVisualStream;
    }

    if (
      (selectPublicDesktopAutostart || desktopStreamPinned) &&
      (desktopStreamPinned
        ? isPinnedDesktopStreamUsable(desktopStream)
        : isReadyDesktopStream(desktopStream))
    ) {
      return desktopStream;
    }
    return visualStreams[0] ?? null;
  }, [
    activeStreamId,
    desktopStreamPinned,
    desktopStream,
    isPublicLayout,
    isReadyDesktopStream,
    orderedStreams,
    effectivePreferredPublicVisualStream,
    selectPublicDesktopAutostart,
    sessionId,
    sessionId,
    visualStreams,
  ]);

  const activeStream = useMemo(() => {
    if (!activeStreamId) {
      return null;
    }
    const localSessionId = sessionId;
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
    const streamFromOrderedList = orderedStreams.find(stream => {
      if (stream.streamId !== activeStreamId) {
        return false;
      }
      if (localSessionId && stream.sessionId && stream.sessionId !== localSessionId) {
        return false;
      }
      return true;
    });
    const globalStreamMatch = !localSessionId
      ? (liveStreams.find(stream => stream.streamId === activeStreamId) ?? null)
      : null;
    const rawSelectedStream =
      streamFromStore ?? streamFromOrderedList ?? streamFromList ?? globalStreamMatch ?? null;
    if (rawSelectedStream && isFileStream(rawSelectedStream)) {
      const aggregateStreamId = createSessionFileActivityStreamId(
        rawSelectedStream.sessionId ?? localSessionId ?? 'unknown'
      );
      const aggregateStream = orderedStreams.find(
        stream => stream.streamId === aggregateStreamId && isSessionFileActivityStream(stream)
      );
      if (aggregateStream) {
        return aggregateStream;
      }
    }
    const selectedStream =
      streamFromOrderedList ?? streamFromStore ?? streamFromList ?? globalStreamMatch ?? null;
    if (!selectedStream) {
      return null;
    }
    if (isTerminalStream(selectedStream) || isFileStream(selectedStream)) {
      return selectedStream;
    }
    if (
      getVisualFrames(selectedStream).length > 0 &&
      canRenderInLiveStreamSurface(selectedStream)
    ) {
      return selectedStream;
    }
    if (
      isPinnedDesktopStreamUsable(selectedStream) &&
      (desktopStreamPinned || pendingDesktopOpenRef.current || isPublicLayout)
    ) {
      return selectedStream;
    }
    if (
      isReadyDesktopStream(selectedStream) &&
      (desktopStreamPinned || pendingDesktopOpenRef.current || isPublicLayout)
    ) {
      return selectedStream;
    }
    if (isDesktopStream(selectedStream) && isPublicLayout) {
      return null;
    }
    if (!isDesktopStream(selectedStream) || isPublicLayout) {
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
    isReadyDesktopStream,
    isPublicLayout,
    effectivePreferredPublicVisualStream,
    sessionId,
    sessionId,
  ]);

  const publicPaneStream = useMemo(() => {
    const isEligiblePublicPaneStream = (stream: LiveStream | null): stream is LiveStream => {
      if (!streamMatchesSelectionSession(stream)) {
        return false;
      }
      return canRenderInLiveStreamSurface(stream);
    };

    if (isPublicLayout && desktopStreamPinned) {
      if (isEligiblePublicPaneStream(activeStream) && isDesktopStream(activeStream)) {
        lastPublicPaneStreamRef.current = activeStream;
        return activeStream;
      }
      if (
        isEligiblePublicPaneStream(pendingPublicPaneStream) &&
        isDesktopStream(pendingPublicPaneStream)
      ) {
        lastPublicPaneStreamRef.current = pendingPublicPaneStream;
        return pendingPublicPaneStream;
      }
      if (
        desktopStream &&
        streamMatchesSelectionSession(desktopStream) &&
        isPinnedDesktopStreamUsable(desktopStream) &&
        desktopStream.streamId
      ) {
        lastPublicPaneStreamRef.current = desktopStream;
        return desktopStream;
      }
    }

    const selectedStream =
      activeStream ??
      (pendingPublicPaneStream && pendingPublicPaneStream.streamId === activeStreamId
        ? pendingPublicPaneStream
        : null) ??
      publicSelectedVisualStream;
    if (isEligiblePublicPaneStream(selectedStream)) {
      lastPublicPaneStreamRef.current = selectedStream;
      return selectedStream;
    }
    if (!isPublicLayout) {
      return null;
    }
    if (
      selectPublicDesktopAutostart &&
      streamMatchesSelectionSession(desktopStream) &&
      isDesktopStream(desktopStream) &&
      isReadyDesktopStream(desktopStream)
    ) {
      lastPublicPaneStreamRef.current = desktopStream;
      return desktopStream;
    }
    const fallbackStream = lastPublicPaneStreamRef.current;
    if (!fallbackStream) {
      return null;
    }
    if (!streamMatchesSelectionSession(fallbackStream)) {
      return null;
    }
    if (
      isDesktopStream(fallbackStream) &&
      !(desktopStreamPinned
        ? isPinnedDesktopStreamUsable(fallbackStream)
        : isReadyDesktopStream(fallbackStream))
    ) {
      return null;
    }
    return fallbackStream;
  }, [
    activeStream,
    activeStreamId,
    desktopStream,
    desktopStreamPinned,
    sessionId,
    isPublicLayout,
    isReadyDesktopStream,
    isPinnedDesktopStreamUsable,
    pendingPublicPaneStream,
    publicSelectedVisualStream,
    selectPublicDesktopAutostart,
    sessionId,
    sessionId,
    streamMatchesSelectionSession,
    sessionId,
  ]);

  const preferredPublicForegroundStreamId = useMemo(() => {
    if (!isPublicLayout || !activeStream || !effectivePreferredPublicVisualStream) {
      return null;
    }
    if (desktopStreamPinned || pendingDesktopOpenRef.current) {
      return null;
    }
    if (!isDesktopStream(activeStream) || isDesktopStream(effectivePreferredPublicVisualStream)) {
      return null;
    }
    if (!isStreamRunning(effectivePreferredPublicVisualStream)) {
      return null;
    }
    if (effectivePreferredPublicVisualStream.streamId === activeStream.streamId) {
      return null;
    }
    return resolveStreamEntryRecency(effectivePreferredPublicVisualStream) >
      resolveStreamEntryRecency(activeStream)
      ? effectivePreferredPublicVisualStream.streamId
      : null;
  }, [activeStream, desktopStreamPinned, effectivePreferredPublicVisualStream, isPublicLayout]);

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
    if (!preferredPublicForegroundStreamId) {
      return;
    }
    if (lockVisibleStreamSelection) {
      return;
    }
    if (activeStreamId) {
      return;
    }
    const canOverrideStaleDesktopSelection = Boolean(activeStream && isDesktopStream(activeStream));
    if (
      activeStreamId === preferredPublicForegroundStreamId ||
      isPublicLiveStreamHoldActive({
        activeStreamId,
        heldStreamId: publicToolHoldState.streamId,
        holdUntil: publicToolHoldState.holdUntil,
      })
    ) {
      return;
    }
    if (manualPublicStreamSelectionRef.current && !canOverrideStaleDesktopSelection) {
      return;
    }
    if (canOverrideStaleDesktopSelection) {
      manualPublicStreamSelectionRef.current = false;
    }
    setActiveStreamId(preferredPublicForegroundStreamId);
  }, [
    activeStream,
    activeStreamId,
    lockVisibleStreamSelection,
    preferredPublicForegroundStreamId,
    publicToolHoldState.holdUntil,
    publicToolHoldState.streamId,
  ]);

  useEffect(() => {
    if (!isPublicLayout || !lockVisibleStreamSelection) {
      return;
    }
    const visibleStream = activeStream ?? publicSelectedVisualStream;
    if (!visibleStream?.streamId) {
      return;
    }
    if (activeStreamId === visibleStream.streamId) {
      return;
    }
    manualPublicStreamSelectionRef.current = true;
    setDesktopStreamPinned(isDesktopStream(visibleStream));
    setActiveStreamId(visibleStream.streamId);
  }, [
    activeStream,
    activeStreamId,
    isPublicLayout,
    lockVisibleStreamSelection,
    publicSelectedVisualStream,
  ]);

  useEffect(() => {
    if (!desktopStreamPinned) {
      return;
    }
    if (pendingDesktopOpenRef.current || startingPublicDesktopStream) {
      return;
    }
    if (!desktopStream?.streamId || !canRenderInLiveStreamSurface(desktopStream)) {
      setDesktopStreamPinned(false);
    }
  }, [desktopStream, desktopStreamPinned, startingPublicDesktopStream]);

  useEffect(() => {
    if (!desktopStreamPinned) {
      return;
    }
    if (
      effectivePreferredPublicVisualStream &&
      !isDesktopStream(effectivePreferredPublicVisualStream)
    ) {
      return;
    }
    if (!desktopStream?.streamId || !isPinnedDesktopStreamUsable(desktopStream)) {
      return;
    }
    if (activeStreamId === desktopStream.streamId) {
      return;
    }
    if (selectedStreamIdForSession && selectedStreamIdForSession !== desktopStream.streamId) {
      return;
    }
    setActiveStreamId(desktopStream.streamId);
  }, [
    activeStreamId,
    desktopStream,
    desktopStreamPinned,
    effectivePreferredPublicVisualStream,
    isPinnedDesktopStreamUsable,
    isReadyDesktopStream,
    selectedStreamIdForSession,
  ]);

  useEffect(() => {
    if (!isPublicLayout || !forceHydrateLiveStreams) {
      return;
    }
    const targetSessionId = sessionId;
    const publicVisualPaneStream = activeStream ?? publicSelectedVisualStream;
    if (!targetSessionId || publicVisualPaneStream) {
      return;
    }
    forceHydrateLiveStreams(targetSessionId, agentId ?? null);
  }, [
    agentId,
    sessionId,
    forceHydrateLiveStreams,
    isPublicLayout,
    activeStream,
    publicSelectedVisualStream,
    sessionId,
    sessionId,
  ]);

  useEffect(() => {
    if (isRemoteScopedLocation()) {
      return;
    }
    if (
      windowed &&
      typeof window !== 'undefined' &&
      window.innerWidth < WINDOWED_PERSISTED_RESTORE_MIN_WIDTH_PX
    ) {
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
    openStreamOrQueue,
    windowed,
    streamSelectionSessionId,
  ]);

  useEffect(() => {
    if (isRemoteScopedLocation()) {
      return;
    }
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
    if (!activeStreamId || !sessionId || !forceHydrateLiveStreams) {
      return;
    }
    const frameCount = activeStream?.frames?.length ?? 0;
    if (frameCount <= 1) {
      forceHydrateLiveStreams(sessionId, agentId ?? null);
    }
  }, [activeStream?.frames?.length, activeStreamId, agentId, forceHydrateLiveStreams, sessionId]);

  // Listen for live stream expand/collapse events from tools
  useEffect(() => {
    if (!sessionId) {
      return;
    }

    const handleEvent = (e: CustomEvent<{ type: string; streamId?: string | null }>) => {
      if (e.detail?.type === 'live_stream_expand' && e.detail.streamId) {
        manualPublicStreamSelectionRef.current = true;
        openStreamOrQueue(e.detail.streamId);
      } else if (e.detail?.type === 'live_stream_collapse') {
        skipPersistedRestoreRef.current = true;
        suppressAutomaticPublicStreamSelectionRef.current = true;
        manualPublicStreamSelectionRef.current = false;
        lastPublicPaneStreamRef.current = null;
        setPendingPublicPaneStream(null);
        setActiveStreamId(null);
        setExpandedStreamStartFrame(null);
        setDesktopStreamPinned(false);
        pendingExpandedStreamRef.current = null;
        if (streamSelectionSessionId) {
          clearSelectedStreamForSession(streamSelectionSessionId);
        }
      }
    };

    const eventName = `aglit-session-event-${sessionId}`;
    window.addEventListener(eventName as any, handleEvent as any);

    return () => {
      window.removeEventListener(eventName as any, handleEvent as any);
    };
  }, [clearSelectedStreamForSession, openStreamOrQueue, sessionId, streamSelectionSessionId]);

  const handleOpenLiveStream = useCallback(
    (_sessionIdArg: string, streamId: string) => {
      manualPublicStreamSelectionRef.current = true;
      const targetSessionId = normalizeNonEmptyString(_sessionIdArg) ?? streamSelectionSessionId;
      const matchingStream = findSelectableStreamById(streamId);
      const selectedStreamId = matchingStream?.streamId ?? streamId;
      if (targetSessionId) {
        setSelectedStreamForSession({ sessionId: targetSessionId, streamId: selectedStreamId });
      }
      if (streamSelectionSessionId && streamSelectionSessionId !== targetSessionId) {
        setSelectedStreamForSession({
          sessionId: streamSelectionSessionId,
          streamId: selectedStreamId,
        });
      }
      if (matchingStream) {
        setDesktopStreamPinned(isDesktopStream(matchingStream));
      } else if (desktopStream?.streamId === streamId) {
        setDesktopStreamPinned(true);
      } else {
        setDesktopStreamPinned(false);
      }
      openStreamOrQueue(selectedStreamId);
    },
    [
      desktopStream?.streamId,
      findSelectableStreamById,
      openStreamOrQueue,
      setSelectedStreamForSession,
      streamSelectionSessionId,
    ]
  );

  const handleCloseLiveStream = useCallback(() => {
    skipPersistedRestoreRef.current = true;
    suppressAutomaticPublicStreamSelectionRef.current = true;
    manualPublicStreamSelectionRef.current = false;
    if (streamSelectionSessionId) {
      clearSelectedStreamForSession(streamSelectionSessionId);
    }
    setActiveStreamId(null);
    setExpandedStreamStartFrame(null);
    setDesktopStreamPinned(false);
  }, [clearSelectedStreamForSession, streamSelectionSessionId]);

  useEffect(() => {
    if (!pendingStreamClick) {
      return;
    }
    const targetSessionId = sessionId;
    if (!targetSessionId) {
      return;
    }
    clearStreamClick(targetSessionId);
    handleOpenLiveStream(targetSessionId, pendingStreamClick);
  }, [clearStreamClick, handleOpenLiveStream, pendingStreamClick, sessionId]);

  const resolveStreamSessionId = useCallback((): string | null => {
    return sessionId;
  }, [sessionId]);

  const resolveResolvedStreamSessionId = useCallback((): string | null => {
    const candidate = resolveStreamSessionId();
    return isResolvedSessionId(candidate) ? candidate : null;
  }, [isResolvedSessionId, resolveStreamSessionId]);

  const startDesktopStream = useCallback(
    async ({
      targetSessionId,
      reason,
      announceErrors = true,
    }: {
      targetSessionId: string;
      reason: string;
      announceErrors?: boolean;
    }): Promise<{ started: boolean; streamId: string | null }> => {
      if (!isResolvedSessionId(targetSessionId)) {
        return { started: false, streamId: null };
      }
      if (!allowSessionActions) {
        if (isPublicLayout) {
          setPublicDesktopStreamError(streamMessages.desktopAccessUnavailable);
        }
        if (announceErrors) {
          showInfo(streamMessages.desktopAccessUnavailable);
        }
        return { started: false, streamId: null };
      }

      const startKey = `${targetSessionId}:${isPublicLayout ? 'public' : 'private'}:desktop-start`;
      if (desktopStartInFlightRef.current?.key === startKey) {
        return desktopStartInFlightRef.current.promise;
      }

      const startPromise = (async (): Promise<{ started: boolean; streamId: string | null }> => {
        if (isPublicLayout) {
          setStartingPublicDesktopStream(true);
          setPublicDesktopStreamError(null);
          const workspaceScopedRemote = Boolean(getRemoteRuntime().workspaceId);
          if (
            !workspaceScopedRemote &&
            publicDesktopAuthPrimedSessionRef.current !== targetSessionId
          ) {
            try {
              await getRuntimeAPI().checkAuth(targetSessionId, workspaceId ?? undefined);
              publicDesktopAuthPrimedSessionRef.current = targetSessionId;
            } catch (error) {
              console.warn('[useLiveStreamUI] Failed to prime workspace session auth:', error);
            }
          } else if (workspaceScopedRemote) {
            publicDesktopAuthPrimedSessionRef.current = targetSessionId;
          }
        }

        try {
          const targetAgentId =
            (typeof agentId === 'string' && agentId.trim().length > 0 ? agentId : null) ??
            desktopStream?.agentId ??
            null;
          if (!targetAgentId) {
            if (isPublicLayout) {
              setPublicDesktopStreamError(streamMessages.unableStartDesktopStream);
            }
            return { started: false, streamId: null };
          }
          const publishRunningDesktopStream = (streamId: string): void => {
            const now = Date.now();
            useLiveStreamStore.getState().updateStream(
              targetSessionId,
              {
                streamId,
                appId: WELL_KNOWN_APP_IDS.DESKTOP,
                appName: 'Desktop',
                appIcon: null,
                windowId: 'display:1',
                windowName: 'Desktop',
                sessionId: targetSessionId,
                agentId: targetAgentId,
                timestamp: now,
                createdAt: now,
                updatedAt: now,
                status: 'running',
                frames: [],
                annotations: [],
              },
              targetAgentId
            );
          };
          const recoverRunningDesktopStream = async (): Promise<{
            started: boolean;
            streamId: string | null;
          } | null> => {
            try {
              const state = await getRuntimeAPI().getLiveStreamState(
                targetSessionId,
                targetAgentId,
                workspaceId ?? undefined
              );
              if (!state || typeof state !== 'object') {
                return null;
              }
              const runningDesktopStream =
                Object.values(state)
                  .map(entry =>
                    entry && typeof entry === 'object'
                      ? normalizePublicStateStream(
                          entry as Record<string, unknown>,
                          targetSessionId,
                          targetAgentId
                        )
                      : null
                  )
                  .find((entry): entry is LiveStream => {
                    if (!entry) {
                      return false;
                    }
                    return (
                      isDesktopStream(entry) &&
                      isStreamRunning(entry) &&
                      isFreshPublicVisualStream(entry)
                    );
                  }) ?? null;
              if (!runningDesktopStream) {
                return null;
              }
              useLiveStreamStore
                .getState()
                .updateStream(targetSessionId, runningDesktopStream, targetAgentId);
              if (isPublicLayout) {
                setPublicDesktopStreamError(null);
              }
              return {
                started: true,
                streamId: runningDesktopStream.streamId,
              };
            } catch (recoveryError) {
              console.warn(
                '[useLiveStreamUI] Failed to recover existing desktop stream after start failure:',
                recoveryError
              );
              return null;
            }
          };
          const requestedStreamTransport = 'webrtc';
          const startRequest = getRuntimeAPI().requestEndpoint(
            RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM,
            {
              input: {
                sessionId: targetSessionId,
                displayId: 1,
                streamTransport: requestedStreamTransport,
                reason,
                agentId: targetAgentId,
              },
            }
          );
          const result = await (isPublicLayout
            ? Promise.race([
                startRequest,
                new Promise<never>((_, reject) => {
                  setTimeout(
                    () => reject(new Error('Desktop stream start timed out')),
                    PUBLIC_DESKTOP_STREAM_START_TIMEOUT_MS
                  );
                }),
              ])
            : startRequest);

          if (!result?.success) {
            const recoveredStream = await recoverRunningDesktopStream();
            if (recoveredStream) {
              return recoveredStream;
            }
            const message = result.error || streamMessages.unableStartDesktopStream;
            if (isPublicLayout) {
              setPublicDesktopStreamError(message);
            }
            return { started: false, streamId: null };
          }

          if (isPublicLayout) {
            setPublicDesktopStreamError(null);
          }
          const nextStreamId =
            typeof result.streamId === 'string' && result.streamId.trim().length > 0
              ? result.streamId.trim()
              : 'display-1';
          publishRunningDesktopStream(nextStreamId);
          return {
            started: true,
            streamId: nextStreamId,
          };
        } catch (error) {
          console.warn('[useLiveStreamUI] Failed to start desktop stream:', error);
          const targetAgentId =
            (typeof agentId === 'string' && agentId.trim().length > 0 ? agentId : null) ??
            desktopStream?.agentId ??
            null;
          if (!targetAgentId) {
            if (isPublicLayout) {
              setPublicDesktopStreamError(streamMessages.unableStartDesktopStreamAskAgent);
            }
            return { started: false, streamId: null };
          }
          try {
            const state = await getRuntimeAPI().getLiveStreamState(
              targetSessionId,
              targetAgentId,
              workspaceId ?? undefined
            );
            if (state && typeof state === 'object') {
              const runningDesktopStream =
                Object.values(state)
                  .map(entry =>
                    entry && typeof entry === 'object'
                      ? normalizePublicStateStream(
                          entry as Record<string, unknown>,
                          targetSessionId,
                          targetAgentId
                        )
                      : null
                  )
                  .find((entry): entry is LiveStream => {
                    if (!entry) {
                      return false;
                    }
                    return (
                      isDesktopStream(entry) &&
                      isStreamRunning(entry) &&
                      isFreshPublicVisualStream(entry)
                    );
                  }) ?? null;
              if (runningDesktopStream) {
                if (isPublicLayout) {
                  setPublicDesktopStreamError(null);
                }
                return {
                  started: true,
                  streamId: runningDesktopStream.streamId,
                };
              }
            }
          } catch (recoveryError) {
            console.warn(
              '[useLiveStreamUI] Failed to recover running desktop stream after thrown start error:',
              recoveryError
            );
          }
          if (isPublicLayout) {
            setPublicDesktopStreamError(streamMessages.unableStartDesktopStreamAskAgent);
          }
          return { started: false, streamId: null };
        } finally {
          if (desktopStartInFlightRef.current?.key === startKey) {
            desktopStartInFlightRef.current = null;
          }
          if (isPublicLayout) {
            setStartingPublicDesktopStream(false);
          }
        }
      })();

      desktopStartInFlightRef.current = { key: startKey, promise: startPromise };
      return startPromise;
    },
    [
      agentId,
      allowSessionActions,
      desktopStream?.agentId,
      isPublicLayout,
      isResolvedSessionId,
      normalizePublicStateStream,
      showInfo,
      streamMessages.desktopAccessUnavailable,
      streamMessages.unableStartDesktopStream,
      streamMessages.unableStartDesktopStreamAskAgent,
      workspaceId,
    ]
  );

  useEffect(() => {
    if (!isReadyDesktopStream(desktopStream)) return;
    const targetSessionId = desktopStream.sessionId ?? sessionId ?? sessionId ?? sessionId ?? null;
    if (!targetSessionId) return;
    if (
      (!isPublicLayout || selectPublicDesktopAutostart || pendingDesktopOpenRef.current) &&
      (!selectedStreamIdForSession || selectedStreamIdForSession === desktopStream.streamId)
    ) {
      setActiveStreamId(desktopStream.streamId);
    }
    pendingDesktopOpenRef.current = false;
    if (pendingDesktopTimeoutRef.current) {
      clearTimeout(pendingDesktopTimeoutRef.current);
      pendingDesktopTimeoutRef.current = null;
    }
    if (isPublicLayout) {
      setPublicDesktopStreamError(null);
    }
  }, [
    desktopStream,
    sessionId,
    isReadyDesktopStream,
    isPublicLayout,
    selectPublicDesktopAutostart,
    selectedStreamIdForSession,
    sessionId,
    sessionId,
  ]);

  useEffect(() => {
    return () => {
      if (missingActiveStreamTimeoutRef.current) {
        clearTimeout(missingActiveStreamTimeoutRef.current);
        missingActiveStreamTimeoutRef.current = null;
      }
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
    const targetSessionId = resolveResolvedStreamSessionId();
    if (!targetSessionId) {
      return;
    }
    const hasRunningDesktopStream = Boolean(desktopStream && isReadyDesktopStream(desktopStream));
    const hasReadyDesktopStream = hasRunningDesktopStream;
    if (
      hasRunningDesktopStream &&
      !hasReadyDesktopStream &&
      publicDesktopHydrationSessionRef.current !== targetSessionId
    ) {
      publicDesktopHydrationSessionRef.current = targetSessionId;
      forceHydrateLiveStreams?.(targetSessionId, agentId ?? null);
    }
    if (hasReadyDesktopStream && desktopStream?.streamId) {
      setPublicDesktopStreamError(null);
      setPendingPublicPaneStream(current =>
        current?.streamId === desktopStream.streamId ? null : current
      );
      const publicPaneHasSelectedStream = Boolean(
        activeStreamId || activeStream || publicSelectedVisualStream
      );
      if (
        selectPublicDesktopAutostart &&
        !activeStreamId &&
        (!selectedStreamIdForSession || selectedStreamIdForSession === desktopStream.streamId) &&
        (manualPublicStreamSelectionRef.current || !publicPaneHasSelectedStream)
      ) {
        setActiveStreamId(desktopStream.streamId);
      }
      publicDesktopHydrationSessionRef.current = targetSessionId;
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
    isReadyDesktopStream,
    isPublicLayout,
    publicSelectedVisualStream,
    effectivePreferredPublicVisualStream,
    resolveResolvedStreamSessionId,
    selectPublicDesktopAutostart,
    selectedStreamIdForSession,
    setActiveStreamId,
  ]);

  const handleOpenComputer = useCallback(
    async (options?: { auto?: boolean; targetSessionId?: string | null }) => {
      const isAutomaticOpen = options?.auto === true;
      const targetSessionId =
        (isResolvedSessionId(options?.targetSessionId) ? options.targetSessionId : null) ??
        resolveResolvedStreamSessionId() ??
        (await ensureSessionForVoice());
      if (!targetSessionId) {
        return;
      }
      const desktopStreamMatchesTarget = desktopStream?.sessionId === targetSessionId;
      const desktopStreamId = desktopStreamMatchesTarget ? (desktopStream?.streamId ?? null) : null;
      const desktopStreamIsReady = Boolean(
        desktopStreamMatchesTarget && isReadyDesktopStream(desktopStream)
      );
      const desktopStreamIsShowing = Boolean(
        desktopStreamId &&
        (activeStreamId === desktopStreamId ||
          activeStream?.streamId === desktopStreamId ||
          (!activeStreamId && publicSelectedVisualStream?.streamId === desktopStreamId))
      );

      if (desktopStreamIsShowing) {
        if (!desktopStreamIsReady) {
          // A placeholder desktop pane is already selected, but the real desktop
          // capture has not started yet. Continue through the startup path.
        } else {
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
      }

      if (desktopStreamIsShowing && isAutomaticOpen && desktopStreamIsReady) {
        suppressAutomaticPublicStreamSelectionRef.current = true;
        return;
      }

      suppressAutomaticPublicStreamSelectionRef.current = false;
      manualPublicStreamSelectionRef.current = !isAutomaticOpen;
      setDesktopStreamPinned(!isAutomaticOpen);

      if (isPublicLayout) {
        if (desktopStream?.streamId && desktopStreamIsReady) {
          setPendingPublicPaneStream({
            ...desktopStream,
            sessionId: desktopStream.sessionId ?? targetSessionId,
            agentId: desktopStream.agentId ?? agentId ?? '',
          });
          setActiveStreamId(desktopStream.streamId);
          setPublicDesktopStreamError(null);
          forceHydrateLiveStreams?.(targetSessionId, agentId ?? null);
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
        }, PUBLIC_DESKTOP_STREAM_START_TIMEOUT_MS);
        publicDesktopAutostartSessionRef.current = targetSessionId;
        const now = Date.now();
        const displayId = 1;
        const desktopWindowId = `display:${displayId}`;
        const { started, streamId } = await startDesktopStream({
          targetSessionId,
          reason: 'UI: Open computer stream',
          announceErrors: false,
        });
        if (started && streamId) {
          publicDesktopStartedSessionRef.current = targetSessionId;
          setPendingPublicPaneStream({
            streamId,
            appId: WELL_KNOWN_APP_IDS.DESKTOP,
            appName: desktopStream?.appName ?? 'Desktop',
            appIcon: desktopStream?.appIcon ?? null,
            windowId: desktopWindowId,
            windowName: `Desktop #${displayId}`,
            timestamp: now,
            createdAt: now,
            updatedAt: now,
            status: 'running',
            frames: [],
            annotations: [],
            sessionId: targetSessionId,
            agentId: agentId ?? '',
          });
          setActiveStreamId(streamId);
          pendingDesktopOpenRef.current = false;
          if (pendingDesktopTimeoutRef.current) {
            clearTimeout(pendingDesktopTimeoutRef.current);
            pendingDesktopTimeoutRef.current = null;
          }
          forceHydrateLiveStreams?.(targetSessionId, agentId ?? null);
        }
        if (!started) {
          pendingDesktopOpenRef.current = false;
          setDesktopStreamPinned(false);
          setPendingPublicPaneStream(null);
          if (pendingDesktopTimeoutRef.current) {
            clearTimeout(pendingDesktopTimeoutRef.current);
            pendingDesktopTimeoutRef.current = null;
          }
        }
        return;
      }

      if (desktopStreamIsReady && desktopStream?.streamId) {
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
      }, PUBLIC_DESKTOP_STREAM_START_TIMEOUT_MS);
      const { started, streamId } = await startDesktopStream({
        targetSessionId,
        reason: 'UI: Open computer stream',
        announceErrors: false,
      });
      if (started && streamId) {
        publicDesktopStartedSessionRef.current = targetSessionId;
        openStreamOrQueue(streamId);
      }
      if (!started) {
        pendingDesktopOpenRef.current = false;
        if (pendingDesktopTimeoutRef.current) {
          clearTimeout(pendingDesktopTimeoutRef.current);
          pendingDesktopTimeoutRef.current = null;
        }
      }
    },
    [
      activeStream,
      activeStreamId,
      agentId,
      allowSessionActions,
      desktopStream,
      ensureSessionForVoice,
      forceHydrateLiveStreams,
      isReadyDesktopStream,
      isPublicLayout,
      openStreamOrQueue,
      publicSelectedVisualStream,
      isResolvedSessionId,
      resolveResolvedStreamSessionId,
      setPublicDesktopStreamError,
      setExpandedStreamStartFrame,
      showInfo,
      startDesktopStream,
      streamMessages.desktopAccessUnavailable,
      streamMessages.desktopStreamDidNotStart,
    ]
  );

  const handleOpenTerminal = useCallback(async () => {
    const targetSessionId = resolveResolvedStreamSessionId() ?? (await ensureSessionForVoice());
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
    resolveResolvedStreamSessionId,
    showInfo,
    streamMessages.noActiveSessionOpenTerminal,
    streamMessages.terminalAccessUnavailable,
  ]);

  useEffect(() => {
    if (
      !isPublicLayout ||
      !enablePublicDesktopAutostart ||
      startingPublicDesktopStream ||
      pendingDesktopOpenRef.current
    ) {
      return;
    }
    const targetSessionId = resolveResolvedStreamSessionId();
    if (!targetSessionId) {
      const ensureSessionKey = '__ensure_desktop_autostart_session__';
      if (publicDesktopAutostartSessionRef.current === ensureSessionKey) {
        return;
      }
      publicDesktopAutostartSessionRef.current = ensureSessionKey;
      void (async () => {
        try {
          const ensuredSessionId = await ensureSessionForVoice();
          publicDesktopAutostartSessionRef.current = null;
          if (!ensuredSessionId) {
            return;
          }
          if (selectPublicDesktopAutostart) {
            await handleOpenComputer({ auto: true, targetSessionId: ensuredSessionId });
            return;
          }
          const { started } = await startDesktopStream({
            targetSessionId: ensuredSessionId,
            reason: 'UI: Autostart computer stream',
            announceErrors: false,
          });
          if (started) {
            publicDesktopStartedSessionRef.current = ensuredSessionId;
            forceHydrateLiveStreams?.(ensuredSessionId, agentId ?? null);
          }
        } catch (error) {
          console.warn('[useLiveStreamUI] Failed to ensure session for desktop autostart:', error);
          publicDesktopAutostartSessionRef.current = null;
        }
      })();
      return;
    }
    const hasRunningCurrentDesktopStream = Boolean(
      desktopStream &&
      desktopStream.sessionId === targetSessionId &&
      isDesktopStream(desktopStream) &&
      isReadyDesktopStream(desktopStream)
    );
    const hasPendingCurrentDesktopPane = Boolean(
      pendingPublicPaneStream &&
      pendingPublicPaneStream.sessionId === targetSessionId &&
      isDesktopStream(pendingPublicPaneStream)
    );
    if (publicDesktopStartedSessionRef.current === targetSessionId) {
      if (
        desktopStream &&
        desktopStream.sessionId === targetSessionId &&
        isDesktopStream(desktopStream) &&
        (desktopStream.status === 'ended' || desktopStream.status === 'error')
      ) {
        publicDesktopStartedSessionRef.current = null;
        publicDesktopAutostartSessionRef.current = null;
      } else {
        return;
      }
    }
    if (hasRunningCurrentDesktopStream || hasPendingCurrentDesktopPane) {
      // Persisted stream state can outlive the actual WebRTC host after a VM/app restart.
      // Do not treat it as proof of an active desktop stream on a fresh remote page load.
      publicDesktopAutostartSessionRef.current = null;
    }
    if (publicDesktopAutostartSessionRef.current === targetSessionId) {
      return;
    }
    publicDesktopAutostartSessionRef.current = targetSessionId;
    if (selectPublicDesktopAutostart) {
      void handleOpenComputer({ auto: true, targetSessionId }).catch(error => {
        console.warn('[useLiveStreamUI] Failed to auto-open desktop stream:', error);
        publicDesktopAutostartSessionRef.current = null;
      });
      return;
    }

    void startDesktopStream({
      targetSessionId,
      reason: 'UI: Autostart computer stream',
      announceErrors: false,
    })
      .then(({ started }) => {
        if (started) {
          publicDesktopStartedSessionRef.current = targetSessionId;
          forceHydrateLiveStreams?.(targetSessionId, agentId ?? null);
          return;
        }
        publicDesktopAutostartSessionRef.current = null;
      })
      .catch(error => {
        console.warn('[useLiveStreamUI] Failed to autostart desktop stream:', error);
        publicDesktopAutostartSessionRef.current = null;
      });
  }, [
    activeStream,
    agentId,
    desktopStream,
    ensureSessionForVoice,
    handleOpenComputer,
    enablePublicDesktopAutostart,
    forceHydrateLiveStreams,
    isPublicLayout,
    pendingPublicPaneStream,
    resolveResolvedStreamSessionId,
    selectPublicDesktopAutostart,
    startDesktopStream,
    startingPublicDesktopStream,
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
    publicPaneStream,
    activeStream,
    desktopStreamPinned,
    startingPublicDesktopStream,
    publicDesktopStreamError,
    terminalDialogOpen,
    setTerminalDialogOpen,
    handleOpenComputer,
    handleOpenTerminal,
  };
}

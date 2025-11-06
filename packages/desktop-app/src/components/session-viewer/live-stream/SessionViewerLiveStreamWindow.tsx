import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';

import { Keyboard, Loader2 } from 'lucide-react';

import api from '../../../hooks/api';
import { useToast } from '../../../hooks/useToast';
import { usePageStore } from '../../../stores/pageStore';
import { useSessionStreamingStore, type LiveStreamEntry } from '../../../stores/sessionStreamingStore';
import type { StreamInteractionDefinition } from '../../../types/streamInteractionTypes';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { Dialog } from '../../Dialog';
import type { SessionScreenCard } from '../../ToolActivityPanel';
import { mapLiveStreamEntryToScreenCard } from '../../../services/live-stream/presentation';
import { TerminalStreamView } from './TerminalStreamView';
import { useTerminalStream, resolveTerminalSessionIdentifier } from './useTerminalStream';

type LiveStreamWindowMode = 'modal' | 'floating';
type ResizeDirection =
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'top'
  | 'bottom'
  | 'left'
  | 'right';

interface SessionViewerLiveStreamWindowProps {
  stream: SessionScreenCard;
  onDismiss: () => void;
  onMinimize: (streamId: string) => void;
  onClose: (streamId: string) => void;
  formatRelativeTime: (value: number | Date) => string;
  mode?: LiveStreamWindowMode;
}

const MIN_WINDOW_WIDTH = 420;
const MIN_WINDOW_HEIGHT = 280;
const DEFAULT_FLOATING_SIZE = { width: 520, height: 360 } as const;
const FLOATING_MARGIN = 16;
const RESIZE_HANDLE_THICKNESS = 12;
const MAXIMIZED_WIDTH_RATIO = 0.78;
const MAXIMIZED_HEIGHT_RATIO = 0.72;

const computeMaximizedFloatingSize = (viewport: { width: number; height: number }) => {
  const availableWidth = Math.max(MIN_WINDOW_WIDTH, viewport.width - FLOATING_MARGIN * 2);
  const availableHeight = Math.max(MIN_WINDOW_HEIGHT, viewport.height - (FLOATING_MARGIN * 2 + 64));
  const targetWidth = Math.round(viewport.width * MAXIMIZED_WIDTH_RATIO);
  const targetHeight = Math.round(viewport.height * MAXIMIZED_HEIGHT_RATIO);
  const width = Math.max(
    MIN_WINDOW_WIDTH,
    Math.min(availableWidth, targetWidth > 0 ? targetWidth : availableWidth)
  );
  const height = Math.max(
    MIN_WINDOW_HEIGHT,
    Math.min(availableHeight, targetHeight > 0 ? targetHeight : availableHeight)
  );
  return { width, height };
};

const computeCenteredFloatingPosition = (
  viewport: { width: number; height: number },
  size: { width: number; height: number }
) => ({
  x: Math.max(FLOATING_MARGIN, Math.round((viewport.width - size.width) / 2)),
  y: Math.max(FLOATING_MARGIN, Math.round((viewport.height - size.height) / 2)),
});

const formatRecordingDuration = (durationMs?: number): string | null => {
  if (!durationMs || !Number.isFinite(durationMs) || durationMs < 1000) {
    return null;
  }
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return `${hours}h ${remainingMinutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds.toString().padStart(2, '0')}s`;
  }
  return `${seconds}s`;
};

const stripTruncationNotice = (value: string | null | undefined): string => {
  if (!value) {
    return '';
  }
  const markerIndex = value.indexOf('... [Output truncated');
  if (markerIndex === -1) {
    return value;
  }
  return value.slice(0, markerIndex).trimEnd();
};

function SessionViewerLiveStreamWindowComponent({
  stream,
  onDismiss,
  onMinimize,
  onClose,
  formatRelativeTime,
  mode = 'modal',
}: SessionViewerLiveStreamWindowProps) {
  const liveStreams = useSessionStreamingStore(state => state.liveStreams);
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const markActive = useSessionStreamingStore(state => state.markActive);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const manualCloseRef = useRef(false);

  const streamId = stream.streamId;
  if (!streamId) {
    console.warn('[SessionViewerLiveStreamWindow] Missing streamId for stream', stream);
    return null;
  }

  const streamKey = useMemo(() => streamId, [streamId]);

  const { success: showSuccess, error: showError } = useToast();
  const [isMaximized, setIsMaximized] = useState(mode === 'floating');
  const [isInteracting, setIsInteracting] = useState(false);
  const [interactionModeEnabled, setInteractionModeEnabled] = useState(false);
  const [showInteractionHint, setShowInteractionHint] = useState(true);
  const [isTextDialogOpen, setIsTextDialogOpen] = useState(false);
  const [textInputValue, setTextInputValue] = useState('');
  const [pressEnterAfterSend, setPressEnterAfterSend] = useState(true);
  const [isSendingText, setIsSendingText] = useState(false);
  const [navigationUrl, setNavigationUrl] = useState('');
  const [navigationDirty, setNavigationDirty] = useState(false);
  const [isNavigating, setIsNavigating] = useState(false);

  const owningSessionId = useMemo(() => {
    if (!streamKey) {
      return null;
    }

    for (const [sessionId, streams] of Object.entries(liveStreams)) {
      if (streams && streams[streamKey]) {
        return sessionId;
      }
    }

    return null;
  }, [liveStreams, streamKey]);

  const mediaElementRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const mediaContainerRef = useRef<HTMLDivElement | null>(null);
  const highFpsStateRef = useRef<{ browser: boolean; desktop: boolean }>({
    browser: false,
    desktop: false,
  });
  const latestSessionIdRef = useRef<string | null>(owningSessionId ?? null);
  const previousSessionIdRef = useRef<string | null>(owningSessionId ?? null);
  const activeDesktopWindowIdRef = useRef<string | null>(null);

  const getViewport = () => {
    if (typeof window === 'undefined') {
      return { width: 1280, height: 720 };
    }
    return { width: window.innerWidth, height: window.innerHeight };
  };

  const computeDefaultFloatingPosition = (size: { width: number; height: number }) => {
    const viewport = getViewport();
    const margin = 24;
    return {
      x: Math.max(margin, viewport.width - size.width - margin),
      y: Math.max(margin, viewport.height - size.height - margin),
    };
  };

  const [floatingSize, setFloatingSize] = useState<{ width: number; height: number }>(() => {
    if (mode !== 'floating') {
      return DEFAULT_FLOATING_SIZE;
    }
    const viewport = getViewport();
    return computeMaximizedFloatingSize(viewport);
  });
  const [floatingPosition, setFloatingPosition] = useState(() => {
    if (mode !== 'floating') {
      return computeDefaultFloatingPosition(DEFAULT_FLOATING_SIZE);
    }
    const viewport = getViewport();
    const size = computeMaximizedFloatingSize(viewport);
    return computeCenteredFloatingPosition(viewport, size);
  });
  const floatingSizeRef = useRef(floatingSize);

  const setMediaElementRef = useCallback((node: HTMLVideoElement | HTMLImageElement | null) => {
    mediaElementRef.current = node;
  }, []);

  useEffect(() => {
    floatingSizeRef.current = floatingSize;
  }, [floatingSize]);

  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const resizeStateRef = useRef<{
    startX: number;
    startY: number;
    originWidth: number;
    originHeight: number;
    originX: number;
    originY: number;
    direction: ResizeDirection;
  } | null>(null);

  useEffect(() => {
    latestSessionIdRef.current = owningSessionId ?? null;
  }, [owningSessionId]);

  useEffect(() => {
    const previousSessionId = previousSessionIdRef.current;
    if (previousSessionId && previousSessionId !== (owningSessionId ?? null)) {
      const teardown = async () => {
        if (highFpsStateRef.current.browser) {
          try {
            await api.call({
              method: 'POST',
              path: '/live-stream-interactions/browser/capture-settings',
              body: {
                sessionId: previousSessionId,
                highFps: false,
              },
            });
          } catch (error) {
            console.warn(
              '[SessionViewerLiveStreamWindow] Failed to reset browser high FPS for previous session',
              error
            );
          }
          highFpsStateRef.current.browser = false;
        }

        if (highFpsStateRef.current.desktop && activeDesktopWindowIdRef.current) {
          try {
            await api.call({
              method: 'POST',
              path: '/live-stream-interactions/desktop/capture-settings',
              body: {
                windowId: activeDesktopWindowIdRef.current,
                streamId: streamKey,
                highFps: false,
              },
            });
          } catch (error) {
            console.warn(
              '[SessionViewerLiveStreamWindow] Failed to reset desktop high FPS for previous session',
              error
            );
          }
          highFpsStateRef.current.desktop = false;
        }
      };

      void teardown();
    }

    previousSessionIdRef.current = owningSessionId ?? null;
  }, [api, owningSessionId, streamKey]);

  // Check if the owning session is paused/stopped
  const isSessionPaused = useMemo(() => {
    if (!owningSessionId) return false;
    const activeSession = activeSessions[owningSessionId];
    if (!activeSession) return true; // If no active session, consider it paused
    const status = activeSession.status ?? 'active';
    return status !== 'active';
  }, [owningSessionId, activeSessions]);

  const liveEntry = useMemo(() => {
    if (!owningSessionId || !streamKey) {
      return null;
    }
    return liveStreams[owningSessionId]?.[streamKey] ?? null;
  }, [liveStreams, owningSessionId, streamKey]);

  const fallbackMedia = useMemo(() => {
    if (!liveEntry) {
      return null;
    }
    const fallbackCard = mapLiveStreamEntryToScreenCard(liveEntry);
    return fallbackCard?.media ?? null;
  }, [liveEntry]);

  const streamMedia = stream.media ?? fallbackMedia ?? null;
  const mediaMetadata = streamMedia?.metadata ?? null;
  const interaction = stream.interaction ?? null;
  const liveStreamType: LiveStreamEntry['streamType'] =
    liveEntry?.streamType ??
    (stream.kind === 'browser'
      ? 'browser'
      : stream.kind === 'desktop'
        ? 'desktop'
        : stream.kind === 'terminal'
          ? 'terminal'
          : 'other');
  const isConsoleStream =
    (stream.streamId ?? '').includes(':browser_console') ||
    (typeof mediaMetadata === 'object' &&
      mediaMetadata !== null &&
      (mediaMetadata as Record<string, unknown>).streamSubtype === 'browser_console');
  const interactionActions =
    interaction && Array.isArray(interaction.actions) && interaction.actions.length > 0
      ? interaction.actions
      : isConsoleStream
        ? []
        : liveStreamType === 'browser' || liveStreamType === 'app' || liveStreamType === 'desktop'
          ? ['hover', 'click', 'scroll', 'type']
          : liveStreamType === 'terminal'
            ? ['type']
            : [];
  const supportsClick =
    interactionActions.includes('click') ||
    interactionActions.includes('doubleClick') ||
    interactionActions.includes('rightClick');
  const supportsScroll = interactionActions.includes('scroll');
  const supportsHover = interactionActions.includes('hover');
  const supportsTyping =
    interactionActions.includes('type') || interactionActions.includes('keyboard');
  const isBrowserStream = liveStreamType === 'browser';
  const isBrowserVideoStream = isBrowserStream && !isConsoleStream;
  const isDesktopStream = liveStreamType === 'app' || liveStreamType === 'desktop';
  const isAnnotationStream = stream.kind === 'annotation';
  const isInteractiveStream = interactionActions.length > 0;
  const isStreamActive = stream.status === 'running';
  const pointerInteractionsEnabled = supportsClick || supportsScroll || supportsHover;
  const pointerHintText = supportsClick
    ? supportsScroll
      ? 'Tap or click to interact. Scroll or drag to move.'
      : 'Tap or click to interact.'
    : supportsScroll
      ? 'Scroll to move.'
      : supportsHover
        ? 'Move the cursor to highlight elements.'
        : '';
  const [interactionDisabledReason, setInteractionDisabledReason] = useState<string | null>(null);
  const updateLiveStreamEntry = useSessionStreamingStore(state => state.updateLiveStream);
  const isTerminalStream =
    stream.kind === 'terminal' ||
    (streamMedia?.kind === 'text' && streamMedia.format === 'ansi') ||
    stream.id.includes(':terminal');

  useEffect(() => {
    if (!isInteractiveStream || mode !== 'modal') {
      if (interactionModeEnabled) {
        setInteractionModeEnabled(false);
      }
      return;
    }

    if (interactionDisabledReason) {
      if (interactionModeEnabled) {
        setInteractionModeEnabled(false);
      }
      return;
    }

    if (!interactionModeEnabled) {
      setInteractionModeEnabled(true);
    }
  }, [interactionDisabledReason, interactionModeEnabled, isInteractiveStream, mode]);

  const extractApiErrorMessage = useCallback((error: unknown): string => {
    if (!error) return '';
    if (error instanceof Error) {
      return error.message;
    }
    if (typeof error === 'object' && 'message' in error) {
      return String((error as { message?: unknown }).message);
    }
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }, []);

  const normalizeUrlInput = useCallback((value: string): string | null => {
    const trimmed = (value || '').trim();
    if (!trimmed) {
      return null;
    }

    const attemptNormalize = (candidate: string): string | null => {
      try {
        return new URL(candidate).toString();
      } catch {
        return null;
      }
    };

    const direct = attemptNormalize(trimmed);
    if (direct) {
      return direct;
    }

    const https = attemptNormalize(`https://${trimmed}`);
    if (https) {
      return https;
    }

    const http = attemptNormalize(`http://${trimmed}`);
    if (http) {
      return http;
    }

    return trimmed;
  }, []);

  const isSessionClosedError = useCallback(
    (error: unknown): boolean => {
      const message = extractApiErrorMessage(error).toLowerCase();
      if (!message) {
        return false;
      }
      return (
        message.includes('session not found') ||
        message.includes('session has already closed') ||
        message.includes('session has already ended') ||
        message.includes('410') ||
        message.includes('gone')
      );
    },
    [extractApiErrorMessage]
  );

  const isDesktopUnavailableError = useCallback(
    (error: unknown): boolean => {
      const message = extractApiErrorMessage(error).toLowerCase();
      if (!message) {
        return false;
      }
      return (
        message.includes('application not found') ||
        message.includes('not running') ||
        message.includes('terminated')
      );
    },
    [extractApiErrorMessage]
  );

  const handleSessionClosed = useCallback(
    (customMessage?: string) => {
      if (manualCloseRef.current) {
        return;
      }
      if (interactionDisabledReason) {
        return;
      }

      setShowInteractionHint(false);
      const reason = customMessage ?? 'This stream is no longer active.';
      setInteractionDisabledReason(reason);

      if (owningSessionId) {
        const entry = liveStreams[owningSessionId]?.[streamKey];
        if (entry) {
          updateLiveStreamEntry(owningSessionId, {
            ...entry,
            status: 'ended',
            updatedAt: Date.now(),
          });
        }
      }

      showError(reason);
    },
    [
      interactionDisabledReason,
      liveStreams,
      owningSessionId,
      showError,
      streamKey,
      updateLiveStreamEntry,
    ]
  );

  const annotationMetadata = useMemo(() => {
    if (!isAnnotationStream || !streamMedia || streamMedia.kind !== 'image') {
      return null;
    }
    const metadata = streamMedia.metadata as Record<string, any> | null | undefined;
    if (metadata?.annotation && typeof metadata.annotation === 'object') {
      return metadata.annotation as Record<string, any>;
    }
    if (metadata && typeof metadata === 'object') {
      const candidate = metadata as Record<string, any>;
      if (
        candidate.normalizedBoundingBox ||
        candidate.boundingBox ||
        typeof candidate.label === 'string' ||
        typeof candidate.text === 'string'
      ) {
        return candidate;
      }
    }
    return null;
  }, [isAnnotationStream, streamMedia]);

  const annotationBox = useMemo(() => {
    if (!annotationMetadata?.normalizedBoundingBox) {
      return null;
    }
    const poly = annotationMetadata.normalizedBoundingBox as Record<
      string,
      { x: number; y: number }
    >;
    const tl = poly.topLeft;
    const tr = poly.topRight;
    const br = poly.bottomRight;
    const bl = poly.bottomLeft;
    if (!tl || !tr || !br || !bl) {
      return null;
    }
    const minX = Math.min(tl.x, bl.x);
    const maxX = Math.max(tr.x, br.x);
    const minY = Math.min(tl.y, tr.y);
    const maxY = Math.max(bl.y, br.y);
    const width = Math.max(maxX - minX, 0);
    const height = Math.max(maxY - minY, 0);
    if (width <= 0 || height <= 0) {
      return null;
    }
    return { minX, maxX, minY, maxY, width, height };
  }, [annotationMetadata]);

  const annotationLabel = useMemo(() => {
    if (annotationMetadata && typeof annotationMetadata.label === 'string') {
      const label = annotationMetadata.label.trim();
      if (label.length > 0) {
        return label;
      }
    }
    const fallbacks = [streamMedia?.label, stream.title, stream.description];
    for (const candidate of fallbacks) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
    return 'Annotation';
  }, [annotationMetadata, stream.description, stream.title, streamMedia]);

  const annotationText = useMemo(() => {
    if (!annotationMetadata) {
      return '';
    }
    const candidate =
      typeof annotationMetadata.text === 'string' && annotationMetadata.text.trim().length > 0
        ? annotationMetadata.text.trim()
        : typeof annotationMetadata.label === 'string'
          ? annotationMetadata.label.trim()
          : '';
    return candidate;
  }, [annotationMetadata]);

  const desktopBundleId = useMemo(() => {
    if (!isDesktopStream || !mediaMetadata) {
      return null;
    }
    if (typeof mediaMetadata.bundleId === 'string') {
      return mediaMetadata.bundleId;
    }
    if (typeof mediaMetadata.appBundleId === 'string') {
      return mediaMetadata.appBundleId;
    }
    return null;
  }, [isDesktopStream, mediaMetadata]);

  const desktopWindowId = useMemo(() => {
    if (!isDesktopStream || !mediaMetadata) {
      return null;
    }
    const metadataRecord = mediaMetadata as Record<string, unknown>;
    const candidateKeys = [
      'windowId',
      'windowID',
      'desktopWindowId',
      'windowIdentifier',
      'captureWindowId',
    ];
    for (const key of candidateKeys) {
      const value = metadataRecord[key];
      if (value !== null && value !== undefined) {
        const stringValue = String(value).trim();
        if (stringValue.length > 0) {
          return stringValue;
        }
      }
    }

    if (typeof metadataRecord.window === 'object' && metadataRecord.window !== null) {
      const nested = metadataRecord.window as Record<string, unknown>;
      const nestedId = nested.id ?? nested.windowId;
      if (nestedId !== null && nestedId !== undefined) {
        const stringValue = String(nestedId).trim();
        if (stringValue.length > 0) {
          return stringValue;
        }
      }
    }

    return null;
  }, [isDesktopStream, mediaMetadata]);

  const desktopBounds = useMemo(() => {
    if (!isDesktopStream || !mediaMetadata) {
      return null;
    }
    const candidate =
      (mediaMetadata.bounds as Record<string, unknown> | null | undefined) ??
      (mediaMetadata.windowBounds as Record<string, unknown> | null | undefined) ??
      null;
    if (!candidate) {
      return null;
    }
    const x = candidate && typeof candidate['x'] === 'number' ? (candidate['x'] as number) : null;
    const y = candidate && typeof candidate['y'] === 'number' ? (candidate['y'] as number) : null;
    const width =
      candidate && typeof candidate['width'] === 'number' ? (candidate['width'] as number) : null;
    const height =
      candidate && typeof candidate['height'] === 'number' ? (candidate['height'] as number) : null;
    if (x === null || y === null || width === null || height === null) {
      return null;
    }
    return { x, y, width, height };
  }, [isDesktopStream, mediaMetadata]);

  const detectedBrowserUrl = useMemo(() => {
    if (!isBrowserVideoStream || !mediaMetadata) {
      return null;
    }

    const metadataRecord = mediaMetadata as Record<string, unknown>;
    const candidates: Array<unknown> = [];
    const candidateKeys = [
      'url',
      'pageUrl',
      'currentUrl',
      'href',
      'location',
      'lastUrl',
      'initialUrl',
    ];

    for (const key of candidateKeys) {
      if (metadataRecord[key] !== undefined) {
        candidates.push(metadataRecord[key]);
      }
    }

    if (
      metadataRecord.pageOverview &&
      typeof metadataRecord.pageOverview === 'object' &&
      metadataRecord.pageOverview !== null
    ) {
      const pageOverview = metadataRecord.pageOverview as Record<string, unknown>;
      if (pageOverview.page && typeof pageOverview.page === 'object') {
        candidates.push((pageOverview.page as Record<string, unknown>).url);
      }
    }

    if (
      metadataRecord.page &&
      typeof metadataRecord.page === 'object' &&
      metadataRecord.page !== null
    ) {
      candidates.push((metadataRecord.page as Record<string, unknown>).url);
    }

    const resolved = candidates.find(candidate => {
      if (typeof candidate !== 'string') {
        return false;
      }
      const trimmed = candidate.trim();
      if (!trimmed) {
        return false;
      }
      return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
    });

    return typeof resolved === 'string' ? resolved.trim() : null;
  }, [isBrowserVideoStream, mediaMetadata]);

  const terminalSessionId = useMemo(() => {
    if (!isTerminalStream) {
      return null;
    }

    const fallbackSessionId =
      typeof owningSessionId === 'string' && owningSessionId.trim().length > 0
        ? owningSessionId.trim()
        : typeof stream.id === 'string'
          ? stream.id.trim()
          : '';

    const rawStreamId =
      typeof stream.streamId === 'string' && stream.streamId.trim().length > 0
        ? stream.streamId.trim()
        : typeof stream.id === 'string'
          ? stream.id.trim()
          : '';

    const metadataRecord =
      mediaMetadata && typeof mediaMetadata === 'object'
        ? (mediaMetadata as Record<string, unknown>)
        : null;

    const explicit =
      metadataRecord && typeof metadataRecord.terminalSessionId === 'string'
        ? metadataRecord.terminalSessionId
        : undefined;

    const resolved =
      resolveTerminalSessionIdentifier({
        sessionId: fallbackSessionId,
        streamId: rawStreamId,
        explicitTerminalSessionId: explicit,
        metadata: metadataRecord,
      }) ?? null;

    return resolved;
  }, [isTerminalStream, mediaMetadata, owningSessionId, stream.id, stream.streamId]);

  const streamAgentId = useMemo(() => {
    if (typeof stream.agentId === 'string' && stream.agentId.trim().length > 0) {
      return stream.agentId.trim();
    }
    const metadataAgent =
      mediaMetadata && typeof (mediaMetadata as Record<string, unknown>)?.agentId === 'string'
        ? ((mediaMetadata as Record<string, unknown>).agentId as string).trim()
        : null;
    if (metadataAgent) {
      return metadataAgent;
    }
    if (owningSessionId) {
      const activeSession = activeSessions[owningSessionId];
      if (activeSession?.agentId) {
        return activeSession.agentId;
      }
    }
    return null;
  }, [activeSessions, mediaMetadata, owningSessionId, stream.agentId]);

  const liveMediaMetadata = useMemo(() => {
    if (!liveEntry || !liveEntry.media || typeof liveEntry.media !== 'object') {
      return null;
    }
    const metadata = (liveEntry.media as { metadata?: Record<string, unknown> | null }).metadata;
    return metadata ?? null;
  }, [liveEntry]);

  const combinedMetadata = useMemo(() => {
    const merged: Record<string, unknown> = {};
    let hasEntries = false;
    const push = (source: unknown) => {
      if (!source || typeof source !== 'object' || Array.isArray(source)) {
        return;
      }
      hasEntries = true;
      Object.entries(source as Record<string, unknown>).forEach(([key, value]) => {
        if (value !== undefined && merged[key] === undefined) {
          merged[key] = value;
        }
      });
    };
    push(mediaMetadata);
    push(liveMediaMetadata);
    return hasEntries ? merged : null;
  }, [liveMediaMetadata, mediaMetadata]);

  const browserIdentifiersPresent = useMemo(() => {
    if (!combinedMetadata) {
      return false;
    }
    const keys = [
      'browserWindowId',
      'browserId',
      'tabId',
      'pageId',
      'targetId',
      'sessionId',
      'webviewInstanceId',
      'contextId',
    ];
    return keys.some(key => {
      const value = combinedMetadata[key];
      return typeof value === 'string' && value.trim().length > 0;
    });
  }, [combinedMetadata]);

  const desktopIdentifiersPresent = useMemo(() => {
    if (
      typeof desktopWindowId === 'string' && desktopWindowId.trim().length > 0 ||
      typeof desktopBundleId === 'string' && desktopBundleId.trim().length > 0
    ) {
      return true;
    }
    if (!combinedMetadata) {
      return false;
    }
    const stringKeys = [
      'windowId',
      'windowIdentifier',
      'desktopWindowId',
      'appBundleId',
      'bundleId',
      'application',
    ];
    if (
      stringKeys.some(key => {
        const value = combinedMetadata[key];
        return typeof value === 'string' && value.trim().length > 0;
      })
    ) {
      return true;
    }
    const numericKeys = ['windowNumber', 'windowIndex', 'displayId'];
    return numericKeys.some(key => {
      const value = combinedMetadata[key];
      return typeof value === 'number' && Number.isFinite(value);
    });
  }, [combinedMetadata, desktopBundleId, desktopWindowId]);

  const terminalIdentifiersPresent = useMemo(() => {
    if (typeof terminalSessionId === 'string' && terminalSessionId.trim().length > 0) {
      return true;
    }
    if (!combinedMetadata) {
      return false;
    }
    return (
      typeof combinedMetadata.terminalSessionId === 'string' &&
      combinedMetadata.terminalSessionId.trim().length > 0
    );
  }, [combinedMetadata, terminalSessionId]);

  const liveModeAvailable = useMemo(() => {
    if (!isStreamActive) {
      return false;
    }
    switch (stream.kind) {
      case 'browser':
        return browserIdentifiersPresent;
      case 'terminal':
        return terminalIdentifiersPresent;
      case 'desktop':
        return desktopIdentifiersPresent;
      default:
        return true;
    }
  }, [
    browserIdentifiersPresent,
    desktopIdentifiersPresent,
    isStreamActive,
    stream.kind,
    terminalIdentifiersPresent,
  ]);

  const liveModeDisabledReason = useMemo(() => {
    if (!isStreamActive) {
      return 'Session no longer streaming.';
    }
    if (stream.kind === 'browser' && !browserIdentifiersPresent) {
      return 'Browser window is no longer available.';
    }
    if (stream.kind === 'desktop' && !desktopIdentifiersPresent) {
      return 'Application window is no longer available.';
    }
    if (stream.kind === 'terminal' && !terminalIdentifiersPresent) {
      return 'Terminal session has closed.';
    }
    return null;
  }, [
    browserIdentifiersPresent,
    desktopIdentifiersPresent,
    isStreamActive,
    stream.kind,
    terminalIdentifiersPresent,
  ]);

  const streamRecording = stream.recording ?? null;
  const recordingCandidates = useMemo(() => {
    const candidates: Array<{
      path?: string | null;
      thumbnail?: string | null;
      updatedAt?: number;
      durationMs?: number;
    }> = [];
    const pushCandidate = (
      path?: string | null,
      thumbnail?: string | null,
      updatedAt?: number,
      durationMs?: number
    ) => {
      if (!path || typeof path !== 'string' || path.trim().length === 0) {
        return;
      }
      candidates.push({ path, thumbnail, updatedAt, durationMs });
    };

    if (streamRecording?.current?.src) {
      pushCandidate(
        streamRecording.current.src,
        streamRecording.current.thumbnail ?? null,
        streamRecording.current.updatedAt,
        streamRecording.current.durationMs
      );
    } else {
      pushCandidate(stream.recordingPath, stream.thumbnailPath, stream.lastUpdatedAt);
    }

    if (Array.isArray(streamRecording?.history)) {
      for (const asset of streamRecording!.history) {
        pushCandidate(asset.src, asset.thumbnail ?? null, asset.updatedAt, asset.durationMs);
      }
    }

    if (mediaMetadata && typeof mediaMetadata === 'object') {
      const metadataRecord = mediaMetadata as Record<string, unknown>;
      pushCandidate(
        typeof metadataRecord.recordingPath === 'string' ? metadataRecord.recordingPath : undefined,
        typeof metadataRecord.thumbnailPath === 'string' ? metadataRecord.thumbnailPath : undefined,
        typeof metadataRecord.recordingUpdatedAt === 'number'
          ? (metadataRecord.recordingUpdatedAt as number)
          : undefined,
        typeof metadataRecord.recordingDurationMs === 'number'
          ? (metadataRecord.recordingDurationMs as number)
          : typeof metadataRecord.durationMs === 'number'
            ? (metadataRecord.durationMs as number)
            : typeof metadataRecord.durationSeconds === 'number'
              ? (metadataRecord.durationSeconds as number) * 1000
              : undefined
      );

      if (Array.isArray(metadataRecord.recordingHistory)) {
        for (const item of metadataRecord.recordingHistory as Array<Record<string, unknown>>) {
          pushCandidate(
            typeof item?.recordingPath === 'string' ? (item.recordingPath as string) : undefined,
            typeof item?.thumbnailPath === 'string' ? (item.thumbnailPath as string) : undefined,
            typeof item?.updatedAt === 'number' ? (item.updatedAt as number) : undefined,
            typeof item?.durationMs === 'number'
              ? (item.durationMs as number)
              : typeof item?.durationSeconds === 'number'
                ? (item.durationSeconds as number) * 1000
                : undefined
          );
        }
      }
    }

    return candidates;
  }, [mediaMetadata, stream.recordingPath, stream.lastUpdatedAt, stream.thumbnailPath, streamRecording]);

  const recordingOptions = useMemo(() => {
    const seen = new Set<string>();
    const options: Array<{
      id: string;
      src: string;
      thumbnail?: string | null;
      updatedAt?: number;
      durationMs?: number;
    }> = [];

    for (const candidate of recordingCandidates) {
      if (!candidate.path || seen.has(candidate.path)) {
        continue;
      }
      seen.add(candidate.path);
      const resolvedSrc = resolveSessionAssetSrc([candidate.path]) ?? candidate.path;
      const resolvedThumb = candidate.thumbnail
        ? (resolveSessionAssetSrc([candidate.thumbnail]) ?? candidate.thumbnail)
        : null;
      options.push({
        id: candidate.path,
        src: resolvedSrc,
        thumbnail: resolvedThumb,
        updatedAt: candidate.updatedAt,
        durationMs: candidate.durationMs,
      });
    }

    options.sort((a, b) => {
      const aTime = a.updatedAt ?? 0;
      const bTime = b.updatedAt ?? 0;
      return bTime - aTime;
    });

    return options;
  }, [recordingCandidates]);

  const recordingAvailable = recordingOptions.length > 0;
  const streamFinished = stream.status === 'done' || stream.status === 'error';
  const [selectedRecordingId, setSelectedRecordingId] = useState<string | null>(null);
  const userRecordingSelectionRef = useRef(false);
  const [recordingCacheBust, setRecordingCacheBust] = useState<number | null>(null);
  const recordingPollRef = useRef<NodeJS.Timeout | null>(null);
  const recordingPending = useMemo(() => {
    if (streamRecording?.pending === true) {
      return true;
    }
    const metadataSource =
      stream.media && typeof stream.media === 'object' && stream.media !== null
        ? ((stream.media as { metadata?: unknown }).metadata ?? null)
        : null;
    if (metadataSource && typeof metadataSource === 'object') {
      const pendingValue = (metadataSource as Record<string, unknown>).recordingPending;
      if (pendingValue === true || pendingValue === 'true') {
        return true;
      }
    }
    return false;
  }, [stream.media, streamRecording?.pending]);

  useEffect(() => {
    if (!isBrowserVideoStream) {
      if (!navigationDirty && navigationUrl !== '') {
        setNavigationUrl('');
      }
      return;
    }

    if (navigationDirty) {
      return;
    }

    if (!detectedBrowserUrl) {
      if (navigationUrl !== '') {
        setNavigationUrl('');
      }
      return;
    }

    if (navigationUrl !== detectedBrowserUrl) {
      setNavigationUrl(detectedBrowserUrl);
    }
  }, [detectedBrowserUrl, isBrowserVideoStream, navigationDirty, navigationUrl]);

  useEffect(() => {
    if (!recordingAvailable) {
      userRecordingSelectionRef.current = false;
      if (selectedRecordingId !== null) {
        setSelectedRecordingId(null);
      }
      return;
    }

    const defaultRecordingId = recordingOptions[0]?.id ?? null;
    const selectedOptionExists = selectedRecordingId
      ? recordingOptions.some(option => option.id === selectedRecordingId)
      : false;

    if (selectedRecordingId && !selectedOptionExists) {
      userRecordingSelectionRef.current = false;
      if (defaultRecordingId && selectedRecordingId !== defaultRecordingId) {
        userRecordingSelectionRef.current = false;
        setSelectedRecordingId(defaultRecordingId);
      } else if (!defaultRecordingId) {
        userRecordingSelectionRef.current = false;
        setSelectedRecordingId(null);
      }
      return;
    }

    const shouldAutoSelect =
      (!liveModeAvailable || streamFinished || isSessionPaused) &&
      !userRecordingSelectionRef.current;

    if (shouldAutoSelect && defaultRecordingId && selectedRecordingId !== defaultRecordingId) {
      userRecordingSelectionRef.current = false;
      setSelectedRecordingId(defaultRecordingId);
    }
  }, [
    isSessionPaused,
    liveModeAvailable,
    recordingAvailable,
    recordingOptions,
    selectedRecordingId,
    streamFinished,
  ]);

  useEffect(() => {
    const recordingViewActive = Boolean(recordingAvailable && selectedRecordingId);
    if (!recordingPending || !streamFinished || !recordingViewActive) {
      if (recordingPollRef.current) {
        clearInterval(recordingPollRef.current);
        recordingPollRef.current = null;
      }
      return;
    }

    const poll = () => {
      setRecordingCacheBust(Date.now());
    };

    poll();
    const interval = setInterval(poll, 2500);
    recordingPollRef.current = interval;

    return () => {
      clearInterval(interval);
      recordingPollRef.current = null;
    };
  }, [recordingAvailable, recordingPending, selectedRecordingId, streamFinished]);

  useEffect(() => {
    if (streamFinished) {
      userRecordingSelectionRef.current = false;
    }
  }, [streamFinished]);

  useEffect(() => {
    if (interactionModeEnabled) {
      return;
    }
    setNavigationDirty(false);
    if (!detectedBrowserUrl) {
      setNavigationUrl('');
    }
  }, [interactionModeEnabled, detectedBrowserUrl]);

  const activeRecording = useMemo(() => {
    if (!recordingAvailable) {
      return null;
    }
    if (selectedRecordingId) {
      const match = recordingOptions.find(option => option.id === selectedRecordingId);
      if (match) {
        return match;
      }
    }
    return null;
  }, [recordingAvailable, recordingOptions, selectedRecordingId]);

  const activeRecordingSrc = useMemo(() => {
    if (!activeRecording?.src) {
      return null;
    }
    if (recordingCacheBust) {
      const joiner = activeRecording.src.includes('?') ? '&' : '?';
      return `${activeRecording.src}${joiner}retry=${recordingCacheBust}`;
    }
    return activeRecording.src;
  }, [activeRecording?.src, recordingCacheBust]);
  const isRecordingViewActive = Boolean(activeRecording);
  const recordingToggleAvailable = recordingAvailable;

  const canInteract =
    isInteractiveStream &&
    mode === 'modal' &&
    liveModeAvailable &&
    !interactionDisabledReason &&
    !isRecordingViewActive &&
    interactionModeEnabled;
  const pointerInteractionsActive = pointerInteractionsEnabled && canInteract;
  const mediaContainerScrollClass = pointerInteractionsActive ? 'overflow-hidden' : 'overflow-auto';

  const disableTextButton =
    !supportsTyping ||
    !interactionModeEnabled ||
    isSendingText ||
    isRecordingViewActive ||
    !liveModeAvailable;
  const textInteractionTitle = interactionDisabledReason
    ? interactionDisabledReason
    : isRecordingViewActive
      ? 'Interaction disabled for recordings'
      : !liveModeAvailable
        ? liveModeDisabledReason ?? 'Live stream is no longer available.'
        : !interactionModeEnabled
          ? 'Enable interaction mode first'
          : !supportsTyping
            ? 'This stream does not support text input.'
            : isSendingText
              ? 'Sending text to the stream…'
              : isDesktopStream
                ? 'Send keyboard input to the application'
                : 'Send keyboard input to the browser';

  const showBrowserNavigationBar =
    mode === 'modal' &&
    isBrowserVideoStream &&
    interactionModeEnabled &&
    !isRecordingViewActive &&
    !interactionDisabledReason;

  const isNavigateActionDisabled =
    !showBrowserNavigationBar ||
    !canInteract ||
    isNavigating ||
    !isStreamActive ||
    !liveModeAvailable ||
    navigationUrl.trim().length === 0 ||
    Boolean(interactionDisabledReason);

  useEffect(() => {
    if (!showBrowserNavigationBar) {
      setNavigationDirty(false);
    }
  }, [showBrowserNavigationBar]);

  // Helper to log user interactions as user messages to session timeline
  const logUserInteraction = useCallback(
    async (action: string, args: Record<string, unknown>, description?: string) => {
      if (!owningSessionId) return;

      // Get agent ID from active sessions
      const activeSession = activeSessions[owningSessionId];
      const agentId = activeSession?.agentId ?? mediaMetadata?.agentId;

      if (!agentId) {
        console.warn('[SessionViewerLiveStreamWindow] Cannot log interaction: agentId not found');
        return;
      }

      // Format the interaction as a readable user message
      let messageContent = description || '';

      if (!messageContent) {
        // Generate message from action and args
        switch (action) {
          case 'click': {
            const x = typeof args.x === 'number' ? Math.round(args.x) : '?';
            const y = typeof args.y === 'number' ? Math.round(args.y) : '?';
            const target = args.target === 'browser' ? 'browser' : 'application';
            messageContent = `🖱️ Clicked in ${target} at (${x}, ${y})`;
            break;
          }
          case 'navigate': {
            const url =
              typeof args.url === 'string' && args.url.trim().length > 0 ? args.url.trim() : null;
            messageContent = url ? `🌐 Navigated browser to ${url}` : '🌐 Navigated in browser';
            break;
          }
          case 'type': {
            const text = typeof args.text === 'string' ? args.text : '';
            const target = args.target === 'browser' ? 'browser' : 'application';
            const preview = text.length > 50 ? `${text.slice(0, 47)}...` : text;
            messageContent = `⌨️ Typed "${preview}" in ${target}`;
            break;
          }
          case 'scroll': {
            const deltaX = typeof args.deltaX === 'number' ? Math.round(args.deltaX) : 0;
            const deltaY = typeof args.deltaY === 'number' ? Math.round(args.deltaY) : 0;
            const target = args.target === 'browser' ? 'browser' : 'application';
            messageContent = `📜 Scrolled in ${target} (Δx=${deltaX}, Δy=${deltaY})`;
            break;
          }
          case 'drag': {
            const fromX = typeof args.fromX === 'number' ? Math.round(args.fromX) : '?';
            const fromY = typeof args.fromY === 'number' ? Math.round(args.fromY) : '?';
            const toX = typeof args.toX === 'number' ? Math.round(args.toX) : '?';
            const toY = typeof args.toY === 'number' ? Math.round(args.toY) : '?';
            const target = args.target === 'browser' ? 'browser' : 'application';
            messageContent = `🖱️ Dragged in ${target} from (${fromX}, ${fromY}) to (${toX}, ${toY})`;
            break;
          }
          default:
            messageContent = `User performed ${action}`;
        }
      }

      try {
        await api.call({
          method: 'POST',
          path: `/sessions/${owningSessionId}/user-message`,
          body: {
            agentId,
            content: messageContent,
            metadata: {
              action,
              arguments: args,
            },
          },
        });
      } catch (error) {
        console.warn('[SessionViewerLiveStreamWindow] Failed to log user interaction:', error);
      }
    },
    [owningSessionId, activeSessions, mediaMetadata?.agentId]
  );

  const lastPointerInfoRef = useRef<{
    streamX: number;
    streamY: number;
    globalX?: number;
    globalY?: number;
  } | null>(null);
  const scrollQueueRef = useRef<{
    deltaX: number;
    deltaY: number;
    timeoutId: number | null;
    pointerInfo: {
      streamX?: number;
      streamY?: number;
      globalX?: number;
      globalY?: number;
    } | null;
  }>({ deltaX: 0, deltaY: 0, timeoutId: null, pointerInfo: null });
  const touchScrollRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
    totalDistance: number;
  } | null>(null);
  const hoverSchedulerRef = useRef<{
    pointer: { streamX: number; streamY: number } | null;
    timeoutId: number | null;
    inFlight: boolean;
    lastSentAt: number;
    lastSentPointer: { streamX: number; streamY: number } | null;
  }>({
    pointer: null,
    timeoutId: null,
    inFlight: false,
    lastSentAt: 0,
    lastSentPointer: null,
  });

  useEffect(() => {
    if (!pointerInteractionsActive) {
      lastPointerInfoRef.current = null;
      touchScrollRef.current = null;
      const hoverState = hoverSchedulerRef.current;
      if (hoverState.timeoutId !== null) {
        window.clearTimeout(hoverState.timeoutId);
      }
      hoverState.timeoutId = null;
      hoverState.pointer = null;
    }
  }, [pointerInteractionsActive]);

  useEffect(() => {
    return () => {
      const state = scrollQueueRef.current;
      if (state.timeoutId !== null) {
        window.clearTimeout(state.timeoutId);
      }
      const hoverState = hoverSchedulerRef.current;
      if (hoverState.timeoutId !== null) {
        window.clearTimeout(hoverState.timeoutId);
      }
      hoverState.timeoutId = null;
      hoverState.pointer = null;
      hoverState.inFlight = false;
    };
  }, []);

  const computeStreamCoordinates = useCallback(
    (clientX: number, clientY: number) => {
      const mediaElement = mediaElementRef.current;
      if (!mediaElement) {
        return null;
      }

      const rect = mediaElement.getBoundingClientRect();

      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }

      const offsetX = clientX - rect.left;
      const offsetY = clientY - rect.top;

      let naturalWidth = rect.width;
      let naturalHeight = rect.height;

      if (mediaElement instanceof HTMLVideoElement) {
        if (mediaElement.videoWidth) {
          naturalWidth = mediaElement.videoWidth;
        }
        if (mediaElement.videoHeight) {
          naturalHeight = mediaElement.videoHeight;
        }
      } else if (mediaElement instanceof HTMLImageElement) {
        if (mediaElement.naturalWidth) {
          naturalWidth = mediaElement.naturalWidth;
        }
        if (mediaElement.naturalHeight) {
          naturalHeight = mediaElement.naturalHeight;
        }
      }

      if (!naturalWidth || !naturalHeight) {
        if (mediaMetadata) {
          if (typeof mediaMetadata.captureWidth === 'number') {
            naturalWidth = mediaMetadata.captureWidth;
          } else if (typeof mediaMetadata.width === 'number') {
            naturalWidth = mediaMetadata.width;
          } else if (typeof mediaMetadata.deviceWidth === 'number') {
            naturalWidth = mediaMetadata.deviceWidth;
          }

          if (typeof mediaMetadata.captureHeight === 'number') {
            naturalHeight = mediaMetadata.captureHeight;
          } else if (typeof mediaMetadata.height === 'number') {
            naturalHeight = mediaMetadata.height;
          } else if (typeof mediaMetadata.deviceHeight === 'number') {
            naturalHeight = mediaMetadata.deviceHeight;
          }
        }
      }

      if (!naturalWidth || !naturalHeight) {
        return null;
      }

      const streamX = (offsetX / rect.width) * naturalWidth;
      const streamY = (offsetY / rect.height) * naturalHeight;

      return {
        clientX,
        clientY,
        offsetX,
        offsetY,
        streamX,
        streamY,
        displayWidth: rect.width,
        displayHeight: rect.height,
        naturalWidth,
        naturalHeight,
      };
    },
    [mediaMetadata]
  );

  const convertCoordinatesToPointerInfo = useCallback(
    (coordinates: ReturnType<typeof computeStreamCoordinates>) => {
      if (!coordinates) {
        return null;
      }

      const pointerInfo: {
        streamX: number;
        streamY: number;
        globalX?: number;
        globalY?: number;
      } = {
        streamX: coordinates.streamX,
        streamY: coordinates.streamY,
      };

      if (isDesktopStream) {
        const bounds = desktopBounds;
        if (bounds) {
          const scaleX =
            bounds.width && coordinates.naturalWidth ? bounds.width / coordinates.naturalWidth : 1;
          const scaleY =
            bounds.height && coordinates.naturalHeight
              ? bounds.height / coordinates.naturalHeight
              : 1;
          pointerInfo.globalX = bounds.x + coordinates.streamX * scaleX;
          pointerInfo.globalY = bounds.y + coordinates.streamY * scaleY;
        } else {
          pointerInfo.globalX = coordinates.streamX;
          pointerInfo.globalY = coordinates.streamY;
        }
      }

      lastPointerInfoRef.current = pointerInfo;
      return pointerInfo;
    },
    [desktopBounds, isDesktopStream]
  );

  const queueBrowserHover = useCallback(
    (pointer: { streamX: number; streamY: number }) => {
      if (
        !pointerInteractionsActive ||
        !supportsHover ||
        !isBrowserVideoStream ||
        !owningSessionId
      ) {
        return;
      }

      const state = hoverSchedulerRef.current;
      state.pointer = pointer;

      if (state.inFlight) {
        return;
      }

      if (state.timeoutId !== null) {
        return;
      }

      const minInterval = 80;
      const now = Date.now();
      const elapsed = now - state.lastSentAt;
      const delay = elapsed >= minInterval ? 0 : minInterval - elapsed;

      state.timeoutId = window.setTimeout(() => {
        state.timeoutId = null;

        if (
          !pointerInteractionsActive ||
          !supportsHover ||
          !isBrowserVideoStream ||
          !owningSessionId
        ) {
          return;
        }

        const nextPointer = state.pointer;
        if (!nextPointer) {
          return;
        }

        state.pointer = null;

        const lastPointer = state.lastSentPointer;
        const nowTs = Date.now();
        const distance = lastPointer
          ? Math.hypot(
              nextPointer.streamX - lastPointer.streamX,
              nextPointer.streamY - lastPointer.streamY
            )
          : Number.POSITIVE_INFINITY;

        if (distance < 1 && nowTs - state.lastSentAt < 350) {
          state.pointer = nextPointer;
          queueBrowserHover(nextPointer);
          return;
        }

        state.inFlight = true;
        void api
          .call({
            method: 'POST',
            path: '/live-stream-interactions/browser/hover',
            body: {
              sessionId: owningSessionId,
              streamId: streamKey,
              x: Math.round(nextPointer.streamX),
              y: Math.round(nextPointer.streamY),
            },
          })
          .then(() => {
            state.lastSentAt = Date.now();
            state.lastSentPointer = nextPointer;
          })
          .catch(error => {
            console.error('Failed to send browser hover', error);
            if (isSessionClosedError(error)) {
              handleSessionClosed();
            }
          })
          .finally(() => {
            state.inFlight = false;
            if (state.pointer) {
              queueBrowserHover(state.pointer);
            }
          });
      }, delay);
    },
    [
      api,
      handleSessionClosed,
      isBrowserVideoStream,
      isSessionClosedError,
      owningSessionId,
      pointerInteractionsActive,
      streamKey,
      supportsHover,
    ]
  );

  const performScroll = useCallback(
    async (
      deltaX: number,
      deltaY: number,
      pointerInfo?: {
        streamX?: number;
        streamY?: number;
        globalX?: number;
        globalY?: number;
      } | null
    ) => {
      if (!pointerInteractionsActive || !supportsScroll) {
        return;
      }
      const roundedDeltaX = Math.round(deltaX);
      const roundedDeltaY = Math.round(deltaY);

      if (!roundedDeltaX && !roundedDeltaY) {
        return;
      }

      if (isBrowserVideoStream) {
        if (!owningSessionId) {
          return;
        }
        try {
          await api.call({
            method: 'POST',
            path: '/live-stream-interactions/browser/scroll',
            body: {
              sessionId: owningSessionId,
              streamId: streamKey,
              deltaX: roundedDeltaX,
              deltaY: roundedDeltaY,
            },
          });
        } catch (error) {
          console.error('Failed to send browser scroll', error);
          if (isSessionClosedError(error)) {
            handleSessionClosed();
          }
        }
        return;
      }

      if (isDesktopStream) {
        if (!desktopBundleId) {
          return;
        }

        const targetInfo = pointerInfo ?? lastPointerInfoRef.current;
        const targetX =
          targetInfo?.globalX !== undefined ? Math.round(targetInfo.globalX) : undefined;
        const targetY =
          targetInfo?.globalY !== undefined ? Math.round(targetInfo.globalY) : undefined;

        const commands: Array<{ direction: 'up' | 'down' | 'left' | 'right'; amount: number }> = [];

        if (roundedDeltaY) {
          commands.push({
            direction: roundedDeltaY > 0 ? 'down' : 'up',
            amount: Math.min(Math.max(Math.abs(roundedDeltaY), 40), 1000),
          });
        }

        if (roundedDeltaX) {
          commands.push({
            direction: roundedDeltaX > 0 ? 'right' : 'left',
            amount: Math.min(Math.max(Math.abs(roundedDeltaX), 40), 1000),
          });
        }

        for (const command of commands) {
          try {
            await api.call({
              method: 'POST',
              path: '/live-stream-interactions/desktop/scroll',
              body: {
                bundleId: desktopBundleId,
                streamId: streamKey,
                direction: command.direction,
                amount: command.amount,
                x: targetX,
                y: targetY,
              },
            });
          } catch (error) {
            console.error('Failed to send desktop scroll', error);
            if (isSessionClosedError(error) || isDesktopUnavailableError(error)) {
              handleSessionClosed('The application window is no longer available.');
              break;
            }
          }
        }
      }
    },
    [
      desktopBundleId,
      handleSessionClosed,
      isBrowserVideoStream,
      isDesktopStream,
      isDesktopUnavailableError,
      isSessionClosedError,
      owningSessionId,
      pointerInteractionsActive,
      streamKey,
      supportsScroll,
    ]
  );

  const flushScrollImmediately = useCallback(() => {
    const state = scrollQueueRef.current;
    if (state.timeoutId !== null) {
      window.clearTimeout(state.timeoutId);
    }

    if (state.deltaX || state.deltaY) {
      const { deltaX, deltaY, pointerInfo } = state;
      scrollQueueRef.current = { deltaX: 0, deltaY: 0, timeoutId: null, pointerInfo: null };
      void performScroll(deltaX, deltaY, pointerInfo);
    } else {
      scrollQueueRef.current = { deltaX: 0, deltaY: 0, timeoutId: null, pointerInfo: null };
    }
  }, [performScroll]);

  useEffect(() => {
    if (!pointerInteractionsActive) {
      flushScrollImmediately();
    }
  }, [flushScrollImmediately, pointerInteractionsActive]);

  useEffect(() => {
    return () => {
      flushScrollImmediately();
    };
  }, [flushScrollImmediately]);

  const queueScroll = useCallback(
    (
      deltaX: number,
      deltaY: number,
      pointerInfo?: {
        streamX?: number;
        streamY?: number;
        globalX?: number;
        globalY?: number;
      } | null
    ) => {
      if (!pointerInteractionsActive || !supportsScroll) {
        return;
      }

      const state = scrollQueueRef.current;
      state.deltaX += deltaX;
      state.deltaY += deltaY;
      if (pointerInfo) {
        state.pointerInfo = pointerInfo;
      }

      setShowInteractionHint(false);

      if (state.timeoutId !== null) {
        return;
      }

      state.timeoutId = window.setTimeout(() => {
        const {
          deltaX: queuedX,
          deltaY: queuedY,
          pointerInfo: queuedPointer,
        } = scrollQueueRef.current;
        scrollQueueRef.current = { deltaX: 0, deltaY: 0, timeoutId: null, pointerInfo: null };
        void performScroll(queuedX, queuedY, queuedPointer);
      }, 60);
    },
    [performScroll, pointerInteractionsActive, supportsScroll]
  );

  const handleNavigateToUrl = useCallback(
    async (raw?: string) => {
      if (isNavigating) {
        return;
      }
      if (!owningSessionId || !isBrowserVideoStream) {
        showError('Navigation is only available for active browser streams.');
        return;
      }

      const normalized = normalizeUrlInput(raw ?? navigationUrl);
      if (!normalized) {
        showError('Enter a valid URL to navigate.');
        return;
      }

      setIsNavigating(true);
      setShowInteractionHint(false);

      try {
        await api.call({
          method: 'POST',
          path: '/live-stream-interactions/browser/navigate',
          body: {
            sessionId: owningSessionId,
            url: normalized,
          },
        });

        setNavigationUrl(normalized);
        setNavigationDirty(false);
        showSuccess(`Navigating to ${normalized}`);
        void logUserInteraction('navigate', { url: normalized, target: 'browser' });
      } catch (error) {
        const message = extractApiErrorMessage(error) || 'Failed to navigate browser.';
        showError(message);
        if (isSessionClosedError(error)) {
          handleSessionClosed();
        }
      } finally {
        setIsNavigating(false);
      }
    },
    [
      api,
      extractApiErrorMessage,
      handleSessionClosed,
      isBrowserVideoStream,
      isNavigating,
      isSessionClosedError,
      logUserInteraction,
      navigationUrl,
      normalizeUrlInput,
      owningSessionId,
      showError,
      showSuccess,
    ]
  );

  const handleInteractionPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointerInteractionsActive) {
        return;
      }

      setShowInteractionHint(false);

      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // ignore capture failures
      }

      if (event.pointerType === 'touch') {
        if (!supportsScroll) {
          return;
        }
        touchScrollRef.current = {
          pointerId: event.pointerId,
          lastX: event.clientX,
          lastY: event.clientY,
          totalDistance: 0,
        };
      }

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      const pointerInfo = convertCoordinatesToPointerInfo(coordinates);
      if (pointerInfo && supportsHover && isBrowserVideoStream) {
        queueBrowserHover({ streamX: pointerInfo.streamX, streamY: pointerInfo.streamY });
      }
    },
    [
      computeStreamCoordinates,
      convertCoordinatesToPointerInfo,
      isBrowserVideoStream,
      pointerInteractionsActive,
      queueBrowserHover,
      supportsHover,
      supportsScroll,
    ]
  );

  const handleInteractionPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointerInteractionsActive) {
        return;
      }

      if (event.pointerType === 'touch') {
        const touchState = touchScrollRef.current;
        if (!touchState || touchState.pointerId !== event.pointerId) {
          return;
        }

        if (!supportsScroll) {
          return;
        }

        const deltaX = touchState.lastX - event.clientX;
        const deltaY = touchState.lastY - event.clientY;
        touchState.lastX = event.clientX;
        touchState.lastY = event.clientY;
        touchState.totalDistance += Math.abs(deltaX) + Math.abs(deltaY);

        const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
        const pointerInfo = convertCoordinatesToPointerInfo(coordinates);
        queueScroll(deltaX * 2, deltaY * 2, pointerInfo);

        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (!supportsClick) {
        return;
      }

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      const pointerInfo = convertCoordinatesToPointerInfo(coordinates);
      if (pointerInfo && supportsHover && isBrowserVideoStream) {
        queueBrowserHover({ streamX: pointerInfo.streamX, streamY: pointerInfo.streamY });
      }
    },
    [
      computeStreamCoordinates,
      convertCoordinatesToPointerInfo,
      pointerInteractionsActive,
      queueBrowserHover,
      queueScroll,
      supportsClick,
      supportsHover,
      supportsScroll,
      isBrowserVideoStream,
    ]
  );

  const handleInteractionPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointerInteractionsActive) {
        return;
      }

      if (touchScrollRef.current && touchScrollRef.current.pointerId === event.pointerId) {
        touchScrollRef.current = null;
        flushScrollImmediately();
      }

      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // ignore release issues
      }
      const hoverState = hoverSchedulerRef.current;
      if (hoverState.timeoutId !== null) {
        window.clearTimeout(hoverState.timeoutId);
      }
      hoverState.timeoutId = null;
      hoverState.pointer = null;
    },
    [flushScrollImmediately, pointerInteractionsActive]
  );

  const handleWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (!pointerInteractionsActive || !supportsScroll) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      const pointerInfo = convertCoordinatesToPointerInfo(coordinates);
      queueScroll(event.deltaX, event.deltaY, pointerInfo);
    },
    [
      computeStreamCoordinates,
      convertCoordinatesToPointerInfo,
      pointerInteractionsActive,
      queueScroll,
      supportsScroll,
    ]
  );

  const handleInteractionPointerUp = useCallback(
    async (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointerInteractionsActive || isInteracting) {
        return;
      }

      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }

      const touchState = touchScrollRef.current;
      let shouldHandleClick = true;
      if (touchState && touchState.pointerId === event.pointerId) {
        shouldHandleClick = touchState.totalDistance < 20;
        touchScrollRef.current = null;
        if (!shouldHandleClick) {
          flushScrollImmediately();
        }
      }

      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // ignore release failures
      }

      event.preventDefault();
      event.stopPropagation();

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      const pointerInfo = convertCoordinatesToPointerInfo(coordinates);

      if (!coordinates || !shouldHandleClick || !supportsClick) {
        return;
      }

      if (isBrowserVideoStream) {
        if (!owningSessionId) {
          showError('Browser session is no longer active.');
          return;
        }

        try {
          setIsInteracting(true);
          const clickX = Math.round(pointerInfo?.streamX ?? coordinates.streamX);
          const clickY = Math.round(pointerInfo?.streamY ?? coordinates.streamY);

          await api.call({
            method: 'POST',
            path: '/live-stream-interactions/browser/click',
            body: {
              sessionId: owningSessionId,
              streamId: streamKey,
              x: clickX,
              y: clickY,
            },
          });
          setShowInteractionHint(false);
          showSuccess('Click sent to browser');

          // Log user interaction
          void logUserInteraction('click', { x: clickX, y: clickY, target: 'browser' });
        } catch (error) {
          console.error('Failed to send browser click', error);
          if (isSessionClosedError(error)) {
            handleSessionClosed();
          } else {
            const message = extractApiErrorMessage(error);
            showError(
              message
                ? `Unable to click inside the browser stream: ${message}`
                : 'Unable to click inside the browser stream.'
            );
          }
        } finally {
          setIsInteracting(false);
        }
        return;
      }

      if (isDesktopStream) {
        if (!desktopBundleId) {
          showError('Unable to determine which app to control.');
          return;
        }

        const targetX = pointerInfo?.globalX ?? coordinates.streamX;
        const targetY = pointerInfo?.globalY ?? coordinates.streamY;

        try {
          setIsInteracting(true);
          const clickX = Math.round(targetX);
          const clickY = Math.round(targetY);

          await api.call({
            method: 'POST',
            path: '/live-stream-interactions/desktop/click',
            body: {
              bundleId: desktopBundleId,
              streamId: streamKey,
              x: clickX,
              y: clickY,
            },
          });
          setShowInteractionHint(false);
          showSuccess('Click sent to application');

          // Log user interaction
          void logUserInteraction('click', {
            x: clickX,
            y: clickY,
            target: 'desktop',
            bundleId: desktopBundleId,
          });
        } catch (error) {
          console.error('Failed to send desktop click', error);
          if (isSessionClosedError(error) || isDesktopUnavailableError(error)) {
            handleSessionClosed('The application window is no longer available.');
          } else {
            const message = extractApiErrorMessage(error);
            showError(
              message
                ? `Unable to click inside the application stream: ${message}`
                : 'Unable to click inside the application stream.'
            );
          }
        } finally {
          setIsInteracting(false);
        }
      }
    },
    [
      computeStreamCoordinates,
      convertCoordinatesToPointerInfo,
      desktopBundleId,
      extractApiErrorMessage,
      flushScrollImmediately,
      handleSessionClosed,
      isBrowserVideoStream,
      isDesktopStream,
      isInteracting,
      isDesktopUnavailableError,
      isSessionClosedError,
      owningSessionId,
      pointerInteractionsActive,
      showError,
      showSuccess,
      streamKey,
      supportsClick,
    ]
  );

  const openTextDialog = useCallback(() => {
    if (!supportsTyping || !canInteract) {
      return;
    }
    setShowInteractionHint(false);
    setTextInputValue('');
    setIsTextDialogOpen(true);
  }, [canInteract, supportsTyping]);

  const closeTextDialog = useCallback(() => {
    setIsTextDialogOpen(false);
  }, []);

  const handleSubmitText = useCallback(async () => {
    if (!canInteract || isSendingText || !supportsTyping) {
      return;
    }

    if (isBrowserVideoStream) {
      if (!owningSessionId) {
        showError('Browser session is no longer active.');
        return;
      }
      if (!textInputValue.trim() && !pressEnterAfterSend) {
        showError('Enter text or enable “Press Enter” before sending.');
        return;
      }
      try {
        setIsSendingText(true);
        await api.call({
          method: 'POST',
          path: '/live-stream-interactions/browser/type',
          body: {
            sessionId: owningSessionId,
            streamId: streamKey,
            text: textInputValue,
            pressEnter: pressEnterAfterSend,
          },
        });
        setShowInteractionHint(false);
        showSuccess('Text sent to browser');

        // Log user interaction
        void logUserInteraction('type', {
          text: textInputValue,
          pressEnter: pressEnterAfterSend,
          target: 'browser',
        });

        setTextInputValue('');
        setIsTextDialogOpen(false);
      } catch (error) {
        console.error('Failed to send browser text', error);
        if (isSessionClosedError(error)) {
          handleSessionClosed();
          setIsTextDialogOpen(false);
        } else {
          const message = extractApiErrorMessage(error);
          showError(
            message
              ? `Unable to type inside the browser stream: ${message}`
              : 'Unable to type inside the browser stream.'
          );
        }
      } finally {
        setIsSendingText(false);
      }
      return;
    }

    if (isDesktopStream) {
      if (!desktopBundleId) {
        showError('Unable to determine which app to control.');
        return;
      }
      if (!textInputValue.trim()) {
        showError('Enter text to send to the application.');
        return;
      }
      try {
        setIsSendingText(true);
        await api.call({
          method: 'POST',
          path: '/live-stream-interactions/desktop/type',
          body: {
            bundleId: desktopBundleId,
            streamId: streamKey,
            text: textInputValue,
          },
        });
        setShowInteractionHint(false);
        showSuccess('Text sent to application');

        // Log user interaction
        void logUserInteraction('type', {
          text: textInputValue,
          target: 'desktop',
          bundleId: desktopBundleId,
        });

        setTextInputValue('');
        setIsTextDialogOpen(false);
      } catch (error) {
        console.error('Failed to send desktop text', error);
        if (isSessionClosedError(error) || isDesktopUnavailableError(error)) {
          handleSessionClosed('The application window is no longer available.');
          setIsTextDialogOpen(false);
        } else {
          const message = extractApiErrorMessage(error);
          showError(
            message
              ? `Unable to type inside the application stream: ${message}`
              : 'Unable to type inside the application stream.'
          );
        }
      } finally {
        setIsSendingText(false);
      }
    }
  }, [
    canInteract,
    desktopBundleId,
    extractApiErrorMessage,
    handleSessionClosed,
    isBrowserVideoStream,
    isDesktopStream,
    isDesktopUnavailableError,
    isSessionClosedError,
    owningSessionId,
    pressEnterAfterSend,
    isSendingText,
    showError,
    showSuccess,
    streamKey,
    supportsTyping,
    textInputValue,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onDismiss();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onDismiss]);

  useEffect(() => {
    if (mode !== 'floating') {
      return;
    }

    const handleViewportChange = () => {
      const size = floatingSizeRef.current;
      setFloatingPosition(position => {
        const viewport = getViewport();
        const maxX = Math.max(16, viewport.width - size.width - 16);
        const maxY = Math.max(16, viewport.height - size.height - 16);
        return {
          x: Math.min(Math.max(16, position.x), maxX),
          y: Math.min(Math.max(16, position.y), maxY),
        };
      });
    };

    window.addEventListener('resize', handleViewportChange);
    return () => window.removeEventListener('resize', handleViewportChange);
  }, [mode]);

  useEffect(() => {
    if (!isInteractiveStream) {
      mediaElementRef.current = null;
    }
  }, [isInteractiveStream, streamMedia?.kind]);

  const handleFocusBrowser = useCallback(() => {
    if (!isBrowserVideoStream || !streamKey) {
      return;
    }

    if (owningSessionId) {
      markActive(owningSessionId, {
        streamId: streamKey,
        lastActivity: Date.now(),
      });
    }

    onDismiss();
    setCurrentView('browser');
  }, [isBrowserVideoStream, markActive, onDismiss, owningSessionId, setCurrentView, streamKey]);

  const handleClose = useCallback(() => {
    manualCloseRef.current = true;
    if (!streamKey) {
      return;
    }
    onClose(streamKey);
    onDismiss();
  }, [onClose, onDismiss, streamKey]);

  const handleMinimize = useCallback(() => {
    manualCloseRef.current = true;
    if (!streamKey) {
      return;
    }
    onMinimize(streamKey);
    onDismiss();
  }, [onDismiss, onMinimize, streamKey]);

  const handleDialogClose = useCallback(() => {
    handleMinimize();
  }, [handleMinimize]);

  const toggleMaximize = useCallback(() => {
    if (mode !== 'floating') {
      return;
    }
    setIsMaximized(prev => !prev);
  }, [mode]);

  useEffect(() => {
    manualCloseRef.current = false;
    if (mode !== 'floating') {
      return;
    }
    if (isMaximized) {
      const viewport = getViewport();
      const size = computeMaximizedFloatingSize(viewport);
      setFloatingSize(size);
      setFloatingPosition(computeCenteredFloatingPosition(viewport, size));
    } else {
      setFloatingSize(prev => {
        if (
          prev.width === DEFAULT_FLOATING_SIZE.width &&
          prev.height === DEFAULT_FLOATING_SIZE.height
        ) {
          return prev;
        }
        return { ...DEFAULT_FLOATING_SIZE };
      });
      setFloatingPosition(position => {
        const next = computeDefaultFloatingPosition(DEFAULT_FLOATING_SIZE);
        return {
          x: Math.max(FLOATING_MARGIN, Math.min(position.x, next.x)),
          y: Math.max(FLOATING_MARGIN, Math.min(position.y, next.y)),
        };
      });
    }
  }, [isMaximized, mode]);

  useEffect(() => {
    manualCloseRef.current = false;
  }, [streamKey]);

  const previousModeRef = useRef<LiveStreamWindowMode>(mode);
  useEffect(() => {
    if (previousModeRef.current === mode) {
      return;
    }
    previousModeRef.current = mode;
    if (mode === 'floating') {
      setIsMaximized(true);
    } else {
      setIsMaximized(false);
    }
  }, [mode]);

  useEffect(() => {
    const sessionId = owningSessionId;
    if (!sessionId) {
      return;
    }

    const shouldEnableBrowserHighFps =
      mode === 'modal' && isBrowserVideoStream && isStreamActive && !isRecordingViewActive;
    const shouldEnableDesktopHighFps =
      mode === 'modal' && isDesktopStream && isStreamActive && !isRecordingViewActive;

    const applyHighFpsChanges = async () => {
      if (highFpsStateRef.current.browser !== shouldEnableBrowserHighFps) {
        try {
          await api.call({
            method: 'POST',
            path: '/live-stream-interactions/browser/capture-settings',
            body: {
              sessionId,
              highFps: shouldEnableBrowserHighFps,
            },
          });
          highFpsStateRef.current.browser = shouldEnableBrowserHighFps;
        } catch (error) {
          console.warn(
            '[SessionViewerLiveStreamWindow] Failed to adjust browser high FPS setting:',
            error
          );
        }
      }

      if (highFpsStateRef.current.desktop !== shouldEnableDesktopHighFps) {
        const targetWindowId = shouldEnableDesktopHighFps
          ? desktopWindowId
          : activeDesktopWindowIdRef.current;
        if (!targetWindowId) {
          if (!shouldEnableDesktopHighFps) {
            highFpsStateRef.current.desktop = false;
            activeDesktopWindowIdRef.current = null;
          }
          return;
        }

        try {
          await api.call({
            method: 'POST',
            path: '/live-stream-interactions/desktop/capture-settings',
            body: {
              windowId: targetWindowId,
              streamId: streamKey,
              highFps: shouldEnableDesktopHighFps,
            },
          });
          highFpsStateRef.current.desktop = shouldEnableDesktopHighFps;
          activeDesktopWindowIdRef.current = shouldEnableDesktopHighFps ? targetWindowId : null;
        } catch (error) {
          console.warn(
            '[SessionViewerLiveStreamWindow] Failed to adjust desktop high FPS setting:',
            error
          );
        }
      }
    };

    void applyHighFpsChanges();
  }, [
    api,
    desktopWindowId,
    isBrowserVideoStream,
    isDesktopStream,
    isRecordingViewActive,
    isStreamActive,
    mode,
    owningSessionId,
    streamKey,
  ]);

  useEffect(() => {
    return () => {
      const sessionId = latestSessionIdRef.current;
      if (sessionId && highFpsStateRef.current.browser) {
        void api
          .call({
            method: 'POST',
            path: '/live-stream-interactions/browser/capture-settings',
            body: {
              sessionId,
              highFps: false,
            },
          })
          .catch(error => {
            console.warn(
              '[SessionViewerLiveStreamWindow] Failed to reset browser high FPS on unmount:',
              error
            );
          });
        highFpsStateRef.current.browser = false;
      }

      if (highFpsStateRef.current.desktop && activeDesktopWindowIdRef.current) {
        void api
          .call({
            method: 'POST',
            path: '/live-stream-interactions/desktop/capture-settings',
            body: {
              windowId: activeDesktopWindowIdRef.current,
              streamId: streamKey,
              highFps: false,
            },
          })
          .catch(error => {
            console.warn(
              '[SessionViewerLiveStreamWindow] Failed to reset desktop high FPS on unmount:',
              error
            );
          });
        highFpsStateRef.current.desktop = false;
        activeDesktopWindowIdRef.current = null;
      }
    };
  }, [api, streamKey]);

  const beginDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (mode !== 'floating' || event.button !== 0 || event.pointerType === 'touch') {
        return;
      }
      const targetElement = event.target as HTMLElement | null;
      if (targetElement && targetElement.closest('button')) {
        return;
      }
      event.preventDefault();
      const target = event.currentTarget;
      if (!target || typeof target.setPointerCapture !== 'function') {
        return;
      }
      target.setPointerCapture(event.pointerId);
      dragStateRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        originX: floatingPosition.x,
        originY: floatingPosition.y,
      };

      const handlePointerMove = (pointerEvent: PointerEvent) => {
        const state = dragStateRef.current;
        if (!state) {
          return;
        }
        const viewport = getViewport();
        const deltaX = pointerEvent.clientX - state.startX;
        const deltaY = pointerEvent.clientY - state.startY;
        const nextX = state.originX + deltaX;
        const nextY = state.originY + deltaY;
        const size = floatingSizeRef.current;
        const maxX = Math.max(FLOATING_MARGIN, viewport.width - size.width - FLOATING_MARGIN);
        const maxY = Math.max(FLOATING_MARGIN, viewport.height - size.height - FLOATING_MARGIN);
        setFloatingPosition({
          x: Math.min(Math.max(FLOATING_MARGIN, nextX), maxX),
          y: Math.min(Math.max(FLOATING_MARGIN, nextY), maxY),
        });
      };

      const handlePointerUp = (pointerEvent: PointerEvent) => {
        pointerEvent.preventDefault();
        dragStateRef.current = null;
        target?.releasePointerCapture?.(pointerEvent.pointerId);
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp, { once: true });
    },
    [floatingPosition.x, floatingPosition.y, mode]
  );

  const createResizeHandler = useCallback(
    (direction: ResizeDirection) => (event: ReactPointerEvent<HTMLElement>) => {
      if (mode !== 'floating' || event.button !== 0 || event.pointerType === 'touch') {
        return;
      }
      event.preventDefault();
      const target = event.currentTarget;
      if (!target || typeof target.setPointerCapture !== 'function') {
        return;
      }
      target.setPointerCapture(event.pointerId);
      resizeStateRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        originWidth: floatingSizeRef.current.width,
        originHeight: floatingSizeRef.current.height,
        originX: floatingPosition.x,
        originY: floatingPosition.y,
        direction,
      };
      setIsMaximized(false);

      const handlePointerMove = (pointerEvent: PointerEvent) => {
        const state = resizeStateRef.current;
        if (!state) {
          return;
        }
        const viewport = getViewport();
        const deltaX = pointerEvent.clientX - state.startX;
        const deltaY = pointerEvent.clientY - state.startY;

        let nextX = state.originX;
        let nextY = state.originY;
        let nextWidth = state.originWidth;
        let nextHeight = state.originHeight;

        if (state.direction.includes('left')) {
          const minLeft = FLOATING_MARGIN;
          const maxLeft = state.originX + state.originWidth - MIN_WINDOW_WIDTH;
          nextX = Math.min(Math.max(minLeft, state.originX + deltaX), maxLeft);
          nextWidth = state.originWidth + (state.originX - nextX);
        }

        if (state.direction.includes('right')) {
          const maxWidth = viewport.width - FLOATING_MARGIN - nextX;
          nextWidth = Math.min(Math.max(MIN_WINDOW_WIDTH, state.originWidth + deltaX), maxWidth);
        }

        if (state.direction.includes('top')) {
          const minTop = FLOATING_MARGIN;
          const maxTop = state.originY + state.originHeight - MIN_WINDOW_HEIGHT;
          nextY = Math.min(Math.max(minTop, state.originY + deltaY), maxTop);
          nextHeight = state.originHeight + (state.originY - nextY);
        }

        if (state.direction.includes('bottom')) {
          const maxHeight = viewport.height - FLOATING_MARGIN - nextY;
          nextHeight = Math.min(
            Math.max(MIN_WINDOW_HEIGHT, state.originHeight + deltaY),
            maxHeight
          );
        }

        const maxAllowedWidth = viewport.width - FLOATING_MARGIN * 2;
        const maxAllowedHeight = viewport.height - FLOATING_MARGIN * 2;
        nextWidth = Math.min(Math.max(MIN_WINDOW_WIDTH, nextWidth), maxAllowedWidth);
        nextHeight = Math.min(Math.max(MIN_WINDOW_HEIGHT, nextHeight), maxAllowedHeight);

        setFloatingSize({ width: nextWidth, height: nextHeight });
        setFloatingPosition({
          x: Math.min(
            Math.max(FLOATING_MARGIN, nextX),
            viewport.width - FLOATING_MARGIN - nextWidth
          ),
          y: Math.min(
            Math.max(FLOATING_MARGIN, nextY),
            viewport.height - FLOATING_MARGIN - nextHeight
          ),
        });
      };

      const handlePointerUp = (pointerEvent: PointerEvent) => {
        pointerEvent.preventDefault();
        resizeStateRef.current = null;
        target?.releasePointerCapture?.(pointerEvent.pointerId);
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp, { once: true });
    },
    [mode, floatingPosition.x, floatingPosition.y]
  );

  if (typeof document === 'undefined') {
    return null;
  }

  const lastUpdatedKey = stream.lastUpdatedAt ?? stream.timestamp.getTime();
  const streamLabel = stream.title ? `${stream.title} Stream` : 'Live Stream';

  const baseHeaderClasses =
    'flex items-start justify-between border-b border-slate-800/70 px-4 py-3 cursor-default select-none rounded-t-2xl';

  const windowContainerClasses = [
    'flex h-full w-full min-h-0 flex-col overflow-hidden rounded-2xl bg-slate-950/95',
    mode === 'floating'
      ? 'border border-slate-800/70 shadow-[0_40px_120px_rgba(8,15,28,0.6)] backdrop-blur-2xl'
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  const windowContent = (
    <div className={windowContainerClasses}>
      <div
        className={`${baseHeaderClasses} ${mode === 'floating' ? 'cursor-move' : ''}`}
        onPointerDown={mode === 'floating' ? beginDrag : undefined}
      >
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Hide stream"
              onClick={handleClose}
              onPointerDown={event => event.stopPropagation()}
              className="h-3 w-3 rounded-full bg-[#ff5f56] transition-transform hover:scale-110 active:scale-95"
              title="Hide stream"
            />
            <button
              type="button"
              aria-label="Return to mini stream"
              onClick={handleMinimize}
              onPointerDown={event => event.stopPropagation()}
              className="h-3 w-3 rounded-full bg-[#ffbd2e] transition-transform hover:scale-110 active:scale-95"
              title="Return to mini stream"
            />
            <button
              type="button"
              aria-label={
                mode === 'floating'
                  ? isMaximized
                    ? 'Restore size'
                    : 'Expand stream'
                  : 'Stream expanded'
              }
              onClick={mode === 'floating' ? toggleMaximize : undefined}
              onPointerDown={event => {
                if (mode === 'floating') {
                  event.stopPropagation();
                }
              }}
              className={`h-3 w-3 rounded-full ${
                mode === 'floating'
                  ? 'bg-[#27c93f] transition-transform hover:scale-110 active:scale-95'
                  : 'bg-[#27c93f] opacity-70'
              }`}
              title={
                mode === 'floating'
                  ? isMaximized
                    ? 'Restore size'
                    : 'Expand stream'
                  : 'Stream expanded'
              }
              disabled={mode !== 'floating'}
            />
          </div>
          <div className="ml-3">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-200">
              {streamLabel}
            </p>
            <p className="text-[10px] uppercase tracking-[0.14em] text-slate-400">
              {isRecordingViewActive ? 'Replay Mode' : 'Live preview'}
            </p>
          </div>
        </div>
        {mode === 'floating' ? (
          <div className="flex items-center gap-3">
            {supportsTyping && interactionModeEnabled && !isRecordingViewActive ? (
              <button
                type="button"
                onClick={openTextDialog}
                disabled={disableTextButton}
                className="inline-flex items-center gap-2 rounded-full border border-slate-600/60 bg-slate-800/70 px-3 py-1.5 text-[11px] font-semibold text-violet-100 shadow-sm transition hover:bg-slate-800/80 disabled:cursor-not-allowed disabled:opacity-60"
                title={textInteractionTitle}
              >
                <Keyboard size={14} className="text-violet-200" />
                Type Text
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="relative flex flex-1 flex-col overflow-hidden">
        {showBrowserNavigationBar ? (
          <div className="border-b border-slate-800/70 bg-slate-900/70 px-4 py-3">
            <form
              className="flex items-center gap-3"
              onSubmit={event => {
                event.preventDefault();
                void handleNavigateToUrl();
              }}
            >
              <input
                type="text"
                value={navigationUrl}
                onChange={event => {
                  setNavigationDirty(true);
                  setNavigationUrl(event.target.value);
                }}
                placeholder={detectedBrowserUrl ?? 'https://example.com'}
                className="flex-1 rounded-lg border border-slate-700/70 bg-slate-950/70 px-3 py-2 text-sm text-slate-200 focus:border-sky-500/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 disabled:cursor-not-allowed disabled:opacity-60"
                aria-label="Browser address bar"
                disabled={isNavigateActionDisabled}
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center rounded-md bg-sky-600 px-3 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:bg-sky-600/50"
                disabled={isNavigateActionDisabled}
              >
                {isNavigating ? 'Navigating…' : 'Go'}
              </button>
            </form>
          </div>
        ) : null}

        <div
          ref={mediaContainerRef}
          className={`relative flex-1 ${mediaContainerScrollClass} bg-slate-950/60 ${pointerInteractionsActive ? 'cursor-crosshair' : 'cursor-default'}`}
          onPointerDown={pointerInteractionsActive ? handleInteractionPointerDown : undefined}
          onPointerMove={pointerInteractionsActive ? handleInteractionPointerMove : undefined}
          onPointerUp={pointerInteractionsActive ? handleInteractionPointerUp : undefined}
          onPointerCancel={pointerInteractionsActive ? handleInteractionPointerCancel : undefined}
          onWheel={pointerInteractionsActive && supportsScroll ? handleWheel : undefined}
          role={
            pointerInteractionsActive || (supportsTyping && canInteract) ? 'application' : undefined
          }
          aria-label={streamLabel}
          tabIndex={pointerInteractionsActive || (supportsTyping && canInteract) ? 0 : -1}
        >
          {recordingToggleAvailable && isRecordingViewActive ? (
            mode === 'modal' ? (
              // Fullscreen mode: show video player directly
              <div className="relative flex h-full w-full items-center justify-center bg-black">
                <video
                  key={`recording-${activeRecording?.id ?? lastUpdatedKey}`}
                  className="h-full w-full select-none object-contain"
                  src={activeRecordingSrc ?? undefined}
                  controls
                  preload="metadata"
                  autoPlay
                >
                  <source src={activeRecordingSrc ?? undefined} type="video/webm" />
                  Your browser does not support video playback.
                </video>
                <div className="absolute top-3 left-3 rounded-lg bg-slate-900/90 px-3 py-2 text-xs font-medium text-slate-200 border border-slate-700/60 shadow-lg">
                  {isSessionPaused && stream.status !== 'done'
                    ? 'Session Paused — Replay Mode'
                    : liveStreamType === 'desktop'
                      ? 'Desktop Stream Ended — Replay Mode'
                      : 'App Closed — Replay Mode'}
                </div>
              </div>
            ) : (
              // Mini view: show thumbnail with play button
              <div
                className="relative h-full w-full cursor-pointer group"
                onClick={() => {
                  // Maximize to fullscreen when clicked
                  setIsMaximized(true);
                }}
              >
                {/* Show thumbnail if available, otherwise show video frame */}
                {activeRecording?.thumbnail ? (
                  <img
                    src={activeRecording.thumbnail}
                    alt="Video thumbnail"
                    className="h-full w-full object-cover"
                  />
                ) : stream.thumbnailPath ? (
                  <img
                    src={resolveSessionAssetSrc([stream.thumbnailPath]) || stream.thumbnailPath}
                    alt="Video thumbnail"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <video
                    key={`recording-${activeRecording?.id ?? lastUpdatedKey}`}
                    className="h-full w-full select-none object-contain"
                    src={activeRecordingSrc ?? undefined}
                    preload="metadata"
                  >
                    <source src={activeRecordingSrc ?? undefined} type="video/webm" />
                  </video>
                )}
                {/* Play button overlay */}
                <div className="absolute inset-0 flex items-center justify-center bg-black/30 group-hover:bg-black/40 transition-colors">
                  <div className="rounded-full bg-white/90 p-4 group-hover:bg-white group-hover:scale-110 transition-all shadow-lg">
                    <svg
                      className="w-12 h-12 text-slate-900"
                      fill="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path d="M8 5v14l11-7z" />
                    </svg>
                  </div>
                </div>
              </div>
            )
          ) : streamMedia?.kind === 'video' ? (
            <div className="relative h-full w-full flex items-center justify-center bg-black">
              <video
                key={lastUpdatedKey}
                ref={setMediaElementRef as any}
                className="h-full w-full select-none object-contain"
                src={streamMedia.src}
                autoPlay
                muted
                loop
                controls={!canInteract}
                playsInline
              >
                <source src={streamMedia.src} type={streamMedia.mimeType} />
                Your browser does not support video playback.
              </video>
            </div>
          ) : streamMedia?.kind === 'image' ? (
            isAnnotationStream && annotationBox ? (
              <div className="relative flex h-full w-full items-center justify-center">
                <img
                  key={lastUpdatedKey}
                  ref={setMediaElementRef as any}
                  src={streamMedia.src}
                  alt={annotationLabel}
                  className="max-h-full max-w-full select-none object-contain"
                  draggable={false}
                />
                <div
                  className="pointer-events-none absolute border-[4px] border-amber-400/90 bg-amber-200/15 shadow-[0_0_25px_rgba(245,179,66,0.45)]"
                  style={{
                    left: `${annotationBox.minX * 100}%`,
                    top: `${annotationBox.minY * 100}%`,
                    width: `${annotationBox.width * 100}%`,
                    height: `${annotationBox.height * 100}%`,
                  }}
                >
                  <span className="absolute -top-8 left-0 rounded bg-amber-400 px-3 py-1 text-[12px] font-semibold uppercase tracking-wide text-slate-900 shadow-lg">
                    {annotationLabel}
                  </span>
                </div>
              </div>
            ) : (
              <div className="flex h-full w-full items-center justify-center">
                <img
                  key={lastUpdatedKey}
                  ref={setMediaElementRef as any}
                  src={streamMedia.src}
                  alt={streamMedia.label ?? stream.title ?? 'Live stream preview'}
                  className="max-h-full max-w-full select-none object-contain p-4"
                  draggable={false}
                />
              </div>
            )
          ) : isTerminalStream ? (
            owningSessionId && isStreamActive ? (
              <InteractiveTerminalStream
                sessionId={owningSessionId}
                streamId={streamId}
                title={stream.title}
                terminalSessionId={terminalSessionId ?? owningSessionId ?? undefined}
                metadata={
                  typeof mediaMetadata === 'object' && mediaMetadata !== null
                    ? (mediaMetadata as Record<string, unknown>)
                    : undefined
                }
                agentId={streamAgentId ?? undefined}
              />
            ) : streamMedia?.kind === 'text' ? (
              <TerminalStreamView
                content={streamMedia.text}
                className="h-full"
                variant="full"
                title={stream.title ?? 'Terminal'}
                showHeader={false}
                streamId={streamId}
              />
            ) : (
              <div className="flex h-full items-center justify-center border border-dashed border-slate-700 bg-slate-900/70 px-4 text-center text-sm text-slate-400">
                Terminal view unavailable.
              </div>
            )
          ) : streamMedia?.kind === 'text' ? (
            <div className="h-full overflow-auto p-4">
              <pre className="whitespace-pre-wrap text-sm leading-relaxed text-slate-100">
                <code>{stripTruncationNotice(streamMedia.text ?? '')}</code>
              </pre>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center border border-dashed border-slate-700 bg-slate-900/70 px-4 text-center text-sm text-slate-400">
              Stream preview is not available.
            </div>
          )}

          {interactionDisabledReason ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/30 backdrop-blur-sm">
              <div className="rounded-full border border-slate-600/60 bg-slate-900/80 px-4 py-2 text-xs font-semibold uppercase tracking-[0.22em] text-slate-200 shadow-lg">
                {interactionDisabledReason}
              </div>
            </div>
          ) : null}

          {pointerInteractionsActive && isInteracting ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/30">
              <Loader2 className="h-6 w-6 animate-spin text-slate-100" />
            </div>
          ) : null}
        </div>

        {recordingOptions.length > 0 || stream.status === 'running' ? (
          <div className="border-t border-slate-800/70 bg-slate-900/80 px-4 py-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-slate-400">
                {recordingOptions.length > 0 ? 'Available Replays' : 'Live Stream'}
              </span>
              {isRecordingViewActive && activeRecording?.updatedAt ? (
                <span className="text-[11px] text-slate-500">
                  Recorded {formatRelativeTime(activeRecording.updatedAt)}
                </span>
              ) : null}
            </div>
            <div className="flex gap-3 overflow-x-auto pb-1 pr-1">
              {recordingOptions.map(option => {
                const isSelected = isRecordingViewActive && activeRecording?.id === option.id;
                const captureLabel = option.updatedAt
                  ? formatRelativeTime(option.updatedAt)
                  : 'Captured recently';
                const durationLabel = formatRecordingDuration(option.durationMs);
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      userRecordingSelectionRef.current = true;
                      setSelectedRecordingId(option.id);
                    }}
                    className={`group relative flex min-w-[180px] flex-col overflow-hidden rounded-xl border text-left shadow transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                      isSelected
                        ? 'border-sky-400/70 bg-sky-400/10'
                        : 'border-slate-700/60 bg-slate-950/60 hover:border-slate-500/70'
                    }`}
                  >
                    <div className="relative h-28 w-full overflow-hidden bg-slate-950">
                      {option.thumbnail ? (
                        <img
                          src={option.thumbnail}
                          alt="Replay thumbnail"
                          className="h-full w-full object-cover transition group-hover:scale-105"
                        />
                      ) : (
                        <video
                          key={`${option.id}-thumb`}
                          src={option.src}
                          className="h-full w-full object-cover opacity-90 transition group-hover:scale-105"
                          muted
                          preload="metadata"
                        />
                      )}
                      <div className="absolute top-2 right-2 rounded-full bg-slate-950/85 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-200 shadow">
                        Replay
                      </div>
                    </div>
                    <div className="flex flex-col gap-1 px-3 py-2">
                      <span className="text-[12px] font-semibold text-slate-200">Recording</span>
                      <span className="text-[11px] text-slate-400">
                        {durationLabel ? `${durationLabel} · ${captureLabel}` : captureLabel}
                      </span>
                    </div>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  if (!liveModeAvailable) {
                    return;
                  }
                  userRecordingSelectionRef.current = true;
                  setSelectedRecordingId(null);
                }}
                disabled={!liveModeAvailable}
                className={`flex min-w-[180px] flex-col items-center justify-center rounded-xl border px-4 py-6 text-center transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                  liveModeAvailable
                    ? !isRecordingViewActive
                      ? 'border-emerald-400/70 bg-emerald-400/15 text-emerald-50'
                      : 'border-slate-700/60 bg-slate-950/60 text-slate-300 hover:border-slate-500/70'
                    : 'border-slate-800/60 bg-slate-950/60 text-slate-500 opacity-70 cursor-not-allowed'
                }`}
                title={liveModeDisabledReason ?? undefined}
              >
                <div
                  className={`rounded-full px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.2em] ${
                    liveModeAvailable
                      ? 'border border-emerald-500/60 bg-emerald-500/15 text-emerald-100'
                      : 'border border-slate-800/60 bg-slate-900/70 text-slate-400'
                  }`}
                >
                  {liveModeAvailable ? 'View Live' : 'Live Unavailable'}
                </div>
                <p className="mt-2 text-[12px] text-slate-400">
                  {liveModeAvailable
                    ? 'Watch the current live stream.'
                    : liveModeDisabledReason ?? 'Live stream is no longer available.'}
                </p>
              </button>
            </div>
          </div>
        ) : null}

        {isAnnotationStream && annotationText ? (
          <div className="border-t border-slate-800/70 bg-slate-900/70 px-4 py-3 text-sm text-slate-100">
            {annotationText}
          </div>
        ) : null}

        <div className="flex items-center justify-between border-t border-slate-800/70 px-4 py-2 text-[11px] text-slate-400">
          <span>
            {isAnnotationStream ? annotationLabel : (stream.description ?? 'Live stream preview.')}
          </span>
          {stream.lastUpdatedAt ? (
            <span>Updated {formatRelativeTime(stream.lastUpdatedAt)}</span>
          ) : null}
        </div>
        {mode === 'floating' ? (
          <>
            <div
              aria-hidden
              className="absolute top-0 left-1/2 -translate-x-1/2 cursor-n-resize"
              style={{
                height: RESIZE_HANDLE_THICKNESS,
                width: `calc(100% - ${RESIZE_HANDLE_THICKNESS * 2}px)`,
              }}
              onPointerDown={createResizeHandler('top')}
            />
            <div
              aria-hidden
              className="absolute bottom-0 left-1/2 -translate-x-1/2 cursor-s-resize"
              style={{
                height: RESIZE_HANDLE_THICKNESS,
                width: `calc(100% - ${RESIZE_HANDLE_THICKNESS * 2}px)`,
              }}
              onPointerDown={createResizeHandler('bottom')}
            />
            <div
              aria-hidden
              className="absolute top-1/2 left-0 -translate-y-1/2 cursor-w-resize"
              style={{
                width: RESIZE_HANDLE_THICKNESS,
                height: `calc(100% - ${RESIZE_HANDLE_THICKNESS * 2}px)`,
              }}
              onPointerDown={createResizeHandler('left')}
            />
            <div
              aria-hidden
              className="absolute top-1/2 right-0 -translate-y-1/2 cursor-e-resize"
              style={{
                width: RESIZE_HANDLE_THICKNESS,
                height: `calc(100% - ${RESIZE_HANDLE_THICKNESS * 2}px)`,
              }}
              onPointerDown={createResizeHandler('right')}
            />
            <div
              aria-hidden
              className="absolute top-0 left-0 cursor-nw-resize"
              style={{
                width: RESIZE_HANDLE_THICKNESS * 1.6,
                height: RESIZE_HANDLE_THICKNESS * 1.6,
              }}
              onPointerDown={createResizeHandler('top-left')}
            />
            <div
              aria-hidden
              className="absolute top-0 right-0 cursor-ne-resize"
              style={{
                width: RESIZE_HANDLE_THICKNESS * 1.6,
                height: RESIZE_HANDLE_THICKNESS * 1.6,
              }}
              onPointerDown={createResizeHandler('top-right')}
            />
            <div
              aria-hidden
              className="absolute bottom-0 left-0 cursor-sw-resize"
              style={{
                width: RESIZE_HANDLE_THICKNESS * 1.6,
                height: RESIZE_HANDLE_THICKNESS * 1.6,
              }}
              onPointerDown={createResizeHandler('bottom-left')}
            />
            <div
              aria-hidden
              className="absolute bottom-0 right-0 cursor-se-resize"
              style={{
                width: RESIZE_HANDLE_THICKNESS * 1.6,
                height: RESIZE_HANDLE_THICKNESS * 1.6,
              }}
              onPointerDown={createResizeHandler('bottom-right')}
            />
          </>
        ) : null}
      </div>
    </div>
  );

  if (mode === 'modal') {
    return (
      <Dialog
        isOpen
        onClose={handleDialogClose}
        showCloseButton
        headerContent={null}
        maxWidth="7xl"
        overlayClassName="bg-slate-950/75 backdrop-blur-md"
        overlayPaddingClassName="p-0"
        contentClassName="p-0 flex flex-col h-full"
        className="max-w-none max-h-none w-full h-full"
        zIndex={100010}
      >
        <div className="flex h-full w-full min-h-0 flex-1">{windowContent}</div>
      </Dialog>
    );
  }

  const floatingStyle: CSSProperties = {
    width: floatingSize.width,
    height: floatingSize.height,
    transform: `translate(${floatingPosition.x}px, ${floatingPosition.y}px)`,
  };

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[100001] pointer-events-none">
      <div className="pointer-events-auto absolute" style={floatingStyle}>
        {windowContent}
      </div>
    </div>,
    document.body
  );
}

const getStreamSignature = (stream: SessionScreenCard) => {
  const streamId = stream.streamId;
  const lastUpdated =
    typeof stream.lastUpdatedAt === 'number'
      ? stream.lastUpdatedAt
      : stream.timestamp instanceof Date
        ? stream.timestamp.getTime()
        : Number.NaN;

  const media = stream.media;
  let mediaSignature: string | null = null;
  if (media) {
    if (media.kind === 'text') {
      mediaSignature = media.text ?? null;
    } else if (media.kind === 'image' || media.kind === 'video') {
      mediaSignature = media.src ?? null;
    }
  }

  return {
    streamId,
    status: stream.status,
    lastUpdated,
    mediaSignature,
    recordingPath: stream.recordingPath ?? null,
  };
};

const areLiveStreamWindowPropsEqual = (
  prev: SessionViewerLiveStreamWindowProps,
  next: SessionViewerLiveStreamWindowProps
) => {
  if (
    prev.mode !== next.mode ||
    prev.onClose !== next.onClose ||
    prev.onMinimize !== next.onMinimize ||
    prev.onDismiss !== next.onDismiss ||
    prev.formatRelativeTime !== next.formatRelativeTime
  ) {
    return false;
  }

  const prevSignature = getStreamSignature(prev.stream);
  const nextSignature = getStreamSignature(next.stream);

  return (
    prevSignature.streamId === nextSignature.streamId &&
    prevSignature.status === nextSignature.status &&
    prevSignature.lastUpdated === nextSignature.lastUpdated &&
    prevSignature.mediaSignature === nextSignature.mediaSignature &&
    prevSignature.recordingPath === nextSignature.recordingPath
  );
};

export const SessionViewerLiveStreamWindow = memo(
  SessionViewerLiveStreamWindowComponent,
  areLiveStreamWindowPropsEqual
);
SessionViewerLiveStreamWindow.displayName = 'SessionViewerLiveStreamWindow';

interface InteractiveTerminalStreamProps {
  sessionId: string;
  streamId: string;
  title?: string | null;
  terminalSessionId?: string;
  metadata?: Record<string, unknown>;
  agentId?: string | null;
}

function InteractiveTerminalStream({
  sessionId,
  streamId,
  title,
  terminalSessionId,
  metadata,
  agentId,
}: InteractiveTerminalStreamProps) {
  const { content, sendInput, resize } = useTerminalStream({
    sessionId,
    streamId,
    title,
    terminalSessionId,
    metadata: metadata ?? null,
    agentId,
  });

  return (
    <TerminalStreamView
      content={content}
      className="h-full w-full"
      interactive
      onInput={sendInput}
      onResize={resize}
      showHeader={false}
      title={title ?? 'Terminal'}
      streamId={streamId}
    />
  );
}

import {
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';

import type { FileStreamHistoryEntry } from '@aglit-ai/types';
import { Loader2 } from 'lucide-react';

import api from '../../../hooks/api';
import { useToast } from '../../../hooks/useToast';
import { mapLiveStreamMedia } from '../../../services/live-stream/presentation';
import { useAgentStore } from '../../../stores/agentStore';
import { usePageStore } from '../../../stores/pageStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import {
  computeNormalizedAnnotationBox,
  extractAnnotationMetadata,
} from '../../../utils/annotationMetadata';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { Dialog } from '../../Dialog';
import type { SessionScreenCard } from '../../ToolActivityPanel';
import { CodePreview } from './CodePreview';
import { SplitDiffPreview } from './SplitDiffPreview';
import { TerminalStreamView } from './TerminalStreamView';
import {
  type RecordingCandidateBase,
  buildRecordingMetadata,
  formatRecordingLabels,
  isRecordingCandidateRelevant,
  normalizeStreamKind,
  sanitizeIdentifier,
  toNonEmptyString,
} from './recordingMetadataUtils';
import { resolveTerminalSessionIdentifier, useTerminalStream } from './useTerminalStream';

const TRUNCATION_MARKER = '... [Output truncated';
const FILE_PATH_MAX_SEGMENTS = 4;

const shortenFileDisplayPath = (value?: string | null): string => {
  if (!value) {
    return 'File';
  }
  const normalized = value.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    return normalized;
  }
  if (segments.length <= FILE_PATH_MAX_SEGMENTS) {
    return segments.join('/');
  }
  return `…/${segments.slice(-FILE_PATH_MAX_SEGMENTS).join('/')}`;
};

const inferFormatFromPath = (filePath?: string | null): string | null => {
  if (!filePath) {
    return null;
  }
  const lower = filePath.toLowerCase();
  const endsWith = (suffix: string) => lower.endsWith(suffix);
  if (endsWith('.ts') || endsWith('.tsx')) return 'typescript';
  if (endsWith('.js') || endsWith('.jsx')) return 'javascript';
  if (endsWith('.json')) return 'json';
  if (endsWith('.md') || endsWith('.mdx')) return 'markdown';
  if (endsWith('.yml') || endsWith('.yaml')) return 'yaml';
  if (endsWith('.py')) return 'python';
  if (endsWith('.rb')) return 'ruby';
  if (endsWith('.go')) return 'go';
  if (endsWith('.rs')) return 'rust';
  if (endsWith('.java')) return 'java';
  if (endsWith('.swift')) return 'swift';
  if (endsWith('.cs')) return 'csharp';
  if (endsWith('.sh') || endsWith('.bash')) return 'shell';
  if (endsWith('.css')) return 'css';
  if (endsWith('.scss') || endsWith('.sass')) return 'scss';
  if (endsWith('.html') || endsWith('.htm')) return 'html';
  if (endsWith('.sql')) return 'sql';
  if (endsWith('.diff') || endsWith('.patch')) return 'diff';
  return null;
};

const formatLanguageLabel = (format?: string | null): string => {
  if (!format || format === 'plain') {
    return 'Plain Text';
  }
  if (format === 'ansi') {
    return 'Terminal';
  }
  return format
    .split(/[_-]/g)
    .map(part => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ');
};

type RecordingCandidate = RecordingCandidateBase;

interface RecordingOption extends RecordingCandidate {
  id: string;
  src: string;
  displayLabel: string;
  badgeLabel?: string | null;
  thumbnail: string | null;
  updatedAt?: number;
  durationMs?: number;
  turnIndex?: number | null;
}

interface ChatLiveStreamWindowProps {
  stream: SessionScreenCard;
  agentId?: string;
  onDismiss: () => void;
  onMinimize: (streamId: string) => void;
  onClose: (streamId: string) => void;
  formatRelativeTime: (value: number | Date) => string;
}

const stripTruncationNotice = (value: string | null | undefined): string => {
  if (!value) {
    return '';
  }
  const markerIndex = value.indexOf(TRUNCATION_MARKER);
  if (markerIndex === -1) {
    return value;
  }
  return value.slice(0, markerIndex).trimEnd();
};

const normalizeTerminalText = (value: string | null | undefined): string => {
  const stripped = stripTruncationNotice(value);
  return stripped.trim().length > 0 ? stripped : '';
};

function ChatLiveStreamWindowComponent({
  stream: streamProp,
  agentId,
  onDismiss,
  onMinimize,
  onClose,
  formatRelativeTime,
}: ChatLiveStreamWindowProps) {
  const stream = streamProp;

  const liveStreams = useSessionStreamingStore(state => state.liveStreams);
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const markActive = useSessionStreamingStore(state => state.markActive);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const agents = useAgentStore(state => state.agents);
  const manualCloseRef = useRef(false);

  const streamId =
    (typeof stream.streamId === 'string' && stream.streamId.trim().length > 0
      ? stream.streamId.trim()
      : null) ?? (typeof stream.id === 'string' ? stream.id.trim() : '');
  if (!streamId) {
    console.warn('[ChatLiveStreamWindow] Missing streamId for stream', stream);
    return null;
  }

  const sessionIdHint =
    typeof stream.sessionId === 'string' && stream.sessionId.trim().length > 0
      ? stream.sessionId.trim()
      : null;
  const streamLookupIds = useMemo(() => [streamId], [streamId]);

  const streamKey = streamId;

  const owningSessionId = useMemo(() => {
    const tryResolve = (targetSessionId: string | null): string | null => {
      if (!targetSessionId) {
        return null;
      }
      if (streamLookupIds.length === 0) {
        return targetSessionId;
      }
      const sessionStreams = liveStreams[targetSessionId];
      if (!sessionStreams) {
        return targetSessionId;
      }
      for (const candidateId of streamLookupIds) {
        if (sessionStreams[candidateId]) {
          return targetSessionId;
        }
      }
      // Fall back to provided sessionId even if stream hasn't hydrated yet
      return targetSessionId;
    };

    const hintMatch = tryResolve(sessionIdHint);
    if (hintMatch) {
      return hintMatch;
    }

    for (const [sessionId, streams] of Object.entries(liveStreams)) {
      if (!streams) {
        continue;
      }
      for (const candidateId of streamLookupIds) {
        if (streams[candidateId]) {
          return sessionId;
        }
      }
    }

    return sessionIdHint ?? null;
  }, [liveStreams, sessionIdHint, streamLookupIds]);

  const { success: showSuccess, error: showError } = useToast();
  const [isExpanded, setIsExpanded] = useState(false);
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
  const [selectedFileHistoryId, setSelectedFileHistoryId] = useState<string | null>(null);
  const userFileHistorySelectionRef = useRef(false);
  const [autoScrollFrames, setAutoScrollFrames] = useState(true);
  const frameStripRef = useRef<HTMLDivElement | null>(null);
  const [, setFrameSizeVersion] = useState(0);

  // Detect if running in remote chat
  const isRemoteChat = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return (window as any).__PUBLIC_CHAT_MODE__ === true;
  }, []);

  const mediaElementRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const mediaContainerRef = useRef<HTMLDivElement | null>(null);
  const [annotationLayout, setAnnotationLayout] = useState({
    containerWidth: 0,
    containerHeight: 0,
    imageWidth: 0,
    imageHeight: 0,
    offsetX: 0,
    offsetY: 0,
  });
  const [frameImageNaturalSize, setFrameImageNaturalSize] = useState({ width: 0, height: 0 });
  const thumbnailSizeMap = useRef<Map<number, { naturalWidth: number; naturalHeight: number }>>(
    new Map()
  );
  const [thumbnailSizeVersion, setThumbnailSizeVersion] = useState(0);
  const [imageRect, setImageRect] = useState<{
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const highFpsStateRef = useRef<{ browser: boolean; desktop: boolean }>({
    browser: false,
    desktop: false,
  });
  const latestSessionIdRef = useRef<string | null>(owningSessionId ?? sessionIdHint ?? null);
  const previousSessionIdRef = useRef<string | null>(owningSessionId ?? sessionIdHint ?? null);
  const activeDesktopWindowIdRef = useRef<string | null>(null);

  const setMediaElementRef = useCallback((node: HTMLVideoElement | HTMLImageElement | null) => {
    mediaElementRef.current = node;
  }, []);

  const measureAnnotationLayout = useCallback(() => {
    const container = mediaContainerRef.current;
    const image = mediaElementRef.current;
    if (!container || !image) {
      setAnnotationLayout(prev => ({ ...prev }));
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const imageRect = image.getBoundingClientRect();
    setAnnotationLayout({
      containerWidth: containerRect.width,
      containerHeight: containerRect.height,
      imageWidth: imageRect.width,
      imageHeight: imageRect.height,
      offsetX: imageRect.left - containerRect.left,
      offsetY: imageRect.top - containerRect.top,
    });
    setImageRect({
      width: imageRect.width,
      height: imageRect.height,
      offsetX: imageRect.left - containerRect.left,
      offsetY: imageRect.top - containerRect.top,
    });
  }, []);

  // Placeholder; actual effect declared after streamMedia is defined.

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
              '[ChatLiveStreamWindow] Failed to reset browser high FPS for previous session',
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
              '[ChatLiveStreamWindow] Failed to reset desktop high FPS for previous session',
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
    if (!owningSessionId) {
      return false;
    }
    const activeSession = activeSessions[owningSessionId];
    if (!activeSession) {
      return false;
    }
    return Boolean(activeSession.pausedAction);
  }, [owningSessionId, activeSessions]);

  // Get live entry from store - always includes liveStreams to ensure updates
  const liveEntry = useMemo(() => {
    if (!owningSessionId) {
      return null;
    }
    const sessionStreams = liveStreams[owningSessionId];
    if (!sessionStreams) {
      return null;
    }
    for (const candidateId of streamLookupIds) {
      const entry = sessionStreams[candidateId];
      if (entry) {
        return entry;
      }
    }
    return null;
  }, [liveStreams, owningSessionId, streamLookupIds]);

  const liveMediaMapped = useMemo(() => {
    if (!liveEntry?.media) {
      return null;
    }
    return mapLiveStreamMedia(liveEntry.media) ?? null;
  }, [liveEntry]);

  // Prefer live entry media (most recent from store) over stream prop media
  const streamMedia = liveMediaMapped ?? stream.media ?? null;
  const streamMediaFormat = streamMedia && streamMedia.kind === 'text' ? streamMedia.format : null;
  const annotationImageSrc =
    streamMedia && (streamMedia.kind === 'image' || streamMedia.kind === 'video')
      ? streamMedia.src
      : undefined;

  useLayoutEffect(() => {
    measureAnnotationLayout();
    const observer = new ResizeObserver(() => {
      measureAnnotationLayout();
    });
    if (mediaContainerRef.current) {
      observer.observe(mediaContainerRef.current);
    }
    if (mediaElementRef.current) {
      observer.observe(mediaElementRef.current);
    }
    return () => {
      observer.disconnect();
    };
  }, [measureAnnotationLayout, streamKey, annotationImageSrc]);
  const mediaMetadata = streamMedia?.metadata ?? null;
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
    if (stream.recording?.current) {
      const rawMetadata = (
        stream.recording.current as { metadata?: Record<string, unknown> | null }
      ).metadata;
      if (rawMetadata && typeof rawMetadata === 'object') {
        push(rawMetadata);
      }
    }
    return hasEntries ? merged : null;
  }, [liveMediaMetadata, mediaMetadata, stream.recording]);

  const assetMetadata =
    stream.kind === 'file' && mediaMetadata && typeof mediaMetadata === 'object'
      ? (mediaMetadata as Record<string, unknown>)
      : null;
  const assetFilePath =
    assetMetadata && typeof assetMetadata['filePath'] === 'string'
      ? (assetMetadata['filePath'] as string)
      : undefined;
  const metadataStatusMessage =
    assetMetadata && typeof assetMetadata['statusMessage'] === 'string'
      ? (assetMetadata['statusMessage'] as string)
      : null;
  const assetStatusMessage =
    typeof stream.description === 'string' && stream.description.trim().length > 0
      ? stream.description
      : metadataStatusMessage;
  const assetFormat =
    streamMediaFormat && streamMediaFormat !== 'plain'
      ? streamMediaFormat
      : assetMetadata && typeof assetMetadata['format'] === 'string'
        ? (assetMetadata['format'] as string)
        : inferFormatFromPath(assetFilePath);
  const interaction = stream.interaction ?? null;
  const liveStreamType: string =
    liveEntry?.appId ??
    (stream.kind === 'browser'
      ? ('browser' as const)
      : stream.kind === 'desktop'
        ? ('desktop' as const)
        : stream.kind === 'app'
          ? ('app' as const)
          : stream.kind === 'terminal'
            ? ('terminal' as const)
            : stream.kind === 'file'
              ? ('file' as const)
              : stream.kind === 'image'
                ? ('image' as const)
                : stream.kind === 'video'
                  ? ('video' as const)
                  : (() => {
                      console.error(`[ChatLiveStreamWindow] Unknown stream kind: ${stream.kind}`);
                      return 'file' as const; // Safe fallback for unknown types
                    })());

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
  const isAnnotationStream =
    stream.kind === 'image' && Boolean(stream.media?.metadata?.annotationId);
  const isInteractiveStream = interactionActions.length > 0;
  const isStreamActive = stream.status === 'running' && stream.isLive !== false;
  const streamFinished =
    stream.status === 'done' ||
    stream.status === 'error' ||
    stream.status === 'ended' ||
    stream.status === 'stopped' ||
    stream.isLive === false;
  const isAppStream = stream.kind === 'app';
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
  const combinedMetadataRecord =
    combinedMetadata && typeof combinedMetadata === 'object'
      ? (combinedMetadata as Record<string, unknown>)
      : null;
  const viewportBounds = useMemo(() => {
    const meta = (combinedMetadataRecord as Record<string, unknown> | null) ?? null;
    const pageOverview: any = meta && typeof meta === 'object' ? (meta as any).pageOverview : null;
    const viewportCandidate = pageOverview?.page?.viewport;
    if (
      viewportCandidate &&
      typeof viewportCandidate.width === 'number' &&
      typeof viewportCandidate.height === 'number' &&
      viewportCandidate.width > 0 &&
      viewportCandidate.height > 0
    ) {
      return {
        x: Number(viewportCandidate.x) || 0,
        y: Number(viewportCandidate.y) || 0,
        width: viewportCandidate.width,
        height: viewportCandidate.height,
      };
    }
    const frameWidth =
      typeof meta?.frameWidth === 'number' && meta.frameWidth > 0 ? meta.frameWidth : null;
    const frameHeight =
      typeof meta?.frameHeight === 'number' && meta.frameHeight > 0 ? meta.frameHeight : null;
    if (frameWidth && frameHeight) {
      return { x: 0, y: 0, width: frameWidth, height: frameHeight };
    }
    return null;
  }, [combinedMetadataRecord]);
  const [interactionDisabledReason, setInteractionDisabledReason] = useState<string | null>(null);
  const updateLiveStreamEntry = useSessionStreamingStore(state => state.updateLiveStream);
  const isTerminalStream =
    stream.kind === 'terminal' ||
    (streamMedia?.kind === 'text' && streamMedia.format === 'ansi') ||
    stream.id.includes(':terminal');
  // For terminals, prefer liveEntry.media.text from the store (most up-to-date),
  // then fall back to streamMedia.text from props. This ensures full screen mode
  // shows the same content the preview already has loaded.
  const terminalSnapshotText = useMemo(() => {
    if (!isTerminalStream) {
      return '';
    }
    if (
      liveEntry?.media?.kind === 'text' &&
      typeof liveEntry.media.text === 'string' &&
      liveEntry.media.text.length > 0
    ) {
      return normalizeTerminalText(liveEntry.media.text);
    }
    if (streamMedia?.kind === 'text' && typeof streamMedia.text === 'string' && streamMedia.text) {
      return normalizeTerminalText(streamMedia.text);
    }
    if (combinedMetadataRecord && typeof combinedMetadataRecord.terminalSnapshot === 'string') {
      const snapshot = combinedMetadataRecord.terminalSnapshot.trim();
      if (snapshot.length > 0) {
        if (process.env.NODE_ENV !== 'production') {
          console.debug('[ChatLiveStreamWindow] Using metadata terminal snapshot', {
            streamId,
            length: snapshot.length,
          });
        }
        return normalizeTerminalText(snapshot);
      }
    }
    return '';
  }, [isTerminalStream, liveEntry?.media, streamMedia, combinedMetadataRecord]);
  const hasTerminalSnapshot = terminalSnapshotText.length > 0;

  // Frame-based playback for desktop/app/browser streams
  const isDesktopOrAppStream =
    stream.kind === 'desktop' || stream.kind === 'app' || stream.kind === 'browser';
  const isFramePlayback = isDesktopOrAppStream;

  // Generate frames from metadata
  const frames = useMemo(() => {
    if (!isFramePlayback || !owningSessionId || !streamId) {
      return [];
    }
    const entries = stream.frames ?? [];
    if (entries.length === 0) {
      return [];
    }
    const sanitizedStreamId = streamId.replace(/:/g, '_');
    return entries.map((frameEntry, index) => {
      const path = frameEntry.path;
      const timestamp =
        typeof frameEntry.timestamp === 'number' && Number.isFinite(frameEntry.timestamp)
          ? frameEntry.timestamp
          : Date.now() + index * 1000;
      return {
        path,
        index,
        timestamp,
      };
    });
  }, [isFramePlayback, owningSessionId, streamId, stream.frames]);

  const actionHistoryRaw =
    mediaMetadata && typeof mediaMetadata === 'object'
      ? (mediaMetadata as Record<string, unknown>).actionHistory
      : null;
  const metadataLastAction =
    mediaMetadata && typeof mediaMetadata === 'object'
      ? (mediaMetadata as Record<string, unknown>).lastAction
      : null;

  const actions = useMemo(() => {
    if (Array.isArray(actionHistoryRaw) && actionHistoryRaw.length > 0) {
      return actionHistoryRaw;
    }
    if (metadataLastAction && typeof metadataLastAction === 'object') {
      return [metadataLastAction as Record<string, unknown>];
    }
    return [];
  }, [actionHistoryRaw, metadataLastAction]);

  // Frame filtering: by default, only show frames with tool annotations
  const [showAllFrames, setShowAllFrames] = useState(false);
  const handleFrameStripScroll = useCallback(() => {
    const el = frameStripRef.current;
    if (!el) return;
    const nearEndThreshold = 32;
    const atEnd = el.scrollWidth - (el.scrollLeft + el.clientWidth) <= nearEndThreshold;
    setAutoScrollFrames(atEnd);
  }, []);

  useEffect(() => {
    const handleResize = () => setFrameSizeVersion(v => v + 1);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Map of frame index -> closest action (for annotation display)
  // Each action maps to exactly ONE frame (the closest)
  const frameToActionMap = useMemo(() => {
    const map = new Map<number, Record<string, unknown>>();
    if (frames.length === 0) return map;

    // Helper to find closest frame index using binary search
    const findClosestFrameIndex = (targetTimestamp: number): number => {
      let low = 0;
      let high = frames.length - 1;

      if (frames.length === 0) return -1;
      if (targetTimestamp <= frames[0].timestamp) return 0;
      if (targetTimestamp >= frames[frames.length - 1].timestamp) return frames.length - 1;

      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if (frames[mid].timestamp === targetTimestamp) return mid;
        if (frames[mid].timestamp < targetTimestamp) low = mid + 1;
        else high = mid - 1;
      }

      // Check neighbors
      const lower = Math.max(0, high);
      const upper = Math.min(frames.length - 1, low);

      const diffLower = Math.abs(targetTimestamp - frames[lower].timestamp);
      const diffUpper = Math.abs(targetTimestamp - frames[upper].timestamp);

      return diffLower <= diffUpper ? lower : upper;
    };

    actions.forEach(action => {
      if (!action || typeof action !== 'object') return;
      const actionObj = action as Record<string, unknown>;
      const actionTimestamp = Number(actionObj.timestamp);
      if (!Number.isFinite(actionTimestamp)) return;

      const closestFrameIndex = findClosestFrameIndex(actionTimestamp);
      const frame = frames[closestFrameIndex];
      const minTimeDiff = Math.abs(actionTimestamp - frame.timestamp);

      // Only map if within reasonable tolerance (10s)
      if (closestFrameIndex >= 0 && minTimeDiff < 10000) {
        map.set(closestFrameIndex, actionObj);
      }
    });

    return map;
  }, [frames, actions]);

  // Filter frames to only show those with matching actions (one-to-one mapping)
  const filteredFrames = useMemo(() => {
    if (showAllFrames || actions.length === 0) {
      return frames;
    }

    // Build set of frame indices to show (frame before, at, and after each action)
    const actionFrameIndices = new Set<number>();

    // Use the frame-to-action map to add frames with context
    frameToActionMap.forEach((_, closestFrameIndex) => {
      // Add the frame before, at, and after the action for context
      if (closestFrameIndex > 0) {
        actionFrameIndices.add(closestFrameIndex - 1); // Frame before
      }
      actionFrameIndices.add(closestFrameIndex); // Frame at action
      if (closestFrameIndex < frames.length - 1) {
        actionFrameIndices.add(closestFrameIndex + 1); // Frame after
      }
    });

    // Always include the last frame to show current state
    if (frames.length > 0) {
      actionFrameIndices.add(frames.length - 1);
    }

    // Return frames in original order
    return frames.filter((_, index) => actionFrameIndices.has(index));
  }, [frames, frameToActionMap, showAllFrames]);

  const [currentFrameIndex, setCurrentFrameIndex] = useState(() =>
    Math.max(0, filteredFrames.length - 1)
  );

  useEffect(() => {
    if (!autoScrollFrames) {
      return;
    }
    const el = frameStripRef.current;
    if (!el) {
      return;
    }
    requestAnimationFrame(() => {
      el.scrollLeft = el.scrollWidth;
    });
  }, [autoScrollFrames, filteredFrames.length]);

  useEffect(() => {
    if (filteredFrames.length > 0) {
      setCurrentFrameIndex(filteredFrames.length - 1);
    }
  }, [filteredFrames.length]);

  const currentFrame = useMemo(() => {
    if (!isFramePlayback || filteredFrames.length === 0) {
      return null;
    }
    const index = Math.min(currentFrameIndex, filteredFrames.length - 1);
    const frame = filteredFrames[index];
    if (!frame || typeof frame !== 'object') {
      return null;
    }
    return {
      path: frame.path,
      index: frame.index,
      timestamp: frame.timestamp,
    };
  }, [isFramePlayback, filteredFrames, currentFrameIndex]);

  const currentFrameSrc = useMemo(() => {
    if (!currentFrame) {
      return null;
    }
    return resolveSessionAssetSrc([currentFrame.path]);
  }, [currentFrame]);

  const fallbackStatusMessage =
    mediaMetadata && typeof mediaMetadata === 'object'
      ? (((mediaMetadata as Record<string, unknown>).statusMessage as string | undefined) ?? null)
      : null;

  const statusFallbackAction = useMemo(() => {
    if (!fallbackStatusMessage) {
      return null;
    }
    return {
      type: 'status',
      description: fallbackStatusMessage,
      coordinates: null,
    } as { type: string; description: string; coordinates: any };
  }, [fallbackStatusMessage]);

  const currentAction = useMemo(() => {
    const describeAction = (actionObj: Record<string, unknown> | null) => {
      if (!actionObj) {
        return null;
      }
      const type = typeof actionObj.type === 'string' ? (actionObj.type as string) : 'action';
      const description =
        typeof actionObj.description === 'string' ? (actionObj.description as string) : type;
      return {
        type,
        description,
        coordinates: actionObj.coordinates as any,
      };
    };

    const latestAction =
      actions.length > 0 ? (actions[actions.length - 1] as Record<string, unknown>) : null;

    if (!currentFrame) {
      return describeAction(latestAction) ?? statusFallbackAction;
    }
    if (actions.length === 0) {
      return statusFallbackAction;
    }

    let closestAction: Record<string, unknown> | null = null;
    let minTimeDiff = Infinity;
    for (const action of actions) {
      if (!action || typeof action !== 'object') continue;
      const actionObj = action as Record<string, unknown>;
      const actionTimestamp = Number(actionObj.timestamp);
      if (!Number.isFinite(actionTimestamp)) {
        continue;
      }
      const timeDiff = Math.abs(actionTimestamp - currentFrame.timestamp);
      if (timeDiff < minTimeDiff) {
        minTimeDiff = timeDiff;
        closestAction = actionObj;
      }
    }

    // Increased tolerance from 2000ms to 5000ms to catch actions that happen slightly before/after frame capture
    if (closestAction && minTimeDiff < 5000) {
      return describeAction(closestAction);
    }
    if (!closestAction) {
      return statusFallbackAction;
    }
    return null;
  }, [actions, currentFrame, statusFallbackAction]);

  useEffect(() => {
    if (!isInteractiveStream) {
      if (interactionModeEnabled) {
        setInteractionModeEnabled(false);
      }
      return;
    }

    if (!interactionModeEnabled) {
      setInteractionModeEnabled(true);
    }
  }, [interactionModeEnabled, isInteractiveStream]);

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
    const sources = [streamMedia?.metadata, mediaMetadata];
    for (const source of sources) {
      const resolved = extractAnnotationMetadata(source ?? null);
      if (resolved) {
        return resolved;
      }
    }
    return null;
  }, [mediaMetadata, streamMedia]);

  const annotationBox = useMemo(() => {
    const normalized = computeNormalizedAnnotationBox(annotationMetadata);
    if (!normalized) {
      return null;
    }
    return {
      minX: normalized.minX,
      maxX: normalized.minX + normalized.width,
      minY: normalized.minY,
      maxY: normalized.minY + normalized.height,
      width: normalized.width,
      height: normalized.height,
    };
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
    if (!candidate) {
      return '';
    }

    const rawLanguage =
      typeof (annotationMetadata as Record<string, unknown>).language === 'string'
        ? ((annotationMetadata as Record<string, unknown>).language as string)
        : typeof (annotationMetadata as Record<string, unknown>).lang === 'string'
          ? ((annotationMetadata as Record<string, unknown>).lang as string)
          : null;
    const normalizedLanguage = rawLanguage ? rawLanguage.toLowerCase() : '';
    const normalizedLabel =
      typeof annotationMetadata.label === 'string' ? annotationMetadata.label.toLowerCase() : '';
    const normalizedType =
      typeof (annotationMetadata as Record<string, unknown>).type === 'string'
        ? ((annotationMetadata as Record<string, unknown>).type as string).toLowerCase()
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
    if (!isBrowserVideoStream) {
      return null;
    }

    // Check top-level stream.url first (from snapshot)
    if (typeof stream.url === 'string' && stream.url.trim().length > 0) {
      const trimmed = stream.url.trim();
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
        return trimmed;
      }
    }

    // Fall back to media metadata
    if (!mediaMetadata) {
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
  }, [isBrowserVideoStream, mediaMetadata, stream.url]);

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
        streamId,
        explicitTerminalSessionId: explicit,
        metadata: metadataRecord,
      }) ?? null;

    return resolved;
  }, [isTerminalStream, mediaMetadata, owningSessionId, stream.id, stream.streamId]);

  const streamAgentId = useMemo(() => {
    // Check liveEntry first (most reliable source after SSE updates)
    if (
      liveEntry?.agentId &&
      typeof liveEntry.agentId === 'string' &&
      liveEntry.agentId.trim().length > 0
    ) {
      return liveEntry.agentId.trim();
    }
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
  }, [liveEntry, activeSessions, mediaMetadata, owningSessionId, stream.agentId]);

  const metadataFileHistoryEntries = useMemo(() => {
    return extractMetadataFileHistory(combinedMetadata);
  }, [combinedMetadata]);

  const streamLabel = stream.title && stream.title.trim().length > 0 ? stream.title : 'Live Stream';
  const headerDisplayTitle =
    stream.kind === 'file' ? shortenFileDisplayPath(assetFilePath ?? streamLabel) : streamLabel;
  const headerTitleTooltip = stream.kind === 'file' ? (assetFilePath ?? streamLabel) : streamLabel;

  const streamMediaText = streamMedia?.kind === 'text' ? (streamMedia.text ?? '') : '';

  const fileHistoryEntries = useMemo(() => {
    const sources: FileStreamHistoryEntry[] = [];
    // Prefer liveEntry (from store) as the authoritative accumulated source
    // Fall back to stream.fileHistory (from prop) if live entry not available
    // metadataFileHistoryEntries is redundant as it's already in liveEntry.fileHistory
    const liveHistory = Array.isArray(liveEntry?.fileHistory)
      ? (liveEntry?.fileHistory as FileStreamHistoryEntry[])
      : null;
    if (liveHistory && liveHistory.length > 0) {
      sources.push(...liveHistory);
    } else if (Array.isArray(stream.fileHistory) && stream.fileHistory.length > 0) {
      sources.push(...stream.fileHistory);
    }

    if (sources.length === 0 && streamMedia?.kind === 'text') {
      const fallbackSummary =
        assetStatusMessage && assetStatusMessage.trim().length > 0
          ? assetStatusMessage
          : headerDisplayTitle
            ? `Latest update — ${headerDisplayTitle}`
            : 'Latest file contents';
      sources.push({
        id: `${streamId}-current`,
        summary: fallbackSummary,
        operation: null,
        updatedAt: stream.lastUpdatedAt ?? Date.now(),
        snapshotText: streamMediaText,
        snapshotFormat: assetFormat ?? null,
        diffText: null,
        diffFormat: null,
        metadata: assetFilePath ? { filePath: assetFilePath } : null,
      });
    }

    const normalized = normalizeFileHistoryEntriesForView(sources, streamId);

    // Sort by updatedAt ascending (oldest first) for correct timeline order
    const sorted = [...normalized].sort((a, b) => a.updatedAt - b.updatedAt);

    return sorted;
  }, [
    assetFilePath,
    assetFormat,
    assetStatusMessage,
    headerDisplayTitle,
    liveEntry?.fileHistory,
    stream.fileHistory,
    stream.lastUpdatedAt,
    streamId,
    streamMedia?.kind,
    streamMediaText,
  ]);

  useEffect(() => {
    if (fileHistoryEntries.length === 0) {
      if (!userFileHistorySelectionRef.current) {
        setSelectedFileHistoryId(null);
      }
      return;
    }
    const exists = selectedFileHistoryId
      ? fileHistoryEntries.some(entry => entry.id === selectedFileHistoryId)
      : false;
    if (!selectedFileHistoryId && !userFileHistorySelectionRef.current) {
      setSelectedFileHistoryId(fileHistoryEntries[0].id);
      return;
    }
    if (selectedFileHistoryId && !exists) {
      setSelectedFileHistoryId(fileHistoryEntries[0].id);
    }
  }, [fileHistoryEntries, selectedFileHistoryId, streamId]);

  const selectedHistoryIndex = useMemo(() => {
    if (!selectedFileHistoryId) {
      return -1;
    }
    return fileHistoryEntries.findIndex(entry => entry.id === selectedFileHistoryId);
  }, [fileHistoryEntries, selectedFileHistoryId]);

  const activeFileHistoryEntry = useMemo(() => {
    if (selectedHistoryIndex < 0) {
      return null;
    }
    return fileHistoryEntries[selectedHistoryIndex] ?? null;
  }, [fileHistoryEntries, selectedHistoryIndex]);

  const previousFileHistoryEntry = useMemo(() => {
    if (selectedHistoryIndex < 0) {
      return null;
    }
    // Array is sorted ascending by updatedAt (oldest first), so the "before" state
    // is at a lower index (selectedHistoryIndex - 1), not a higher one
    return fileHistoryEntries[selectedHistoryIndex - 1] ?? null;
  }, [fileHistoryEntries, selectedHistoryIndex]);

  const historyFilePath = extractHistoryFilePath(activeFileHistoryEntry);
  const filePreviewText = activeFileHistoryEntry?.snapshotText ?? streamMediaText;
  const filePreviewFormat = activeFileHistoryEntry?.snapshotFormat ?? assetFormat;
  const filePreviewStatusMessage = activeFileHistoryEntry
    ? buildHistoryStatusMessage(activeFileHistoryEntry, formatRelativeTime)
    : assetStatusMessage;
  const filePreviewPath = historyFilePath ?? assetFilePath;

  // Try to get diff from diffText, or generate it from beforeSnapshot + snapshotText
  const fileHistoryDiffText = useMemo(() => {
    if (!activeFileHistoryEntry) {
      return null;
    }

    // If we already have a diffText, use it
    if (activeFileHistoryEntry.diffText) {
      return activeFileHistoryEntry.diffText;
    }

    // Otherwise, try to generate diff from beforeSnapshot and snapshotText
    if (activeFileHistoryEntry.beforeSnapshot && activeFileHistoryEntry.snapshotText) {
      return generateUnifiedDiff(
        activeFileHistoryEntry.beforeSnapshot,
        activeFileHistoryEntry.snapshotText,
        filePreviewPath ?? 'file'
      );
    }

    return null;
  }, [activeFileHistoryEntry, filePreviewPath]);

  const isFileHistoryViewActive = Boolean(activeFileHistoryEntry);
  const hasComparisonView = Boolean(isFileHistoryViewActive && previousFileHistoryEntry);
  const previousFilePreviewText = previousFileHistoryEntry?.snapshotText ?? streamMediaText;
  const previousFilePreviewFormat = previousFileHistoryEntry?.snapshotFormat ?? assetFormat;
  const previousFilePreviewPath = extractHistoryFilePath(previousFileHistoryEntry) ?? assetFilePath;
  const previousFilePreviewStatusMessage = previousFileHistoryEntry
    ? buildHistoryStatusMessage(previousFileHistoryEntry, formatRelativeTime)
    : null;

  const baseLiveAvailability = useMemo(
    () => isStreamActive && !streamFinished,
    [isStreamActive, streamFinished]
  );

  const liveModeAvailable = useMemo(() => {
    if (!baseLiveAvailability || isSessionPaused) {
      return false;
    }
    if (isAppStream) {
      return true;
    }
    return true;
  }, [baseLiveAvailability, isAppStream, isSessionPaused]);

  const liveModeDisabledReason = useMemo(() => {
    if (!isStreamActive && !streamFinished) {
      return 'Live stream temporarily unavailable.';
    }
    if (isSessionPaused) {
      return 'Session is paused.';
    }
    return null;
  }, [isSessionPaused, isStreamActive, streamFinished]);
  const terminalLiveEnabled = Boolean(owningSessionId);

  const streamRecording = stream.recording ?? null;
  const normalizedTargetStreamId =
    typeof stream.streamId === 'string' && stream.streamId.trim().length > 0
      ? stream.streamId.trim()
      : null;
  const sanitizedTargetStreamId = sanitizeIdentifier(normalizedTargetStreamId);
  const targetStreamKind = normalizeStreamKind(stream.kind) ?? 'other';
  const targetBundleId =
    toNonEmptyString(desktopBundleId) ??
    toNonEmptyString(combinedMetadataRecord?.desktopAppleBundleId) ??
    toNonEmptyString(combinedMetadataRecord?.appBundleId) ??
    toNonEmptyString(combinedMetadataRecord?.bundleId) ??
    null;
  const fallbackRecordingTitle =
    typeof stream.title === 'string' && stream.title.trim().length > 0 ? stream.title : null;

  const recordingCandidates = useMemo(() => {
    const candidates: RecordingCandidate[] = [];
    const baseMetadataRecord =
      mediaMetadata && typeof mediaMetadata === 'object'
        ? (mediaMetadata as Record<string, unknown>)
        : null;
    const mergedMetadataRecord =
      combinedMetadata && typeof combinedMetadata === 'object'
        ? (combinedMetadata as Record<string, unknown>)
        : baseMetadataRecord;

    const defaultRecordingMetadata = buildRecordingMetadata(null, mergedMetadataRecord, {
      streamId: typeof stream.streamId === 'string' ? stream.streamId : null,
      streamSanitizedId: sanitizedTargetStreamId,
      streamKind: liveStreamType,
      streamLabel: typeof stream.title === 'string' ? stream.title : null,
      bundleId: toNonEmptyString(desktopBundleId),
      windowIndex: null,
      windowNumber: null,
    });

    const pushCandidate = (
      path?: string | null,
      thumbnail?: string | null,
      updatedAt?: number,
      durationMs?: number,
      overrideMetadata?: Record<string, unknown> | null
    ) => {
      if (!path || typeof path !== 'string' || path.trim().length === 0) {
        return;
      }
      const metadata = buildRecordingMetadata(
        overrideMetadata,
        mergedMetadataRecord,
        defaultRecordingMetadata
      );
      candidates.push({
        path,
        thumbnail: thumbnail ?? null,
        updatedAt,
        durationMs,
        ...metadata,
      });
    };

    if (streamRecording?.current?.src) {
      pushCandidate(
        streamRecording.current.src,
        streamRecording.current.thumbnail ?? null,
        streamRecording.current.updatedAt,
        streamRecording.current.durationMs,
        null
      );
    } else {
      pushCandidate(
        stream.recordingPath,
        stream.thumbnailPath,
        stream.lastUpdatedAt,
        undefined,
        null
      );
    }

    if (Array.isArray(streamRecording?.history)) {
      for (const asset of streamRecording!.history) {
        pushCandidate(asset.src, asset.thumbnail ?? null, asset.updatedAt, asset.durationMs, null);
      }
    }

    if (baseMetadataRecord) {
      pushCandidate(
        typeof baseMetadataRecord.recordingPath === 'string'
          ? (baseMetadataRecord.recordingPath as string)
          : undefined,
        typeof baseMetadataRecord.thumbnailPath === 'string'
          ? (baseMetadataRecord.thumbnailPath as string)
          : undefined,
        typeof baseMetadataRecord.recordingUpdatedAt === 'number'
          ? (baseMetadataRecord.recordingUpdatedAt as number)
          : undefined,
        typeof baseMetadataRecord.recordingDurationMs === 'number'
          ? (baseMetadataRecord.recordingDurationMs as number)
          : typeof baseMetadataRecord.durationMs === 'number'
            ? (baseMetadataRecord.durationMs as number)
            : typeof baseMetadataRecord.durationSeconds === 'number'
              ? (baseMetadataRecord.durationSeconds as number) * 1000
              : undefined,
        baseMetadataRecord
      );
    }

    if (stream.media && (stream.media.kind === 'image' || stream.media.kind === 'video')) {
      const mediaSrc = typeof stream.media.src === 'string' ? stream.media.src : undefined;
      if (mediaSrc) {
        pushCandidate(
          mediaSrc,
          stream.thumbnail && stream.thumbnail.kind === 'image'
            ? (stream.thumbnail.src as string)
            : undefined,
          stream.lastUpdatedAt ?? stream.timestamp?.getTime(),
          undefined,
          mergedMetadataRecord ?? baseMetadataRecord ?? null
        );
      }
    }

    const metadataScreenshotCandidate =
      typeof mergedMetadataRecord?.latestScreenshot === 'string'
        ? (mergedMetadataRecord.latestScreenshot as string)
        : typeof baseMetadataRecord?.latestScreenshot === 'string'
          ? (baseMetadataRecord.latestScreenshot as string)
          : undefined;
    if (metadataScreenshotCandidate) {
      pushCandidate(
        metadataScreenshotCandidate,
        typeof mergedMetadataRecord?.latestScreenshotThumbnail === 'string'
          ? (mergedMetadataRecord.latestScreenshotThumbnail as string)
          : typeof baseMetadataRecord?.latestScreenshotThumbnail === 'string'
            ? (baseMetadataRecord.latestScreenshotThumbnail as string)
            : undefined,
        typeof mergedMetadataRecord?.latestScreenshotUpdatedAt === 'number'
          ? (mergedMetadataRecord.latestScreenshotUpdatedAt as number)
          : typeof baseMetadataRecord?.latestScreenshotUpdatedAt === 'number'
            ? (baseMetadataRecord.latestScreenshotUpdatedAt as number)
            : undefined,
        undefined,
        mergedMetadataRecord ?? baseMetadataRecord ?? null
      );
    }

    const previewFrameCandidate =
      typeof mergedMetadataRecord?.previewFramePath === 'string'
        ? (mergedMetadataRecord.previewFramePath as string)
        : typeof baseMetadataRecord?.previewFramePath === 'string'
          ? (baseMetadataRecord.previewFramePath as string)
          : undefined;
    if (previewFrameCandidate) {
      pushCandidate(
        previewFrameCandidate,
        typeof mergedMetadataRecord?.previewFrameThumbnail === 'string'
          ? (mergedMetadataRecord.previewFrameThumbnail as string)
          : typeof baseMetadataRecord?.previewFrameThumbnail === 'string'
            ? (baseMetadataRecord.previewFrameThumbnail as string)
            : undefined,
        typeof mergedMetadataRecord?.previewCapturedAt === 'number'
          ? (mergedMetadataRecord.previewCapturedAt as number)
          : typeof baseMetadataRecord?.previewCapturedAt === 'number'
            ? (baseMetadataRecord.previewCapturedAt as number)
            : undefined,
        undefined,
        mergedMetadataRecord ?? baseMetadataRecord ?? null
      );
    }

    if (baseMetadataRecord && Array.isArray(baseMetadataRecord.recordingHistory)) {
      for (const item of baseMetadataRecord.recordingHistory as Array<Record<string, unknown>>) {
        pushCandidate(
          typeof item?.recordingPath === 'string' ? (item.recordingPath as string) : undefined,
          typeof item?.thumbnailPath === 'string' ? (item.thumbnailPath as string) : undefined,
          typeof item?.updatedAt === 'number' ? (item.updatedAt as number) : undefined,
          typeof item?.durationMs === 'number'
            ? (item.durationMs as number)
            : typeof item?.durationSeconds === 'number'
              ? (item.durationSeconds as number) * 1000
              : undefined,
          item
        );
      }
    }

    return candidates;
  }, [
    combinedMetadata,
    combinedMetadataRecord,
    liveStreamType,
    mediaMetadata,
    stream.lastUpdatedAt,
    stream.recordingPath,
    stream.streamId,
    stream.thumbnailPath,
    stream.title,
    streamRecording,
  ]);

  const recordingOptions = useMemo(() => {
    const candidateOptions: RecordingOption[] = [];

    for (const candidate of recordingCandidates) {
      if (!candidate.path) {
        continue;
      }
      if (
        !isRecordingCandidateRelevant(
          candidate,
          normalizedTargetStreamId,
          targetStreamKind,
          targetBundleId,
          sanitizedTargetStreamId
        )
      ) {
        continue;
      }

      const resolvedSrc = resolveSessionAssetSrc([candidate.path]) ?? candidate.path;
      const resolvedThumb = candidate.thumbnail
        ? (resolveSessionAssetSrc([candidate.thumbnail]) ?? candidate.thumbnail)
        : null;
      const { displayLabel, badgeLabel } = formatRecordingLabels(candidate, fallbackRecordingTitle);

      candidateOptions.push({
        id: candidate.path,
        src: resolvedSrc,
        thumbnail: resolvedThumb,
        updatedAt: candidate.updatedAt,
        durationMs: candidate.durationMs,
        displayLabel,
        badgeLabel,
        path: candidate.path,
        streamId: candidate.streamId ?? null,
        streamKind: candidate.streamKind ?? null,
        streamLabel: candidate.streamLabel ?? null,
        bundleId: candidate.bundleId ?? null,
        windowIndex: candidate.windowIndex ?? null,
        windowNumber: candidate.windowNumber ?? null,
        streamSanitizedId: candidate.streamSanitizedId ?? null,
        turnIndex: candidate.turnIndex ?? null,
      });
    }

    const pathSeen = new Set<string>();
    const turnSelections = new Map<number, RecordingOption>();
    const deduped: RecordingOption[] = [];

    for (const option of candidateOptions) {
      if (!option.path || pathSeen.has(option.path)) {
        continue;
      }

      if (typeof option.turnIndex === 'number') {
        const existing = turnSelections.get(option.turnIndex);
        const existingScore = existing ? (existing.updatedAt ?? 0) : -Infinity;
        const candidateScore = option.updatedAt ?? 0;
        const preferCandidate =
          candidateScore > existingScore ||
          (candidateScore === existingScore && option.path.includes(sanitizedTargetStreamId ?? ''));

        if (preferCandidate) {
          turnSelections.set(option.turnIndex, option);
        }
      } else if (!pathSeen.has(option.path)) {
        pathSeen.add(option.path);
        deduped.push(option);
      }
    }

    turnSelections.forEach(option => {
      if (option.path && !pathSeen.has(option.path)) {
        pathSeen.add(option.path);
        deduped.push(option);
      }
    });

    deduped.sort((a, b) => {
      if (
        typeof a.turnIndex === 'number' &&
        typeof b.turnIndex === 'number' &&
        a.turnIndex !== b.turnIndex
      ) {
        return a.turnIndex - b.turnIndex;
      }
      const aTime = a.updatedAt ?? 0;
      const bTime = b.updatedAt ?? 0;
      return bTime - aTime;
    });

    return deduped;
  }, [
    fallbackRecordingTitle,
    normalizedTargetStreamId,
    recordingCandidates,
    sanitizedTargetStreamId,
    targetBundleId,
    targetStreamKind,
  ]);

  const recordingAvailable = recordingOptions.length > 0;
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

    const defaultRecordingId =
      recordingOptions.length > 0
        ? (recordingOptions[recordingOptions.length - 1]?.id ?? null)
        : null;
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

    const shouldAutoSelectRecording =
      (!liveModeAvailable || streamFinished || isSessionPaused) &&
      !userRecordingSelectionRef.current;

    if (
      shouldAutoSelectRecording &&
      defaultRecordingId &&
      selectedRecordingId !== defaultRecordingId
    ) {
      userRecordingSelectionRef.current = false;
      setSelectedRecordingId(defaultRecordingId);
      return;
    }

    const shouldFallbackToLive =
      liveModeAvailable &&
      !streamFinished &&
      !isSessionPaused &&
      !userRecordingSelectionRef.current;

    if (shouldFallbackToLive && selectedRecordingId !== null) {
      setSelectedRecordingId(null);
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
    userRecordingSelectionRef.current = false;
    setSelectedRecordingId(null);
    setRecordingCacheBust(null);
  }, [stream.streamId]);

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
  const showFileHistoryTimeline = stream.kind === 'file' && fileHistoryEntries.length > 0;

  const canInteract = isInteractiveStream && liveModeAvailable && interactionModeEnabled;
  const pointerInteractionsActive = pointerInteractionsEnabled && canInteract;
  const mediaContainerScrollClass = pointerInteractionsActive ? 'overflow-hidden' : 'overflow-auto';

  const disableTextButton =
    !supportsTyping || !interactionModeEnabled || isSendingText || !liveModeAvailable;
  const textInteractionTitle = interactionDisabledReason
    ? interactionDisabledReason
    : !liveModeAvailable
      ? (liveModeDisabledReason ?? 'Live stream is no longer available.')
      : !interactionModeEnabled
        ? 'Enable interaction mode first'
        : !supportsTyping
          ? 'This stream does not support text input.'
          : isSendingText
            ? 'Sending text to the stream…'
            : isDesktopStream
              ? 'Send keyboard input to the application'
              : 'Send keyboard input to the browser';

  const showBrowserNavigationBar = isBrowserVideoStream && interactionModeEnabled;

  const isNavigateActionDisabled =
    !showBrowserNavigationBar ||
    !canInteract ||
    isNavigating ||
    !isStreamActive ||
    !liveModeAvailable ||
    navigationUrl.trim().length === 0;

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
        console.warn('[ChatLiveStreamWindow] Cannot log interaction: agentId not found');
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
        console.warn('[ChatLiveStreamWindow] Failed to log user interaction:', error);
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

      // Browser interactivity temporarily disabled
      if (isBrowserVideoStream) {
        return;
      }

      if (isDesktopStream) {
        if (!desktopBundleId) {
          return;
        }

        if (!owningSessionId || !streamAgentId) {
          console.warn(
            '[ChatLiveStreamWindow] Missing sessionId or agentId for desktop scroll interaction'
          );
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
                sessionId: owningSessionId,
                agentId: streamAgentId,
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
      streamAgentId,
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

        if (!owningSessionId || !streamAgentId) {
          showError('Desktop session metadata missing—refresh the session and try again.');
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
              sessionId: owningSessionId,
              agentId: streamAgentId,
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
      streamAgentId,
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
      if (!owningSessionId || !streamAgentId) {
        showError('Desktop session metadata missing—refresh the session and try again.');
        return;
      }
      try {
        setIsSendingText(true);
        await api.call({
          method: 'POST',
          path: '/live-stream-interactions/desktop/type',
          body: {
            sessionId: owningSessionId,
            agentId: streamAgentId,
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
    streamAgentId,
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
    setIsExpanded(false);
    onDismiss();
  }, [onClose, onDismiss, streamKey]);

  const handleMinimize = useCallback(() => {
    manualCloseRef.current = true;
    if (!streamKey) {
      return;
    }
    onMinimize(streamKey);
    setIsExpanded(false);
    onDismiss();
  }, [onDismiss, onMinimize, streamKey]);

  const handleDialogClose = useCallback(() => {
    handleMinimize();
  }, [handleMinimize]);

  useEffect(() => {
    manualCloseRef.current = false;
    setIsExpanded(false);
  }, [streamKey]);

  useEffect(() => {
    const sessionId = owningSessionId;
    if (!sessionId) {
      return;
    }

    const shouldEnableBrowserHighFps = isBrowserVideoStream && isStreamActive;
    const shouldEnableDesktopHighFps = isDesktopStream && isStreamActive;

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
          console.warn('[ChatLiveStreamWindow] Failed to adjust browser high FPS setting:', error);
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
          console.warn('[ChatLiveStreamWindow] Failed to adjust desktop high FPS setting:', error);
        }
      }
    };

    void applyHighFpsChanges();
  }, [
    api,
    desktopWindowId,
    isBrowserVideoStream,
    isDesktopStream,
    isStreamActive,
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
              '[ChatLiveStreamWindow] Failed to reset browser high FPS on unmount:',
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
              '[ChatLiveStreamWindow] Failed to reset desktop high FPS on unmount:',
              error
            );
          });
        highFpsStateRef.current.desktop = false;
        activeDesktopWindowIdRef.current = null;
      }
    };
  }, [api, streamKey]);

  const toggleExpanded = useCallback(() => {
    setIsExpanded(previous => !previous);
  }, []);

  const handleExpandFromMedia = useCallback(() => {
    if (pointerInteractionsActive) {
      return;
    }
    setIsExpanded(true);
  }, [pointerInteractionsActive]);

  if (typeof document === 'undefined') {
    return null;
  }

  const lastUpdatedKey = stream.lastUpdatedAt ?? stream.timestamp.getTime();
  const baseHeaderClasses =
    'flex items-start justify-between border-b border-slate-800/70 px-4 py-3 cursor-default select-none rounded-t-2xl';

  const windowClasses = [
    'flex min-h-0 flex-col overflow-hidden rounded-2xl bg-slate-950/95 border border-slate-800/70',
    isExpanded
      ? 'mx-auto h-auto w-full sm:w-auto max-h-[96vh] max-w-screen-xl shadow-[0_40px_120px_rgba(8,15,28,0.75)]'
      : 'h-full w-full flex-1',
  ].join(' ');

  const windowContent = (
    <div className={windowClasses}>
      <div className={baseHeaderClasses}>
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
              aria-label={isExpanded ? 'Exit full screen' : 'Expand stream'}
              onClick={toggleExpanded}
              onPointerDown={event => event.stopPropagation()}
              className={`h-3 w-3 rounded-full transition-transform hover:scale-110 active:scale-95 ${isExpanded ? 'bg-[#1fb14b]' : 'bg-[#27c93f]'}`}
              title={isExpanded ? 'Exit full screen' : 'Expand stream'}
            />
          </div>
          <div className="ml-3 min-w-0">
            <p
              className="truncate-start text-xs font-semibold uppercase tracking-[0.18em] text-slate-200"
              title={headerTitleTooltip ?? undefined}
            >
              <span>{headerDisplayTitle}</span>
            </p>
            <p className="text-[10px] uppercase tracking-[0.14em] text-slate-400">
              {isFileHistoryViewActive ? 'History preview' : 'Live preview'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {!isRemoteChat && liveStreamType === 'browser' ? (
            <button
              type="button"
              onClick={async () => {
                try {
                  // Use agentId prop passed from parent ChatDialog
                  if (!agentId) {
                    console.error('[Configure Credentials] No agentId prop!');
                    showError('No agent found for this session');
                    return;
                  }

                  // Find the agent in the agent store
                  const agent = agents.find(a => a.id === agentId);

                  if (!agent) {
                    console.error('[Configure Credentials] Agent not found in store');
                    showError('Agent configuration not found');
                    return;
                  }

                  // Get browserProfileId from agent's security config
                  // Fallback to no-sandbox profile for root-agent if not configured
                  let browserProfileId = agent.securityConfig?.browserProfileId;
                  if (!browserProfileId && agentId === 'root-agent') {
                    browserProfileId = 'browser-profile-no-sandbox';
                  }

                  if (!browserProfileId) {
                    console.error('[Configure Credentials] No browserProfileId in security config');
                    showError('No browser profile configured for this agent');
                    return;
                  }

                  // Get the current stream URL (from liveEntry or stream)
                  const streamUrl = liveEntry?.url || stream.url || 'about:blank';

                  // Launch browser profile without forking (so credentials persist)
                  const response = await api.call({
                    method: 'POST',
                    path: '/browser-profiles/:profileId/launch',
                    params: { profileId: browserProfileId },
                    body: {
                      headless: false,
                      url: streamUrl, // Open at the same URL as the current stream
                      forkProfile: false, // Use source profile directly for credential configuration
                    },
                  });

                  if (response.success) {
                    showSuccess('Browser profile opened for credential configuration');
                  } else {
                    const errorMessage = response.error || 'Failed to launch browser profile.';
                    console.error('[Configure Credentials] API error:', errorMessage);
                    showError(errorMessage);
                  }
                } catch (error) {
                  console.error('[Configure Credentials] Error:', error);
                  showError('Failed to launch browser profile');
                }
              }}
              className="inline-flex items-center gap-2 rounded-full border border-slate-600/60 bg-slate-800/70 px-3 py-1.5 text-[11px] font-semibold text-slate-100 shadow-sm transition hover:bg-slate-800/80"
              title="You can login to pages that can be used in future sessions"
            >
              <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z"
                />
              </svg>
              Open Link
            </button>
          ) : null}
        </div>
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
          aria-label={headerTitleTooltip ?? streamLabel}
          tabIndex={pointerInteractionsActive || (supportsTyping && canInteract) ? 0 : -1}
        >
          {isFramePlayback && frames.length > 0 ? (
            <div className="flex h-full w-full flex-col bg-black overflow-hidden">
              {/* Current frame display - full screen fit */}
              <div
                className="relative flex flex-1 items-center justify-center min-h-0"
                onClick={handleExpandFromMedia}
              >
                <img
                  ref={setMediaElementRef as any}
                  src={currentFrameSrc ?? ''}
                  alt={`Frame ${currentFrame?.index ?? 0}`}
                  className="h-full w-full select-none object-contain"
                  draggable={false}
                  onClick={handleExpandFromMedia}
                  onLoad={e => {
                    setFrameImageNaturalSize({
                      width: e.currentTarget.naturalWidth || 0,
                      height: e.currentTarget.naturalHeight || 0,
                    });
                    measureAnnotationLayout();
                  }}
                />
                {currentAction?.coordinates && imageRect
                  ? (() => {
                      const coords = currentAction.coordinates;
                      const bounds = coords.windowBounds ?? null;
                      const refWidth =
                        bounds && typeof bounds.width === 'number' && bounds.width > 0
                          ? bounds.width
                          : frameImageNaturalSize.width || null;
                      const refHeight =
                        bounds && typeof bounds.height === 'number' && bounds.height > 0
                          ? bounds.height
                          : frameImageNaturalSize.height || null;
                      if (!refWidth || !refHeight) {
                        return null;
                      }
                      const offsetX = bounds && typeof bounds.x === 'number' ? bounds.x : 0;
                      const offsetY = bounds && typeof bounds.y === 'number' ? bounds.y : 0;
                      const normX = Math.min(Math.max((coords.x - offsetX) / refWidth, 0), 1);
                      const normY = Math.min(Math.max((coords.y - offsetY) / refHeight, 0), 1);

                      const left = imageRect.offsetX + normX * imageRect.width;
                      const top = imageRect.offsetY + normY * imageRect.height;

                      return (
                        <div
                          className="pointer-events-none absolute h-6 w-6 rounded-full border-4 border-red-500 bg-red-500/30 animate-pulse z-30"
                          style={{
                            left,
                            top,
                            transform: 'translate(-50%, -50%)',
                          }}
                        />
                      );
                    })()
                  : null}
                {currentAction?.description && (
                  <div className="absolute bottom-3 left-3 rounded-md bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 border border-slate-700/60 z-20">
                    {currentAction.description}
                  </div>
                )}
              </div>

              {/* Horizontal scrollable frame thumbnails */}
              <div className="flex-shrink-0 border-t border-slate-700 bg-slate-900">
                {/* Frame filter toggle */}
                <div className="flex items-center justify-between px-3 py-2 border-b border-slate-700/50">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-400">
                      {filteredFrames.length} of {frames.length} frames
                    </span>
                  </div>
                  <button
                    onClick={() => setShowAllFrames(!showAllFrames)}
                    className="flex items-center gap-2 px-2 py-1 text-xs rounded hover:bg-slate-800 transition-colors"
                    title={
                      showAllFrames ? 'Show only frames with tool annotations' : 'Show all frames'
                    }
                  >
                    <div
                      className={`w-3 h-3 rounded border ${
                        showAllFrames ? 'bg-blue-500 border-blue-500' : 'border-slate-500'
                      }`}
                    >
                      {showAllFrames && (
                        <svg className="w-full h-full text-white" viewBox="0 0 12 12" fill="none">
                          <path
                            d="M2 6L5 9L10 3"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      )}
                    </div>
                    <span className="text-slate-300">Show All Frames</span>
                  </button>
                </div>
                <div
                  ref={frameStripRef}
                  onScroll={handleFrameStripScroll}
                  className="flex gap-2 overflow-x-auto p-3 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-slate-900"
                >
                  {filteredFrames.map((frame, idx) => {
                    const frameSrc = resolveSessionAssetSrc([frame.path]);
                    const isActive = idx === currentFrameIndex;

                    // Get action for this frame from the map (only shows on closest frame)
                    const originalFrameIndex = frames.findIndex(f => f === frame);
                    const frameAction = frameToActionMap.get(originalFrameIndex);

                    // Format timestamp as HH:MM:SS.mmm
                    const formatTimestamp = (ts: number) => {
                      const date = new Date(ts);
                      const hours = String(date.getHours()).padStart(2, '0');
                      const minutes = String(date.getMinutes()).padStart(2, '0');
                      const seconds = String(date.getSeconds()).padStart(2, '0');
                      const ms = String(date.getMilliseconds()).padStart(3, '0')[0]; // First digit only
                      return `${hours}:${minutes}:${seconds}.${ms}`;
                    };

                    return (
                      <div
                        key={idx}
                        onClick={() => setCurrentFrameIndex(idx)}
                        className={`flex-shrink-0 cursor-pointer transition-all ${
                          isActive
                            ? 'ring-2 ring-sky-500 scale-105'
                            : 'opacity-60 hover:opacity-100 hover:scale-105'
                        }`}
                      >
                        {/* Timestamp above thumbnail */}
                        <div className="text-center text-[9px] text-slate-400 mb-0.5 font-mono">
                          {formatTimestamp(frame.timestamp)}
                        </div>
                        <div
                          className="relative"
                          style={{ width: 128, height: 80 }}
                          data-frame-index={originalFrameIndex}
                        >
                          <img
                            src={frameSrc ?? ''}
                            alt={`Frame ${idx + 1}`}
                            className="h-20 w-32 object-contain rounded border border-slate-700 bg-black"
                            draggable={false}
                            onLoad={e => {
                              if (frameAction && (frameAction as any).coordinates) {
                                const img = e.currentTarget;
                                img.setAttribute('data-natural-width', String(img.naturalWidth));
                                img.setAttribute('data-natural-height', String(img.naturalHeight));
                                thumbnailSizeMap.current.set(originalFrameIndex, {
                                  naturalWidth: img.naturalWidth,
                                  naturalHeight: img.naturalHeight,
                                });
                                setThumbnailSizeVersion(v => v + 1);
                              }
                            }}
                          />
                          {frameAction &&
                          (frameAction as any).coordinates?.x !== undefined &&
                          (frameAction as any).coordinates?.y !== undefined ? (
                            <div
                              className="absolute w-3 h-3 -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                              style={(() => {
                                const coords = (frameAction as any).coordinates;
                                const bounds = coords.windowBounds ?? coords.bounds ?? null;
                                const natural = thumbnailSizeMap.current.get(originalFrameIndex);
                                const refWidth =
                                  (bounds && bounds.width) ||
                                  (natural && natural.naturalWidth) ||
                                  1280;
                                const refHeight =
                                  (bounds && bounds.height) ||
                                  (natural && natural.naturalHeight) ||
                                  720;
                                const normX = Math.min(
                                  Math.max((coords.x - (bounds?.x ?? 0)) / refWidth, 0),
                                  1
                                );
                                const normY = Math.min(
                                  Math.max((coords.y - (bounds?.y ?? 0)) / refHeight, 0),
                                  1
                                );
                                const containerW = 128;
                                const containerH = 80;
                                const aspect =
                                  natural && natural.naturalWidth > 0 && natural.naturalHeight > 0
                                    ? natural.naturalWidth / natural.naturalHeight
                                    : refWidth / refHeight;
                                const containerAspect = containerW / containerH;
                                const renderW =
                                  aspect > containerAspect ? containerW : containerH * aspect;
                                const renderH =
                                  aspect > containerAspect ? containerW / aspect : containerH;
                                const offsetX = (containerW - renderW) / 2;
                                const offsetY = (containerH - renderH) / 2;

                                return {
                                  left: offsetX + normX * renderW,
                                  top: offsetY + normY * renderH,
                                };
                              })()}
                            >
                              <div className="absolute inset-0 animate-ping rounded-full bg-red-600 opacity-70" />
                              <div className="absolute inset-0 rounded-full bg-red-600/40 ring-2 ring-red-500" />
                              <div className="absolute inset-0 flex items-center justify-center">
                                <div className="h-1 w-1 rounded-full bg-red-600 ring-1 ring-white" />
                              </div>
                            </div>
                          ) : null}
                        </div>
                        {/* Action description below thumbnail */}
                        {frameAction ? (
                          <div
                            className="text-center text-[9px] text-sky-400 mt-0.5 px-1 truncate max-w-[128px] cursor-pointer hover:text-sky-300 hover:underline"
                            onClick={e => {
                              e.stopPropagation();
                              // TODO: Open tool execution dialog
                            }}
                            title="Click to view tool execution details"
                          >
                            {((frameAction as any).description as string)?.replace(
                              /^(Click|Navigate|Scroll|Type):\s*/i,
                              ''
                            ) || (frameAction as any).description}
                          </div>
                        ) : (
                          <div className="h-[14px]" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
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
            annotationBox ? (
              <div className="relative flex h-full w-full items-center justify-center">
                <img
                  ref={setMediaElementRef as any}
                  src={streamMedia.src}
                  alt={annotationLabel}
                  className={`max-h-full max-w-full select-none object-contain transition-opacity duration-150 ${pointerInteractionsActive ? '' : 'cursor-zoom-in'}`}
                  draggable={false}
                  onClick={handleExpandFromMedia}
                />
                {(() => {
                  const layout = annotationLayout;
                  const hasValidLayout = layout.imageWidth > 0 && layout.imageHeight > 0;
                  const box = annotationBox as NonNullable<typeof annotationBox>;
                  const defaultStyle = {
                    left: `${box.minX * 100}%`,
                    top: `${box.minY * 100}%`,
                    width: `${box.width * 100}%`,
                    height: `${box.height * 100}%`,
                  };
                  const computedStyle = hasValidLayout
                    ? {
                        left: `${layout.offsetX + box.minX * layout.imageWidth}px`,
                        top: `${layout.offsetY + box.minY * layout.imageHeight}px`,
                        width: `${box.width * layout.imageWidth}px`,
                        height: `${box.height * layout.imageHeight}px`,
                      }
                    : defaultStyle;
                  return (
                    <div
                      className="pointer-events-none absolute border-[4px] border-amber-400/90 bg-amber-200/15 shadow-[0_0_25px_rgba(245,179,66,0.45)]"
                      style={{
                        ...computedStyle,
                        zIndex: 30,
                      }}
                    >
                      <span className="absolute -top-8 left-0 rounded bg-amber-400 px-3 py-1 text-[12px] font-semibold uppercase tracking-wide text-slate-900 shadow-lg">
                        {annotationLabel}
                      </span>
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="flex h-full w-full items-center justify-center p-4">
                <div className="relative max-h-full max-w-full">
                  <img
                    ref={setMediaElementRef as any}
                    src={streamMedia.src}
                    alt={streamMedia.label ?? stream.title ?? 'Live stream preview'}
                    className={`max-h-full max-w-full select-none object-contain transition-opacity duration-150 ${pointerInteractionsActive ? '' : 'cursor-zoom-in'}`}
                    draggable={false}
                    onClick={handleExpandFromMedia}
                  />
                  {/* Click location marker for main preview */}
                  {(() => {
                    const layout = annotationLayout;
                    const hasValidLayout = layout.imageWidth > 0 && layout.imageHeight > 0;
                    const coords = currentAction?.coordinates;
                    const bounds =
                      coords?.windowBounds ??
                      coords?.bounds ??
                      viewportBounds ??
                      (hasValidLayout
                        ? { x: 0, y: 0, width: layout.imageWidth, height: layout.imageHeight }
                        : null);
                    const normalizedFromAction =
                      coords &&
                      bounds &&
                      typeof coords.x === 'number' &&
                      typeof coords.y === 'number' &&
                      typeof bounds.width === 'number' &&
                      typeof bounds.height === 'number' &&
                      bounds.width > 0 &&
                      bounds.height > 0
                        ? {
                            x: Math.min(
                              Math.max((coords.x - (bounds.x || 0)) / bounds.width, 0),
                              1
                            ),
                            y: Math.min(
                              Math.max((coords.y - (bounds.y || 0)) / bounds.height, 0),
                              1
                            ),
                          }
                        : null;
                    const markerFromAnnotation = null;
                    const markerFromAction =
                      normalizedFromAction && hasValidLayout
                        ? {
                            left: layout.offsetX + normalizedFromAction.x * layout.imageWidth,
                            top: layout.offsetY + normalizedFromAction.y * layout.imageHeight,
                            unit: 'px' as const,
                          }
                        : normalizedFromAction
                          ? {
                              left: normalizedFromAction.x * 100,
                              top: normalizedFromAction.y * 100,
                              unit: '%' as const,
                            }
                          : null;
                    const marker = markerFromAnnotation ?? markerFromAction;
                    if (!marker) {
                      return null;
                    }
                    const style =
                      marker.unit === 'px'
                        ? { left: `${marker.left}px`, top: `${marker.top}px` }
                        : { left: `${marker.left}%`, top: `${marker.top}%` };
                    return (
                      <div
                        className="pointer-events-none absolute h-8 w-8 -translate-x-1/2 -translate-y-1/2"
                        style={style}
                      >
                        <div className="absolute inset-0 animate-ping rounded-full bg-red-600 opacity-70" />
                        <div className="absolute inset-0 rounded-full bg-red-600/40 ring-2 ring-red-500" />
                        <div className="absolute inset-0 flex items-center justify-center">
                          <div className="h-5 w-0.5 bg-red-600" />
                        </div>
                        <div className="absolute inset-0 flex items-center justify-center">
                          <div className="h-0.5 w-5 bg-red-600" />
                        </div>
                        <div className="absolute inset-0 flex items-center justify-center">
                          <div className="h-2 w-2 rounded-full bg-red-600 ring-2 ring-white shadow-lg" />
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            )
          ) : isTerminalStream ? (
            owningSessionId ? (
              <div className="relative flex h-full min-h-0 flex-col overflow-hidden">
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
                  isLive={terminalLiveEnabled}
                  initialContent={terminalSnapshotText}
                />
                {!liveModeAvailable && !hasTerminalSnapshot && liveModeDisabledReason ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center border border-dashed border-slate-700 bg-slate-900/80 px-4 text-center text-sm font-semibold text-slate-200">
                    {liveModeDisabledReason}
                  </div>
                ) : null}
              </div>
            ) : hasTerminalSnapshot ? (
              <div className="flex h-full min-h-0 flex-col overflow-hidden">
                <TerminalStreamView
                  content={terminalSnapshotText}
                  className="h-full"
                  variant="full"
                  title={stream.title ?? 'Terminal'}
                  showHeader={false}
                  streamId={streamId}
                  interactive={false}
                />
              </div>
            ) : (
              <div className="flex h-full items-center justify-center border border-dashed border-slate-700 bg-slate-900/70 px-4 text-center text-sm text-slate-400">
                Terminal view unavailable.
              </div>
            )
          ) : streamMedia?.kind === 'text' ? (
            stream.kind === 'file' ? (
              <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden">
                {isFileHistoryViewActive && activeFileHistoryEntry ? (
                  <div className="flex items-center justify-between rounded-2xl border border-slate-800/70 bg-slate-950/70 px-4 py-2 text-[12px] text-slate-200">
                    <span className="font-semibold text-slate-100">
                      {activeFileHistoryEntry.summary}
                    </span>
                    <span className="text-slate-400">
                      Changed {formatRelativeTime(activeFileHistoryEntry.updatedAt)}
                    </span>
                  </div>
                ) : null}
                {fileHistoryDiffText ? (
                  <SplitDiffPreview diffText={fileHistoryDiffText} className="flex-1" />
                ) : hasComparisonView ? (
                  <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden rounded-2xl md:grid-cols-2">
                    <div className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-800/60 bg-slate-950/40">
                      <div className="flex items-center justify-between border-b border-slate-800/60 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-300">
                        <span>Before</span>
                        {previousFileHistoryEntry?.updatedAt ? (
                          <span className="text-[10px] font-normal normal-case text-slate-500">
                            {formatRelativeTime(previousFileHistoryEntry.updatedAt)}
                          </span>
                        ) : null}
                      </div>
                      <FileTextPreview
                        text={previousFilePreviewText}
                        format={previousFilePreviewFormat}
                        filePath={previousFilePreviewPath}
                        statusMessage={
                          previousFilePreviewStatusMessage ?? 'Previous state of the file.'
                        }
                        fallbackLabel={headerDisplayTitle}
                      />
                    </div>
                    <div className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-800/60 bg-slate-950/40">
                      <div className="flex items-center justify-between border-b border-slate-800/60 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-emerald-300">
                        <span>After</span>
                        {activeFileHistoryEntry?.updatedAt ? (
                          <span className="text-[10px] font-normal normal-case text-slate-500">
                            {formatRelativeTime(activeFileHistoryEntry.updatedAt)}
                          </span>
                        ) : null}
                      </div>
                      <FileTextPreview
                        text={filePreviewText}
                        format={filePreviewFormat}
                        filePath={filePreviewPath}
                        statusMessage={filePreviewStatusMessage}
                        fallbackLabel={headerDisplayTitle}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <FileTextPreview
                      text={filePreviewText}
                      format={filePreviewFormat}
                      filePath={filePreviewPath}
                      statusMessage={filePreviewStatusMessage}
                      fallbackLabel={headerDisplayTitle}
                    />
                  </div>
                )}
              </div>
            ) : streamMedia?.format === 'plain' ? (
              // For plain text streams that are running (loading), show a loading spinner instead of text
              isStreamActive ? (
                <div className="flex h-full w-full items-center justify-center">
                  <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
                </div>
              ) : (
                // For ended streams, render terminal view for any content
                <div className="flex h-full min-h-0 flex-col overflow-hidden">
                  <TerminalStreamView
                    content={stripTruncationNotice(streamMedia.text ?? '')}
                    className="h-full"
                    variant="full"
                    title={stream.title ?? 'Terminal'}
                    showHeader={false}
                    streamId={streamId}
                    interactive={false}
                  />
                </div>
              )
            ) : (
              <div className="flex h-full min-h-0 flex-col overflow-hidden">
                <TerminalStreamView
                  content={stripTruncationNotice(streamMedia.text ?? '')}
                  className="h-full"
                  variant="full"
                  title={stream.title ?? 'Terminal'}
                  showHeader={false}
                  streamId={streamId}
                  interactive={false}
                />
              </div>
            )
          ) : isStreamActive ? (
            // Show loading spinner for active streams without media
            <div className="flex h-full w-full items-center justify-center">
              <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
            </div>
          ) : (
            <div className="flex h-full items-center justify-center border border-dashed border-slate-700 bg-slate-900/70 px-4 text-center text-sm font-semibold text-slate-200">
              {liveModeAvailable
                ? 'Stream preview is not available.'
                : (liveModeDisabledReason ?? 'Stream preview is not available.')}
            </div>
          )}

          {pointerInteractionsActive && isInteracting ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/30">
              <Loader2 className="h-6 w-6 animate-spin text-slate-100" />
            </div>
          ) : null}
        </div>

        {showFileHistoryTimeline ? (
          <div className="border-t border-slate-800/70 bg-slate-900/80 px-4 py-3">
            <div className="mb-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-500">
                History
              </span>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1 pr-1">
              {fileHistoryEntries.map(entry => {
                const isSelected =
                  isFileHistoryViewActive && activeFileHistoryEntry?.id === entry.id;
                const operationLabel = formatHistoryOperationLabel(entry.operation);
                const operationStyle = getHistoryOperationStyle(entry.operation);
                const snippet = buildHistorySnippet(entry);
                const diffStats = extractDiffStats(entry.diffText);

                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => {
                      userFileHistorySelectionRef.current = true;
                      setSelectedFileHistoryId(entry.id);
                    }}
                    className={`group flex min-w-[180px] max-w-[220px] flex-col overflow-hidden rounded-lg border text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                      isSelected
                        ? 'border-sky-400/70 bg-sky-500/10 shadow-[0_0_12px_rgba(56,189,248,0.15)]'
                        : 'border-slate-700/50 bg-slate-900/60 hover:border-slate-600/70 hover:bg-slate-800/60'
                    }`}
                    title={entry.summary}
                  >
                    <div className="flex flex-col gap-1.5 px-3 py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        {operationLabel ? (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${operationStyle}`}
                          >
                            {operationLabel}
                          </span>
                        ) : null}
                        <span className="text-[9px] text-slate-500 whitespace-nowrap">
                          {formatRelativeTime(entry.updatedAt)}
                        </span>
                      </div>
                      {snippet ? (
                        <div className="rounded bg-slate-950/80 px-2 py-1.5 border border-slate-800/50">
                          <pre className="line-clamp-3 whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed">
                            {formatDiffSnippet(snippet)}
                          </pre>
                        </div>
                      ) : null}
                      {diffStats ? (
                        <div className="flex items-center gap-2 text-[9px]">
                          {diffStats.added > 0 ? (
                            <span className="text-emerald-400">+{diffStats.added}</span>
                          ) : null}
                          {diffStats.removed > 0 ? (
                            <span className="text-rose-400">−{diffStats.removed}</span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  userFileHistorySelectionRef.current = true;
                  setSelectedFileHistoryId(null);
                }}
                className={`group flex min-w-[180px] max-w-[220px] flex-col overflow-hidden rounded-lg border text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                  isFileHistoryViewActive
                    ? 'border-slate-700/50 bg-slate-900/60 text-slate-300 hover:border-slate-600/70 hover:bg-slate-800/60'
                    : 'border-emerald-500/50 bg-emerald-500/10 text-emerald-100 shadow-[0_0_12px_rgba(16,185,129,0.15)]'
                }`}
              >
                <div className="flex flex-col gap-1.5 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                        isFileHistoryViewActive
                          ? 'bg-slate-700/60 text-slate-300'
                          : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      }`}
                    >
                      Latest
                    </span>
                  </div>
                  {streamMediaText ? (
                    <div className="rounded bg-slate-950/80 px-2 py-1.5 border border-slate-800/50">
                      <pre className="line-clamp-3 whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed">
                        {streamMediaText.split('\n').slice(0, 3).join('\n').trim() || '(empty)'}
                      </pre>
                    </div>
                  ) : null}
                </div>
              </button>
            </div>
          </div>
        ) : null}

        {isAnnotationStream && annotationText ? (
          <div className="border-t border-slate-800/70 bg-slate-900/70 px-4 py-3 text-sm text-slate-100">
            {annotationText}
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-4 border-t border-slate-800/70 px-4 py-2 text-[11px] text-slate-400">
          <span className="min-w-0 truncate">
            {isAnnotationStream ? annotationLabel : (stream.description ?? 'Live stream preview.')}
          </span>
          {stream.lastUpdatedAt ? (
            <span className="shrink-0 whitespace-nowrap">
              Updated {formatRelativeTime(stream.lastUpdatedAt)}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );

  const dialogClassName = isExpanded
    ? 'max-w-none max-h-none w-full h-full rounded-none border-none shadow-none'
    : 'w-full sm:max-w-4xl lg:max-w-5xl xl:max-w-6xl h-[82vh] rounded-2xl border border-slate-800/70 shadow-[0_40px_120px_rgba(8,15,28,0.6)]';
  const overlayClassName = isExpanded
    ? 'bg-slate-950/90 backdrop-blur-md'
    : 'bg-slate-950/70 backdrop-blur-md';

  // Always use Dialog in remote chat
  // Also use Dialog in desktop when not expanded
  // When expanded in remote chat, center and make fullscreen-style with CSS
  const dialogOverlayPadding =
    isRemoteChat && isExpanded
      ? 'p-4 sm:p-8 items-center justify-center'
      : 'p-3 sm:p-6 items-start justify-end';

  const dialogContentClass =
    isRemoteChat && isExpanded
      ? 'p-0 flex flex-1 h-full items-center justify-center'
      : 'p-0 flex flex-1 h-full justify-end';

  // In desktop app when expanded, use portal to document.body
  if (isExpanded && !isRemoteChat) {
    return ReactDOM.createPortal(
      <div className="fixed inset-0 z-[100050] flex items-center justify-center bg-slate-950/90 backdrop-blur-md p-4 sm:p-8">
        <div className="flex w-full justify-center px-0">
          <div className="w-full max-w-screen-xl">{windowContent}</div>
        </div>
      </div>,
      document.body
    );
  }

  return (
    <Dialog
      isOpen
      onClose={handleDialogClose}
      showCloseButton
      headerContent={null}
      maxWidth="7xl"
      overlayClassName={overlayClassName}
      overlayPaddingClassName={dialogOverlayPadding}
      contentClassName={dialogContentClass}
      className={dialogClassName}
      zIndex={100010}
    >
      <div
        className={
          isRemoteChat && isExpanded
            ? 'flex w-full justify-center'
            : 'flex h-full w-full min-h-0 flex-1 justify-end'
        }
      >
        <div
          className={
            isRemoteChat && isExpanded
              ? 'w-full max-w-screen-xl'
              : 'h-full w-full sm:max-w-4xl lg:max-w-5xl xl:max-w-6xl'
          }
        >
          {windowContent}
        </div>
      </div>
    </Dialog>
  );
}

const buildFileHistorySignature = (entries?: FileStreamHistoryEntry[] | null): string => {
  if (!entries || entries.length === 0) {
    return '';
  }
  return entries
    .map(entry => {
      const id = typeof entry.id === 'string' ? entry.id : '';
      const updatedAt = typeof entry.updatedAt === 'number' ? entry.updatedAt : 0;
      const summary = typeof entry.summary === 'string' ? entry.summary : '';
      return `${id}:${updatedAt}:${summary}`;
    })
    .join('|');
};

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
    fileHistorySignature: buildFileHistorySignature(stream.fileHistory),
  };
};

const areLiveStreamWindowPropsEqual = (
  prev: ChatLiveStreamWindowProps,
  next: ChatLiveStreamWindowProps
) => {
  if (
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
    prevSignature.recordingPath === nextSignature.recordingPath &&
    prevSignature.fileHistorySignature === nextSignature.fileHistorySignature
  );
};

export const ChatLiveStreamWindow = memo(
  ChatLiveStreamWindowComponent,
  areLiveStreamWindowPropsEqual
);
ChatLiveStreamWindow.displayName = 'ChatLiveStreamWindow';

interface FileTextPreviewProps {
  text: string;
  format?: string | null;
  filePath?: string;
  statusMessage?: string | null;
  fallbackLabel?: string;
}

const FileTextPreview = ({
  text,
  format,
  filePath,
  statusMessage,
  fallbackLabel,
}: FileTextPreviewProps) => {
  const sanitizedText = stripTruncationNotice(text);
  const resolvedFormat = format && format !== 'plain' ? format : inferFormatFromPath(filePath);
  const languageLabel = formatLanguageLabel(resolvedFormat);
  const displayLabel = shortenFileDisplayPath(filePath ?? fallbackLabel ?? 'File');

  return (
    <CodePreview
      value={sanitizedText}
      language={resolvedFormat ?? undefined}
      className="flex-1 min-h-0"
      scrollable
      textSize="xxs"
      header={
        <div className="flex items-center justify-between gap-3 bg-slate-950/40 px-4 py-2">
          <div className="min-w-0 flex-1">
            <p
              className="truncate font-mono text-xs text-slate-200"
              title={filePath ?? fallbackLabel ?? undefined}
            >
              {displayLabel}
            </p>
            {statusMessage ? (
              <p className="mt-1 line-clamp-2 text-[11px] text-slate-400">{statusMessage}</p>
            ) : null}
          </div>
          <span className="rounded-full border border-slate-700/70 bg-slate-900/70 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-300">
            {languageLabel}
          </span>
        </div>
      }
    />
  );
};

const isFileHistoryEntry = (value: unknown): value is FileStreamHistoryEntry => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    typeof record.summary === 'string' &&
    typeof record.snapshotText === 'string' &&
    typeof record.updatedAt === 'number'
  );
};

const extractMetadataFileHistory = (
  metadata: Record<string, unknown> | null
): FileStreamHistoryEntry[] => {
  if (!metadata) {
    return [];
  }
  const raw = (metadata as { fileHistory?: unknown }).fileHistory;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter(isFileHistoryEntry) as FileStreamHistoryEntry[];
};

const normalizeFileHistoryEntriesForView = (
  entries: FileStreamHistoryEntry[],
  fallbackIdBase: string
): FileStreamHistoryEntry[] => {
  if (!entries || entries.length === 0) {
    return [];
  }

  const deduped = new Map<string, FileStreamHistoryEntry>();
  entries.forEach((entry, index) => {
    if (!entry) {
      return;
    }

    const normalizedId =
      typeof entry.id === 'string' && entry.id.trim().length > 0
        ? entry.id
        : `${fallbackIdBase || 'file'}-${index}-${entry.updatedAt ?? Date.now()}`;
    const normalizedSummary =
      typeof entry.summary === 'string' && entry.summary.trim().length > 0
        ? entry.summary
        : 'File updated';
    const normalizedSnapshotText = typeof entry.snapshotText === 'string' ? entry.snapshotText : '';
    const normalizedUpdatedAt = typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now();
    const normalizedOperation =
      typeof entry.operation === 'string' && entry.operation.trim().length > 0
        ? entry.operation
        : null;

    const normalizedEntry: FileStreamHistoryEntry = {
      ...entry,
      id: normalizedId,
      summary: normalizedSummary,
      snapshotText: normalizedSnapshotText,
      updatedAt: normalizedUpdatedAt,
      operation: normalizedOperation,
      snapshotFormat: typeof entry.snapshotFormat === 'string' ? entry.snapshotFormat : null,
      beforeSnapshot: typeof entry.beforeSnapshot === 'string' ? entry.beforeSnapshot : null,
      diffText: typeof entry.diffText === 'string' ? entry.diffText : null,
      diffFormat: typeof entry.diffFormat === 'string' ? entry.diffFormat : null,
      metadata: entry.metadata ?? null,
    };

    const existing = deduped.get(normalizedId);
    if (!existing || normalizedEntry.updatedAt > existing.updatedAt) {
      deduped.set(normalizedId, normalizedEntry);
    }
  });

  return Array.from(deduped.values()).sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    return a.id.localeCompare(b.id);
  });
};

const formatHistoryOperation = (operation?: string | null): string => {
  if (!operation) {
    return '';
  }
  return operation
    .split(/[_-]+/g)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

const formatHistoryOperationLabel = (operation?: string | null): string => {
  const formatted = formatHistoryOperation(operation);
  return formatted ? formatted.toUpperCase() : '';
};

const getHistoryOperationStyle = (operation?: string | null): string => {
  if (!operation) {
    return 'bg-slate-700/60 text-slate-300';
  }
  const normalized = operation.toLowerCase();
  if (normalized.includes('create') || normalized.includes('write') || normalized.includes('new')) {
    return 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
  }
  if (normalized.includes('delete') || normalized.includes('remove')) {
    return 'bg-rose-500/20 text-rose-300 border border-rose-500/30';
  }
  if (
    normalized.includes('update') ||
    normalized.includes('edit') ||
    normalized.includes('modify')
  ) {
    return 'bg-amber-500/20 text-amber-300 border border-amber-500/30';
  }
  return 'bg-slate-700/60 text-slate-300';
};

const extractDiffStats = (diffText?: string | null): { added: number; removed: number } | null => {
  if (!diffText || typeof diffText !== 'string') {
    return null;
  }
  const lines = diffText.split('\n');
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added++;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed++;
    }
  }
  if (added === 0 && removed === 0) {
    return null;
  }
  return { added, removed };
};

const formatDiffSnippet = (snippet: string): string => {
  // Colorize diff lines in the snippet for visual clarity
  return snippet
    .split('\n')
    .map(line => {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        return line; // Will be styled by parent
      }
      if (line.startsWith('-') && !line.startsWith('---')) {
        return line; // Will be styled by parent
      }
      return line;
    })
    .join('\n');
};

const buildHistorySnippet = (entry: FileStreamHistoryEntry): string => {
  const hasDiff = typeof entry.diffText === 'string' && entry.diffText.trim().length > 0;

  if (hasDiff) {
    // For diffs, extract only the actual change lines (skip headers like ---, +++, @@)
    const lines = entry.diffText!.split('\n');
    const changeLines: string[] = [];
    for (const line of lines) {
      // Skip diff headers
      if (line.startsWith('---') || line.startsWith('+++') || line.startsWith('@@')) {
        continue;
      }
      // Include added, removed, and context lines
      if (
        line.startsWith('+') ||
        line.startsWith('-') ||
        line.startsWith(' ') ||
        line.length === 0
      ) {
        changeLines.push(line);
        if (changeLines.length >= 4) {
          break;
        }
      }
    }
    return changeLines
      .map(line => line.trimEnd())
      .join('\n')
      .trim();
  }

  // For snapshots without diff, show first few lines
  const source = entry.snapshotText ?? '';
  return source
    .split('\n')
    .slice(0, 3)
    .map(line => line.trimEnd())
    .join('\n')
    .trim();
};

const extractHistoryFilePath = (entry: FileStreamHistoryEntry | null): string | undefined => {
  if (!entry || !entry.metadata || typeof entry.metadata !== 'object') {
    return undefined;
  }
  const record = entry.metadata as Record<string, unknown>;
  if (typeof record.filePath === 'string') {
    return record.filePath;
  }
  if (typeof record.path === 'string') {
    return record.path;
  }
  return undefined;
};

const buildHistoryStatusMessage = (
  entry: FileStreamHistoryEntry,
  formatRelativeTime: (value: number | Date) => string
): string => {
  const operation = formatHistoryOperation(entry.operation);
  const relative = formatRelativeTime(entry.updatedAt);
  if (operation) {
    return `${entry.summary} • ${operation} • ${relative}`;
  }
  return `${entry.summary} • ${relative}`;
};

/**
 * Generates a unified diff from before and after content
 */
const generateUnifiedDiff = (
  beforeContent: string,
  afterContent: string,
  filePath: string
): string => {
  const beforeLines = beforeContent.split('\n');
  const afterLines = afterContent.split('\n');

  // Simple line-by-line comparison
  const diffLines: string[] = [];
  diffLines.push(`--- ${filePath}`);
  diffLines.push(`+++ ${filePath}`);

  let beforeIndex = 0;
  let afterIndex = 0;

  while (beforeIndex < beforeLines.length || afterIndex < afterLines.length) {
    // Find next difference
    const contextStart = beforeIndex;
    while (
      beforeIndex < beforeLines.length &&
      afterIndex < afterLines.length &&
      beforeLines[beforeIndex] === afterLines[afterIndex]
    ) {
      beforeIndex++;
      afterIndex++;
    }

    // If we found a difference, output it
    if (beforeIndex < beforeLines.length || afterIndex < afterLines.length) {
      const contextBefore = Math.max(0, beforeIndex - 3);
      const contextAfter = contextStart;

      // Calculate the range
      const beforeStart = contextBefore + 1;
      const beforeCount = Math.min(
        beforeLines.length - contextBefore,
        beforeIndex - contextBefore + 10
      );
      const afterStart = contextBefore + 1;
      const afterCount = Math.min(
        afterLines.length - contextBefore,
        afterIndex - contextBefore + 10
      );

      diffLines.push(`@@ -${beforeStart},${beforeCount} +${afterStart},${afterCount} @@`);

      // Add context before
      for (let i = contextBefore; i < beforeIndex && i < beforeLines.length; i++) {
        diffLines.push(` ${beforeLines[i]}`);
      }

      // Add removed lines
      let removedCount = 0;
      while (
        beforeIndex < beforeLines.length &&
        (afterIndex >= afterLines.length || beforeLines[beforeIndex] !== afterLines[afterIndex]) &&
        removedCount < 100
      ) {
        diffLines.push(`-${beforeLines[beforeIndex]}`);
        beforeIndex++;
        removedCount++;
      }

      // Add added lines
      let addedCount = 0;
      while (
        afterIndex < afterLines.length &&
        (beforeIndex >= beforeLines.length ||
          beforeLines[beforeIndex] !== afterLines[afterIndex]) &&
        addedCount < 100
      ) {
        diffLines.push(`+${afterLines[afterIndex]}`);
        afterIndex++;
        addedCount++;
      }
    }
  }

  return diffLines.join('\n');
};

interface InteractiveTerminalStreamProps {
  sessionId: string;
  streamId: string;
  title?: string | null;
  terminalSessionId?: string;
  metadata?: Record<string, unknown>;
  agentId?: string | null;
  isLive?: boolean;
  initialContent?: string;
}

const InteractiveTerminalStream = memo(function InteractiveTerminalStream({
  sessionId,
  streamId,
  title,
  terminalSessionId,
  metadata,
  agentId,
  isLive = true,
  initialContent,
}: InteractiveTerminalStreamProps) {
  const { content, lastChunk, lastChunkRevision, sendInput, resize } = useTerminalStream({
    sessionId,
    streamId,
    terminalSessionId,
    metadata: metadata ?? null,
    agentId,
  });

  const interactive = Boolean(isLive);

  return (
    <TerminalStreamView
      content={content}
      chunk={lastChunk}
      chunkRevision={lastChunkRevision}
      className="h-full w-full"
      interactive={interactive}
      onInput={interactive ? sendInput : undefined}
      onResize={resize}
      showHeader={false}
      title={title ?? 'Terminal'}
      streamId={streamId}
    />
  );
});
InteractiveTerminalStream.displayName = 'InteractiveTerminalStream';

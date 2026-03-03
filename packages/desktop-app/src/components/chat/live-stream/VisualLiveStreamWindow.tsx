import { useTypedTranslation } from '@/i18n';

import {
  type KeyboardEvent,
  type MouseEvent,
  type WheelEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type {
  ImageHighlightingAnnotation,
  LiveStream,
  ToolAnnotation,
  VisualFrame,
} from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, deriveStreamTitle } from '@aglit-ai/types';
import log from 'electron-log/renderer';
import { AppWindow, Keyboard, Loader2 } from 'lucide-react';

import { apiClient } from '../../../api/api-client';
import { isRemoteUserChat } from '../../../config/api';
import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import { signUrl } from '../../../utils/requestSigning';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { SecureImage } from '../../shared/SecureMedia';
import { LiveStreamWindowFooter, PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import type { LiveStreamInteractionMode, VisualStreamWindowProps } from './live-stream-props';
import {
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
} from './live-stream-props';
import { useBufferedImageSwap } from './useBufferedImageSwap';
import { getVisualStreamType, useVisualStreamInteraction } from './useVisualStreamInteraction';
import { selectFilteredVisualFrames } from './visualFrameFilter';

const extractNumericId = (
  id: string | null | undefined,
  options?: { prefix?: string }
): number | null => {
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (options?.prefix) {
    const match = trimmed.match(new RegExp(`${options.prefix}:(\\d+)(?::|$)`, 'i'));
    if (match?.[1]) {
      const parsed = Number(match[1]);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }

  // Common window identifier format: "window:<cgWindowNumber>:0"
  const windowMatch = trimmed.match(/window:(\d+)(?::|$)/i);
  if (windowMatch?.[1]) {
    const parsed = Number(windowMatch[1]);
    return Number.isFinite(parsed) ? parsed : null;
  }

  // Common display identifier format: "display:<n>"
  const displayMatch = trimmed.match(/display:(\d+)(?::|$)/i);
  if (displayMatch?.[1]) {
    const parsed = Number(displayMatch[1]);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
};

const CHROME_APP_ID = 'com.google.Chrome';
const isChromeAppId = (value: string): boolean =>
  value.trim().toLowerCase() === CHROME_APP_ID.toLowerCase();

const isMacPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? '');
};

const FUNCTION_KEYS = Array.from({ length: 12 }, (_, index) => `F${index + 1}`);

const fixedDesktopModifierKeyRows = (platform: 'mac' | 'windows') => {
  if (platform === 'mac') {
    return [
      { key: 'escape', label: 'Esc' },
      { key: 'command', label: '⌘' },
      { key: 'option', label: '⌥' },
      { key: 'control', label: '⌃' },
      { key: 'shift', label: '⇧' },
      { key: 'fn', label: 'fn' },
    ];
  }

  return [
    { key: 'escape', label: 'Esc' },
    { key: 'command', label: 'Win' },
    { key: 'alt', label: 'Alt' },
    { key: 'control', label: 'Ctrl' },
    { key: 'shift', label: '⇧' },
    { key: 'fn', label: 'fn' },
  ];
};

const mapSpecialKeyFromKeyboardEvent = (key: string): string | null => {
  const normalizedFunctionKey = key.toUpperCase();
  if (FUNCTION_KEYS.includes(normalizedFunctionKey)) return normalizedFunctionKey.toLowerCase();

  const normalized = key.toLowerCase();
  if (normalized === 'esc') {
    return 'escape';
  }

  const specialMap: Record<string, string> = {
    escape: 'escape',
    home: 'home',
    end: 'end',
    pageup: 'pageup',
    pagedown: 'pagedown',
    arrowup: 'up',
    arrowdown: 'down',
    arrowleft: 'left',
    arrowright: 'right',
    meta: 'command',
    os: 'command',
    win: 'command',
    windows: 'command',
    command: 'command',
    control: 'control',
    ctrl: 'control',
    alt: 'option',
    option: 'option',
    shift: 'shift',
    fn: 'fn',
  };

  return specialMap[normalized] ?? null;
};

/**
 * Extract visual frames from the event's frames array.
 */
function getVisualFrames(frames: LiveStream['frames']): VisualFrame[] {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.filter((frame): frame is VisualFrame => frame.type === 'visual');
}

/**
 * Get the latest annotation for footer display.
 */
function getLatestAnnotation(annotations: ToolAnnotation[] | undefined): ToolAnnotation | null {
  if (!Array.isArray(annotations) || annotations.length === 0) {
    return null;
  }
  return annotations[annotations.length - 1];
}

/**
 * Format footer text from annotation.
 * Includes tool display name when available: "Tool Name: reason"
 */
function formatFooterText(annotation: ToolAnnotation | null): string | null {
  if (!annotation) {
    return null;
  }

  const reason = annotation.toolReason || annotation.action || null;
  if (!reason) {
    return null;
  }

  // Include tool display name as prefix if available
  const displayName = (annotation as any).displayName;
  if (displayName && typeof displayName === 'string' && displayName.trim()) {
    return `${displayName.trim()}: ${reason}`;
  }

  return reason;
}

/**
 * Check if an annotation has click coordinates.
 */
function hasClickCoordinates(
  annotation: ToolAnnotation | null
): annotation is ToolAnnotation & { coordinates: { x: number; y: number } } {
  if (!annotation) return false;
  return (
    'coordinates' in annotation &&
    annotation.coordinates != null &&
    typeof annotation.coordinates.x === 'number' &&
    typeof annotation.coordinates.y === 'number'
  );
}

/**
 * Normalized coordinate set describing the same point across the different spaces
 * we render/automate:
 * - viewport: CSS pixels inside a browser page
 * - window: app-window-relative coordinates (native macOS bundle windows)
 * - display: coordinates relative to a specific monitor (desktop capture target)
 * - screen: absolute macOS/global coordinates spanning all displays
 */
type InteractionCoordinateSet = {
  viewport?: { x: number; y: number };
  window?: { x: number; y: number };
  display?: { x: number; y: number };
  screen?: { x: number; y: number };
};

/**
 * Result of resolving a coordinate set for the next user interaction.
 */
type ResolvedInteractionTarget = {
  target: { x: number; y: number } | null;
  screen: { x: number; y: number } | null;
  coordinateSystem: 'viewport' | 'window' | 'display' | 'screen';
};

type AnnotationBox = {
  topLeft: { x: number; y: number };
  topRight: { x: number; y: number };
  bottomLeft: { x: number; y: number };
  bottomRight: { x: number; y: number };
  normalized?: boolean;
};

type ImageAnnotationOverlay = {
  id: string;
  label: string;
  color: string;
  left: number;
  top: number;
  width: number;
  height: number;
};

type RemoteWindowInfo = {
  id: string;
  title: string;
  isFrontmost: boolean;
};

type RemoteApplicationInfo = {
  name: string;
  appId: string;
  frontmost: boolean;
  windows: RemoteWindowInfo[];
  icon?: string | null;
};

type RemoteAppWindowTarget = {
  appId: string;
  appName: string;
  windowId: string;
  windowTitle: string;
  isFrontmost: boolean;
};

const WEBRTC_STREAM_ATTEMPT_COOLDOWN_MS = 5000;
const WEBRTC_HANDSHAKE_TIMEOUT_MS = 1800;
const webRtcAttemptByStream = new Map<string, number>();

const isImageHighlightingAnnotation = (
  annotation: ToolAnnotation | null
): annotation is ImageHighlightingAnnotation => {
  if (!annotation) {
    return false;
  }
  const candidate = annotation as Partial<ImageHighlightingAnnotation>;
  return Array.isArray(candidate.imageAnnotations);
};

const toRgba = (color: string | undefined, alpha: number): string => {
  const normalized = (color ?? '').trim().replace(/^#/, '');
  const fallback = `rgba(245, 179, 66, ${alpha})`;
  const expand = (value: string) =>
    value.length === 3
      ? value
          .split('')
          .map(char => char + char)
          .join('')
      : value;
  const hex = expand(normalized);
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    return fallback;
  }
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

const logLiveStream = (level: 'info' | 'warn' | 'error', message: string, payload?: unknown) => {
  if (typeof window === 'undefined') return;
  if (!(window as any).electronAPI) return;
  const data = payload ? ` ${JSON.stringify(payload)}` : '';
  if (level === 'info') log.info(`${message}${data}`);
  if (level === 'warn') log.warn(`${message}${data}`);
  if (level === 'error') log.error(`${message}${data}`);
};

/**
 * Props for VisualLiveStreamWindow.
 */
export type VisualLiveStreamWindowProps = VisualStreamWindowProps;

/**
 * VisualLiveStreamWindow - Renders visual streams (browser, desktop, app).
 *
 * Uses:
 * - event.frames (VisualFrame[]) for screenshot/video frames
 * - event.annotations for click overlays and footer text
 * - event.appName/windowName for title
 *
 * Supports two variants:
 * - 'preview': Compact view for dock display (fixed height, smaller controls)
 * - 'full': Expanded view for full window display (flex layout, larger controls)
 */
export const VisualLiveStreamWindow = memo(function VisualLiveStreamWindow({
  event,
  browserProfileId,
  hideUserActionsFromAgent: _hideUserActionsFromAgent,
  variant = 'full',
  fitPreviewToContent = false,
  onClose,
  showControls = true,
  onMouseEvent,
  onScrollEvent,
  onKeyEvent,
  className,
  startFrame,
  zIndex,
  compact,
  borderless = false,
  onOpenStream,
  availableVisualStreams,
}: VisualLiveStreamWindowProps) {
  const {
    streamId,
    sessionId,
    agentId,
    appId,
    appName,
    windowId,
    windowName,
    frames,
    annotations,
    status,
  } = event;
  const { t } = useTypedTranslation();

  const isExtensionBrowserStream = useMemo(
    () => typeof streamId === 'string' && streamId.startsWith('browser-tab:'),
    [streamId]
  );
  const browserTabId = useMemo(() => {
    if (!isExtensionBrowserStream && appId !== 'browser') {
      return null;
    }
    const fromWindow = extractNumericId(windowId);
    if (fromWindow != null) {
      return fromWindow;
    }
    const fromStream = extractNumericId(streamId, { prefix: 'browser-tab' });
    return fromStream ?? null;
  }, [appId, isExtensionBrowserStream, streamId, windowId]);

  const isPreview = variant === 'preview';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const basePreviewHeight = sideHeight;
  // In borderless mode, use a smaller fixed height with no header/footer overhead
  const previewHeight = borderless ? PREVIEW_HEIGHT_BORDERLESS : basePreviewHeight;
  // Container uses previewHeight - 10, so body calculation must account for this
  const containerHeight = previewHeight - 10;
  const previewBodyHeight = borderless
    ? containerHeight
    : containerHeight - PREVIEW_HEADER_HEIGHT - PREVIEW_FOOTER_HEIGHT;

  // Determine stream type for tool mapping
  const streamType = useMemo(() => getVisualStreamType(appId), [appId]);
  const browserInteractionWindowId = useMemo(() => {
    if (streamType !== 'browser') {
      return windowId;
    }
    if (isExtensionBrowserStream && typeof streamId === 'string' && streamId.trim().length > 0) {
      return streamId;
    }
    if (typeof windowId === 'string' && windowId.trim().length > 0) {
      return windowId;
    }
    if (browserTabId != null) {
      return String(browserTabId);
    }
    return windowId;
  }, [browserTabId, isExtensionBrowserStream, streamId, streamType, windowId]);

  const desktopDisplayId = useMemo(() => {
    if (streamType !== 'desktop' || !windowId) {
      return undefined;
    }
    const parsed = extractNumericId(windowId, { prefix: 'display' });
    return parsed == null ? undefined : parsed;
  }, [streamType, windowId]);

  // Check if we have the required context for interactive mode
  // Allow interaction as long as we have the required identifiers - the resource may still be alive
  // even if the session has stopped. The backend will return an error if the resource is gone.
  const hasInteractionContext = useMemo(() => {
    if (!sessionId || !agentId) return false;
    const hasWindowId =
      typeof browserInteractionWindowId === 'string' &&
      browserInteractionWindowId.trim().length > 0;
    switch (streamType) {
      case 'desktop':
        return true; // displayId is optional
      case 'app':
        // windowId is an opaque identifier (often "window:<id>:0") and should not be parsed here.
        return Boolean(appId && hasWindowId);
      case 'browser':
        return Boolean(hasWindowId || browserTabId != null);
      default:
        return false;
    }
  }, [sessionId, agentId, streamType, browserInteractionWindowId, appId, browserTabId]);

  // Internal mode state - only used in full variant
  const defaultMode: LiveStreamInteractionMode =
    !isPreview && hasInteractionContext ? 'interact' : 'replay';
  const [mode] = useState<LiveStreamInteractionMode>(defaultMode);

  // Interaction is only enabled in 'interact' mode and full variant
  const isInteractive = mode === 'interact' && !isPreview;
  const platformModifierKeys = useMemo(() => {
    const platform: 'mac' | 'windows' = isMacPlatform() ? 'mac' : 'windows';
    return new Set(fixedDesktopModifierKeyRows(platform).map(item => item.key));
  }, []);

  const [zoom, setZoom] = useState(1);
  const [showTypePanel, setShowTypePanel] = useState(false);
  const [showAppsPanel, setShowAppsPanel] = useState(false);
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [remoteApps, setRemoteApps] = useState<RemoteApplicationInfo[]>([]);
  const [typeInput, setTypeInput] = useState('');
  const [pendingModifier, setPendingModifier] = useState<string | null>(null);
  const [switchingStream, setSwitchingStream] = useState(false);
  const [webRtcRemoteStream, setWebRtcRemoteStream] = useState<MediaStream | null>(null);
  const [webRtcConnected, setWebRtcConnected] = useState(false);
  const [webRtcBootstrapping, setWebRtcBootstrapping] = useState(false);
  const zoomRef = useRef(1);
  const availableStreamsRef = useRef<LiveStream[]>(availableVisualStreams ?? []);
  const webRtcPeerRef = useRef<RTCPeerConnection | null>(null);
  const webRtcPollTimerRef = useRef<number | null>(null);
  const webRtcSessionIdRef = useRef<string | null>(null);
  const webRtcSinceRef = useRef(0);
  const webRtcVideoRef = useRef<HTMLVideoElement | null>(null);
  const webRtcConnectTimeoutRef = useRef<number | null>(null);
  useEffect(() => {
    availableStreamsRef.current = availableVisualStreams ?? [];
  }, [availableVisualStreams]);

  const updateZoom = useCallback((nextZoom: number) => {
    const clamped = Math.min(3, Math.max(1, nextZoom));
    zoomRef.current = clamped;
    setZoom(clamped);
  }, []);

  // Use visual stream interaction hook for click/scroll/type
  // Only enable when we have all required context
  const interaction = useVisualStreamInteraction({
    sessionId: sessionId ?? '',
    agentId: agentId ?? '',
    streamType,
    windowId: browserInteractionWindowId,
    appId: streamType === 'app' ? appId : undefined,
    displayId: desktopDisplayId,
    tabId: browserTabId ?? undefined,
    enabled: isInteractive && hasInteractionContext,
  });

  // Refs for annotation layout calculation
  const mediaContainerRef = useRef<HTMLDivElement | null>(null);
  const mediaElementRef = useRef<HTMLImageElement | null>(null);
  const frameStripRef = useRef<HTMLDivElement | null>(null);
  const interactiveContainerRef = useRef<HTMLDivElement | null>(null);

  // State for annotation layout measurements
  const [annotationLayout, setAnnotationLayout] = useState({
    containerWidth: 0,
    containerHeight: 0,
    imageWidth: 0,
    imageHeight: 0,
    offsetX: 0,
    offsetY: 0,
  });

  // State for natural image dimensions
  const [frameImageNaturalSize, setFrameImageNaturalSize] = useState({ width: 0, height: 0 });

  // State for frame playback
  const [showAllFrames] = useState(false);
  const [autoScrollFrames, setAutoScrollFrames] = useState(true);

  // Thumbnail natural sizes for click indicator positioning
  const thumbnailSizeMap = useRef<Map<number, { naturalWidth: number; naturalHeight: number }>>(
    new Map()
  );
  const [, setThumbnailSizeVersion] = useState(0);

  // Derive display title
  const title = useMemo(() => deriveStreamTitle(appName, windowName), [appName, windowName]);

  // Get visual frames
  const visualFrames = useMemo(() => getVisualFrames(frames), [frames]);

  // Debug: Log when we have no visual frames but have a stream
  useEffect(() => {
    if (visualFrames.length === 0 && streamId) {
      logLiveStream('warn', '[LiveStream] No visual frames', {
        streamId,
        sessionId,
        totalFrames: frames?.length ?? 0,
        frameTypes: frames?.map(f => f.type) ?? [],
        status,
      });
      console.warn('[VisualLiveStreamWindow] No visual frames for stream:', {
        streamId,
        sessionId,
        totalFrames: frames?.length ?? 0,
        frameTypes: frames?.map(f => f.type) ?? [],
        status,
      });
    }
  }, [visualFrames.length, streamId, sessionId, frames, status]);

  useEffect(() => {
    if (!streamId) return;
    logLiveStream('info', '[LiveStream] Window mounted', {
      streamId,
      sessionId,
      appId,
      appName,
      windowName,
      status,
      apiBaseUrl: typeof window !== 'undefined' ? ((window as any).__API_BASE_URL__ ?? null) : null,
      locationHref: typeof window !== 'undefined' ? window.location.href : null,
      protocol: typeof window !== 'undefined' ? window.location.protocol : null,
    });
    const payload = {
      streamId,
      sessionId,
      totalFrames: frames?.length ?? 0,
      visualFrames: visualFrames.length,
      annotations: annotations?.length ?? 0,
      status,
    };
    logLiveStream('info', '[LiveStream] Frame counts', payload);
    console.log(`[VisualLiveStreamWindow] Frame counts ${JSON.stringify(payload)}`);
  }, [streamId, sessionId, frames?.length, visualFrames.length, annotations?.length, status]);

  // Has multiple frames for timeline display
  const hasMultipleFrames = visualFrames.length > 1;

  // Get latest annotation for footer
  const latestAnnotation = useMemo(() => getLatestAnnotation(annotations), [annotations]);

  // Build action map from annotations (frame index -> annotation)
  const frameToActionMap = useMemo(() => {
    const map = new Map<number, ToolAnnotation>();
    if (visualFrames.length === 0 || !annotations?.length) return map;

    // Helper to find closest frame index using binary search
    const findClosestFrameIndex = (targetTimestamp: number): number => {
      let low = 0;
      let high = visualFrames.length - 1;

      if (visualFrames.length === 0) return -1;
      if (targetTimestamp <= visualFrames[0].timestamp) return 0;
      if (targetTimestamp >= visualFrames[visualFrames.length - 1].timestamp)
        return visualFrames.length - 1;

      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if (visualFrames[mid].timestamp === targetTimestamp) return mid;
        if (visualFrames[mid].timestamp < targetTimestamp) low = mid + 1;
        else high = mid - 1;
      }

      const lower = Math.max(0, high);
      const upper = Math.min(visualFrames.length - 1, low);
      const diffLower = Math.abs(targetTimestamp - visualFrames[lower].timestamp);
      const diffUpper = Math.abs(targetTimestamp - visualFrames[upper].timestamp);
      return diffLower <= diffUpper ? lower : upper;
    };

    annotations.forEach(annotation => {
      const actionTimestamp = annotation.timestamp;
      if (!Number.isFinite(actionTimestamp)) return;

      const closestFrameIndex = findClosestFrameIndex(actionTimestamp);
      const frame = visualFrames[closestFrameIndex];
      const minTimeDiff = Math.abs(actionTimestamp - frame.timestamp);

      // Only map if within reasonable tolerance (10s)
      if (closestFrameIndex >= 0 && minTimeDiff < 10000) {
        map.set(closestFrameIndex, annotation);
      }
    });

    return map;
  }, [visualFrames, annotations]);

  // Filter frames to only show those with matching actions
  const filteredFrames = useMemo(() => {
    return selectFilteredVisualFrames(visualFrames, frameToActionMap, annotations, showAllFrames);
  }, [visualFrames, frameToActionMap, showAllFrames, annotations]);

  // Find the starting frame index based on startFrame prop (timestamp in ms)
  const resolveStartFrameIndex = useCallback((): number | null => {
    if (startFrame === undefined || startFrame === null) return null;
    if (filteredFrames.length === 0) return null;

    // startFrame is a timestamp - find the closest frame
    if (typeof startFrame === 'number') {
      let closestIndex = -1;
      let minTimeDiff = Infinity;

      for (let i = 0; i < filteredFrames.length; i++) {
        const frame = filteredFrames[i];
        const timeDiff = Math.abs(startFrame - frame.timestamp);
        if (timeDiff < minTimeDiff) {
          minTimeDiff = timeDiff;
          closestIndex = i;
        }
      }

      // Return the closest frame regardless of time difference
      if (closestIndex >= 0) {
        return closestIndex;
      }
    }

    return null;
  }, [startFrame, filteredFrames]);

  // Track the pinned frame timestamp when startFrame is applied (so we can find it even as new frames arrive)
  const [pinnedFrameTimestamp, setPinnedFrameTimestamp] = useState<number | null>(null);

  // Current frame index for playback
  const [currentFrameIndex, setCurrentFrameIndex] = useState(() => {
    // On initial render, try to resolve startFrame if provided
    // Note: This won't work on first render as filteredFrames is empty, but the effect below will handle it
    return Math.max(0, filteredFrames.length - 1);
  });

  // Apply startFrame when it's provided and frames are available
  useEffect(() => {
    // Skip if we already have a pinned frame
    if (pinnedFrameTimestamp !== null) return;
    if (filteredFrames.length === 0) return;

    const resolvedIndex = resolveStartFrameIndex();
    if (resolvedIndex !== null) {
      const pinnedFrame = filteredFrames[resolvedIndex];
      if (pinnedFrame) {
        setCurrentFrameIndex(resolvedIndex);
        // Store the timestamp so we can find this frame even as array indices shift
        setPinnedFrameTimestamp(pinnedFrame.timestamp);
        // Disable auto-scroll when jumping to a specific frame
        setAutoScrollFrames(false);
      }
    }
  }, [filteredFrames, pinnedFrameTimestamp, resolveStartFrameIndex]);

  // Auto-scroll frame strip when new frames arrive
  useEffect(() => {
    if (!autoScrollFrames) return;
    const el = frameStripRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollLeft = el.scrollWidth;
    });
  }, [autoScrollFrames, filteredFrames.length]);

  // Update current frame index when filtered frames change
  useEffect(() => {
    if (filteredFrames.length === 0) return;

    // If we have a pinned frame, find it by timestamp in the updated array
    if (pinnedFrameTimestamp !== null) {
      const newIndex = filteredFrames.findIndex(f => f.timestamp === pinnedFrameTimestamp);
      if (newIndex !== -1) {
        setCurrentFrameIndex(newIndex);
      }
      // If pinned frame is no longer in filtered frames, keep the current index clamped
      return;
    }

    // No pinned frame - auto-scroll to latest frame
    setCurrentFrameIndex(filteredFrames.length - 1);
  }, [filteredFrames, pinnedFrameTimestamp]);

  // Track last seen frame count to detect new frames arriving
  const lastFrameCountRef = useRef(filteredFrames.length);

  // Re-enable auto-scroll for running streams when new frames arrive
  useEffect(() => {
    const previousCount = lastFrameCountRef.current;
    const currentCount = filteredFrames.length;
    lastFrameCountRef.current = currentCount;

    // If stream is running and new frames arrived, re-enable auto-scroll to show latest
    if (status === 'running' && currentCount > previousCount && currentCount > 0) {
      // Clear any pinned frame from startFrame prop so we show latest
      setPinnedFrameTimestamp(null);
      setAutoScrollFrames(true);
      setCurrentFrameIndex(currentCount - 1);
    }
  }, [filteredFrames.length, status]);

  // Selected frame (from scrubber/pin/startFrame)
  const selectedFrame = useMemo(() => {
    if (filteredFrames.length === 0) return null;
    const index = Math.min(currentFrameIndex, filteredFrames.length - 1);
    return filteredFrames[index] ?? null;
  }, [filteredFrames, currentFrameIndex]);

  // Resolve selected frame source URL
  const rawFrameSrc = useMemo(() => {
    if (!selectedFrame?.path) return null;
    return resolveSessionAssetSrc([selectedFrame.path]) ?? null;
  }, [selectedFrame]);

  // Sign session-asset URLs for remote user chat.
  // We use URL signing instead of per-frame fetch-to-data-url so high-frequency streams
  // don't stall waiting on serialized secure fetches.
  const [signedFrameSrc, setSignedFrameSrc] = useState<string | undefined>(undefined);
  const signRequestIdRef = useRef(0);
  useEffect(() => {
    signRequestIdRef.current += 1;
    const requestId = signRequestIdRef.current;

    if (!rawFrameSrc) {
      setSignedFrameSrc(undefined);
      return;
    }

    if (!isRemoteUserChat()) {
      setSignedFrameSrc(rawFrameSrc);
      return;
    }

    const alreadySigned =
      /[?&]_sig=/.test(rawFrameSrc) &&
      /[?&]_nonce=/.test(rawFrameSrc) &&
      /[?&]_ts=/.test(rawFrameSrc);
    if (alreadySigned) {
      setSignedFrameSrc(rawFrameSrc);
      return;
    }

    void signUrl(rawFrameSrc)
      .then(next => {
        if (requestId !== signRequestIdRef.current) {
          return;
        }
        setSignedFrameSrc(typeof next === 'string' && next.length > 0 ? next : undefined);
      })
      .catch(error => {
        if (requestId !== signRequestIdRef.current) {
          return;
        }
        setSignedFrameSrc(undefined);
        console.warn('[VisualLiveStreamWindow] Failed to sign frame URL', error);
      });
  }, [rawFrameSrc]);

  const desiredFrameSrc = useMemo(() => rawFrameSrc ?? undefined, [rawFrameSrc]);
  const [retryBump, setRetryBump] = useState(0);
  const retryStateRef = useRef<{ src: string; retried: boolean; timeoutId: number | null }>({
    src: '',
    retried: false,
    timeoutId: null,
  });

  useEffect(() => {
    const retryState = retryStateRef.current;
    if (retryState.timeoutId) {
      window.clearTimeout(retryState.timeoutId);
      retryState.timeoutId = null;
    }
    retryState.src = desiredFrameSrc ?? '';
    retryState.retried = false;
  }, [desiredFrameSrc]);

  useEffect(() => {
    if (!selectedFrame?.path) {
      return;
    }
    if (!rawFrameSrc) {
      logLiveStream('warn', '[LiveStream] Frame path unresolved', {
        streamId,
        sessionId,
        path: selectedFrame.path,
        appId,
        status,
        apiBaseUrl:
          typeof window !== 'undefined' ? ((window as any).__API_BASE_URL__ ?? null) : null,
        locationHref: typeof window !== 'undefined' ? window.location.href : null,
      });
      console.warn('[VisualLiveStreamWindow] Frame path could not be resolved', {
        streamId,
        sessionId,
        path: selectedFrame.path,
        appId,
        status,
      });
    }
  }, [appId, rawFrameSrc, selectedFrame?.path, sessionId, status, streamId]);

  useEffect(() => {
    if (!selectedFrame?.path || !streamId) return;
    const payload = {
      streamId,
      sessionId,
      selectedPath: selectedFrame.path,
      rawFrameSrcType: typeof rawFrameSrc,
      rawFrameSrc,
      signedUrlType: typeof signedFrameSrc,
      signedUrl: signedFrameSrc,
      desiredFrameSrcType: typeof desiredFrameSrc,
      desiredFrameSrc,
    };
    logLiveStream('info', '[LiveStream] Frame src resolved', payload);
    console.log(`[VisualLiveStreamWindow] Frame src resolved ${JSON.stringify(payload)}`);
  }, [desiredFrameSrc, rawFrameSrc, selectedFrame?.path, sessionId, signedFrameSrc, streamId]);

  useEffect(() => {
    if (rawFrameSrc && !signedFrameSrc) {
      const payload = {
        streamId,
        sessionId,
        rawFrameSrc: rawFrameSrc.slice(0, 200),
        chatMode: typeof window !== 'undefined' ? (window as any).__CHAT_MODE__ : null,
      };
      logLiveStream('warn', '[LiveStream] Frame URL not signed', payload);
      console.warn(`[VisualLiveStreamWindow] Frame URL not signed ${JSON.stringify(payload)}`);
    }
  }, [rawFrameSrc, sessionId, signedFrameSrc, streamId]);

  const retryingFrameSrc = useMemo(() => {
    if (!desiredFrameSrc) {
      return undefined;
    }
    if (retryBump === 0) {
      return desiredFrameSrc;
    }
    const joiner = desiredFrameSrc.includes('?') ? '&' : '?';
    return `${desiredFrameSrc}${joiner}retry=${retryBump}`;
  }, [desiredFrameSrc, retryBump]);

  // Double-buffer <img src> updates to avoid black flashes while the new frame decodes.
  const {
    src: frameSrc,
    value: currentFrame,
    isPending: framePending,
  } = useBufferedImageSwap(retryingFrameSrc, selectedFrame);
  const [showFramePendingOverlay, setShowFramePendingOverlay] = useState(false);
  const framePendingOverlayTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (framePendingOverlayTimerRef.current != null) {
      window.clearTimeout(framePendingOverlayTimerRef.current);
      framePendingOverlayTimerRef.current = null;
    }
    if (!framePending) {
      setShowFramePendingOverlay(false);
      return;
    }
    // Avoid flashing a short-lived pending label when frames decode quickly.
    framePendingOverlayTimerRef.current = window.setTimeout(() => {
      setShowFramePendingOverlay(true);
      framePendingOverlayTimerRef.current = null;
    }, 450);
    return () => {
      if (framePendingOverlayTimerRef.current != null) {
        window.clearTimeout(framePendingOverlayTimerRef.current);
        framePendingOverlayTimerRef.current = null;
      }
    };
  }, [framePending]);

  // Get current action for the selected frame
  const currentAction = useMemo(() => {
    if (!currentFrame) return null;

    const originalIndex = visualFrames.indexOf(currentFrame);
    if (originalIndex >= 0) {
      const mappedAnnotation = frameToActionMap.get(originalIndex);
      if (mappedAnnotation) {
        return mappedAnnotation;
      }
    }

    if (!annotations?.length) {
      return null;
    }

    let closestAction: ToolAnnotation | null = null;
    let minTimeDiff = Infinity;

    for (const annotation of annotations) {
      const timeDiff = Math.abs(annotation.timestamp - currentFrame.timestamp);
      if (timeDiff < minTimeDiff) {
        minTimeDiff = timeDiff;
        closestAction = annotation;
      }
    }

    if (closestAction && minTimeDiff < 10000) {
      return closestAction;
    }

    return null;
  }, [annotations, currentFrame, visualFrames, frameToActionMap]);

  const footerAnnotation = currentAction ?? latestAnnotation;
  const footerText = useMemo(() => formatFooterText(footerAnnotation), [footerAnnotation]);

  const isRunning = status === 'running';
  const shouldTryWebRtc =
    isRemoteUserChat() && Boolean(sessionId) && Boolean(streamId) && isRunning;
  const shouldUseWebRtcTransport =
    shouldTryWebRtc && (streamType === 'desktop' || streamType === 'app');
  const showWebRtcVideo = shouldUseWebRtcTransport && webRtcConnected && webRtcRemoteStream != null;
  const hasContent = showWebRtcVideo || frameSrc != null;
  const hasAnnotations = annotations && annotations.length > 0;

  const stopWebRtcViewer = useCallback(() => {
    if (webRtcPollTimerRef.current != null) {
      window.clearTimeout(webRtcPollTimerRef.current);
      webRtcPollTimerRef.current = null;
    }
    if (webRtcConnectTimeoutRef.current != null) {
      window.clearTimeout(webRtcConnectTimeoutRef.current);
      webRtcConnectTimeoutRef.current = null;
    }
    webRtcSessionIdRef.current = null;
    webRtcSinceRef.current = 0;
    try {
      webRtcPeerRef.current?.close();
    } catch {
      // ignore
    }
    webRtcPeerRef.current = null;
    setWebRtcBootstrapping(false);
    setWebRtcConnected(false);
    setWebRtcRemoteStream(null);
  }, []);

  useEffect(() => {
    const video = webRtcVideoRef.current;
    if (!video) {
      return;
    }
    if (showWebRtcVideo && webRtcRemoteStream) {
      video.srcObject = webRtcRemoteStream;
      void video.play().catch(() => {
        // ignore autoplay race
      });
      return;
    }
    video.srcObject = null;
  }, [showWebRtcVideo, webRtcRemoteStream]);

  const startWebRtcViewer = useCallback(async () => {
    if (!shouldUseWebRtcTransport || !sessionId || !streamId) {
      return;
    }
    const now = Date.now();
    const lastAttempt = webRtcAttemptByStream.get(streamId) ?? 0;
    if (now - lastAttempt < WEBRTC_STREAM_ATTEMPT_COOLDOWN_MS) {
      return;
    }
    webRtcAttemptByStream.set(streamId, now);

    stopWebRtcViewer();
    setWebRtcBootstrapping(true);
    const sessionPath = `/chats/${encodeURIComponent(sessionId)}/remote-desktop/webrtc/sessions`;

    try {
      const createPayload = { streamId };
      const createBody = await apiClient.call<{ sessionId?: string }>({
        method: 'POST',
        path: sessionPath,
        body: createPayload,
      });
      const webrtcSessionId =
        typeof createBody?.sessionId === 'string' ? createBody.sessionId : null;
      if (!webrtcSessionId) {
        throw new Error('viewer session id missing');
      }
      webRtcSessionIdRef.current = webrtcSessionId;

      const peer = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
      });
      webRtcPeerRef.current = peer;

      peer.ontrack = event => {
        const [stream] = event.streams;
        if (!stream) {
          return;
        }
        if (webRtcConnectTimeoutRef.current != null) {
          window.clearTimeout(webRtcConnectTimeoutRef.current);
          webRtcConnectTimeoutRef.current = null;
        }
        setWebRtcRemoteStream(stream);
        setWebRtcConnected(true);
        setWebRtcBootstrapping(false);
      };

      peer.onicecandidate = event => {
        if (!event.candidate || !webRtcSessionIdRef.current) {
          return;
        }
        const payload = {
          from: 'viewer',
          candidate: event.candidate.toJSON(),
        };
        void (async () => {
          try {
            await apiClient.call({
              method: 'POST',
              path: `${sessionPath}/${encodeURIComponent(webRtcSessionIdRef.current!)}/ice`,
              body: payload,
            });
          } catch (error) {
            console.warn('[VisualLiveStreamWindow] Failed to submit viewer ICE candidate:', error);
          }
        })();
      };

      const offer = await peer.createOffer({
        offerToReceiveVideo: true,
        offerToReceiveAudio: false,
      });
      await peer.setLocalDescription(offer);

      const offerPayload = {
        from: 'viewer',
        sdp: offer.sdp,
      };
      await apiClient.call({
        method: 'POST',
        path: `${sessionPath}/${encodeURIComponent(webrtcSessionId)}/offer`,
        body: offerPayload,
      });
      webRtcConnectTimeoutRef.current = window.setTimeout(() => {
        if (!webRtcConnected) {
          setWebRtcBootstrapping(false);
          console.warn('[VisualLiveStreamWindow] WebRTC handshake is taking longer than expected');
        }
      }, WEBRTC_HANDSHAKE_TIMEOUT_MS);

      webRtcSinceRef.current = 0;
      const pollEvents = async (): Promise<void> => {
        if (!webRtcSessionIdRef.current || !webRtcPeerRef.current) {
          return;
        }
        try {
          const payload = await apiClient.call<{ events?: unknown[] }>({
            method: 'GET',
            path: `${sessionPath}/${encodeURIComponent(webRtcSessionIdRef.current)}/events?role=viewer&since=${webRtcSinceRef.current}`,
          });
          const events = Array.isArray(payload?.events) ? payload.events : [];
          for (const signalEvent of events) {
            const ts =
              typeof (signalEvent as any)?.timestamp === 'number'
                ? (signalEvent as any).timestamp
                : webRtcSinceRef.current;
            webRtcSinceRef.current = Math.max(webRtcSinceRef.current, ts);

            if (
              (signalEvent as any)?.type === 'answer' &&
              (signalEvent as any)?.payload?.sdp &&
              !peer.currentRemoteDescription
            ) {
              await peer.setRemoteDescription({
                type: 'answer',
                sdp: String((signalEvent as any).payload.sdp),
              });
            } else if (
              (signalEvent as any)?.type === 'ice' &&
              (signalEvent as any)?.payload?.candidate
            ) {
              await peer.addIceCandidate((signalEvent as any).payload.candidate).catch(() => {
                // ignore race while remote description is being set
              });
            }
          }
        } catch (error) {
          console.warn('[VisualLiveStreamWindow] WebRTC event polling failed:', error);
        } finally {
          if (webRtcPeerRef.current && webRtcSessionIdRef.current) {
            webRtcPollTimerRef.current = window.setTimeout(() => {
              void pollEvents();
            }, 160);
          }
        }
      };
      void pollEvents();
    } catch (error) {
      console.warn('[VisualLiveStreamWindow] Failed to start WebRTC viewer:', error);
      setWebRtcBootstrapping(false);
      stopWebRtcViewer();
    }
  }, [sessionId, shouldUseWebRtcTransport, stopWebRtcViewer, streamId]);

  useEffect(() => {
    if (!shouldUseWebRtcTransport) {
      stopWebRtcViewer();
      return;
    }
    void startWebRtcViewer();
    return () => {
      stopWebRtcViewer();
    };
  }, [shouldUseWebRtcTransport, startWebRtcViewer, stopWebRtcViewer, streamId]);

  useEffect(() => {
    if (!streamId) return;
    const payload = {
      streamId,
      sessionId,
      desiredFrameSrc: desiredFrameSrc?.slice(0, 120) ?? null,
      frameSrc: frameSrc?.slice(0, 120) ?? null,
      pending: framePending,
    };
    if (desiredFrameSrc && !frameSrc) {
      logLiveStream('warn', '[LiveStream] Frame buffer pending', payload);
      console.warn(`[VisualLiveStreamWindow] Frame buffer pending ${JSON.stringify(payload)}`);
      return;
    }
    if (frameSrc) {
      logLiveStream('info', '[LiveStream] Frame buffer ready', payload);
      console.log(`[VisualLiveStreamWindow] Frame buffer ready ${JSON.stringify(payload)}`);
    }
  }, [desiredFrameSrc, framePending, frameSrc, sessionId, streamId]);

  useEffect(() => {
    if (!frameSrc || !streamId) return;
    const probe = new Image();
    probe.onload = () => {
      logLiveStream('info', '[LiveStream] Probe image loaded', {
        streamId,
        sessionId,
        src: frameSrc.slice(0, 200),
      });
      console.log(
        `[VisualLiveStreamWindow] Probe image loaded ${JSON.stringify({
          streamId,
          sessionId,
          src: frameSrc.slice(0, 120),
        })}`
      );
    };
    probe.onerror = () => {
      logLiveStream('warn', '[LiveStream] Probe image failed', {
        streamId,
        sessionId,
        src: frameSrc.slice(0, 200),
      });
      console.warn(
        `[VisualLiveStreamWindow] Probe image failed ${JSON.stringify({
          streamId,
          sessionId,
          src: frameSrc.slice(0, 120),
        })}`
      );
    };
    probe.src = frameSrc;
  }, [frameSrc, sessionId, streamId]);

  // Measure annotation layout for overlay positioning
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
  }, []);

  // Observe resize for annotation layout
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
  }, [measureAnnotationLayout, streamId, frameSrc]);

  // Handle image load to get natural dimensions
  const handleImageLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      const img = e.currentTarget;
      setFrameImageNaturalSize({
        width: img.naturalWidth || 0,
        height: img.naturalHeight || 0,
      });
      measureAnnotationLayout();
    },
    [measureAnnotationLayout]
  );

  // Handle frame strip scroll
  const handleFrameStripScroll = useCallback(() => {
    const el = frameStripRef.current;
    if (!el) return;
    const nearEndThreshold = 32;
    const atEnd = el.scrollWidth - (el.scrollLeft + el.clientWidth) <= nearEndThreshold;
    setAutoScrollFrames(atEnd);
  }, []);

  // ============================================================================
  // Interaction Handlers (for interact mode)
  // ============================================================================

  /**
   * Convert click coordinates from the displayed image to the target coordinate space.
   * Uses VisualFrame metadata (viewport/capture dimensions, offsets, and device pixel ratio)
   * so interactions line up even when the image is scaled down.
   */
  const convertToImageCoordinates = useCallback(
    (clientX: number, clientY: number): InteractionCoordinateSet | null => {
      const frame = currentFrame;
      const image = mediaElementRef.current;
      if (!frame || !image) {
        return null;
      }

      const rect = image.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        return null;
      }

      const relX = clientX - rect.left;
      const relY = clientY - rect.top;
      if (relX < 0 || relY < 0 || relX > rect.width || relY > rect.height) {
        return null;
      }

      const resolveDimension = (value?: number | null, fallback?: number): number => {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          return value;
        }
        if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) {
          return fallback;
        }
        return 0;
      };

      const naturalWidth = frameImageNaturalSize.width || rect.width;
      const naturalHeight = frameImageNaturalSize.height || rect.height;
      const captureWidth = resolveDimension(frame.captureWidth, naturalWidth);
      const captureHeight = resolveDimension(frame.captureHeight, naturalHeight);
      if (captureWidth === 0 || captureHeight === 0) {
        return null;
      }

      const normalizedX = relX / rect.width;
      const normalizedY = relY / rect.height;
      const captureX = Math.min(Math.max(normalizedX * captureWidth, 0), captureWidth);
      const captureY = Math.min(Math.max(normalizedY * captureHeight, 0), captureHeight);

      const clampValue = (value: number, max: number) => Math.min(Math.max(value, 0), max);

      const coords: InteractionCoordinateSet = {};

      const devicePixelRatio =
        typeof frame.devicePixelRatio === 'number' && frame.devicePixelRatio > 0
          ? frame.devicePixelRatio
          : 1;
      const viewportWidth = resolveDimension(frame.viewportWidth, captureWidth / devicePixelRatio);
      const viewportHeight = resolveDimension(
        frame.viewportHeight,
        captureHeight / devicePixelRatio
      );
      if (viewportWidth && viewportHeight) {
        const cssX = clampValue(captureX / devicePixelRatio, viewportWidth);
        const cssY = clampValue(captureY / devicePixelRatio, viewportHeight);
        coords.viewport = { x: Math.round(cssX), y: Math.round(cssY) };
      }

      const surfaceWidth = resolveDimension(
        frame.displayBounds?.width,
        frame.viewportWidth ?? captureWidth
      );
      const surfaceHeight = resolveDimension(
        frame.displayBounds?.height,
        frame.viewportHeight ?? captureHeight
      );
      if (surfaceWidth && surfaceHeight) {
        const relativeX = clampValue((captureX / captureWidth) * surfaceWidth, surfaceWidth);
        const relativeY = clampValue((captureY / captureHeight) * surfaceHeight, surfaceHeight);
        const rounded = { x: Math.round(relativeX), y: Math.round(relativeY) };

        if (streamType === 'desktop') {
          coords.display = rounded;
        } else if (streamType === 'app') {
          coords.window = rounded;
        }

        const offsetX =
          typeof frame.displayBounds?.x === 'number' && Number.isFinite(frame.displayBounds.x)
            ? frame.displayBounds.x
            : typeof frame.offsetX === 'number'
              ? frame.offsetX
              : undefined;
        const offsetY =
          typeof frame.displayBounds?.y === 'number' && Number.isFinite(frame.displayBounds.y)
            ? frame.displayBounds.y
            : typeof frame.offsetY === 'number'
              ? frame.offsetY
              : undefined;
        if (offsetX !== undefined || offsetY !== undefined) {
          coords.screen = {
            x: Math.round(rounded.x + (offsetX ?? 0)),
            y: Math.round(rounded.y + (offsetY ?? 0)),
          };
        }
      }

      if (coords.viewport || coords.window || coords.display || coords.screen) {
        return coords;
      }
      return null;
    },
    [currentFrame, frameImageNaturalSize, streamType]
  );

  const resolveInteractionPoints = useCallback(
    (coordSet: InteractionCoordinateSet | null): ResolvedInteractionTarget => {
      if (!coordSet) {
        return { target: null, screen: null, coordinateSystem: 'screen' };
      }

      const screenPoint =
        coordSet.screen ?? coordSet.display ?? coordSet.window ?? coordSet.viewport ?? null;

      if (streamType === 'desktop') {
        if (desktopDisplayId != null && coordSet.display) {
          return {
            target: coordSet.display,
            screen: screenPoint,
            coordinateSystem: 'display',
          };
        }
        return {
          target: screenPoint,
          screen: screenPoint,
          coordinateSystem: 'screen',
        };
      }

      if (coordSet.window) {
        return {
          target: coordSet.window,
          screen: screenPoint,
          coordinateSystem: 'window',
        };
      }

      return {
        target: screenPoint,
        screen: screenPoint,
        coordinateSystem: 'screen',
      };
    },
    [desktopDisplayId, streamType]
  );

  // Handle click on the visual stream
  const handleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;

      const coords = convertToImageCoordinates(e.clientX, e.clientY);
      const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) return;

      // Determine click type
      const clickType = e.button === 2 ? 'right' : 'left';

      void interaction.click({
        x: target.x,
        y: target.y,
        clickType,
        reason: 'User click',
        coordinateSystem,
      });

      // Also call prop callback if provided
      onMouseEvent?.({
        x: screen?.x ?? target.x,
        y: screen?.y ?? target.y,
        button: e.button,
        type: 'click',
      });
    },
    [isInteractive, interaction, convertToImageCoordinates, resolveInteractionPoints, onMouseEvent]
  );

  // Handle double-click on the visual stream
  const handleDoubleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;

      const coords = convertToImageCoordinates(e.clientX, e.clientY);
      const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) return;

      void interaction.click({
        x: target.x,
        y: target.y,
        clickType: 'double',
        reason: 'User double-click',
        coordinateSystem,
      });

      onMouseEvent?.({
        x: screen?.x ?? target.x,
        y: screen?.y ?? target.y,
        button: e.button,
        type: 'double_click',
      });
    },
    [isInteractive, interaction, convertToImageCoordinates, resolveInteractionPoints, onMouseEvent]
  );

  // Handle right-click (context menu)
  const handleContextMenu = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;

      e.preventDefault(); // Prevent browser context menu

      const coords = convertToImageCoordinates(e.clientX, e.clientY);
      const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) return;

      void interaction.click({
        x: target.x,
        y: target.y,
        clickType: 'right',
        reason: 'User right-click',
        coordinateSystem,
      });

      onMouseEvent?.({
        x: screen?.x ?? target.x,
        y: screen?.y ?? target.y,
        button: 2,
        type: 'right_click',
      });
    },
    [isInteractive, interaction, convertToImageCoordinates, resolveInteractionPoints, onMouseEvent]
  );

  // Handle scroll/wheel events
  const handleWheel = useCallback(
    (e: WheelEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;

      e.preventDefault(); // Prevent page scroll

      if (e.ctrlKey || e.metaKey) {
        const delta = e.deltaY;
        const zoomFactor = delta > 0 ? 0.92 : 1.08;
        updateZoom(zoomRef.current * zoomFactor);
        return;
      }

      const coords = convertToImageCoordinates(e.clientX, e.clientY);
      const { screen } = resolveInteractionPoints(coords);

      void interaction.scroll({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        x: screen?.x,
        y: screen?.y,
      });

      onScrollEvent?.({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        x: screen?.x ?? 0,
        y: screen?.y ?? 0,
      });
    },
    [isInteractive, interaction, convertToImageCoordinates, resolveInteractionPoints, onScrollEvent]
  );

  // Handle keyboard events for typing
  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;

      const mappedSpecialKey = mapSpecialKeyFromKeyboardEvent(e.key);
      if (mappedSpecialKey && platformModifierKeys.has(mappedSpecialKey)) {
        return;
      }

      if (mappedSpecialKey) {
        e.preventDefault();
        void interaction.key({
          key: mappedSpecialKey,
          reason: 'User key press',
          modifiers: {
            shift: e.shiftKey || undefined,
            control: e.ctrlKey || undefined,
            option: e.altKey || undefined,
            command: e.metaKey || undefined,
          },
        });
      } else if (e.key.length === 1) {
        e.preventDefault();
        void interaction.type({ text: e.key });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void interaction.type({ text: '\r' });
      } else if (e.key === 'Tab') {
        e.preventDefault();
        void interaction.type({ text: '\t' });
      }
      onKeyEvent?.({
        key: e.key,
        code: e.code,
        modifiers: {
          ctrl: e.ctrlKey,
          alt: e.altKey,
          shift: e.shiftKey,
          meta: e.metaKey,
        },
        type: 'key_down',
      });
    },
    [isInteractive, interaction, onKeyEvent, platformModifierKeys]
  );

  const handleTypeSubmit = useCallback(() => {
    const value = typeInput;
    if (!value || !interaction.isReady) {
      return;
    }
    if (pendingModifier) {
      if (value.length === 1) {
        void interaction.key({
          key: value,
          reason: 'User type from live stream key panel',
          modifiers: {
            command: pendingModifier === 'command' || undefined,
            option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
            control: pendingModifier === 'control' || undefined,
            shift: pendingModifier === 'shift' || undefined,
          },
        });
      } else {
        void interaction.type({
          text: value,
          reason: `User type from live stream key panel (${pendingModifier})`,
        });
      }
      setTypeInput('');
      setPendingModifier(null);
      return;
    }
    void interaction.type({
      text: value,
      reason: 'User type from live stream key panel',
    });
    setTypeInput('');
  }, [interaction, pendingModifier, typeInput]);

  const handleFixedKey = useCallback(
    (key: string) => {
      if (!interaction.isReady) return;
      if (['command', 'control', 'option', 'alt', 'shift', 'fn'].includes(key)) {
        setPendingModifier(key);
        return;
      }
      void interaction.key({
        key,
        reason: 'User fixed key from live stream key panel',
        modifiers: {
          command: pendingModifier === 'command' || undefined,
          option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
          control: pendingModifier === 'control' || undefined,
          shift: pendingModifier === 'shift' || undefined,
        },
      });
      setPendingModifier(null);
    },
    [interaction, pendingModifier]
  );

  const windowIdsMatch = useCallback(
    (left: string | null | undefined, right: string | null | undefined) => {
      if (!left || !right) {
        return false;
      }
      if (left === right) {
        return true;
      }
      const leftNumeric = extractNumericId(left, { prefix: 'window' }) ?? extractNumericId(left);
      const rightNumeric = extractNumericId(right, { prefix: 'window' }) ?? extractNumericId(right);
      return leftNumeric != null && rightNumeric != null && leftNumeric === rightNumeric;
    },
    []
  );

  const findMatchingStream = useCallback(
    (nextAppId: string, nextWindowId?: string) => {
      const normalizedAppId = nextAppId.trim().toLowerCase();
      const candidates = availableStreamsRef.current;
      const byWindow = nextWindowId
        ? candidates.find(
            stream =>
              stream.appId?.toLowerCase() === normalizedAppId &&
              windowIdsMatch(String(stream.windowId ?? ''), nextWindowId)
          )
        : null;
      if (byWindow) return byWindow;
      return candidates.find(stream => stream.appId?.toLowerCase() === normalizedAppId) ?? null;
    },
    [windowIdsMatch]
  );

  const waitForStreamAndOpen = useCallback(
    async (nextAppId: string, nextWindowId?: string) => {
      if (!onOpenStream) {
        return;
      }
      const maxAttempts = 12;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const match = findMatchingStream(nextAppId, nextWindowId);
        if (match?.streamId && match?.sessionId) {
          onOpenStream(match.sessionId, match.streamId, 'header_apps');
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    },
    [findMatchingStream, onOpenStream]
  );

  const fetchRemoteApps = useCallback(async () => {
    if (!sessionId || !agentId) return;
    setAppsLoading(true);
    setAppsError(null);
    try {
      const result = await p1_desktopTools.desktop(
        {
          action: 'list',
        } as any,
        'UI: List running desktop apps for stream switcher',
        {
          agentId: agentId ?? undefined,
          sessionId: sessionId ?? undefined,
          source: 'user',
          userInitiated: true,
        }
      );
      if ((result as any)?.isError || (result as any)?.success === false) {
        throw new Error((result as any)?.error || 'Failed to list applications');
      }
      const apps = ((result as any)?.data?.apps ?? (result as any)?.apps ?? []) as Array<{
        appId?: string;
        appName?: string;
        name?: string;
        frontmost?: boolean;
        icon?: string | null;
        windows?: Array<{
          windowId?: string | number;
          id?: string | number;
          title?: string;
          isFrontmost?: boolean;
        }>;
      }>;
      const normalized = apps
        .filter(app => app?.appId || app?.appName || app?.name)
        .map(app => ({
          name: app.appName || app.name || app.appId || 'Unknown App',
          appId: app.appId || app.appName || app.name || 'unknown',
          frontmost: Boolean(app.frontmost),
          windows: (app.windows || [])
            .map(window => ({
              id: String(window.windowId ?? window.id ?? ''),
              title: window.title || '',
              isFrontmost: Boolean(window.isFrontmost),
            }))
            .filter(window => window.id.length > 0),
          icon: app.icon ?? null,
        }))
        .filter(app => app.windows.length > 0);
      setRemoteApps(normalized);
    } catch (error) {
      console.warn('[VisualLiveStreamWindow] Failed to fetch app list:', error);
      setAppsError('Unable to load applications.');
    } finally {
      setAppsLoading(false);
    }
  }, [agentId, sessionId]);

  const handleSwitchDesktop = useCallback(async () => {
    if (!sessionId || !agentId) return;
    setSwitchingStream(true);
    try {
      await p1_desktopTools.desktop(
        {
          action: 'view',
          appId: 'desktop',
          ...(desktopDisplayId != null ? { display: desktopDisplayId } : { display: 1 }),
          visionMode: 'skip',
          fast: true,
          streamTransport: 'webrtc',
        } as any,
        'UI: Switch to desktop stream from stream header',
        {
          agentId: agentId ?? undefined,
          sessionId: sessionId ?? undefined,
          source: 'user',
          userInitiated: true,
        }
      );
      await waitForStreamAndOpen(
        'desktop',
        desktopDisplayId != null ? `display-${desktopDisplayId}` : undefined
      );
      setShowAppsPanel(false);
    } catch (error) {
      console.warn('[VisualLiveStreamWindow] Failed to switch to desktop stream:', error);
    } finally {
      setSwitchingStream(false);
    }
  }, [agentId, desktopDisplayId, sessionId, waitForStreamAndOpen]);

  const handleSwitchAppWindow = useCallback(
    async (target: RemoteAppWindowTarget) => {
      if (!sessionId || !agentId) return;
      setSwitchingStream(true);
      try {
        const numericWindowId = Number(target.windowId);
        await p1_desktopTools.desktop(
          {
            action: 'view',
            appId: target.appId,
            ...(Number.isFinite(numericWindowId) ? { windowId: numericWindowId } : {}),
            windowTitle: target.windowTitle || undefined,
            visionMode: 'skip',
            fast: true,
            streamTransport: 'webrtc',
          } as any,
          'UI: Switch app stream from stream header',
          {
            agentId: agentId ?? undefined,
            sessionId: sessionId ?? undefined,
            source: 'user',
            userInitiated: true,
          }
        );
        await waitForStreamAndOpen(target.appId, target.windowId || undefined);
        setShowAppsPanel(false);
      } catch (error) {
        console.warn('[VisualLiveStreamWindow] Failed to switch app stream:', error);
      } finally {
        setSwitchingStream(false);
      }
    },
    [agentId, sessionId, waitForStreamAndOpen]
  );

  // Focus the interactive container when entering interact mode
  useEffect(() => {
    if (isInteractive && interactiveContainerRef.current) {
      interactiveContainerRef.current.focus();
    }
  }, [isInteractive]);

  // Handle focus button click - brings the window/app/tab to the foreground
  const handleFocusWindow = useCallback(async () => {
    if (!appId) {
      return;
    }

    if (appId === WELL_KNOWN_APP_IDS.DESKTOP) {
      try {
        await p1_desktopTools.desktop(
          {
            action: 'view',
            appId: 'desktop',
            ...(desktopDisplayId != null ? { display: desktopDisplayId } : {}),
            fast: true,
            visionMode: 'skip',
          },
          'UI: Focus desktop stream from live stream',
          {
            agentId: agentId ?? undefined,
            sessionId: sessionId ?? undefined,
            source: 'user',
            userInitiated: true,
          }
        );
      } catch (error) {
        console.error('[VisualLiveStreamWindow] Failed to refocus desktop stream:', error);
      }
      return;
    }

    const focusDesktopChromeWindow = async () => {
      if (!isChromeAppId(appId)) {
        return;
      }

      const baseFocusArgs = { appId } as const;
      const titleFocusArgs =
        typeof windowName === 'string' && windowName.trim().length > 0
          ? { windowTitle: windowName.trim() }
          : undefined;

      const focusArgs = {
        action: 'focus',
        ...baseFocusArgs,
        ...(titleFocusArgs ?? {}),
      } as const;

      const focusResult = await p1_desktopTools.desktop(
        focusArgs,
        'UI: Focus Chrome window from live stream',
        {
          agentId: agentId ?? undefined,
          sessionId: sessionId ?? undefined,
          source: 'user',
          userInitiated: true,
        }
      );

      if (titleFocusArgs && focusResult.success === false) {
        await p1_desktopTools.desktop(
          {
            action: 'focus',
            ...baseFocusArgs,
          } as const,
          'UI: Focus Chrome window from live stream (fallback)',
          {
            agentId: agentId ?? undefined,
            sessionId: sessionId ?? undefined,
            source: 'user',
            userInitiated: true,
          }
        );
      }
    };

    try {
      if (isExtensionBrowserStream) {
        if (browserTabId == null) {
          return;
        }
        await focusDesktopChromeWindow();
        await new Promise(resolve => setTimeout(resolve, 150));
        const switchResult = await p1_browserTools.browser(
          {
            action: 'switch_tab',
            tabId: browserTabId,
            ...(browserInteractionWindowId ? { windowId: browserInteractionWindowId } : {}),
          },
          'UI: Focus browser tab from live stream',
          {
            agentId: agentId ?? undefined,
            sessionId: sessionId ?? undefined,
            source: 'user',
            userInitiated: true,
          }
        );
        if (switchResult.isError || switchResult.success === false) {
          await p1_desktopTools.desktop(
            {
              action: 'focus',
              appId,
            },
            'UI: Fallback Chrome focus after tab switch failure',
            {
              agentId: agentId ?? undefined,
              sessionId: sessionId ?? undefined,
              source: 'user',
              userInitiated: true,
            }
          );
        }
        // Switching the tab in the active Chrome window also focuses the owning browser window.
        return;
      }
      const numericWindowId = extractNumericId(windowId, { prefix: 'window' });
      await p1_desktopTools.desktop(
        {
          action: 'focus',
          appId,
          ...(numericWindowId != null ? { windowId: numericWindowId } : {}),
        },
        'UI: Focus window from live stream',
        {
          agentId: agentId ?? undefined,
          sessionId: sessionId ?? undefined,
          source: 'user',
          userInitiated: true,
        }
      );
    } catch (error) {
      console.error('[VisualLiveStreamWindow] Failed to focus window:', error);
    }
  }, [
    appId,
    appName,
    windowName,
    streamId,
    agentId,
    sessionId,
    isExtensionBrowserStream,
    browserTabId,
    browserInteractionWindowId,
    windowId,
    desktopDisplayId,
  ]);

  // Determine if focus button should be shown
  // Only show for app streams (not desktop/display-level streams)
  const canFocusWindow = Boolean(appId && sessionId && agentId);
  const keyPanelRows = useMemo(() => {
    const platform: 'mac' | 'windows' = isMacPlatform() ? 'mac' : 'windows';
    return fixedDesktopModifierKeyRows(platform);
  }, []);
  const modifierPanelRows = useMemo(
    () => keyPanelRows.filter(item => item.key !== 'escape'),
    [keyPanelRows]
  );
  const pendingModifierLabel = useMemo(() => {
    if (!pendingModifier) return null;
    return keyPanelRows.find(item => item.key === pendingModifier)?.label ?? pendingModifier;
  }, [keyPanelRows, pendingModifier]);
  const sendPreviewLabel = useMemo(() => {
    if (!pendingModifierLabel) return t('common.action.send');
    return t('liveStream.visualWindow.sendWithModifier', {
      modifier: pendingModifierLabel,
      text: typeInput || '...',
    });
  }, [pendingModifierLabel, t, typeInput]);
  const appWindowTargets = useMemo<RemoteAppWindowTarget[]>(() => {
    return remoteApps.flatMap(app =>
      app.windows.map(window => ({
        appId: app.appId,
        appName: app.name,
        windowId: window.id,
        windowTitle: window.title || app.name,
        isFrontmost: window.isFrontmost || app.frontmost,
      }))
    );
  }, [remoteApps]);
  const headerRightContent =
    !isPreview && isInteractive ? (
      <div className="relative flex items-center gap-1">
        <div className="relative">
          <button
            onClick={() => {
              setShowTypePanel(false);
              setShowAppsPanel(value => {
                const next = !value;
                if (next) {
                  void fetchRemoteApps();
                }
                return next;
              });
            }}
            className="p-1 hover:bg-slate-700 text-slate-300 hover:text-white rounded transition-colors text-xs font-semibold"
            title={t('liveStream.visualWindow.switchAppStreamTitle')}
          >
            <AppWindow className="h-4 w-4" />
          </button>
          {showAppsPanel ? (
            <div className="absolute right-0 top-8 z-40 w-80 max-h-80 overflow-auto rounded-lg border border-slate-700 bg-slate-900/95 p-2 shadow-2xl">
              <button
                onClick={() => void handleSwitchDesktop()}
                disabled={switchingStream}
                className="mb-2 flex w-full items-center justify-between rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700 disabled:opacity-60"
              >
                <span>{t('liveStream.visualWindow.desktop')}</span>
                {switchingStream ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              </button>
              {appsLoading ? (
                <div className="py-3 text-center text-xs text-slate-300">
                  {t('liveStream.visualWindow.loadingApps')}
                </div>
              ) : null}
              {appsError ? <div className="py-2 text-xs text-amber-200">{appsError}</div> : null}
              {!appsLoading && remoteApps.length === 0 && !appsError ? (
                <div className="py-3 text-center text-xs text-slate-400">
                  {t('liveStream.visualWindow.noAppWindowsAvailable')}
                </div>
              ) : null}
              <div className="flex flex-col gap-1">
                {appWindowTargets.map(target => (
                  <button
                    key={`${target.appId}:${target.windowId || target.windowTitle}`}
                    onClick={() => void handleSwitchAppWindow(target)}
                    disabled={switchingStream}
                    className="flex w-full items-center justify-between rounded border border-slate-700 bg-slate-800 px-2 py-1 text-left text-xs text-slate-100 hover:bg-slate-700 disabled:opacity-60"
                    title={`${target.appName} - ${target.windowTitle}`}
                  >
                    <span className="truncate">
                      {target.appName}
                      {target.windowTitle ? ` - ${target.windowTitle}` : ''}
                    </span>
                    {target.isFrontmost ? (
                      <span className="text-[10px] text-emerald-300">
                        {t('liveStream.visualWindow.active')}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        <button
          onClick={() => {
            setShowAppsPanel(false);
            setShowTypePanel(value => !value);
          }}
          className="p-1 hover:bg-slate-700 text-slate-300 hover:text-white rounded transition-colors text-xs font-semibold"
          title={t('liveStream.visualWindow.typeAndKeysTitle')}
        >
          <Keyboard className="h-4 w-4" />
        </button>
        {showTypePanel ? (
          <div className="absolute right-0 top-8 z-40 w-72 rounded-lg border border-slate-700 bg-slate-900/95 p-2 shadow-2xl">
            <div className="mb-2 grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1">
              <button
                onClick={() => handleFixedKey('escape')}
                className="rounded border border-slate-700 bg-slate-800 px-1 py-1 text-[10px] text-slate-100 hover:bg-slate-700"
              >
                Esc
              </button>
              {FUNCTION_KEYS.map(fnKey => (
                <button
                  key={fnKey}
                  onClick={() => handleFixedKey(fnKey.toLowerCase())}
                  className="rounded border border-slate-700 bg-slate-800 px-0.5 py-1 text-[10px] text-slate-100 hover:bg-slate-700"
                >
                  {fnKey}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              {pendingModifierLabel ? (
                <span className="inline-flex items-center rounded border border-sky-500/60 bg-sky-600/20 px-2 py-1 text-[11px] text-sky-100">
                  {pendingModifierLabel}+
                </span>
              ) : null}
              <input
                value={typeInput}
                onChange={e => setTypeInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleTypeSubmit();
                  }
                }}
                placeholder={
                  pendingModifierLabel
                    ? t('liveStream.visualWindow.typeWithModifierPlaceholder', {
                        modifier: pendingModifierLabel,
                      })
                    : t('liveStream.visualWindow.typeTextPlaceholder')
                }
                className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500"
              />
              <button
                onClick={handleTypeSubmit}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700"
              >
                {sendPreviewLabel}
              </button>
            </div>
            <div className="mt-2 grid grid-cols-5 gap-1">
              {modifierPanelRows.map(item => (
                <button
                  key={item.key}
                  onClick={() => handleFixedKey(item.key)}
                  className={`rounded border px-2 py-1 text-[11px] ${
                    pendingModifier === item.key
                      ? 'border-sky-500 bg-sky-600/20 text-sky-100'
                      : 'border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700'
                  }`}
                  title={item.key}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    ) : undefined;

  // Container classes based on variant
  // Full variant: max-h-[85vh] ensures it fits in viewport, flex-col for proper layout
  // Preview: rounded-xl, Full: rounded-xl to align with dialog container radius
  const containerClasses = isPreview
    ? `relative rounded-xl border border-slate-800/70 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col${borderless ? ' h-full' : ''}`
    : 'flex flex-col overflow-visible rounded-xl border border-slate-800/70 max-h-[85vh]';

  const imageAnnotationOverlays = useMemo<ImageAnnotationOverlay[]>(() => {
    if (!isImageHighlightingAnnotation(currentAction)) {
      return [];
    }
    const regions = currentAction.imageAnnotations ?? [];
    if (!regions.length) {
      return [];
    }
    const { imageWidth, imageHeight, offsetX, offsetY } = annotationLayout;
    if (!imageWidth || !imageHeight) {
      return [];
    }
    const referenceWidth = frameImageNaturalSize.width || imageWidth;
    const referenceHeight = frameImageNaturalSize.height || imageHeight;
    if (!referenceWidth || !referenceHeight) {
      return [];
    }

    const toNormalizedRect = (
      bbox: AnnotationBox | undefined
    ): { left: number; right: number; top: number; bottom: number } | null => {
      if (!bbox) {
        return null;
      }
      const leftRaw = Math.min(bbox.topLeft.x, bbox.bottomLeft.x);
      const rightRaw = Math.max(bbox.topRight.x, bbox.bottomRight.x);
      const topRaw = Math.min(bbox.topLeft.y, bbox.topRight.y);
      const bottomRaw = Math.max(bbox.bottomLeft.y, bbox.bottomRight.y);
      if (bbox.normalized) {
        return { left: leftRaw, right: rightRaw, top: topRaw, bottom: bottomRaw };
      }
      return {
        left: leftRaw / referenceWidth,
        right: rightRaw / referenceWidth,
        top: topRaw / referenceHeight,
        bottom: bottomRaw / referenceHeight,
      };
    };

    return regions.reduce<ImageAnnotationOverlay[]>((overlays, region, index) => {
      const normalizedRect = toNormalizedRect(region.absoluteBoundingBox);
      if (!normalizedRect) {
        return overlays;
      }
      const widthNorm = Math.max(0, normalizedRect.right - normalizedRect.left);
      const heightNorm = Math.max(0, normalizedRect.bottom - normalizedRect.top);
      if (widthNorm <= 0 || heightNorm <= 0) {
        return overlays;
      }
      overlays.push({
        id: region.id ?? `image-annotation-${index}`,
        label: region.label ?? t('liveStream.visualWindow.annotation'),
        color: region.color ?? '#f5b342',
        left: offsetX + normalizedRect.left * imageWidth,
        top: offsetY + normalizedRect.top * imageHeight,
        width: widthNorm * imageWidth,
        height: heightNorm * imageHeight,
      });
      return overlays;
    }, []);
  }, [annotationLayout, currentAction, frameImageNaturalSize, t]);

  // Compute click indicator position for main image
  const clickIndicator = useMemo(() => {
    if (!hasClickCoordinates(currentAction)) return null;
    const layout = annotationLayout;
    if (layout.imageWidth <= 0 || layout.imageHeight <= 0) return null;

    const coords = currentAction.coordinates;
    // Get bounds from annotation or use natural image size
    const bounds = (coords as any).windowBounds ?? {
      x: 0,
      y: 0,
      width: frameImageNaturalSize.width || layout.imageWidth,
      height: frameImageNaturalSize.height || layout.imageHeight,
    };

    if (!bounds.width || !bounds.height) return null;

    const offsetX = bounds.x ?? 0;
    const offsetY = bounds.y ?? 0;
    const normX = Math.min(Math.max((coords.x - offsetX) / bounds.width, 0), 1);
    const normY = Math.min(Math.max((coords.y - offsetY) / bounds.height, 0), 1);

    return {
      left: layout.offsetX + normX * layout.imageWidth,
      top: layout.offsetY + normY * layout.imageHeight,
    };
  }, [currentAction, annotationLayout, frameImageNaturalSize]);

  // Format timestamp for frame strip
  const formatTimestamp = (ts: number) => {
    const date = new Date(ts);
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    const ms = String(date.getMilliseconds()).padStart(3, '0')[0];
    return `${hours}:${minutes}:${seconds}.${ms}`;
  };

  // Show timeline in full variant with multiple frames
  const showTimeline = !isPreview && hasMultipleFrames;

  return (
    <div
      className={`${containerClasses} ${className ?? ''}`}
      style={{
        // In borderless mode, let the container size be controlled by its parent
        // (e.g., micro preview uses a smaller container)
        ...(isPreview && !borderless
          ? { height: `${previewHeight - 10}px`, minHeight: `${previewHeight - 10}px` }
          : {}),
        ...(fitPreviewToContent && isPreview
          ? { width: 'fit-content', maxWidth: '100%' }
          : { width: '100%' }),
        ...(zIndex !== undefined ? { zIndex, position: 'relative' as const } : {}),
      }}
    >
      {/* Header - hidden in borderless mode */}
      {!borderless && (
        <LiveStreamWindowHeader
          title={title}
          browserProfileId={browserProfileId}
          variant={variant}
          status={status}
          showControls={showControls}
          onClose={onClose}
          stream={event}
          rightContent={headerRightContent}
          onFocus={canFocusWindow ? handleFocusWindow : undefined}
        />
      )}

      {/* Visual content body */}
      <div
        ref={el => {
          mediaContainerRef.current = el;
          interactiveContainerRef.current = el;
        }}
        className={`${isPreview ? (borderless ? 'flex-1' : '') : 'min-h-[200px] flex-1'} ${isInteractive ? 'cursor-crosshair' : ''} relative flex items-center justify-center bg-black outline-none overflow-hidden`}
        style={isPreview && !borderless ? { height: `${previewBodyHeight}px` } : undefined}
        onClick={isInteractive ? handleClick : undefined}
        onPointerDown={isInteractive ? () => interactiveContainerRef.current?.focus() : undefined}
        onDoubleClick={isInteractive ? handleDoubleClick : undefined}
        onContextMenu={isInteractive ? handleContextMenu : undefined}
        onWheel={isInteractive ? handleWheel : undefined}
        onKeyDown={isInteractive ? handleKeyDown : undefined}
        tabIndex={isInteractive ? 0 : undefined}
        role={isInteractive ? 'application' : undefined}
        aria-label={
          isInteractive
            ? t('liveStream.visualWindow.interactiveAriaLabel', { streamType })
            : undefined
        }
      >
        {hasContent ? (
          <>
            {/* Main image display */}
            <div className="relative flex h-full w-full items-center justify-center p-2">
              {showWebRtcVideo ? (
                <video
                  ref={webRtcVideoRef}
                  className={`max-h-full max-w-full select-none object-contain transition-opacity duration-150 ${isInteractive ? 'pointer-events-none' : ''}`}
                  style={
                    zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: 'center' } : {}
                  }
                  muted
                  playsInline
                  autoPlay
                />
              ) : (
                <SecureImage
                  ref={mediaElementRef as React.RefObject<HTMLImageElement>}
                  src={frameSrc}
                  assetId={selectedFrame?.path}
                  alt={title}
                  className={`max-h-full max-w-full select-none object-contain transition-opacity duration-150 ${isInteractive ? 'pointer-events-none' : ''}`}
                  style={
                    zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: 'center' } : {}
                  }
                  draggable={false}
                  onLoad={e => {
                    handleImageLoad(e);
                    const target = e.currentTarget as HTMLImageElement;
                    logLiveStream('info', '[LiveStream] Image loaded', {
                      streamId,
                      sessionId,
                      src: frameSrc?.slice(0, 200),
                      currentSrc: target.currentSrc?.slice(0, 200),
                      naturalWidth: target.naturalWidth,
                      naturalHeight: target.naturalHeight,
                    });
                    console.log(
                      `[VisualLiveStreamWindow] Image loaded ${JSON.stringify({
                        streamId,
                        sessionId,
                        src: frameSrc?.slice(0, 120),
                        currentSrc: target.currentSrc?.slice(0, 120),
                        naturalWidth: target.naturalWidth,
                        naturalHeight: target.naturalHeight,
                      })}`
                    );
                  }}
                  onError={e => {
                    const target = e.currentTarget as HTMLImageElement;
                    logLiveStream('error', '[LiveStream] Image load error', {
                      streamId,
                      sessionId,
                      src: frameSrc?.slice(0, 200),
                      currentSrc: target.currentSrc?.slice(0, 200),
                      complete: target.complete,
                      naturalWidth: target.naturalWidth,
                      naturalHeight: target.naturalHeight,
                      apiBaseUrl:
                        typeof window !== 'undefined'
                          ? ((window as any).__API_BASE_URL__ ?? null)
                          : null,
                    });
                    console.error('[VisualLiveStreamWindow] Image load error:', {
                      src: frameSrc?.slice(0, 80),
                      currentSrc: target.currentSrc?.slice(0, 80),
                      complete: target.complete,
                      naturalWidth: target.naturalWidth,
                      naturalHeight: target.naturalHeight,
                    });
                    const retryState = retryStateRef.current;
                    if (
                      desiredFrameSrc &&
                      retryState.src === desiredFrameSrc &&
                      !retryState.retried
                    ) {
                      retryState.retried = true;
                      retryState.timeoutId = window.setTimeout(() => {
                        retryState.timeoutId = null;
                        setRetryBump(prev => prev + 1);
                      }, 2000);
                    }
                  }}
                />
              )}
              {showFramePendingOverlay ? (
                <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/45 backdrop-blur-[1px]">
                  <div className="flex items-center rounded-md border border-slate-700/70 bg-slate-900/85 px-2 py-2 text-xs text-slate-200">
                    <Loader2 className="h-4 w-4 animate-spin text-slate-200/85" />
                  </div>
                </div>
              ) : null}
              {!showWebRtcVideo &&
                imageAnnotationOverlays.map(box => {
                  const borderColor = toRgba(box.color, 0.85);
                  const fillColor = toRgba(box.color, 0.22);
                  return (
                    <div
                      key={box.id}
                      className="absolute pointer-events-none z-20"
                      style={{
                        left: box.left,
                        top: box.top,
                        width: box.width,
                        height: box.height,
                      }}
                    >
                      <div
                        className="absolute inset-0 rounded-md border-2"
                        style={{
                          borderColor,
                        }}
                      >
                        <div
                          className="absolute inset-0 rounded-md animate-pulse"
                          style={{
                            backgroundColor: fillColor,
                          }}
                        />
                      </div>
                      <div
                        className="absolute -top-5 left-0 rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                        title={box.label}
                        style={{
                          backgroundColor: borderColor,
                          color: '#0f172a',
                        }}
                      >
                        {box.label}
                      </div>
                    </div>
                  );
                })}
              {/* Click location indicator - only show in full variant */}
              {!showWebRtcVideo && clickIndicator && !isPreview && (
                <div
                  className="pointer-events-none absolute h-6 w-6 rounded-full border-4 border-red-500 bg-red-500/30 animate-pulse z-30"
                  style={{
                    left: clickIndicator.left,
                    top: clickIndicator.top,
                    transform: 'translate(-50%, -50%)',
                  }}
                />
              )}
              {/* Action description overlay */}
              {currentAction?.toolReason && !isPreview && (
                <div className="absolute bottom-3 left-3 rounded-md bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 border border-slate-700/60 z-20">
                  {currentAction.toolReason}
                </div>
              )}
            </div>
          </>
        ) : hasAnnotations && !isPreview ? (
          // Show annotations even when no frames are available (full variant only)
          <div className="flex h-full w-full flex-col items-center justify-center p-4">
            <div className="mb-4 text-slate-500 text-sm">
              {t('liveStream.visualWindow.waitingForVisualContent')}
            </div>
            {latestAnnotation && (
              <div className="rounded-lg bg-slate-900/80 border border-slate-700/60 p-4 max-w-md">
                <div className="text-xs text-slate-400 uppercase tracking-wide mb-1">
                  {(latestAnnotation as any).displayName ||
                    latestAnnotation.action ||
                    t('liveStream.visualWindow.toolAction')}
                </div>
                <div className="text-slate-200 text-sm">
                  {latestAnnotation.toolReason || latestAnnotation.action}
                </div>
              </div>
            )}
            {isRunning && <Loader2 className="h-6 w-6 animate-spin text-slate-500 mt-4" />}
          </div>
        ) : isRunning ? (
          <div className="flex h-full w-full items-center justify-center">
            <div className="flex items-center gap-2 text-slate-400">
              <Loader2 className="h-8 w-8 animate-spin" />
              {webRtcBootstrapping ? (
                <span className="text-xs">{t('liveStream.visualWindow.connectingLiveStream')}</span>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center px-4 text-center text-sm text-slate-400">
            {t('liveStream.visualWindow.noPreviewAvailable')}
          </div>
        )}
      </div>

      {/* Frame timeline (full variant only, with multiple frames) */}
      {showTimeline && (
        <div className="flex-shrink-0 border-t border-slate-700 bg-slate-900">
          {/* Frame thumbnails */}
          <div
            ref={frameStripRef}
            onScroll={handleFrameStripScroll}
            className="flex gap-1 overflow-x-auto px-2 py-2.5 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-slate-900"
          >
            {filteredFrames.map((frame, idx) => {
              const thumbSrc = resolveSessionAssetSrc([frame.path]);
              const isActive = idx === currentFrameIndex;

              // Get original index in visualFrames for action lookup
              const originalFrameIndex = visualFrames.findIndex(f => f === frame);
              const frameAction = frameToActionMap.get(originalFrameIndex);

              return (
                <div
                  key={`${frame.path}-${idx}`}
                  onClick={() => {
                    setCurrentFrameIndex(idx);
                    // Clear pinned frame when user manually selects a different frame
                    setPinnedFrameTimestamp(null);
                  }}
                  className={`flex-shrink-0 cursor-pointer transition-all ${
                    isActive
                      ? 'ring-1 ring-sky-500 scale-105'
                      : 'opacity-60 hover:opacity-100 hover:scale-105'
                  }`}
                >
                  {/* Timestamp above thumbnail */}
                  <div className="text-center text-[7px] text-slate-500 mb-0.5 font-mono">
                    {formatTimestamp(frame.timestamp).slice(3)}
                  </div>
                  <div
                    className="relative"
                    style={{ width: 56, height: 35 }}
                    data-frame-index={originalFrameIndex}
                  >
                    <SecureImage
                      src={thumbSrc ?? ''}
                      assetId={frame.path}
                      alt={t('liveStream.visualWindow.frameAlt', { index: idx + 1 })}
                      className="h-[35px] w-[56px] object-contain rounded border border-slate-700 bg-black"
                      draggable={false}
                      onLoad={e => {
                        if (frameAction && hasClickCoordinates(frameAction)) {
                          const img = e.currentTarget as HTMLImageElement;
                          thumbnailSizeMap.current.set(originalFrameIndex, {
                            naturalWidth: img.naturalWidth,
                            naturalHeight: img.naturalHeight,
                          });
                          setThumbnailSizeVersion(v => v + 1);
                        }
                      }}
                    />
                    {/* Click indicator on thumbnail */}
                    {frameAction && hasClickCoordinates(frameAction) ? (
                      <div
                        className="absolute w-3 h-3 -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                        style={(() => {
                          const coords = frameAction.coordinates;
                          const bounds =
                            (coords as any).windowBounds ?? (coords as any).bounds ?? null;
                          const natural = thumbnailSizeMap.current.get(originalFrameIndex);
                          const refWidth = bounds?.width || natural?.naturalWidth || 1280;
                          const refHeight = bounds?.height || natural?.naturalHeight || 720;
                          const normX = Math.min(
                            Math.max((coords.x - (bounds?.x ?? 0)) / refWidth, 0),
                            1
                          );
                          const normY = Math.min(
                            Math.max((coords.y - (bounds?.y ?? 0)) / refHeight, 0),
                            1
                          );
                          const containerW = 56;
                          const containerH = 35;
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
                    <div className="text-center text-[8px] text-sky-400 mt-0.5 truncate max-w-[56px]">
                      {(
                        frameAction.toolReason?.replace(/^(Click|Navigate|Scroll|Type):\s*/i, '') ||
                        frameAction.action ||
                        ''
                      ).slice(0, 12)}
                    </div>
                  ) : (
                    <div className="h-[12px]" />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Footer with annotation - hidden in borderless mode */}
      {!borderless && <LiveStreamWindowFooter text={footerText} variant={variant} />}
    </div>
  );
});

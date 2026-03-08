import { useTypedTranslation } from '@/i18n';

import {
  type KeyboardEvent,
  type MouseEvent,
  type TouchEvent,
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

import { getChatAPI } from '../../../api/chat-api';
import { isRemoteUserChat } from '../../../config/api';
import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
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
import { buildDesktopFocusSelectors } from './visualStreamFocus';
import {
  extractNumericId,
  hasVisualStreamInteractionContext,
  resolveBrowserStreamTarget,
  resolveDesktopDisplayId,
  shouldUseDedicatedWebRtcVisualStream,
} from './visualStreamIdentity';
import { getTouchDistance } from './visualStreamTouchUtils';
import { getWebRtcLiveStreamKey, requestWebRtcRetryForStream } from './webRtcLiveStreamState';

const CHROME_APP_ID = 'com.google.Chrome';
const isChromeAppId = (value: string): boolean =>
  value.trim().toLowerCase() === CHROME_APP_ID.toLowerCase();

const isMacPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? '');
};

const buildBrowserAppFocusSelector = ({
  appId,
  appName,
}: {
  appId?: string | null;
  appName?: string | null;
}): { appId?: string; appName?: string } => {
  const normalizedAppId = typeof appId === 'string' ? appId.trim() : '';
  const normalizedAppName = typeof appName === 'string' ? appName.trim() : '';
  if (!isMacPlatform()) {
    return normalizedAppName ? { appName: normalizedAppName } : { appId: normalizedAppId };
  }
  return normalizedAppId ? { appId: normalizedAppId } : { appName: normalizedAppName };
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
  return frames.filter(
    (frame): frame is VisualFrame => frame.type === 'visual' && isRenderableFramePath(frame.path)
  );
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

type ActiveTouchGestureState =
  | {
      kind: 'tap';
      startX: number;
      startY: number;
      moved: boolean;
    }
  | {
      kind: 'pinch';
      initialDistance: number;
      initialZoom: number;
    };

const ZERO_FRAME_RECOVERY_DELAY_MS = 900;
const ZERO_FRAME_RECOVERY_MAX_ATTEMPTS = 3;
const zeroFrameRecoveryAttemptsByStream = new Map<string, number>();

const isRenderableFramePath = (path: string | null | undefined): path is string =>
  typeof path === 'string' && path.length > 0 && !path.startsWith('data:');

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
  onChangeStartFrame,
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
  const streamType = useMemo(() => getVisualStreamType(appId), [appId]);

  const { isExtensionBrowserStream, browserTabId, browserInteractionWindowId } = useMemo(
    () =>
      resolveBrowserStreamTarget({
        appId,
        streamId,
        windowId,
        streamType,
      }),
    [appId, streamId, streamType, windowId]
  );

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

  const desktopDisplayId = useMemo(
    () =>
      resolveDesktopDisplayId({
        streamType,
        windowId,
      }),
    [streamType, windowId]
  );

  // Check if we have the required context for interactive mode
  // Allow interaction as long as we have the required identifiers - the resource may still be alive
  // even if the session has stopped. The backend will return an error if the resource is gone.
  const hasInteractionContext = useMemo(
    () =>
      hasVisualStreamInteractionContext({
        sessionId,
        agentId,
        streamType,
        appId,
        browserInteractionWindowId,
        browserTabId,
      }),
    [agentId, appId, browserInteractionWindowId, browserTabId, sessionId, streamType]
  );
  const shouldOfferLiveWebRtc = useMemo(
    () =>
      shouldUseDedicatedWebRtcVisualStream({
        appId,
        variant,
        status,
        sessionId,
        streamId,
        streamType,
        windowId,
      }),
    [appId, sessionId, status, streamId, streamType, variant, windowId]
  );
  const canSwitchToLiveWebRtc = shouldOfferLiveWebRtc && typeof onChangeStartFrame === 'function';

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
  const zoomRef = useRef(1);
  const availableStreamsRef = useRef<LiveStream[]>(availableVisualStreams ?? []);
  const typeInputRef = useRef<HTMLInputElement | null>(null);
  const activeTouchGestureRef = useRef<ActiveTouchGestureState | null>(null);
  const suppressNextClickRef = useRef(false);
  useEffect(() => {
    availableStreamsRef.current = availableVisualStreams ?? [];
  }, [availableVisualStreams]);

  const updateZoom = useCallback((nextZoom: number) => {
    const clamped = Math.min(3, Math.max(1, nextZoom));
    zoomRef.current = clamped;
    setZoom(prev => (prev === clamped ? prev : clamped));
  }, []);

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
  const rawVisualFrameCount = useMemo(
    () => (Array.isArray(frames) ? frames.filter(frame => frame.type === 'visual').length : 0),
    [frames]
  );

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
    if (
      status === 'running' &&
      currentCount > previousCount &&
      currentCount > 0 &&
      pinnedFrameTimestamp === null
    ) {
      setAutoScrollFrames(true);
      setCurrentFrameIndex(currentCount - 1);
    }
  }, [filteredFrames.length, pinnedFrameTimestamp, status]);

  // Selected frame (from scrubber/pin/startFrame)
  const selectedFrame = useMemo(() => {
    if (filteredFrames.length === 0) return null;
    const index = Math.min(currentFrameIndex, filteredFrames.length - 1);
    return filteredFrames[index] ?? null;
  }, [filteredFrames, currentFrameIndex]);

  // Resolve selected frame source URL
  const rawFrameSrc = useMemo(() => {
    if (!isRenderableFramePath(selectedFrame?.path)) {
      return null;
    }
    return resolveSessionAssetSrc([selectedFrame.path]) ?? null;
  }, [selectedFrame?.path]);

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

  const desiredFrameSrc = useMemo(() => {
    if (!rawFrameSrc) {
      return undefined;
    }
    if (!isRemoteUserChat()) {
      return rawFrameSrc;
    }
    return signedFrameSrc ?? undefined;
  }, [rawFrameSrc, signedFrameSrc]);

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

  // Double-buffer <img src> updates to avoid black flashes while the new frame decodes.
  const {
    src: frameSrc,
    value: currentFrame,
    isPending: framePending,
  } = useBufferedImageSwap(desiredFrameSrc, selectedFrame);
  const [failedFramePaths, setFailedFramePaths] = useState<string[]>([]);
  const displayedFramePath = currentFrame?.path ?? null;
  const displayedFrameFailed =
    displayedFramePath != null && failedFramePaths.includes(displayedFramePath);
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

  const interaction = useVisualStreamInteraction({
    sessionId: sessionId ?? '',
    agentId: agentId ?? '',
    streamType,
    windowId: browserInteractionWindowId,
    appId: streamType === 'app' ? appId : undefined,
    displayId: desktopDisplayId,
    tabId: browserTabId ?? undefined,
    screenshotWidth:
      currentFrame?.captureWidth ??
      (frameImageNaturalSize.width > 0 ? frameImageNaturalSize.width : undefined),
    screenshotHeight:
      currentFrame?.captureHeight ??
      (frameImageNaturalSize.height > 0 ? frameImageNaturalSize.height : undefined),
    enabled: isInteractive && hasInteractionContext,
  });

  const footerAnnotation = currentAction ?? latestAnnotation;
  const footerText = useMemo(() => formatFooterText(footerAnnotation), [footerAnnotation]);

  const isRunning = status === 'running';
  const hasContent = frameSrc != null && !displayedFrameFailed;
  const hasAnnotations = annotations && annotations.length > 0;
  const hasOnlyEmptyVisualFrames = rawVisualFrameCount > 0 && visualFrames.length === 0;

  useEffect(() => {
    if (!isRemoteUserChat() || !sessionId || !agentId || !streamId || status !== 'running') {
      return;
    }
    if (visualFrames.length > 0) {
      zeroFrameRecoveryAttemptsByStream.delete(`${sessionId}:${streamId}`);
      return;
    }

    const recoveryKey = `${sessionId}:${streamId}`;
    const attempts = zeroFrameRecoveryAttemptsByStream.get(recoveryKey) ?? 0;
    if (attempts >= ZERO_FRAME_RECOVERY_MAX_ATTEMPTS) {
      return;
    }

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const payload = await getChatAPI().getLiveStreamSnapshots(sessionId, agentId, {
            includeSnapshots: true,
            tail: 50,
          });
          const snapshots = payload?.snapshots ? Object.values(payload.snapshots) : [];
          if (snapshots.length === 0) {
            return;
          }
          const normalized = snapshots.filter((snapshot): snapshot is LiveStream =>
            Boolean(
              snapshot &&
              typeof snapshot === 'object' &&
              typeof (snapshot as LiveStream).streamId === 'string' &&
              typeof (snapshot as LiveStream).appId === 'string' &&
              typeof (snapshot as LiveStream).appName === 'string'
            )
          );
          if (normalized.length === 0) {
            return;
          }
          useLiveStreamStore.getState().hydrateStreams(sessionId, normalized, agentId);
          console.log(
            '[VisualLiveStreamWindow] Rehydrated live stream snapshots after zero-frame recovery',
            {
              sessionId,
              streamId,
              recoveredStreams: normalized.map(entry => ({
                streamId: entry.streamId,
                frameCount: Array.isArray(entry.frames) ? entry.frames.length : 0,
                status: entry.status,
              })),
            }
          );
        } catch (error) {
          console.warn('[VisualLiveStreamWindow] Zero-frame recovery failed', {
            sessionId,
            streamId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      })();
      zeroFrameRecoveryAttemptsByStream.set(recoveryKey, attempts + 1);
    }, ZERO_FRAME_RECOVERY_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [agentId, sessionId, status, streamId, visualFrames.length]);

  const getCurrentMediaElement = useCallback((): HTMLImageElement | null => {
    return mediaElementRef.current;
  }, []);

  // Measure annotation layout for overlay positioning
  const measureAnnotationLayout = useCallback(() => {
    const container = mediaContainerRef.current;
    const media = getCurrentMediaElement();
    if (!container || !media) {
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const imageRect = media.getBoundingClientRect();
    const nextLayout = {
      containerWidth: containerRect.width,
      containerHeight: containerRect.height,
      imageWidth: imageRect.width,
      imageHeight: imageRect.height,
      offsetX: imageRect.left - containerRect.left,
      offsetY: imageRect.top - containerRect.top,
    };
    setAnnotationLayout(prev =>
      prev.containerWidth === nextLayout.containerWidth &&
      prev.containerHeight === nextLayout.containerHeight &&
      prev.imageWidth === nextLayout.imageWidth &&
      prev.imageHeight === nextLayout.imageHeight &&
      prev.offsetX === nextLayout.offsetX &&
      prev.offsetY === nextLayout.offsetY
        ? prev
        : nextLayout
    );
  }, [getCurrentMediaElement]);

  // Observe resize for annotation layout
  useLayoutEffect(() => {
    measureAnnotationLayout();
    const observer = new ResizeObserver(() => {
      measureAnnotationLayout();
    });
    if (mediaContainerRef.current) {
      observer.observe(mediaContainerRef.current);
    }
    const mediaElement = getCurrentMediaElement();
    if (mediaElement) {
      observer.observe(mediaElement);
    }
    return () => {
      observer.disconnect();
    };
  }, [frameSrc, getCurrentMediaElement, measureAnnotationLayout, streamId]);

  // Handle image load to get natural dimensions
  const handleImageLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      const img = e.currentTarget;
      const nextWidth = img.naturalWidth || 0;
      const nextHeight = img.naturalHeight || 0;
      setFrameImageNaturalSize(prev =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight }
      );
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
      const media = getCurrentMediaElement();
      if (!media) {
        return null;
      }

      const rect = media.getBoundingClientRect();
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
      const frame = currentFrame;
      const captureWidth = resolveDimension(frame?.captureWidth, naturalWidth);
      const captureHeight = resolveDimension(frame?.captureHeight, naturalHeight);
      if (captureWidth === 0 || captureHeight === 0) {
        return null;
      }

      const normalizedX = relX / rect.width;
      const normalizedY = relY / rect.height;
      const captureX = Math.min(Math.max(normalizedX * captureWidth, 0), captureWidth);
      const captureY = Math.min(Math.max(normalizedY * captureHeight, 0), captureHeight);

      const clampValue = (value: number, max: number) => Math.min(Math.max(value, 0), max);

      const coords: InteractionCoordinateSet = {};

      if (!frame) {
        const directPoint = {
          x: Math.round(clampValue((captureX / captureWidth) * captureWidth, captureWidth)),
          y: Math.round(clampValue((captureY / captureHeight) * captureHeight, captureHeight)),
        };
        if (streamType === 'desktop') {
          coords.display = directPoint;
        } else if (streamType === 'app') {
          coords.window = directPoint;
        } else {
          coords.viewport = directPoint;
        }
        return coords;
      }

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
    [currentFrame, frameImageNaturalSize, getCurrentMediaElement, streamType]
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

      if (coordSet.viewport) {
        return {
          target: coordSet.viewport,
          screen: screenPoint,
          coordinateSystem: 'viewport',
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

  const triggerInteractionClick = useCallback(
    (
      clientX: number,
      clientY: number,
      clickType: 'left' | 'double' | 'right',
      mouseEventType: 'click' | 'double_click' | 'right_click',
      button: number,
      reason: string
    ) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      const coords = convertToImageCoordinates(clientX, clientY);
      const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) {
        return;
      }

      void interaction.click({
        x: target.x,
        y: target.y,
        clickType,
        reason,
        coordinateSystem,
      });

      onMouseEvent?.({
        x: screen?.x ?? target.x,
        y: screen?.y ?? target.y,
        button,
        type: mouseEventType,
      });
    },
    [convertToImageCoordinates, interaction, isInteractive, onMouseEvent, resolveInteractionPoints]
  );

  // Handle click on the visual stream
  const handleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      triggerInteractionClick(
        e.clientX,
        e.clientY,
        e.button === 2 ? 'right' : 'left',
        'click',
        e.button,
        'User click'
      );
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  // Handle double-click on the visual stream
  const handleDoubleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;
      triggerInteractionClick(
        e.clientX,
        e.clientY,
        'double',
        'double_click',
        e.button,
        'User double-click'
      );
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  // Handle right-click (context menu)
  const handleContextMenu = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;

      e.preventDefault(); // Prevent browser context menu
      triggerInteractionClick(e.clientX, e.clientY, 'right', 'right_click', 2, 'User right-click');
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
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
      const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
      const scrollOrigin =
        coordinateSystem === 'viewport' ||
        coordinateSystem === 'window' ||
        coordinateSystem === 'display'
          ? target
          : screen;

      void interaction.scroll({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        x: scrollOrigin?.x,
        y: scrollOrigin?.y,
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

  const handleTouchStart = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      interactiveContainerRef.current?.focus();

      if (event.touches.length >= 2) {
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        activeTouchGestureRef.current = {
          kind: 'pinch',
          initialDistance: getTouchDistance(firstTouch, secondTouch),
          initialZoom: zoomRef.current,
        };
        event.preventDefault();
        return;
      }

      const firstTouch = event.touches[0];
      if (!firstTouch) {
        return;
      }
      activeTouchGestureRef.current = {
        kind: 'tap',
        startX: firstTouch.clientX,
        startY: firstTouch.clientY,
        moved: false,
      };
    },
    [interaction.isReady, isInteractive]
  );

  const handleTouchMove = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      const activeGesture = activeTouchGestureRef.current;
      if (!activeGesture) {
        return;
      }

      if (activeGesture.kind === 'pinch') {
        if (event.touches.length < 2) {
          return;
        }
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        const nextDistance = getTouchDistance(firstTouch, secondTouch);
        if (nextDistance > 0 && activeGesture.initialDistance > 0) {
          updateZoom(activeGesture.initialZoom * (nextDistance / activeGesture.initialDistance));
        }
        event.preventDefault();
        return;
      }

      const firstTouch = event.touches[0];
      if (!firstTouch) {
        return;
      }
      const movement = Math.hypot(
        firstTouch.clientX - activeGesture.startX,
        firstTouch.clientY - activeGesture.startY
      );
      if (movement > 8) {
        activeTouchGestureRef.current = {
          ...activeGesture,
          moved: true,
        };
      }
    },
    [interaction.isReady, isInteractive, updateZoom]
  );

  const handleTouchEnd = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        activeTouchGestureRef.current = null;
        return;
      }

      const activeGesture = activeTouchGestureRef.current;
      if (!activeGesture) {
        return;
      }

      if (event.touches.length >= 2) {
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        activeTouchGestureRef.current = {
          kind: 'pinch',
          initialDistance: getTouchDistance(firstTouch, secondTouch),
          initialZoom: zoomRef.current,
        };
        return;
      }

      if (activeGesture.kind === 'pinch') {
        activeTouchGestureRef.current = null;
        return;
      }

      const touch = event.changedTouches[0] ?? event.touches[0];
      if (touch && !activeGesture.moved) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 350);
        triggerInteractionClick(touch.clientX, touch.clientY, 'left', 'click', 0, 'User tap');
      }
      activeTouchGestureRef.current = null;
      event.preventDefault();
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  const handleTouchCancel = useCallback(() => {
    activeTouchGestureRef.current = null;
  }, []);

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
      window.setTimeout(() => {
        typeInputRef.current?.focus();
      }, 0);
      return;
    }
    void interaction.type({
      text: value,
      reason: 'User type from live stream key panel',
    });
    setTypeInput('');
    window.setTimeout(() => {
      typeInputRef.current?.focus();
    }, 0);
  }, [interaction, pendingModifier, typeInput]);

  const handleReturnKeySubmit = useCallback(() => {
    if (!interaction.isReady) {
      return;
    }

    void interaction.key({
      key: 'enter',
      reason: 'User return key from live stream key panel',
      modifiers: {
        command: pendingModifier === 'command' || undefined,
        option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
        control: pendingModifier === 'control' || undefined,
        shift: pendingModifier === 'shift' || undefined,
      },
    });
    setPendingModifier(null);
    window.setTimeout(() => {
      typeInputRef.current?.focus();
    }, 0);
  }, [interaction, pendingModifier]);

  useEffect(() => {
    if (!showTypePanel) {
      return;
    }
    const focusTimer = window.setTimeout(() => {
      typeInputRef.current?.focus();
      typeInputRef.current?.select();
    }, 0);
    return () => {
      window.clearTimeout(focusTimer);
    };
  }, [showTypePanel]);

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
      requestWebRtcRetryForStream(
        getWebRtcLiveStreamKey(
          sessionId,
          desktopDisplayId != null ? `display-${desktopDisplayId}` : 'display-1'
        )
      );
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
        requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, target.windowId || null));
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

      const baseFocusArgs = buildBrowserAppFocusSelector({ appId, appName });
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
              ...buildBrowserAppFocusSelector({ appId, appName }),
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
      const focusSelectors = buildDesktopFocusSelectors({
        appId,
        appName,
        windowTitle: windowName,
        windowId: numericWindowId,
      });

      for (const selector of focusSelectors) {
        const result = await p1_desktopTools.desktop(
          {
            action: 'focus',
            ...selector,
          },
          'UI: Focus window from live stream',
          {
            agentId: agentId ?? undefined,
            sessionId: sessionId ?? undefined,
            source: 'user',
            userInitiated: true,
          }
        );
        if (!result?.isError && result?.success !== false) {
          return;
        }
      }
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
                ref={typeInputRef}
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
              <button
                onClick={handleReturnKeySubmit}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700"
              >
                Return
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

  // Show timeline in full variant with multiple frames, or with a Live slot that can switch back to WebRTC.
  const showTimeline =
    !isPreview && (hasMultipleFrames || (canSwitchToLiveWebRtc && filteredFrames.length > 0));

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
        style={{
          ...(isPreview && !borderless ? { height: `${previewBodyHeight}px` } : {}),
          ...(isInteractive ? { touchAction: 'none' as const } : {}),
        }}
        onClick={isInteractive ? handleClick : undefined}
        onPointerDown={isInteractive ? () => interactiveContainerRef.current?.focus() : undefined}
        onDoubleClick={isInteractive ? handleDoubleClick : undefined}
        onContextMenu={isInteractive ? handleContextMenu : undefined}
        onWheel={isInteractive ? handleWheel : undefined}
        onTouchStart={isInteractive ? handleTouchStart : undefined}
        onTouchMove={isInteractive ? handleTouchMove : undefined}
        onTouchEnd={isInteractive ? handleTouchEnd : undefined}
        onTouchCancel={isInteractive ? handleTouchCancel : undefined}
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
              <SecureImage
                ref={mediaElementRef as React.RefObject<HTMLImageElement>}
                src={displayedFrameFailed ? undefined : frameSrc}
                assetId={displayedFramePath ?? undefined}
                alt={title}
                className={`max-h-full max-w-full select-none object-contain transition-opacity duration-150 ${isInteractive ? 'pointer-events-none' : ''}`}
                style={zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: 'center' } : {}}
                draggable={false}
                onLoad={e => {
                  handleImageLoad(e);
                  if (displayedFramePath) {
                    setFailedFramePaths(prev =>
                      prev.includes(displayedFramePath)
                        ? prev.filter(path => path !== displayedFramePath)
                        : prev
                    );
                  }
                }}
                onError={e => {
                  const target = e.currentTarget as HTMLImageElement;
                  if (displayedFramePath) {
                    setFailedFramePaths(prev =>
                      prev.includes(displayedFramePath) ? prev : [...prev, displayedFramePath]
                    );
                  }
                  logLiveStream('error', '[LiveStream] Image load error', {
                    streamId,
                    sessionId,
                    path: displayedFramePath,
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
                }}
              />
              {showFramePendingOverlay ? (
                <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/45 backdrop-blur-[1px]">
                  <div className="flex items-center rounded-md border border-slate-700/70 bg-slate-900/85 px-2 py-2 text-xs text-slate-200">
                    <Loader2 className="h-4 w-4 animate-spin text-slate-200/85" />
                  </div>
                </div>
              ) : null}
              {imageAnnotationOverlays.map(box => {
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
              {clickIndicator && !isPreview && (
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
        ) : hasOnlyEmptyVisualFrames ? (
          <div className="h-full w-full bg-black" />
        ) : isRunning ? (
          <div className="flex h-full w-full items-center justify-center">
            <div className="flex items-center gap-2 text-slate-400">
              <Loader2 className="h-8 w-8 animate-spin" />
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
                    setPinnedFrameTimestamp(frame.timestamp);
                    setAutoScrollFrames(false);
                    onChangeStartFrame?.(frame.timestamp);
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
            {canSwitchToLiveWebRtc && filteredFrames.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  const latestIndex = Math.max(0, filteredFrames.length - 1);
                  setPinnedFrameTimestamp(null);
                  setAutoScrollFrames(true);
                  setCurrentFrameIndex(latestIndex);
                  onChangeStartFrame?.(null);
                }}
                className="flex-shrink-0 transition-all opacity-90 hover:opacity-100 hover:scale-105"
              >
                <div className="text-center text-[7px] text-slate-500 mb-0.5 font-mono">LIVE</div>
                <div
                  className={`flex h-[35px] w-[56px] items-center justify-center rounded border bg-black text-[10px] font-semibold uppercase tracking-[0.14em] ${
                    pinnedFrameTimestamp === null
                      ? 'border-emerald-400 text-emerald-300 ring-1 ring-emerald-400'
                      : 'border-slate-700 text-slate-400'
                  }`}
                >
                  Live
                </div>
              </button>
            ) : null}
          </div>
        </div>
      )}

      {/* Footer with annotation - hidden in borderless mode */}
      {!borderless && <LiveStreamWindowFooter text={footerText} variant={variant} />}
    </div>
  );
});

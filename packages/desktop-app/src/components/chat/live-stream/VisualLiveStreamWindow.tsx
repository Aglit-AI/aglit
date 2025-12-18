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
import { deriveStreamTitle } from '@aglit-ai/types';
import { Loader2 } from 'lucide-react';

import api from '../../../hooks/api';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { SecureImage, useSignedUrl } from '../../shared/SecureMedia';
import { LiveStreamWindowFooter, PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import type { LiveStreamInteractionMode, VisualStreamWindowProps } from './live-stream-props';
import {
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
} from './live-stream-props';
import { useBufferedImageSwap } from './useBufferedImageSwap';
import { getVisualStreamType, useVisualStreamInteraction } from './useVisualStreamInteraction';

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
    value.length === 3 ? value.split('').map(char => char + char).join('') : value;
  const hex = expand(normalized);
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    return fallback;
  }
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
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
  hideUserActionsFromAgent,
  variant = 'full',
  placement,
  onClose,
  onMinimize,
  onExpand,
  showControls = true,
  onMouseEvent,
  onScrollEvent,
  onKeyEvent,
  className,
  startFrame,
  zIndex,
  compact,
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

  const isPreview = variant === 'preview';
  const isSidePlacement = placement === 'side' || placement === 'bottom';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const previewHeight = isSidePlacement ? sideHeight : PREVIEW_HEIGHT;
  const previewBodyHeight = previewHeight - PREVIEW_HEADER_HEIGHT - PREVIEW_FOOTER_HEIGHT;

  // Internal mode state - only used in full variant
  const [mode, setMode] = useState<LiveStreamInteractionMode>('replay');

  // Zoom and pan state for full variant
  const [zoom, setZoom] = useState(1);
  const [panPosition, setPanPosition] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });

  // Interaction is only enabled in 'interact' mode and full variant
  const isInteractive = mode === 'interact' && !isPreview;

  // Determine stream type for tool mapping
  const streamType = useMemo(() => getVisualStreamType(appId), [appId]);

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
    const hasWindowId = typeof windowId === 'string' && windowId.trim().length > 0;
    switch (streamType) {
      case 'browser':
        return hasWindowId; // windowId
      case 'desktop':
        return true; // displayId is optional
      case 'app':
        // windowId is an opaque identifier (often "window:<id>:0") and should not be parsed here.
        return Boolean(appId && hasWindowId);
      default:
        return false;
    }
  }, [sessionId, agentId, streamType, windowId, appId]);

  // Use visual stream interaction hook for click/scroll/type
  // Only enable when we have all required context
  const interaction = useVisualStreamInteraction({
    sessionId: sessionId ?? '',
    agentId: agentId ?? '',
    streamType,
    // windowId is unified: for browser it's the browser context ID (string),
    // for app it's the platform window identifier, for desktop it's displayId
    windowId,
    appId: streamType === 'app' ? appId : undefined,
    displayId: desktopDisplayId,
    enabled: isInteractive && hasInteractionContext,
    hideUserActionsFromAgent,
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
  const [showAllFrames, setShowAllFrames] = useState(false);
  const [autoScrollFrames, setAutoScrollFrames] = useState(true);

  // State for interact mode text input
  const [interactInputText, setInteractInputText] = useState('');
  const interactInputRef = useRef<HTMLInputElement>(null);

  // Thumbnail natural sizes for click indicator positioning
  const thumbnailSizeMap = useRef<Map<number, { naturalWidth: number; naturalHeight: number }>>(
    new Map()
  );
  const [, setThumbnailSizeVersion] = useState(0);

  // Derive display title
  const title = useMemo(() => deriveStreamTitle(appName, windowName), [appName, windowName]);

  // Get visual frames
  const visualFrames = useMemo(() => getVisualFrames(frames), [frames]);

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
    if (showAllFrames || !annotations?.length) {
      return visualFrames;
    }

    const actionFrameIndices = new Set<number>();

    frameToActionMap.forEach((_, closestFrameIndex) => {
      if (closestFrameIndex > 0) actionFrameIndices.add(closestFrameIndex - 1);
      actionFrameIndices.add(closestFrameIndex);
      if (closestFrameIndex < visualFrames.length - 1)
        actionFrameIndices.add(closestFrameIndex + 1);
    });

    if (visualFrames.length > 0) {
      actionFrameIndices.add(visualFrames.length - 1);
    }

    return visualFrames.filter((_, index) => actionFrameIndices.has(index));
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

  // Sign the URL for remote session requests
  const { signedUrl: desiredFrameSrc } = useSignedUrl(rawFrameSrc ?? undefined);

  // Double-buffer <img src> updates to avoid black flashes while the new frame decodes.
  const { src: frameSrc, value: currentFrame } = useBufferedImageSwap(
    desiredFrameSrc,
    selectedFrame
  );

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
  const hasContent = frameSrc != null;
  const hasAnnotations = annotations && annotations.length > 0;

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

      if (streamType === 'browser') {
        return {
          target: coordSet.viewport ?? screenPoint,
          screen: screenPoint,
          coordinateSystem: 'viewport',
        };
      }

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

      // Don't capture modifier-only keys or navigation keys that should bubble
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) {
        return;
      }

      // Map special keys
      let text = '';
      switch (e.key) {
        case 'Enter':
          text = '\r';
          break;
        case 'Tab':
          text = '\t';
          break;
        case 'Escape':
          text = '<Escape>';
          break;
        case 'Backspace':
          text = '<Backspace>';
          break;
        case 'Delete':
          text = '<Delete>';
          break;
        case 'ArrowUp':
          text = '<Up>';
          break;
        case 'ArrowDown':
          text = '<Down>';
          break;
        case 'ArrowLeft':
          text = '<Left>';
          break;
        case 'ArrowRight':
          text = '<Right>';
          break;
        default:
          // For regular characters, use the key value
          if (e.key.length === 1) {
            text = e.key;
          }
          break;
      }

      if (text) {
        e.preventDefault();
        void interaction.type({ text });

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
      }
    },
    [isInteractive, interaction, onKeyEvent]
  );

  // Focus the interactive container when entering interact mode
  useEffect(() => {
    if (isInteractive && interactiveContainerRef.current) {
      interactiveContainerRef.current.focus();
    }
  }, [isInteractive]);

  // Focus the interact input when entering interact mode (for browser streams)
  useEffect(() => {
    if (isInteractive && streamType === 'browser' && interactInputRef.current) {
      // Small delay to allow UI to render
      setTimeout(() => interactInputRef.current?.focus(), 100);
    }
  }, [isInteractive, streamType]);

  // Handler for submitting text from the interact input bar
  const handleInteractInputSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!isInteractive || !interaction.isReady || !interactInputText.trim()) return;

      const textToSend = interactInputText;
      setInteractInputText(''); // Clear immediately for responsiveness

      try {
        // For browser, append \r to submit/press Enter
        await interaction.type({
          text: textToSend + '\\r',
          reason: 'User typed text',
        });
      } catch (error) {
        console.error('[VisualLiveStreamWindow] Failed to send text:', error);
        // Restore text on error
        setInteractInputText(textToSend);
      }
    },
    [isInteractive, interaction, interactInputText]
  );

  // Handler for text input keydown (to handle Enter without shift)
  const handleInteractInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void handleInteractInputSubmit(e as unknown as React.FormEvent);
      }
    },
    [handleInteractInputSubmit]
  );

  // Update frame rate when mode changes
  // Increase capture frame rate when interact mode is enabled
  // Interact mode: 2 FPS (500ms interval) for smoother interaction feedback
  useEffect(() => {
    // Start interactive capture when interact mode is enabled
    if (!isInteractive || !hasInteractionContext || !sessionId || !agentId) return;

    const startInteractiveCapture = async () => {
      if (streamType === 'browser') {
        // For browser: update capture settings with faster frame rate
        if (!windowId) return;
        const path = `/chats/${sessionId}/live-streams/browser/capture-settings`;
        await api
          .call({
            method: 'POST',
            path,
            body: { everyNthFrame: 1, interactiveMode: true },
          })
          .catch(() => {
            // Screencast may not be active - that's okay, user can still interact
          });
      } else if (streamType === 'desktop') {
        // For desktop: start interactive capture (bypasses session-active check)
        const displayId = desktopDisplayId ?? 1;
        const startPath = `/chats/${sessionId}/live-streams/desktop/start-interactive-capture`;
        await api
          .call({
            method: 'POST',
            path: startPath,
            body: { displayId, agentId, intervalMs: 500 },
          })
          .catch(err => {
            console.warn(
              '[VisualLiveStreamWindow] Failed to start desktop interactive capture:',
              err
            );
          });
      } else if (streamType === 'app' && appId && windowId) {
        // For app: attempt to start interactive capture for smoother feedback.
        const startPath = `/chats/${sessionId}/live-streams/app/start-interactive-capture`;
        await api
          .call({
            method: 'POST',
            path: startPath,
            body: { appId: appId, windowId, agentId, intervalMs: 500 },
          })
          .catch(err => {
            console.warn('[VisualLiveStreamWindow] Failed to start app interactive capture:', err);
          });
      }
    };

    startInteractiveCapture();

    // Cleanup: Reset to default rate when interact mode is disabled or component unmounts
    return () => {
      if (streamType === 'browser' && windowId) {
        const path = `/chats/${sessionId}/live-streams/browser/capture-settings`;
        api
          .call({
            method: 'POST',
            path,
            body: { everyNthFrame: 3, interactiveMode: false },
          })
          .catch(() => {});
      }
      // For desktop/app, the interactive capture will automatically stop when the stream is
      // no longer in interactive mode - no explicit cleanup needed as the capture loop
      // handles this via the interactiveStreams set
    };
  }, [
    isInteractive,
    hasInteractionContext,
    sessionId,
    windowId,
    streamType,
    agentId,
    desktopDisplayId,
    appId,
  ]);

  // ============================================================================
  // Zoom and Pan Handlers (for full variant, non-interactive mode)
  // ============================================================================

  const isZoomEnabled = !isPreview && !isInteractive;

  const handleZoomIn = useCallback(() => {
    setZoom(prev => Math.min(prev + 0.25, 4));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom(prev => Math.max(prev - 0.25, 0.25));
  }, []);

  const handleResetZoom = useCallback(() => {
    setZoom(1);
    setPanPosition({ x: 0, y: 0 });
  }, []);

  const handleZoomWheel = useCallback(
    (e: WheelEvent<HTMLDivElement>) => {
      if (!isZoomEnabled) return;
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.1 : 0.1;
      setZoom(prev => Math.max(0.25, Math.min(4, prev + delta)));
    },
    [isZoomEnabled]
  );

  const handlePanStart = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      // Only allow panning when zoomed in (zoom > 1)
      if (!isZoomEnabled || zoom <= 1 || e.button !== 0) return;
      e.preventDefault();
      setIsPanning(true);
      setPanStart({ x: e.clientX - panPosition.x, y: e.clientY - panPosition.y });
    },
    [isZoomEnabled, zoom, panPosition]
  );

  const handlePanMove = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!isPanning) return;
      setPanPosition({
        x: e.clientX - panStart.x,
        y: e.clientY - panStart.y,
      });
    },
    [isPanning, panStart]
  );

  const handlePanEnd = useCallback(() => {
    setIsPanning(false);
  }, []);

  // Reset pan when frame changes (in non-interactive mode), but only at default zoom
  // This prevents frustrating pan resets when zoomed in on a live stream
  useEffect(() => {
    if (!isInteractive && zoom === 1) {
      setPanPosition({ x: 0, y: 0 });
    }
  }, [currentFrameIndex, isInteractive, zoom]);

  // Container classes based on variant
  // Full variant: max-h-[85vh] ensures it fits in viewport, flex-col for proper layout
  const containerClasses = isPreview
    ? 'relative rounded-xl border border-slate-800/70 bg-slate-950/85 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col'
    : 'flex flex-col overflow-hidden rounded-2xl bg-slate-950/95 border border-slate-800/70 max-h-[85vh]';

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
        label: region.label ?? 'Annotation',
        color: region.color ?? '#f5b342',
        left: offsetX + normalizedRect.left * imageWidth,
        top: offsetY + normalizedRect.top * imageHeight,
        width: widthNorm * imageWidth,
        height: heightNorm * imageHeight,
      });
      return overlays;
    }, []);
  }, [annotationLayout, currentAction, frameImageNaturalSize]);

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

  const interactUnavailableMessage = useMemo(() => {
    if (hasInteractionContext) return null;
    if (!sessionId || !agentId) {
      return 'Waiting for session context. Ensure the stream is associated with an active chat session.';
    }
    if (streamType === 'app' && !windowId) {
      return 'Waiting for window id. Interact becomes available once the stream has a valid window target.';
    }
    return 'Waiting for interaction context. Ensure the stream has a valid target.';
  }, [agentId, hasInteractionContext, sessionId, streamType, windowId]);

  return (
    <div
      className={`${containerClasses} ${className ?? ''}`}
      style={{
        ...(isPreview
          ? { height: `${previewHeight - 10}px`, minHeight: `${previewHeight - 10}px` }
          : {}),
        ...(zIndex !== undefined ? { zIndex, position: 'relative' as const } : {}),
      }}
    >
      {/* Header */}
      <LiveStreamWindowHeader
        title={title}
        browserProfileId={browserProfileId}
        variant={variant}
        status={status}
        showControls={showControls}
        onClose={onClose}
        onMinimize={onMinimize}
        onExpand={onExpand}
        stream={event}
        mode={mode}
        onModeChange={setMode}
        supportsInteract
      />
      {mode === 'interact' && !hasInteractionContext && !isPreview && (
        <div className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-[11px] uppercase tracking-[0.12em] text-amber-200">
          <span className="font-semibold">Interact unavailable</span>
          <span className="text-amber-100/80 normal-case tracking-normal">
            {interactUnavailableMessage}
          </span>
        </div>
      )}

      {/* Zoom controls bar (separate row below header, above image) */}
      {isZoomEnabled && (
        <div className="flex items-center justify-end px-3 py-1.5 bg-slate-900/80 border-b border-slate-800/50">
          <div className="flex items-center gap-1 bg-slate-800/50 rounded-md border border-slate-700 px-1">
            <button
              type="button"
              onClick={handleZoomOut}
              className="p-1 hover:bg-slate-700 text-slate-300 hover:text-slate-100 rounded transition-colors"
              title="Zoom out"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" />
              </svg>
            </button>
            <button
              type="button"
              onClick={handleResetZoom}
              className="px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-slate-100 hover:bg-slate-700 rounded transition-colors min-w-[2.5rem]"
              title="Reset zoom"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={handleZoomIn}
              className="p-1 hover:bg-slate-700 text-slate-300 hover:text-slate-100 rounded transition-colors"
              title="Zoom in"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 4v16m8-8H4"
                />
              </svg>
            </button>
          </div>
        </div>
      )}

      {/* Visual content body */}
      <div
        ref={el => {
          mediaContainerRef.current = el;
          interactiveContainerRef.current = el;
        }}
        className={`${isPreview ? 'cursor-pointer' : 'min-h-[200px] flex-1'} ${isInteractive ? 'cursor-crosshair' : isZoomEnabled && zoom > 1 ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : ''} relative flex items-center justify-center bg-black outline-none overflow-hidden`}
        style={isPreview ? { height: `${previewBodyHeight}px` } : undefined}
        onClick={isPreview ? onExpand : isInteractive ? handleClick : undefined}
        onDoubleClick={isInteractive ? handleDoubleClick : undefined}
        onContextMenu={isInteractive ? handleContextMenu : undefined}
        onWheel={isInteractive ? handleWheel : isZoomEnabled ? handleZoomWheel : undefined}
        onMouseDown={isZoomEnabled && zoom > 1 ? handlePanStart : undefined}
        onMouseMove={isPanning ? handlePanMove : undefined}
        onMouseUp={isPanning ? handlePanEnd : undefined}
        onMouseLeave={isPanning ? handlePanEnd : undefined}
        onKeyDown={isInteractive ? handleKeyDown : undefined}
        tabIndex={isInteractive ? 0 : undefined}
        role={isInteractive ? 'application' : undefined}
        aria-label={
          isInteractive
            ? `Interactive ${streamType} stream - click, scroll, or type to interact`
            : undefined
        }
      >
        {hasContent ? (
          <>
            {/* Main image display */}
            <div
              className="relative flex h-full w-full items-center justify-center p-2"
              style={
                isZoomEnabled
                  ? {
                      transform: `translate(${panPosition.x}px, ${panPosition.y}px) scale(${zoom})`,
                      transformOrigin: 'center center',
                      transition: isPanning ? 'none' : 'transform 0.1s ease-out',
                    }
                  : undefined
              }
            >
              <img
                ref={mediaElementRef as React.RefObject<HTMLImageElement>}
                src={frameSrc}
                alt={title}
                className={`max-h-full max-w-full select-none object-contain transition-opacity duration-150 ${isInteractive ? 'pointer-events-none' : ''}`}
                draggable={false}
                onLoad={e => {
                  console.log(
                    '[VisualLiveStreamWindow] Image loaded successfully:',
                    frameSrc?.slice(0, 60)
                  );
                  handleImageLoad(e);
                }}
                onError={e => {
                  const target = e.currentTarget as HTMLImageElement;
                  console.error('[VisualLiveStreamWindow] Image load error:', {
                    src: frameSrc?.slice(0, 80),
                    currentSrc: target.currentSrc?.slice(0, 80),
                    complete: target.complete,
                    naturalWidth: target.naturalWidth,
                    naturalHeight: target.naturalHeight,
                  });
                }}
              />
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
            <div className="mb-4 text-slate-500 text-sm">Waiting for visual content...</div>
            {latestAnnotation && (
              <div className="rounded-lg bg-slate-900/80 border border-slate-700/60 p-4 max-w-md">
                <div className="text-xs text-slate-400 uppercase tracking-wide mb-1">
                  {(latestAnnotation as any).displayName ||
                    latestAnnotation.action ||
                    'Tool Action'}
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
            <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
          </div>
        ) : (
          <div className="flex h-full items-center justify-center px-4 text-center text-sm text-slate-400">
            No preview available
          </div>
        )}
      </div>

      {/* Interact mode input bar (browser streams only, replaces timeline) */}
      {isInteractive && streamType === 'browser' && !isPreview && (
        <form
          onSubmit={handleInteractInputSubmit}
          className="flex-shrink-0 border-t border-slate-700 bg-slate-900/95 px-3 py-3"
        >
          <div className="flex items-center gap-2">
            <input
              ref={interactInputRef}
              type="text"
              value={interactInputText}
              onChange={e => setInteractInputText(e.target.value)}
              onKeyDown={handleInteractInputKeyDown}
              placeholder="Type text and press Enter to send..."
              className="flex-1 rounded-lg border border-slate-600 bg-slate-800/80 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
              disabled={!interaction.isReady}
            />
            <button
              type="submit"
              disabled={!interaction.isReady || !interactInputText.trim()}
              className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Send
            </button>
          </div>
          <p className="mt-1.5 text-xs text-slate-500">
            Click on the image above to interact. Text will be typed and Enter pressed.
          </p>
        </form>
      )}

      {/* Frame timeline (full variant only, with multiple frames, hidden in interact mode) */}
      {showTimeline && !isInteractive && (
        <div className="flex-shrink-0 border-t border-slate-700 bg-slate-900 max-h-[180px]">
          {/* Frame filter toggle */}
          <div className="flex items-center justify-between px-3 py-2 border-b border-slate-700/50">
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">
                {filteredFrames.length} of {visualFrames.length} frames
              </span>
            </div>
            <button
              onClick={() => setShowAllFrames(!showAllFrames)}
              className="flex items-center gap-2 px-2 py-1 text-xs rounded hover:bg-slate-800 transition-colors"
              title={showAllFrames ? 'Show only frames with tool annotations' : 'Show all frames'}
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

          {/* Frame thumbnails */}
          <div
            ref={frameStripRef}
            onScroll={handleFrameStripScroll}
            className="flex gap-2 overflow-x-auto p-3 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-slate-900"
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
                    <SecureImage
                      src={thumbSrc ?? ''}
                      alt={`Frame ${idx + 1}`}
                      className="h-20 w-32 object-contain rounded border border-slate-700 bg-black"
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
                    <div className="text-center text-[9px] text-sky-400 mt-0.5 px-1 truncate max-w-[128px]">
                      {frameAction.toolReason?.replace(/^(Click|Navigate|Scroll|Type):\s*/i, '') ||
                        frameAction.action}
                    </div>
                  ) : (
                    <div className="h-[14px]" />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Footer with annotation */}
      <LiveStreamWindowFooter text={footerText} variant={variant} />
    </div>
  );
});

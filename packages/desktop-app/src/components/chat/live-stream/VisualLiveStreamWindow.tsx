import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { LiveStreamEvent, ToolAnnotation, VisualFrame } from '@aglit-ai/types';
import { deriveStreamTitle } from '@aglit-ai/types';
import { Loader2 } from 'lucide-react';

import {
  computeNormalizedAnnotationBox,
  extractAnnotationMetadata,
} from '../../../utils/annotationMetadata';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { LiveStreamWindowFooter, PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader, type LiveStreamWindowVariant } from './LiveStreamWindowHeader';

export interface VisualLiveStreamWindowProps {
  /** The live stream event containing visual frames and annotations */
  event: LiveStreamEvent;
  /** Display variant - 'preview' for dock/compact view, 'full' for expanded window */
  variant?: LiveStreamWindowVariant;
  /** Callback when window is closed */
  onClose?: () => void;
  /** Callback when window is minimized */
  onMinimize?: () => void;
  /** Callback when window is expanded */
  onExpand?: () => void;
  /** Whether to show window control buttons */
  showControls?: boolean;
  /** Additional CSS classes */
  className?: string;
}

// Style constants for preview variant
const PREVIEW_HEIGHT = 220;
const PREVIEW_HEADER_HEIGHT = 40;
const PREVIEW_BODY_HEIGHT = PREVIEW_HEIGHT - PREVIEW_HEADER_HEIGHT - PREVIEW_FOOTER_HEIGHT;

/**
 * Extract visual frames from the event's frames array.
 */
function getVisualFrames(frames: LiveStreamEvent['frames']): VisualFrame[] {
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
 */
function formatFooterText(annotation: ToolAnnotation | null): string | null {
  if (!annotation) {
    return null;
  }

  if (annotation.toolReason) {
    return annotation.toolReason;
  }

  if (annotation.action) {
    return annotation.action;
  }

  return null;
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
  variant = 'full',
  onClose,
  onMinimize,
  onExpand,
  showControls = true,
  className,
}: VisualLiveStreamWindowProps) {
  const { streamId, appName, windowName, frames, annotations, status, metadata } = event;

  const isPreview = variant === 'preview';

  // Refs for annotation layout calculation
  const mediaContainerRef = useRef<HTMLDivElement | null>(null);
  const mediaElementRef = useRef<HTMLImageElement | null>(null);
  const frameStripRef = useRef<HTMLDivElement | null>(null);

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
  const footerText = useMemo(() => formatFooterText(latestAnnotation), [latestAnnotation]);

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

  // Current frame index for playback
  const [currentFrameIndex, setCurrentFrameIndex] = useState(() =>
    Math.max(0, filteredFrames.length - 1)
  );

  // Auto-scroll frame strip when new frames arrive
  useEffect(() => {
    if (!autoScrollFrames) return;
    const el = frameStripRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollLeft = el.scrollWidth;
    });
  }, [autoScrollFrames, filteredFrames.length]);

  // Update current frame when filtered frames change
  useEffect(() => {
    if (filteredFrames.length > 0) {
      setCurrentFrameIndex(filteredFrames.length - 1);
    }
  }, [filteredFrames.length]);

  // Current frame for display
  const currentFrame = useMemo(() => {
    if (filteredFrames.length === 0) return null;
    const index = Math.min(currentFrameIndex, filteredFrames.length - 1);
    return filteredFrames[index] ?? null;
  }, [filteredFrames, currentFrameIndex]);

  // Resolve current frame source URL
  const frameSrc = useMemo(() => {
    if (!currentFrame?.path) return null;
    return resolveSessionAssetSrc([currentFrame.path]) ?? null;
  }, [currentFrame]);

  // Get current action for the selected frame
  const currentAction = useMemo(() => {
    if (!currentFrame || !annotations?.length) return null;

    let closestAction: ToolAnnotation | null = null;
    let minTimeDiff = Infinity;

    for (const annotation of annotations) {
      const timeDiff = Math.abs(annotation.timestamp - currentFrame.timestamp);
      if (timeDiff < minTimeDiff) {
        minTimeDiff = timeDiff;
        closestAction = annotation;
      }
    }

    // Tolerance: 5 seconds
    if (closestAction && minTimeDiff < 5000) {
      return closestAction;
    }

    return null;
  }, [annotations, currentFrame]);

  // Extract annotation metadata for bounding box display
  const annotationMetadata = useMemo(() => extractAnnotationMetadata(metadata), [metadata]);
  const annotationBox = useMemo(
    () => computeNormalizedAnnotationBox(annotationMetadata),
    [annotationMetadata]
  );
  const annotationLabel = annotationMetadata?.label ?? annotationMetadata?.text ?? null;

  const isRunning = status === 'running';
  const isError = status === 'error';
  const hasContent = frameSrc != null;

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

  // Container classes based on variant
  const containerClasses = isPreview
    ? 'relative rounded-xl border border-slate-800/70 bg-slate-950/85 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col'
    : 'flex min-h-0 flex-col overflow-hidden rounded-2xl bg-slate-950/95 border border-slate-800/70';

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
      style={
        isPreview ? { height: `${PREVIEW_HEIGHT}px`, minHeight: `${PREVIEW_HEIGHT}px` } : undefined
      }
    >
      {/* Header */}
      <LiveStreamWindowHeader
        title={title}
        variant={variant}
        status={status}
        showControls={showControls}
        onClose={onClose}
        onMinimize={onMinimize}
        onExpand={onExpand}
      />

      {/* Visual content body */}
      <div
        ref={mediaContainerRef}
        className={`${isPreview ? '' : 'flex-1 min-h-0'} relative flex items-center justify-center bg-black`}
        style={isPreview ? { height: `${PREVIEW_BODY_HEIGHT}px` } : undefined}
      >
        {hasContent ? (
          <>
            {/* Main image display */}
            {annotationBox ? (
              <div className="relative flex h-full w-full items-center justify-center">
                <img
                  ref={mediaElementRef as React.RefObject<HTMLImageElement>}
                  src={frameSrc}
                  alt={annotationLabel ?? title}
                  className="max-h-full max-w-full select-none object-contain transition-opacity duration-150"
                  draggable={false}
                  onLoad={handleImageLoad}
                />
                {/* Annotation bounding box overlay */}
                {(() => {
                  const layout = annotationLayout;
                  const hasValidLayout = layout.imageWidth > 0 && layout.imageHeight > 0;
                  const box = annotationBox;
                  const computedStyle = hasValidLayout
                    ? {
                        left: `${layout.offsetX + box.minX * layout.imageWidth}px`,
                        top: `${layout.offsetY + box.minY * layout.imageHeight}px`,
                        width: `${box.width * layout.imageWidth}px`,
                        height: `${box.height * layout.imageHeight}px`,
                      }
                    : {
                        left: `${box.minX * 100}%`,
                        top: `${box.minY * 100}%`,
                        width: `${box.width * 100}%`,
                        height: `${box.height * 100}%`,
                      };
                  return (
                    <div
                      className="pointer-events-none absolute border-[4px] border-amber-400/90 bg-amber-200/15 shadow-[0_0_25px_rgba(245,179,66,0.45)]"
                      style={{
                        ...computedStyle,
                        zIndex: 30,
                      }}
                    >
                      {annotationLabel && (
                        <span className="absolute -top-8 left-0 rounded bg-amber-400 px-3 py-1 text-[12px] font-semibold uppercase tracking-wide text-slate-900 shadow-lg">
                          {annotationLabel}
                        </span>
                      )}
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="relative flex h-full w-full items-center justify-center p-2">
                <img
                  ref={mediaElementRef as React.RefObject<HTMLImageElement>}
                  src={frameSrc}
                  alt={title}
                  className="max-h-full max-w-full select-none object-contain transition-opacity duration-150"
                  draggable={false}
                  onLoad={handleImageLoad}
                />
                {/* Click location indicator */}
                {clickIndicator && (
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
                {currentAction?.toolReason && (
                  <div className="absolute bottom-3 left-3 rounded-md bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 border border-slate-700/60 z-20">
                    {currentAction.toolReason}
                  </div>
                )}
              </div>
            )}
          </>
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

      {/* Frame timeline (full variant only, with multiple frames) */}
      {showTimeline && (
        <div className="flex-shrink-0 border-t border-slate-700 bg-slate-900">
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
                      src={thumbSrc ?? ''}
                      alt={`Frame ${idx + 1}`}
                      className="h-20 w-32 object-contain rounded border border-slate-700 bg-black"
                      draggable={false}
                      onLoad={e => {
                        if (frameAction && hasClickCoordinates(frameAction)) {
                          const img = e.currentTarget;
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

import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import type { LiveStream, TerminalFrame, ToolAnnotation } from '@aglit-ai/types';
import { deriveStreamTitle } from '@aglit-ai/types';

import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { fetchTextWithSignedHeaders } from '../../shared/SecureMedia';
import { LiveStreamWindowFooter, PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import { TerminalStreamView } from './TerminalStreamView';
import type { LiveStreamInteractionMode, TerminalStreamWindowProps } from './live-stream-props';
import {
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
} from './live-stream-props';
import { useTerminalStream } from './useTerminalStream';

/**
 * Props for TerminalLiveStreamWindow.
 */
export type TerminalLiveStreamWindowProps = TerminalStreamWindowProps;

/**
 * Extract all terminal frames from the frames array.
 */
function getTerminalFrames(frames: LiveStream['frames']): TerminalFrame[] {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.filter((frame): frame is TerminalFrame => frame.type === 'terminal');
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
 * Format timestamp for display.
 */
function formatTimestamp(ts: number): string {
  const date = new Date(ts);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

/**
 * Truncate text to show first N characters with ellipsis.
 */
function truncateText(text: string, maxLength: number): string {
  if (!text || text.length <= maxLength) return text;
  return text.slice(0, maxLength) + '…';
}

/**
 * Get first non-empty line from terminal text for preview.
 */
function getFirstLine(text: string): string {
  if (!text) return '';
  const lines = text.split('\n').filter(line => line.trim().length > 0);
  return lines[0] ?? '';
}

/**
 * Cache for loaded terminal frame content
 */
const terminalContentCache = new Map<string, string>();

/**
 * Load terminal content from asset path
 */
async function loadTerminalContent(path: string): Promise<string> {
  // Check cache first
  const cached = terminalContentCache.get(path);
  if (cached !== undefined) {
    console.log('[TerminalLiveStreamWindow] Using cached terminal frame', {
      path,
      length: cached.length,
    });
    return cached;
  }

  try {
    const url = resolveSessionAssetSrc([path]);
    if (!url) {
      console.warn('[TerminalLiveStreamWindow] Could not resolve asset URL for frame', { path });
      return '';
    }

    console.log('[TerminalLiveStreamWindow] Fetching terminal frame', { path, url });
    // Use secure fetch with signed headers for remote session requests
    const content = await fetchTextWithSignedHeaders(url);
    console.log('[TerminalLiveStreamWindow] Loaded terminal frame content', {
      path,
      length: content?.length ?? 0,
    });
    // Cache the content
    terminalContentCache.set(path, content);
    return content;
  } catch (error) {
    console.warn(`[TerminalLiveStreamWindow] Error loading terminal content from ${path}:`, error);
    return '';
  }
}

/**
 * TerminalLiveStreamWindow - Renders a terminal stream with xterm.js.
 *
 * Uses:
 * - event.frames (TerminalFrame[]) for terminal content snapshots
 * - event.annotations for footer text (tool reasons)
 * - event.appName/windowName for title
 *
 * Supports two variants:
 * - 'preview': Compact view for dock display (fixed height, smaller controls)
 * - 'full': Expanded view with frame timeline for scrubbing through history
 *
 * Supports two interaction modes (full variant only):
 * - 'replay': View-only mode showing terminal history with frame navigation
 * - 'interact': Interactive mode allowing terminal input
 */
export const TerminalLiveStreamWindow = memo(function TerminalLiveStreamWindow({
  event,
  variant = 'full',
  placement,
  onClose,
  onMinimize,
  onExpand,
  showControls = true,
  onInput,
  className,
  hideUserActionsFromAgent,
  startFrame,
  zIndex,
  fitPreviewToContent = false,
  compact,
}: TerminalLiveStreamWindowProps) {
  const {
    streamId,
    sessionId,
    agentId,
    windowId,
    appName,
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

  // Interaction is only enabled in 'interact' mode and full variant
  const isInteractive = mode === 'interact' && !isPreview;

  // Frame timeline state
  const [showAllFrames, setShowAllFrames] = useState(false);
  const [autoScrollFrames, setAutoScrollFrames] = useState(true);
  const frameStripRef = useRef<HTMLDivElement | null>(null);

  // Check if we have the required context for interactive mode
  // Allow interaction as long as we have the required identifiers - the PTY may still be alive
  // even if the session has stopped. The backend will return an error if the resource is gone.
  const hasInteractionContext = Boolean(sessionId && agentId && windowId);
  const isStreamStatusRunning = status === 'running' || typeof status !== 'string';
  const shouldStreamLiveTerminal = hasInteractionContext && (isInteractive || isStreamStatusRunning);

  // Use terminal stream hook for interactive mode
  // Only enable when we have all required context
  // The hook connects to the live PTY regardless of session status
  const terminalStream = useTerminalStream({
    sessionId: sessionId ?? '',
    streamId,
    terminalSessionId: windowId,
    agentId: agentId ?? '', // hasInteractionContext ensures this is valid when enabled
    enabled: shouldStreamLiveTerminal,
    hideUserActionsFromAgent,
  });

  // Derive display title
  const title = useMemo(() => deriveStreamTitle(appName, windowName), [appName, windowName]);

  useEffect(() => {
    if (isPreview) {
      return;
    }
    console.log('[TerminalLiveStreamWindow] Fullscreen render/update', {
      streamId,
      sessionId,
      windowId,
      mode,
      hasInteractionContext,
      frameCount: frames?.length ?? 0,
    });
    return () => {
      if (!isPreview) {
        console.log('[TerminalLiveStreamWindow] Fullscreen cleanup', { streamId });
      }
    };
  }, [isPreview, streamId, sessionId, windowId, mode, hasInteractionContext, frames?.length]);

  useEffect(() => {
    if (isPreview) {
      return;
    }
    console.log('[TerminalLiveStreamWindow] Mode changed', {
      streamId,
      sessionId,
      windowId,
      mode,
      hasInteractionContext,
    });
  }, [isPreview, streamId, sessionId, windowId, mode, hasInteractionContext]);

  useEffect(() => {
    if (isPreview || !isInteractive) {
      return;
    }
    console.log('[TerminalLiveStreamWindow] Terminal stream status update', {
      streamId,
      status: terminalStream.status,
      lastChunkRevision: terminalStream.lastChunkRevision,
    });
  }, [isPreview, isInteractive, streamId, terminalStream.status, terminalStream.lastChunkRevision]);

  useEffect(() => {
    if (!isPreview && mode === 'interact' && !hasInteractionContext) {
      console.warn('[TerminalLiveStreamWindow] Interact mode requested without context', {
        streamId,
        sessionId,
        windowId,
      });
    }
  }, [isPreview, mode, hasInteractionContext, streamId, sessionId, windowId]);

  // Get all terminal frames (deduplicated by timestamp)
  const terminalFrames = useMemo(() => {
    const rawFrames = getTerminalFrames(frames);
    // Deduplicate by timestamp - keep the last frame for each timestamp
    const seenTimestamps = new Map<number, TerminalFrame>();
    for (const frame of rawFrames) {
      seenTimestamps.set(frame.timestamp, frame);
    }
    // Sort by timestamp to maintain order
    return Array.from(seenTimestamps.values()).sort((a, b) => a.timestamp - b.timestamp);
  }, [frames]);

  // Build frame-to-annotation map
  const frameToActionMap = useMemo(() => {
    const map = new Map<number, ToolAnnotation>();
    if (terminalFrames.length === 0 || !annotations?.length) return map;

    const findClosestFrameIndex = (targetTimestamp: number): number => {
      let low = 0;
      let high = terminalFrames.length - 1;

      if (terminalFrames.length === 0) return -1;
      if (targetTimestamp <= terminalFrames[0].timestamp) return 0;
      if (targetTimestamp >= terminalFrames[terminalFrames.length - 1].timestamp)
        return terminalFrames.length - 1;

      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if (terminalFrames[mid].timestamp === targetTimestamp) return mid;
        if (terminalFrames[mid].timestamp < targetTimestamp) low = mid + 1;
        else high = mid - 1;
      }

      const lower = Math.max(0, high);
      const upper = Math.min(terminalFrames.length - 1, low);
      const diffLower = Math.abs(targetTimestamp - terminalFrames[lower].timestamp);
      const diffUpper = Math.abs(targetTimestamp - terminalFrames[upper].timestamp);
      return diffLower <= diffUpper ? lower : upper;
    };

    annotations.forEach(annotation => {
      const actionTimestamp = annotation.timestamp;
      if (!Number.isFinite(actionTimestamp)) return;

      const closestFrameIndex = findClosestFrameIndex(actionTimestamp);
      const frame = terminalFrames[closestFrameIndex];
      const minTimeDiff = Math.abs(actionTimestamp - frame.timestamp);

      if (closestFrameIndex >= 0 && minTimeDiff < 10000) {
        map.set(closestFrameIndex, annotation);
      }
    });

    return map;
  }, [terminalFrames, annotations]);

  // Find the frame closest to startFrame timestamp
  const startFrameIndex = useMemo((): number | null => {
    if (startFrame === undefined || startFrame === null) return null;
    if (terminalFrames.length === 0) return null;

    let closestIndex = -1;
    let minTimeDiff = Infinity;

    for (let i = 0; i < terminalFrames.length; i++) {
      const frame = terminalFrames[i];
      const timeDiff = Math.abs(startFrame - frame.timestamp);
      if (timeDiff < minTimeDiff) {
        minTimeDiff = timeDiff;
        closestIndex = i;
      }
    }

    return closestIndex >= 0 ? closestIndex : null;
  }, [startFrame, terminalFrames]);

  // Filter frames to show only important ones (with annotations + neighbors)
  // Also include the startFrame if provided
  const filteredFrames = useMemo(() => {
    if (showAllFrames || !annotations?.length) {
      return terminalFrames;
    }

    const actionFrameIndices = new Set<number>();

    frameToActionMap.forEach((_, closestFrameIndex) => {
      if (closestFrameIndex > 0) actionFrameIndices.add(closestFrameIndex - 1);
      actionFrameIndices.add(closestFrameIndex);
      if (closestFrameIndex < terminalFrames.length - 1)
        actionFrameIndices.add(closestFrameIndex + 1);
    });

    // Always include the last frame
    if (terminalFrames.length > 0) {
      actionFrameIndices.add(terminalFrames.length - 1);
    }

    // Include the startFrame index if provided (so we can navigate to it)
    if (startFrameIndex !== null) {
      if (startFrameIndex > 0) actionFrameIndices.add(startFrameIndex - 1);
      actionFrameIndices.add(startFrameIndex);
      if (startFrameIndex < terminalFrames.length - 1) actionFrameIndices.add(startFrameIndex + 1);
    }

    return terminalFrames.filter((_, index) => actionFrameIndices.has(index));
  }, [terminalFrames, frameToActionMap, showAllFrames, annotations, startFrameIndex]);

  // Find the starting frame index in filteredFrames based on startFrame prop (timestamp in ms)
  const resolveStartFrameIndex = useCallback((): number | null => {
    if (startFrameIndex === null) return null;
    if (filteredFrames.length === 0) return null;

    // The target frame from terminalFrames
    const targetFrame = terminalFrames[startFrameIndex];
    if (!targetFrame) return null;

    // Find the index of this frame in filteredFrames
    const indexInFiltered = filteredFrames.findIndex(f => f.timestamp === targetFrame.timestamp);

    return indexInFiltered >= 0 ? indexInFiltered : null;
  }, [startFrameIndex, filteredFrames, terminalFrames]);

  // Track the pinned frame timestamp when startFrame is applied
  const [pinnedFrameTimestamp, setPinnedFrameTimestamp] = useState<number | null>(null);

  // Current frame index for playback
  const [currentFrameIndex, setCurrentFrameIndex] = useState(() =>
    Math.max(0, filteredFrames.length - 1)
  );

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
        setPinnedFrameTimestamp(pinnedFrame.timestamp);
        setAutoScrollFrames(false);
      }
    }
  }, [filteredFrames, pinnedFrameTimestamp, resolveStartFrameIndex, startFrame]);

  // Auto-scroll frame strip when new frames arrive
  useEffect(() => {
    if (!autoScrollFrames) return;
    const el = frameStripRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollLeft = el.scrollWidth;
    });
  }, [autoScrollFrames, filteredFrames.length]);

  // Update current frame when filtered frames change (only if not pinned and no startFrame)
  useEffect(() => {
    // Don't auto-update if we have a pinned frame or if startFrame is provided
    // (startFrame effect will handle positioning)
    if (pinnedFrameTimestamp !== null) return;
    if (startFrame !== undefined && startFrame !== null) return;
    if (filteredFrames.length > 0) {
      setCurrentFrameIndex(filteredFrames.length - 1);
    }
  }, [filteredFrames.length, pinnedFrameTimestamp, startFrame]);

  // Current frame for display
  const currentFrame = useMemo(() => {
    if (filteredFrames.length === 0) return null;
    const index = Math.min(currentFrameIndex, filteredFrames.length - 1);
    return filteredFrames[index] ?? null;
  }, [filteredFrames, currentFrameIndex]);

  const latestAnnotation = useMemo(() => getLatestAnnotation(annotations), [annotations]);

  const currentAnnotation = useMemo(() => {
    if (!currentFrame) {
      return null;
    }

    const originalIndex = terminalFrames.indexOf(currentFrame);
    if (originalIndex >= 0) {
      const mapped = frameToActionMap.get(originalIndex);
      if (mapped) {
        return mapped;
      }
    }

    if (!annotations?.length) {
      return null;
    }

    const timestamp = typeof currentFrame.timestamp === 'number' ? currentFrame.timestamp : null;
    if (!timestamp) {
      return null;
    }

    let closest: ToolAnnotation | null = null;
    let minDiff = Infinity;
    for (const annotation of annotations) {
      if (typeof annotation.timestamp !== 'number') {
        continue;
      }
      const diff = Math.abs(annotation.timestamp - timestamp);
      if (diff < minDiff) {
        minDiff = diff;
        closest = annotation;
      }
    }
    return closest && minDiff < 10000 ? closest : null;
  }, [annotations, currentFrame, terminalFrames, frameToActionMap]);

  const footerAnnotation = currentAnnotation ?? latestAnnotation;
  const footerText = useMemo(() => formatFooterText(footerAnnotation), [footerAnnotation]);

  // Loaded frame content state
  const [loadedFrameContent, setLoadedFrameContent] = useState<string>('');

  // Load content from asset path when frame changes
  useEffect(() => {
    if (!currentFrame?.path) {
      setLoadedFrameContent('');
      return;
    }

    // Load content from path
    loadTerminalContent(currentFrame.path).then(content => {
      setLoadedFrameContent(content);
    });
  }, [currentFrame?.path]);

  // Terminal content to display
  const terminalContent = useMemo(() => {
    if (shouldStreamLiveTerminal && terminalStream.content) {
      return terminalStream.content;
    }
    return loadedFrameContent;
  }, [shouldStreamLiveTerminal, terminalStream.content, loadedFrameContent]);

  // Handle terminal input
  useEffect(() => {
    if (isPreview) {
      return;
    }
    console.log('[TerminalLiveStreamWindow] Content state', {
      streamId,
      isInteractive,
      terminalContentLength: terminalContent?.length ?? 0,
      loadedFrameLength: loadedFrameContent?.length ?? 0,
      framePath: currentFrame?.path,
      frameTimestamp: currentFrame?.timestamp,
    });
  }, [
    isPreview,
    streamId,
    isInteractive,
    terminalContent,
    loadedFrameContent,
    currentFrame?.path,
    currentFrame?.timestamp,
  ]);

  const handleInput = useCallback(
    (data: string) => {
      if (!isPreview) {
        console.log('[TerminalLiveStreamWindow] User input captured', {
          streamId,
          mode,
          isInteractive,
          length: data?.length ?? 0,
        });
      }
      if (isInteractive) {
        terminalStream.sendInput(data);
      }
      onInput?.(data);
    },
    [isInteractive, terminalStream, onInput, isPreview, streamId, mode]
  );

  // Handle frame strip scroll
  const handleFrameStripScroll = useCallback(() => {
    const el = frameStripRef.current;
    if (!el) return;
    const nearEndThreshold = 32;
    const atEnd = el.scrollWidth - (el.scrollLeft + el.clientWidth) <= nearEndThreshold;
    setAutoScrollFrames(atEnd);
  }, []);

  const isRunning = status === 'running';
  // Temporarily hide the frame timeline in full-screen mode to prevent layout conflicts.
  const showTimeline = false;

  // Container classes based on variant
  const containerClasses = isPreview
    ? 'relative rounded-xl border border-slate-800/70 bg-slate-950/85 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col'
    : 'flex flex-col overflow-hidden rounded-2xl bg-slate-950/95 border border-slate-800/70';

  const containerStyle: CSSProperties = {
    ...(isPreview ? { height: `${previewHeight - 10}px`, minHeight: `${previewHeight - 10}px` } : {}),
    ...(fitPreviewToContent && isPreview
      ? { width: 'fit-content', maxWidth: '100%' }
      : { width: '100%' }),
    ...(zIndex !== undefined ? { zIndex, position: 'relative' } : {}),
  };

  return (
    <div className={`${containerClasses} ${className ?? ''}`} style={containerStyle}>
      {/* Header */}
      <LiveStreamWindowHeader
        title={title}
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
        <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-[11px] uppercase tracking-[0.12em] text-amber-200">
          <span className="font-semibold">Interact unavailable</span>
          <span className="ml-2 normal-case tracking-normal text-amber-100/80">
            Waiting for terminal session context.
          </span>
        </div>
      )}

      {/* Terminal body */}
      <div
        className={`${isPreview ? 'cursor-pointer' : 'flex-1 min-h-[200px]'} bg-black`}
        style={
          isPreview
            ? { height: `${previewBodyHeight}px` }
            : { maxHeight: showTimeline ? 'calc(85vh - 280px)' : 'calc(85vh - 120px)' }
        }
        onClick={isPreview ? onExpand : undefined}
        onWheel={
          isPreview
            ? event => {
                if (event.cancelable) {
                  event.preventDefault();
                }
                event.stopPropagation();
              }
            : undefined
        }
        onTouchMove={
          isPreview
            ? event => {
                if (event.cancelable) {
                  event.preventDefault();
                }
                event.stopPropagation();
              }
            : undefined
        }
      >
        <TerminalStreamView
          content={terminalContent}
          className="h-full w-full"
          variant={isPreview ? 'compact' : 'full'}
          showHeader={false}
          interactive={isInteractive}
          onInput={handleInput}
          streamId={streamId}
          autoScroll={isRunning || isInteractive}
          disableScroll={isPreview}
        />
      </div>

      {/* Frame timeline (full variant only, with multiple frames, in replay mode) */}
      {showTimeline && (
        <div className="flex-shrink-0 border-t border-slate-700 bg-slate-900 max-h-[160px]">
          {/* Frame filter toggle */}
          <div className="flex items-center justify-between px-3 py-2 border-b border-slate-700/50">
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">
                {filteredFrames.length} of {terminalFrames.length} snapshots
              </span>
            </div>
            <button
              onClick={() => setShowAllFrames(!showAllFrames)}
              className="flex items-center gap-2 px-2 py-1 text-xs rounded hover:bg-slate-800 transition-colors"
              title={showAllFrames ? 'Show only snapshots with commands' : 'Show all snapshots'}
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
              <span className="text-slate-300">Show All</span>
            </button>
          </div>

          {/* Frame thumbnails */}
          <div
            ref={frameStripRef}
            onScroll={handleFrameStripScroll}
            className="flex gap-2 overflow-x-auto p-3 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-slate-900"
          >
            {filteredFrames.map((frame, idx) => {
              const isActive = idx === currentFrameIndex;
              const originalFrameIndex = terminalFrames.findIndex(f => f === frame);
              const frameAction = frameToActionMap.get(originalFrameIndex);
              // For thumbnails, use cached content if available, otherwise show path-based indicator
              const cachedContent = frame.path ? terminalContentCache.get(frame.path) : undefined;
              const previewText = cachedContent
                ? truncateText(getFirstLine(cachedContent), 40)
                : frame.path
                  ? `Frame ${idx + 1}`
                  : '(empty)';

              return (
                <div
                  key={`${frame.timestamp}-${idx}`}
                  onClick={() => setCurrentFrameIndex(idx)}
                  className={`flex-shrink-0 cursor-pointer transition-all rounded-md border ${
                    isActive
                      ? 'ring-2 ring-sky-500 border-sky-500/50 bg-slate-800'
                      : 'border-slate-700 bg-slate-800/50 opacity-70 hover:opacity-100 hover:border-slate-600'
                  }`}
                  style={{ width: 180, minHeight: 60 }}
                >
                  {/* Timestamp */}
                  <div className="px-2 pt-1.5 text-[9px] text-slate-400 font-mono">
                    {formatTimestamp(frame.timestamp)}
                  </div>
                  {/* Preview text */}
                  <div className="px-2 py-1 text-[10px] text-slate-300 font-mono truncate">
                    {previewText}
                  </div>
                  {/* Action description */}
                  {frameAction && (
                    <div className="px-2 pb-1.5 text-[9px] text-sky-400 truncate">
                      {frameAction.toolReason?.replace(/^Command:\s*/i, '') || frameAction.action}
                    </div>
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

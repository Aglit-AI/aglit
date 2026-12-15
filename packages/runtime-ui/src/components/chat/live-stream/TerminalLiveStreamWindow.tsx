import { useTypedTranslation } from '@/i18n';

import { type CSSProperties, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { deriveStreamTitle } from '@aglit-ai/types';
import type { TerminalFrame, ToolAnnotation } from '@aglit-ai/types';
import { Terminal } from 'lucide-react';

import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { LiveStreamWindowFooter, PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import { TerminalStreamView } from './LazyTerminalStreamView';
import type { LiveStreamInteractionMode, TerminalStreamWindowProps } from './live-stream-props';
import {
  PREVIEW_COMPACT_HEIGHT,
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
  PREVIEW_MAX_WIDTH_COMPACT,
} from './live-stream-props';
import {
  formatFooterText,
  formatTimestamp,
  getLatestAnnotation,
  getLatestPreviewLine,
  getTerminalFrames,
  hasVisibleTerminalText,
  loadTerminalContent,
  terminalContentCache,
  truncateText,
} from './terminalLiveStreamUtils';
import { useTerminalStream } from './useTerminalStream';

export type TerminalLiveStreamWindowProps = TerminalStreamWindowProps;

export const TerminalLiveStreamWindow = memo(function TerminalLiveStreamWindow({
  event,
  variant = 'full',
  onClose,
  showControls = true,
  onInput,
  attachmentSessionId,
  attachmentStorageKey,
  deviceId,
  className,
  hideUserActionsFromAgent,
  startFrame,
  zIndex,
  fitPreviewToContent = false,
  compact,
  borderless = false,
}: TerminalLiveStreamWindowProps) {
  const {
    streamId,
    sessionId,
    employeeId,
    windowId,
    appName,
    windowName,
    displayName,
    frames,
    annotations,
    status,
  } = event;
  const { t } = useTypedTranslation();
  const logTerminalPreviewDebug = useCallback(
    (message: string, payload?: Record<string, unknown>) => {
      if (
        variant !== 'preview' ||
        typeof window === 'undefined' ||
        (window as unknown as { __AGLIT_DEBUG_TERMINAL_PREVIEW__?: boolean })
          .__AGLIT_DEBUG_TERMINAL_PREVIEW__ !== true
      ) {
        return;
      }
      console.info(`[TerminalLivePreviewDebug:${streamId}] ${message}`, payload ?? {});
    },
    [streamId, variant]
  );

  const isPreview = variant === 'preview';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const basePreviewHeight = sideHeight;
  const previewViewportHeight = compact ? '26vh' : '32vh';
  const borderlessPreviewViewportHeight =
    borderless && isPreview && fitPreviewToContent ? '18vh' : '22vh';
  // In borderless mode, use a smaller fixed height with no header/footer overhead
  const previewHeight =
    borderless && isPreview && fitPreviewToContent
      ? PREVIEW_COMPACT_HEIGHT
      : borderless
        ? PREVIEW_HEIGHT_BORDERLESS
        : basePreviewHeight;
  const containerHeight =
    borderless && isPreview && fitPreviewToContent ? previewHeight : previewHeight - 10;
  const previewHeightStyle =
    isPreview && borderless
      ? `min(${borderlessPreviewViewportHeight}, ${containerHeight}px)`
      : `min(${previewViewportHeight}, ${containerHeight}px)`;
  const previewBodyHeightStyle = borderless
    ? previewHeightStyle
    : `calc(${previewHeightStyle} - ${PREVIEW_HEADER_HEIGHT + PREVIEW_FOOTER_HEIGHT}px)`;

  // Check if we have the required context for interactive mode
  // Allow interaction as long as we have the required identifiers - the PTY may still be alive
  // even if the session has stopped. The backend will return an error if the resource is gone.
  const hasInteractionContext = Boolean(sessionId && employeeId && windowId);

  // Stream ownership can arrive after the first frame. Derive interaction from
  // the current context so a mounted replay surface can become interactive.
  const mode: LiveStreamInteractionMode =
    !isPreview && hasInteractionContext ? 'interact' : 'replay';

  // Interaction is only enabled in 'interact' mode and full variant
  const isInteractive = mode === 'interact' && !isPreview;

  // Frame timeline state
  const [showAllFrames, setShowAllFrames] = useState(false);
  const [autoScrollFrames, setAutoScrollFrames] = useState(true);
  const frameStripRef = useRef<HTMLDivElement | null>(null);

  // Previews are passive thumbnails; never open a live PTY stream or input path there.
  const shouldStreamLiveTerminal = !isPreview && hasInteractionContext;
  const remoteScopeAuthReady = useRemoteScopeStore(state => state.authReady);

  // Use terminal stream hook for interactive mode
  // Only enable when we have all required context
  // The hook connects to the live PTY regardless of session status
  const terminalStream = useTerminalStream({
    sessionId: sessionId ?? '',
    streamId,
    terminalSessionId: windowId,
    employeeId: employeeId ?? '', // hasInteractionContext ensures this is valid when enabled
    metadata: { deviceId },
    enabled: shouldStreamLiveTerminal,
    hideUserActionsFromAgent,
  });

  // Derive display title
  const title = useMemo(
    () => displayName?.trim() || deriveStreamTitle(appName, windowName),
    [appName, displayName, windowName]
  );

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
  }, [currentFrame?.path, remoteScopeAuthReady]);

  // Terminal content to display
  const terminalContent = useMemo(() => {
    if (shouldStreamLiveTerminal) {
      if (terminalStream.content && terminalStream.content.length >= loadedFrameContent.length) {
        return terminalStream.content;
      }
      if (loadedFrameContent) {
        return loadedFrameContent;
      }
      if (terminalStream.content) {
        return terminalStream.content;
      }
    }
    return loadedFrameContent;
  }, [shouldStreamLiveTerminal, terminalStream.content, loadedFrameContent]);
  const hasTerminalPreviewContent = useMemo(
    () => hasVisibleTerminalText(terminalContent),
    [terminalContent]
  );

  useEffect(() => {
    logTerminalPreviewDebug('render-source', {
      shouldStreamLiveTerminal,
      liveContentLength: terminalStream.content?.length ?? 0,
      loadedFrameContentLength: loadedFrameContent.length,
      selectedContentLength: terminalContent.length,
      hasTerminalPreviewContent,
      currentFramePath: currentFrame?.path ?? null,
      currentFrameTimestamp: currentFrame?.timestamp ?? null,
      status,
    });
  }, [
    shouldStreamLiveTerminal,
    terminalStream.content,
    loadedFrameContent,
    terminalContent,
    hasTerminalPreviewContent,
    currentFrame?.path,
    currentFrame?.timestamp,
    status,
    logTerminalPreviewDebug,
  ]);

  // Handle terminal input
  useEffect(() => {
    if (isPreview) {
      return;
    }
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
  // Preview: rounded-xl, Full: rounded-xl to align with dialog container radius
  const containerClasses = isPreview
    ? 'relative rounded-xl border border-slate-800/70 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col'
    : 'flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-slate-800/70';

  const containerStyle: CSSProperties = {
    ...(isPreview ? { height: previewHeightStyle, minHeight: previewHeightStyle } : {}),
    ...(fitPreviewToContent && isPreview
      ? { width: 'fit-content', maxWidth: `${PREVIEW_MAX_WIDTH_COMPACT}px` }
      : { width: '100%' }),
    ...(zIndex !== undefined ? { zIndex, position: 'relative' } : {}),
  };

  return (
    <div className={`${containerClasses} ${className ?? ''}`} style={containerStyle}>
      {/* Header - hidden in borderless mode */}
      {!borderless && (
        <LiveStreamWindowHeader
          title={title}
          variant={variant}
          status={status}
          showControls={showControls}
          onClose={onClose}
          stream={event}
        />
      )}

      {/* Terminal body */}
      <div
        className={`${
          isPreview
            ? 'relative cursor-pointer flex flex-col w-full h-full'
            : 'box-border flex flex-1 min-h-0 flex-col'
        } bg-black`}
        style={isPreview ? { height: previewBodyHeightStyle } : { height: '100%', minHeight: 0 }}
        onClick={undefined}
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
        {shouldStreamLiveTerminal && terminalStream.status !== 'running' ? (
          <div role="status" className="flex-none border-b border-slate-700 px-4 py-2 text-xs text-slate-300">
            {terminalStream.status === 'error'
              ? 'Terminal connection unavailable.'
              : 'Terminal session ended.'}
          </div>
        ) : null}
        <TerminalStreamView
          content={terminalContent}
          className={isPreview ? 'h-full w-full' : 'min-h-0 w-full flex-1'}
          variant={isPreview ? 'compact' : 'full'}
          showHeader={false}
          interactive={isInteractive && terminalStream.status === 'running'}
          onInput={handleInput}
          onResize={shouldStreamLiveTerminal ? terminalStream.resize : undefined}
          autoFocusTerminal={false}
          attachmentSessionId={attachmentSessionId}
          attachmentStorageKey={attachmentStorageKey}
          deviceId={deviceId}
          streamId={streamId}
          title={title}
          autoScroll={isPreview || isRunning || isInteractive}
          disableScroll={isPreview}
          hideFromAccessibility={isPreview}
        />
        {isPreview && !hasTerminalPreviewContent ? (
          <div className="pointer-events-none absolute inset-0 flex h-full w-full items-center justify-center px-3 text-center">
            <div className="flex flex-col items-center gap-2 text-slate-400">
              <Terminal className="h-4 w-4 text-slate-500" />
              <span className="text-[11px]">{t('liveStream.terminalWindow.noOutputYet')}</span>
            </div>
          </div>
        ) : null}
      </div>

      {/* Frame timeline (full variant only, with multiple frames, in replay mode) */}
      {showTimeline && (
        <div className="flex-shrink-0 border-t border-slate-700 bg-slate-900 max-h-[160px]">
          {/* Frame filter toggle */}
          <div className="flex items-center justify-between px-3 py-2 border-b border-slate-700/50">
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">
                {t('liveStream.terminalWindow.snapshotsCount', {
                  shown: filteredFrames.length,
                  total: terminalFrames.length,
                })}
              </span>
            </div>
            <button
              onClick={() => setShowAllFrames(!showAllFrames)}
              className="flex items-center gap-2 px-2 py-1 text-xs rounded hover:bg-slate-800 transition-colors"
              title={
                showAllFrames
                  ? t('liveStream.terminalWindow.showOnlyWithCommands')
                  : t('liveStream.terminalWindow.showAllSnapshots')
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
              <span className="text-slate-300">{t('liveStream.terminalWindow.showAll')}</span>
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
                ? truncateText(getLatestPreviewLine(cachedContent), 40)
                : frame.path
                  ? t('liveStream.terminalWindow.frameLabel', { index: idx + 1 })
                  : t('liveStream.terminalWindow.emptyLabel');

              return (
                <div
                  role="button"
                  tabIndex={0}
                  onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.currentTarget.click(); } }}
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

      {/* Footer with annotation - hidden in borderless mode */}
      {!borderless && <LiveStreamWindowFooter text={footerText} variant={variant} />}
    </div>
  );
});

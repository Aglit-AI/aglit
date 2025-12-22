import { memo, useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { LiveStreamWindow } from './LiveStreamWindow';

type LiveStreamDockPlacement = 'top' | 'side' | 'bottom';

interface LiveStreamDockStream {
  sessionId: string;
  streamId: string;
}

interface LiveStreamDockProps {
  streams: LiveStreamDockStream[];
  placement: LiveStreamDockPlacement;
  onOpenStream: (sessionId: string, streamId: string) => void;
  onMinimizeStream?: (streamId: string) => void;
  onCloseStream?: (streamId: string) => void;
  className?: string;
  stickyClassName?: string;
  forceVisible?: boolean;
  hideUserActionsFromAgent?: boolean;
  /** Use smaller previews for mobile landscape */
  compact?: boolean;
}

const mergeClasses = (...classes: (string | undefined)[]) => classes.filter(Boolean).join(' ');

/**
 * Individual stream preview that fetches from store and renders LiveStreamWindow.
 */
const LiveStreamDockItem = memo(function LiveStreamDockItem({
  sessionId,
  streamId,
  placement,
  onOpen,
  onMinimize,
  onClose,
  hideUserActionsFromAgent,
  compact = false,
}: {
  sessionId: string;
  streamId: string;
  placement: LiveStreamDockPlacement;
  onOpen: () => void;
  onMinimize?: () => void;
  onClose?: () => void;
  hideUserActionsFromAgent?: boolean;
  compact?: boolean;
}) {
  const liveEntry = useLiveStreamStore(
    useCallback(state => state.streams[sessionId]?.[streamId] ?? null, [sessionId, streamId])
  );
  const deferredEntry = useDeferredValue(liveEntry);

  // Preserve last valid entry to prevent black frames during brief null transitions
  // (e.g., when session ends and state is being updated)
  const lastValidEntryRef = useRef<LiveStream | null>(null);
  if (deferredEntry) {
    lastValidEntryRef.current = deferredEntry;
  }
  const effectiveEntry = deferredEntry ?? lastValidEntryRef.current;

  if (!effectiveEntry) {
    return null;
  }

  const isTopPlacement = placement === 'top';

  if (compact && !isTopPlacement) {
    // Compact mode: full height, size controlled by parent dock width
    return (
      <div className="w-full">
        <LiveStreamWindow
          event={effectiveEntry}
          variant="preview"
          placement={placement}
          showControls={true}
          onClose={onClose}
          onMinimize={onMinimize}
          onExpand={onOpen}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          compact={compact}
        />
      </div>
    );
  }

  return (
    <div
      className={
        isTopPlacement
          ? 'flex-none w-[min(320px,85vw)] sm:w-[min(360px,65vw)] lg:w-[384px] min-w-[280px]'
          : 'w-full'
      }
    >
      <LiveStreamWindow
        event={effectiveEntry}
        variant="preview"
        placement={placement}
        showControls={true}
        onClose={onClose}
        onMinimize={onMinimize}
        onExpand={onOpen}
        hideUserActionsFromAgent={hideUserActionsFromAgent}
        compact={compact}
      />
    </div>
  );
});

export const LiveStreamDock = memo(function LiveStreamDock({
  streams,
  placement,
  onOpenStream,
  onMinimizeStream,
  onCloseStream,
  className,
  stickyClassName,
  forceVisible = false,
  hideUserActionsFromAgent = false,
  compact = false,
}: LiveStreamDockProps) {
  const deferredStreams = useDeferredValue(streams);
  const validStreams = deferredStreams.filter(s => Boolean(s?.sessionId) && Boolean(s?.streamId));
  const topScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const sideScrollContainerRef = useRef<HTMLDivElement | null>(null);

  const streamAutoScrollKey = useMemo(
    () => validStreams.map(s => `${s.sessionId}:${s.streamId}`).join('|'),
    [validStreams]
  );

  // Horizontal autoscroll for top placement when new streams are added
  useLayoutEffect(() => {
    if (placement !== 'top') {
      return;
    }

    const container = topScrollContainerRef.current;
    if (!container) {
      return;
    }

    requestAnimationFrame(() => {
      container.scrollLeft = 0;
    });
  }, [placement, streamAutoScrollKey]);

  // Vertical autoscroll for side placement
  useLayoutEffect(() => {
    if (placement === 'top') {
      return;
    }

    const container = sideScrollContainerRef.current;
    if (!container) {
      return;
    }

    requestAnimationFrame(() => {
      container.scrollTop = 0;
    });
  }, [placement, streamAutoScrollKey]);

  if (validStreams.length === 0) {
    return null;
  }

  const streamItems = validStreams.map(s => (
    <LiveStreamDockItem
      key={`${s.sessionId}:${s.streamId}`}
      sessionId={s.sessionId}
      streamId={s.streamId}
      placement={placement}
      onOpen={() => onOpenStream(s.sessionId, s.streamId)}
      onMinimize={onMinimizeStream ? () => onMinimizeStream(s.streamId) : undefined}
      onClose={onCloseStream ? () => onCloseStream(s.streamId) : undefined}
      hideUserActionsFromAgent={hideUserActionsFromAgent}
      compact={compact}
    />
  ));

  if (placement === 'top') {
    const outerClassName = mergeClasses('w-full', className);
    return (
      <div className={outerClassName}>
        <div className={mergeClasses('sticky top-3 z-30', stickyClassName)}>
          <div
            ref={topScrollContainerRef}
            className="flex gap-3 overflow-x-auto py-0.5 sm:py-1 pr-1 [-webkit-overflow-scrolling:touch] justify-start"
          >
            {streamItems}
          </div>
        </div>
      </div>
    );
  }

  // Side/bottom placement
  // When className is provided (e.g., with custom width), don't include default width
  const hasCustomWidth = className && /\bw-\[/.test(className);
  const baseSideClasses = forceVisible
    ? `flex h-full${hasCustomWidth ? '' : ' w-[384px]'}` // keep legacy width; min-width not needed when always side
    : `hidden shrink-0 lg:flex${hasCustomWidth ? '' : ' lg:w-[384px]'}`;
  const outerClassName = mergeClasses(baseSideClasses, className);
  const stickyClasses = mergeClasses(
    forceVisible ? 'sticky top-0 w-full h-full' : 'sticky top-0 w-full',
    stickyClassName
  );
  const maxHeightClass = forceVisible ? 'h-full max-h-full' : 'max-h-[calc(100vh-134px)]';

  return (
    <div className={outerClassName}>
      <div className={stickyClasses}>
        <div className={`relative ${maxHeightClass}`}>
          <div
            ref={sideScrollContainerRef}
            className={`flex ${maxHeightClass} flex-col overflow-y-auto pr-1 ${compact ? 'gap-2 pb-2 pt-0' : 'gap-3 pb-5 pt-3'}`}
          >
            {streamItems}
          </div>
        </div>
      </div>
    </div>
  );
});

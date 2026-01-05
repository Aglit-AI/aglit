import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { ChevronDown, ChevronUp } from 'lucide-react';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { Dialog } from '../../Dialog';
import { CollapsedStreamPreview } from './CollapsedStreamPreview';
import { LiveStreamWindow } from './LiveStreamWindow';

type LiveStreamDockPlacement = 'top' | 'side' | 'bottom';

interface LiveStreamDockStream {
  sessionId: string;
  streamId: string;
}

interface LiveStreamDockProps {
  streams: LiveStreamDockStream[];
  placement: LiveStreamDockPlacement;
  /** Controlled expanded stream id (if provided, dock renders the full view) */
  expandedStreamId?: string | null;
  /** Notify parent when expanded stream changes */
  onExpandedChange?: (streamId: string | null) => void;
  /** Optional handler for opening a stream (defaults to onExpandedChange) */
  onOpenStream?: (sessionId: string, streamId: string) => void;
  onMinimizeStream?: (streamId: string) => void;
  onCloseStream?: (streamId: string) => void;
  className?: string;
  stickyClassName?: string;
  forceVisible?: boolean;
  hideUserActionsFromAgent?: boolean;
  /** Use smaller previews for mobile landscape */
  compact?: boolean;
  /** Enable collapsible mode with toggle button */
  collapsible?: boolean;
  /** Initial collapsed state (only used when collapsible=true) */
  defaultCollapsed?: boolean;
  /** Borderless mode - no header/footer for cleaner display */
  borderless?: boolean;
  /** Micro mode - tiny thumbnails (~25% size) with hover expansion, click to open */
  micro?: boolean;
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
  borderless = false,
  micro = false,
}: {
  sessionId: string;
  streamId: string;
  placement: LiveStreamDockPlacement;
  onOpen?: () => void;
  onMinimize?: () => void;
  onClose?: () => void;
  hideUserActionsFromAgent?: boolean;
  compact?: boolean;
  borderless?: boolean;
  micro?: boolean;
}) {
  // Note: No useCallback needed - Zustand selectors are compared by reference equality
  // and useCallback can cause stale closure issues with rapid store updates
  const liveEntry = useLiveStreamStore(state => state.streams[sessionId]?.[streamId] ?? null);

  // Preserve last valid entry to prevent black frames during brief null transitions
  // (e.g., when session ends and state is being updated)
  // Note: We use the live entry directly (not deferred) to avoid flickering
  // caused by React showing stale values during rapid updates.
  const lastValidEntryRef = useRef<LiveStream | null>(null);
  if (liveEntry) {
    lastValidEntryRef.current = liveEntry;
  }
  const effectiveEntry = liveEntry ?? lastValidEntryRef.current;

  if (!effectiveEntry) {
    return null;
  }

  const isTopPlacement = placement === 'top';

  // Micro mode: tiny thumbnails with hover expansion, click to open dialog
  if (micro) {
    return (
      <div
        className="flex-none w-[94px] h-[62px] rounded overflow-hidden cursor-pointer
          transition-all duration-200 ease-out
          hover:w-[140px] hover:h-[94px] hover:z-10 hover:shadow-lg hover:shadow-black/40
          ring-1 ring-slate-600/50 hover:ring-slate-500/70"
        onClick={onOpen}
        title={effectiveEntry.windowName || effectiveEntry.appName || 'Live Stream'}
      >
        <LiveStreamWindow
          event={effectiveEntry}
          variant="preview"
          placement={placement}
          showControls={false}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          compact
          borderless
        />
      </div>
    );
  }

  if (compact && !isTopPlacement) {
    // Compact mode: full height, size controlled by parent dock width
    return (
      <div className="w-full">
        <LiveStreamWindow
          event={effectiveEntry}
          variant="preview"
          placement={placement}
          showControls={!borderless}
          onClose={onClose}
          onMinimize={onMinimize}
          onExpand={onOpen}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          compact={compact}
          borderless={borderless}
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
        showControls={!borderless}
        onClose={onClose}
        onMinimize={onMinimize}
        onExpand={onOpen}
        hideUserActionsFromAgent={hideUserActionsFromAgent}
        compact={compact}
        borderless={borderless}
      />
    </div>
  );
});

export const LiveStreamDock = memo(function LiveStreamDock({
  streams,
  placement,
  expandedStreamId = null,
  onExpandedChange,
  onOpenStream,
  onMinimizeStream,
  onCloseStream,
  className,
  stickyClassName,
  forceVisible = false,
  hideUserActionsFromAgent = false,
  compact = false,
  collapsible = false,
  defaultCollapsed = false,
  borderless = false,
  micro = false,
}: LiveStreamDockProps) {
  const [isCollapsed, setIsCollapsed] = useState(defaultCollapsed);
  // Use streams directly (not deferred) to avoid flickering during rapid updates
  const validStreams = useMemo(
    () => streams.filter(s => Boolean(s?.sessionId) && Boolean(s?.streamId)),
    [streams]
  );
  const expandedSessionId = useMemo(
    () => validStreams.find(s => s.streamId === expandedStreamId)?.sessionId ?? null,
    [expandedStreamId, validStreams]
  );
  const expandedEntry = useLiveStreamStore(state =>
    expandedSessionId && expandedStreamId
      ? (state.streams[expandedSessionId]?.[expandedStreamId] ?? null)
      : null
  );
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

  const handleToggleCollapse = useCallback(() => {
    setIsCollapsed(prev => !prev);
  }, []);

  const handleOpen = useCallback(
    (sessionId: string, streamId: string) => {
      if (onOpenStream) {
        onOpenStream(sessionId, streamId);
      } else {
        onExpandedChange?.(streamId);
      }
    },
    [onExpandedChange, onOpenStream]
  );

  if (validStreams.length === 0) {
    return null;
  }

  const showCollapsed = collapsible && isCollapsed;

  // Collapsed preview items (smaller thumbnails)
  const collapsedItems = validStreams.map(s => (
    <CollapsedStreamPreview
      key={`collapsed-${s.sessionId}:${s.streamId}`}
      sessionId={s.sessionId}
      streamId={s.streamId}
      onExpand={() => handleOpen(s.sessionId, s.streamId)}
    />
  ));

  // Full stream items
  const streamItems = validStreams.map(s => (
    <LiveStreamDockItem
      key={`${s.sessionId}:${s.streamId}`}
      sessionId={s.sessionId}
      streamId={s.streamId}
      placement={placement}
      onOpen={() => handleOpen(s.sessionId, s.streamId)}
      onMinimize={onMinimizeStream ? () => onMinimizeStream(s.streamId) : undefined}
      onClose={onCloseStream ? () => onCloseStream(s.streamId) : undefined}
      hideUserActionsFromAgent={hideUserActionsFromAgent}
      compact={compact}
      borderless={borderless}
      micro={micro}
    />
  ));

  if (placement === 'top') {
    const outerClassName = mergeClasses('w-full', className);
    // Micro mode: smaller gap, centered with padding
    const gapClass = micro ? 'gap-1.5' : 'gap-3';
    const paddingClass = micro ? 'py-1 px-2' : 'py-0.5 sm:py-1 pr-1';
    const justifyClass = micro ? 'justify-center' : 'justify-start';
    const content = (
      <div className={outerClassName}>
        <div
          className={mergeClasses(
            micro ? 'sticky top-1 z-30' : 'sticky top-3 z-30',
            stickyClassName
          )}
        >
          <div
            ref={topScrollContainerRef}
            className={`flex ${gapClass} overflow-x-auto ${paddingClass} [-webkit-overflow-scrolling:touch] ${justifyClass} items-center`}
          >
            {streamItems}
          </div>
        </div>
      </div>
    );
    return (
      <>
        {content}
        {expandedEntry ? (
          <Dialog
            isOpen={true}
            onClose={() => onExpandedChange?.(null)}
            maxWidth="6xl"
            showCloseButton
            headerContent={null}
            zIndex={100003}
            variant="default"
            contentClassName="p-0 overflow-hidden"
            overlayPaddingClassName="px-4 sm:px-8 py-8"
          >
            <LiveStreamWindow
              event={expandedEntry}
              variant="full"
              showControls={true}
              onClose={() => {
                if (expandedStreamId) {
                  onCloseStream?.(expandedStreamId);
                }
                onExpandedChange?.(null);
              }}
              onMinimize={() => {
                if (expandedStreamId) {
                  onMinimizeStream?.(expandedStreamId);
                }
                onExpandedChange?.(null);
              }}
              onExpand={() => onExpandedChange?.(null)}
              hideUserActionsFromAgent={hideUserActionsFromAgent}
            />
          </Dialog>
        ) : null}
      </>
    );
  }

  // Side/bottom placement
  // When className is provided (e.g., with custom width), don't include default width
  const hasCustomWidth = className && /\bw-\[/.test(className);

  // Collapsed state: narrower width for thumbnails only
  const collapsedWidth = 'w-[180px]';
  const expandedWidth = hasCustomWidth ? '' : ' w-[384px]';
  const currentWidth = showCollapsed ? ` ${collapsedWidth}` : expandedWidth;

  const baseSideClasses = forceVisible
    ? `flex h-full${currentWidth}`
    : `hidden shrink-0 lg:flex${currentWidth.replace(' w-', ' lg:w-')}`;
  const outerClassName = mergeClasses(baseSideClasses, className, 'transition-all duration-300');
  const stickyClasses = mergeClasses(
    forceVisible ? 'sticky top-0 w-full h-full' : 'sticky top-0 w-full',
    stickyClassName
  );
  const maxHeightClass = forceVisible ? 'h-full max-h-full' : 'max-h-[calc(100vh-134px)]';

  // Collapse toggle button
  const collapseToggle = collapsible ? (
    <button
      onClick={handleToggleCollapse}
      className="mb-2 flex w-full items-center justify-center gap-1 rounded-lg bg-slate-700/50 py-1 text-xs text-slate-400 hover:bg-slate-600/50 hover:text-white transition-colors"
      title={isCollapsed ? 'Expand previews' : 'Collapse previews'}
    >
      {isCollapsed ? (
        <>
          <ChevronDown className="h-3 w-3" />
          <span>Expand</span>
        </>
      ) : (
        <>
          <ChevronUp className="h-3 w-3" />
          <span>Collapse</span>
        </>
      )}
    </button>
  ) : null;

  const content = (
    <div className={outerClassName}>
      <div className={stickyClasses}>
        <div className={`relative ${maxHeightClass}`}>
          {collapseToggle}
          <div
            ref={sideScrollContainerRef}
            className={`flex ${maxHeightClass} flex-col overflow-y-auto pr-1 ${
              showCollapsed ? 'gap-1.5 pb-2 pt-0' : compact ? 'gap-2 pb-2 pt-0' : 'gap-3 pb-5 pt-3'
            }`}
          >
            {showCollapsed ? collapsedItems : streamItems}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {content}
      {expandedEntry ? (
        <Dialog
          isOpen={true}
          onClose={() => onExpandedChange?.(null)}
          maxWidth="6xl"
          showCloseButton
          headerContent={null}
          zIndex={100003}
          variant="default"
          contentClassName="p-0 overflow-hidden"
          overlayPaddingClassName="px-4 sm:px-8 py-8"
        >
          <LiveStreamWindow
            event={expandedEntry}
            variant="full"
            showControls={true}
            onClose={() => {
              if (expandedStreamId) {
                onCloseStream?.(expandedStreamId);
              }
              onExpandedChange?.(null);
            }}
            onMinimize={() => {
              if (expandedStreamId) {
                onMinimizeStream?.(expandedStreamId);
              }
              onExpandedChange?.(null);
            }}
            onExpand={() => onExpandedChange?.(null)}
            hideUserActionsFromAgent={hideUserActionsFromAgent}
          />
        </Dialog>
      ) : null}
    </>
  );
});

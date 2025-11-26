import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

import type { SessionScreenCard } from '../../ToolActivityPanel';
import { SessionLiveStreamPreview } from './SessionLiveStreamPreview';

export type LiveStreamDockPlacement = 'top' | 'side' | 'bottom';
type CompactVariant = 'regular' | 'short';

interface LiveStreamDockProps {
  streams: SessionScreenCard[];
  placement: LiveStreamDockPlacement;
  onOpenStream: (card: SessionScreenCard) => void;
  onMinimizeStream?: (streamId: string) => void;
  onCloseStream?: (streamId: string) => void;
  className?: string;
  stickyClassName?: string;
  forceVisible?: boolean;
  showInteractButton?: boolean;
}

const mergeClasses = (...classes: (string | undefined)[]) => classes.filter(Boolean).join(' ');

export const LiveStreamDock = memo(function LiveStreamDock({
  streams,
  placement,
  onOpenStream,
  onMinimizeStream,
  onCloseStream,
  className,
  stickyClassName,
  forceVisible = false,
  showInteractButton = false,
}: LiveStreamDockProps) {
  const deferredStreams = useDeferredValue(streams);
  const validStreams = deferredStreams.filter(
    card => Boolean(card?.sessionId) && Boolean(card?.streamId)
  );
  const topScrollContainerRef = useRef<HTMLDivElement | null>(null);

  const streamAutoScrollKey = useMemo(
    () =>
      validStreams
        .map(card => {
          if (!card) {
            return '';
          }
          const identifiers = [card.streamId, card.id, card.sessionId].filter(Boolean);
          return identifiers.length > 0 ? identifiers.join(':') : '';
        })
        .join('|'),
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

  if (validStreams.length === 0) {
    return null;
  }

  if (placement === 'top') {
    const outerClassName = mergeClasses('w-full', className);
    return (
      <div className={outerClassName}>
        <div className={mergeClasses('sticky top-3 z-30', stickyClassName)}>
          <div
            ref={topScrollContainerRef}
            className={
              'flex gap-3 overflow-x-auto py-0.5 sm:py-1 pr-1 [-webkit-overflow-scrolling:touch] justify-start'
            }
          >
            {validStreams.map(card => {
              const streamId = card.streamId!;
              return (
                <div
                  key={card.id}
                  className={'flex-none w-[min(280px,80vw)] sm:w-[min(320px,50vw)] lg:w-[320px]'}
                >
                  <SessionLiveStreamPreview
                    sessionId={card.sessionId!}
                    streamId={streamId}
                    initialCard={card}
                    appearance="compact"
                    onOpen={() => onOpenStream(card)}
                    onMinimize={streamKey => {
                      if (!streamKey) return;
                      onMinimizeStream?.(streamKey);
                    }}
                    onClose={streamKey => {
                      if (!streamKey) return;
                      onCloseStream?.(streamKey);
                    }}
                    showInteractButton={showInteractButton}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  const baseSideClasses = forceVisible
    ? 'flex h-full w-[384px]'
    : 'hidden shrink-0 lg:flex lg:w-[384px]';
  const outerClassName = mergeClasses(baseSideClasses, className);
  const stickyClasses = mergeClasses(
    forceVisible ? 'sticky top-0 w-full h-full' : 'sticky top-0 w-full',
    stickyClassName
  );
  const maxHeightClass = forceVisible ? 'h-full max-h-full' : 'max-h-[calc(100vh-134px)]';
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }

    const handleScroll = () => {};
    container.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      container.removeEventListener('scroll', handleScroll);
    };
  }, [validStreams.length]);

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    requestAnimationFrame(() => {
      container.scrollTop = 0;
    });
  }, [streamAutoScrollKey]);

  return (
    <div className={outerClassName}>
      <div className={stickyClasses}>
        <div className={`relative ${maxHeightClass}`}>
          <div
            ref={scrollContainerRef}
            className={`flex ${maxHeightClass} flex-col gap-3 overflow-y-auto pr-1 pb-5 pt-3`}
          >
            {validStreams.map(card => {
              const streamId = card.streamId!;
              return (
                <SessionLiveStreamPreview
                  key={streamId}
                  sessionId={card.sessionId!}
                  streamId={streamId}
                  initialCard={card}
                  appearance="default"
                  onOpen={() => onOpenStream(card)}
                  onMinimize={streamKey => {
                    if (!streamKey) return;
                    onMinimizeStream?.(streamKey);
                  }}
                  onClose={streamKey => {
                    if (!streamKey) return;
                    onCloseStream?.(streamKey);
                  }}
                  showInteractButton={showInteractButton}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
});

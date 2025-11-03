import { memo, useEffect, useRef, useState } from 'react';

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
  const topScrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Horizontal autoscroll for top placement when new streams are added
  useEffect(() => {
    if (placement !== 'top') {
      return;
    }

    const container = topScrollContainerRef.current;
    if (!container) {
      return;
    }

    // Scroll to rightmost position when new streams are added
    container.scrollLeft = container.scrollWidth - container.clientWidth;
  }, [streams.length, placement]);

  if (streams.length === 0) {
    return null;
  }

  if (placement === 'top') {
    const outerClassName = mergeClasses('w-full', className);
    return (
      <div className={outerClassName}>
        <div className={mergeClasses('sticky top-3 z-30', stickyClassName)}>
          <div
            ref={topScrollContainerRef}
            className={"flex gap-3 overflow-x-auto pb-2 pr-1 [-webkit-overflow-scrolling:touch] justify-start"}
          >
            {streams.map(card => (
              <div
                key={card.id}
                className={"flex-none w-[min(280px,80vw)] sm:w-[min(320px,50vw)] lg:w-[320px]"}
              >
                {card.sessionId && card.streamId ? (
                  <SessionLiveStreamPreview
                    sessionId={card.sessionId}
                    streamId={card.streamId}
                    initialCard={card}
                    appearance="compact"
                    onOpen={() => onOpenStream(card)}
                    onMinimize={(streamId) => {
                      if (!streamId) return;
                      onMinimizeStream?.(streamId);
                    }}
                    onClose={(streamId) => {
                      if (!streamId) return;
                      onCloseStream?.(streamId);
                    }}
                    showInteractButton={showInteractButton}
                  />
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const baseSideClasses = forceVisible ? 'flex w-[384px]' : 'hidden shrink-0 lg:flex lg:w-[384px]';
  const outerClassName = mergeClasses(baseSideClasses, className);
  const stickyClasses = mergeClasses('sticky top-6 w-full', stickyClassName);
  const maxHeightClass = 'max-h-[calc(100vh-134px)]';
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
  }, [streams.length]);

  return (
    <div className={outerClassName}>
      <div className={stickyClasses}>
        <div className={`relative ${maxHeightClass}`}>
          <div
            ref={scrollContainerRef}
            className={`flex ${maxHeightClass} flex-col gap-3 overflow-y-auto pr-1 pb-5 pt-1`}
          >
            {streams.map(card => {
              if (!card.sessionId || !card.streamId) {
                return null;
              }
              return (
                <SessionLiveStreamPreview
                  key={card.streamId}
                  sessionId={card.sessionId}
                  streamId={card.streamId}
                  initialCard={card}
                  appearance="default"
                  onOpen={() => onOpenStream(card)}
                  onMinimize={streamId => {
                    if (!streamId) return;
                    onMinimizeStream?.(streamId);
                  }}
                  onClose={streamId => {
                    if (!streamId) return;
                    onCloseStream?.(streamId);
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

import { useMemo } from 'react';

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
  compactVariant?: CompactVariant;
  showInteractButton?: boolean;
}

const mergeClasses = (...classes: (string | undefined)[]) => classes.filter(Boolean).join(' ');

export function LiveStreamDock({
  streams,
  placement,
  onOpenStream,
  onMinimizeStream,
  onCloseStream,
  className,
  stickyClassName,
  forceVisible = false,
  compactVariant = 'regular',
  showInteractButton = true,
}: LiveStreamDockProps) {
  const visibleStreams = useMemo(() => streams.slice(0, 4), [streams]);

  if (visibleStreams.length === 0) {
    return null;
  }

  if (placement === 'top' || placement === 'bottom') {
    const outerClassName = mergeClasses('w-full', className);
    const stickyClasses = placement === 'bottom'
      ? mergeClasses('z-30', stickyClassName)
      : mergeClasses('sticky top-3 z-30', stickyClassName);

    return (
      <div className={outerClassName}>
        <div className={stickyClasses}>
          <div className="flex gap-3 overflow-x-auto pb-2 pr-1 [-webkit-overflow-scrolling:touch] justify-start">
            {visibleStreams.map(card => (
              <div
                key={card.id}
                className="flex-none w-[min(280px,80vw)] sm:w-[min(320px,50vw)] lg:w-[320px]"
              >
                <SessionLiveStreamPreview
                  stream={card}
                  appearance="compact"
                  compactVariant={compactVariant}
                  onOpen={() => onOpenStream(card)}
                  onMinimize={(streamId) => onMinimizeStream?.(streamId || card.streamId || card.id)}
                  onClose={(streamId) => onCloseStream?.(streamId || card.streamId || card.id)}
                  showInteractButton={showInteractButton}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const baseSideClasses = forceVisible ? 'flex w-[384px]' : 'hidden shrink-0 lg:flex lg:w-[384px]';
  const outerClassName = mergeClasses(baseSideClasses, className);
  const stickyClasses = mergeClasses(
    'sticky top-6 flex max-h-[calc(100vh-120px)] w-full flex-col gap-3 overflow-y-auto pr-1',
    stickyClassName
  );

  return (
    <div className={outerClassName}>
      <div className={stickyClasses}>
        {visibleStreams.map(card => (
          <SessionLiveStreamPreview
            key={card.id}
            stream={card}
            appearance="compact"
            compactVariant={compactVariant}
            onOpen={() => onOpenStream(card)}
            onMinimize={(streamId) => onMinimizeStream?.(streamId || card.streamId || card.id)}
            onClose={(streamId) => onCloseStream?.(streamId || card.streamId || card.id)}
            showInteractButton={showInteractButton}
          />
        ))}
      </div>
    </div>
  );
}

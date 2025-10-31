import { memo, useMemo } from 'react';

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

export const LiveStreamDock = memo(function LiveStreamDock({
  streams,
  placement,
  onOpenStream,
  onMinimizeStream,
  onCloseStream,
  className,
  stickyClassName,
  forceVisible = false,
  compactVariant = 'regular',
  showInteractButton = false,
}: LiveStreamDockProps) {
  if (streams.length === 0) {
    return null;
  }

  // Check if all streams are desktop streams (for grid layout)
  const allDesktopStreams = useMemo(
    () => streams.every(stream => stream.kind === 'desktop'),
    [streams]
  );
  const shouldUseGridLayout = allDesktopStreams && streams.length >= 2;

  if (placement === 'top' || placement === 'bottom') {
    const outerClassName = mergeClasses('w-full', className);
    const stickyClasses = placement === 'bottom'
      ? mergeClasses('z-30', stickyClassName)
      : mergeClasses('sticky top-3 z-30', stickyClassName);

    return (
      <div className={outerClassName}>
        <div className={stickyClasses}>
          <div className={shouldUseGridLayout
            ? "grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 pb-2 pr-1"
            : "flex gap-3 overflow-x-auto pb-2 pr-1 [-webkit-overflow-scrolling:touch] justify-start"
          }>
            {streams.map(card => (
              <div
                key={card.id}
                className={shouldUseGridLayout
                  ? "w-full"
                  : "flex-none w-[min(280px,80vw)] sm:w-[min(320px,50vw)] lg:w-[320px]"
                }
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
        {streams.map(card => (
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
});

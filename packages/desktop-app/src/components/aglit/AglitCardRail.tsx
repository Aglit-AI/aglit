import React from 'react';

import type { LucideIcon } from 'lucide-react';
import { ChevronRight } from 'lucide-react';

type RailCardProps = {
  item: AglitCardRailItem;
  index: number;
  handleItemClick: (event: React.MouseEvent<HTMLButtonElement>, onClick?: () => void) => void;
};

export interface AglitCardRailItem {
  id: string;
  title: string;
  description?: string;
  eyebrow?: string;
  actionLabel?: string;
  imageUrl?: string;
  icon?: LucideIcon;
  centerContent?: boolean;
  compact?: boolean;
  italicTitle?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

interface AglitCardRailProps {
  items: readonly AglitCardRailItem[];
  animationSeconds?: number;
  centerTrack?: boolean;
}

const RailCard = React.memo(function RailCard({ item, index, handleItemClick }: RailCardProps) {
  const Icon = item.icon;
  const [imageFailed, setImageFailed] = React.useState(false);
  const hasImage =
    !imageFailed && typeof item.imageUrl === 'string' && item.imageUrl.trim().length > 0;
  const shouldCenterContent = item.centerContent === true;
  const isCompact = item.compact === true;
  const isItalicTitle = item.italicTitle === true;
  const isSimpleCenteredCard =
    shouldCenterContent && !hasImage && !item.eyebrow && !item.description && !item.actionLabel;
  const baseCardClassName = hasImage
    ? isCompact
      ? 'h-[3.25rem] w-[15.5rem] p-0'
      : 'h-[5.5rem] w-[14rem] p-0'
    : isCompact
      ? 'h-[3.25rem] w-[15.5rem] px-3 py-1.5'
      : 'h-[5.5rem] w-[14rem] px-3 py-2.5';
  const content = isSimpleCenteredCard ? (
    <div className="flex h-full w-full items-center justify-center">
      <div className="flex w-full max-w-[13.25rem] items-center justify-center gap-2 text-center">
        {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 text-slate-300" /> : null}
        <p
          className={`line-clamp-2 max-w-[12rem] text-center text-[12px] font-medium leading-[1.2rem] text-slate-100 ${
            isItalicTitle ? 'italic' : ''
          }`}
        >
          {item.title}
        </p>
      </div>
    </div>
  ) : (
    <div className="relative flex h-full w-full overflow-hidden rounded-[inherit]">
      {hasImage ? (
        <>
          <img
            src={item.imageUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            loading="lazy"
            onError={() => setImageFailed(true)}
          />
          <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(2,6,23,0.22),rgba(2,6,23,0.88))]" />
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(125,211,252,0.12),transparent_34%)]" />
        </>
      ) : null}
      <div
        className={`relative flex min-w-0 flex-1 flex-col ${
          hasImage
            ? 'items-center justify-end p-3 text-center'
            : shouldCenterContent
              ? 'items-center justify-center text-center'
              : ''
        }`}
      >
        {item.eyebrow ? (
          <div className="mb-2 flex items-center gap-2">
            {Icon ? <Icon className="h-2.5 w-2.5 text-slate-50" /> : null}
            <span className="text-[9px] font-semibold uppercase tracking-[0.16em] text-sky-300/80">
              {item.eyebrow}
            </span>
          </div>
        ) : (
          <div
            className={`flex w-full items-center gap-2 ${
              shouldCenterContent || hasImage ? 'justify-center text-center' : ''
            }`}
          >
            {Icon ? (
              <Icon
                className={`h-3.5 w-3.5 shrink-0 ${hasImage ? 'text-white/90' : 'text-slate-300'}`}
              />
            ) : null}
            <p
              className={`text-[12px] font-medium leading-[1.2rem] ${
                hasImage ? 'text-white drop-shadow-[0_1px_6px_rgba(2,6,23,0.65)]' : 'text-slate-100'
              } ${
                shouldCenterContent || hasImage
                  ? 'text-center line-clamp-2 max-w-[12rem]'
                  : 'line-clamp-2'
              } ${isItalicTitle ? 'italic' : ''}`}
            >
              {item.title}
            </p>
          </div>
        )}
        {item.eyebrow ? (
          <p
            className={`text-[12px] font-semibold leading-[1.1rem] text-slate-50 line-clamp-3 ${
              isItalicTitle ? 'italic' : ''
            }`}
          >
            {item.title}
          </p>
        ) : null}
        {item.description ? (
          <p
            className={`mt-1 text-[10px] leading-4 line-clamp-2 ${
              hasImage
                ? 'text-slate-100/88 drop-shadow-[0_1px_4px_rgba(2,6,23,0.6)]'
                : 'text-slate-400'
            } ${shouldCenterContent || hasImage ? 'text-center' : ''}`}
          >
            {item.description}
          </p>
        ) : null}
        {item.actionLabel ? (
          <div className="mt-auto inline-flex items-center gap-1 self-center rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100">
            <span>{item.actionLabel}</span>
            <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
          </div>
        ) : null}
      </div>
    </div>
  );

  if (item.onClick) {
    return (
      <button
        key={`${item.id}-${index}`}
        type="button"
        onClick={event => handleItemClick(event, item.onClick)}
        disabled={item.disabled}
        className={`group flex ${baseCardClassName} shrink-0 flex-col rounded-2xl border border-slate-400/20 bg-slate-900/35 transition hover:border-sky-300/35 hover:bg-slate-900/55 disabled:cursor-not-allowed disabled:opacity-60 ${
          shouldCenterContent ? 'items-center justify-center text-center' : 'text-left'
        }`}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      key={`${item.id}-${index}`}
      className={`flex ${baseCardClassName} shrink-0 flex-col rounded-2xl border border-slate-400/20 bg-slate-900/35 ${
        shouldCenterContent ? 'items-center justify-center text-center' : 'text-left'
      }`}
    >
      {content}
    </div>
  );
});

export const AglitCardRail = React.memo(function AglitCardRail({
  items,
  animationSeconds,
  centerTrack = false,
}: AglitCardRailProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const autoScrollResumeAtRef = React.useRef(0);
  const dragStateRef = React.useRef({
    pointerId: -1,
    startX: 0,
    startY: 0,
    startScrollLeft: 0,
    suppressClickUntil: 0,
  });
  const visibleItems = React.useMemo(
    () => items.filter(item => item.title.trim().length > 0),
    [items]
  );
  const isAnimatedCarousel = Boolean(animationSeconds && visibleItems.length > 1);
  const renderedItems = React.useMemo(
    () => (isAnimatedCarousel ? visibleItems.concat(visibleItems) : visibleItems),
    [isAnimatedCarousel, visibleItems]
  );

  React.useEffect(() => {
    if (!isAnimatedCarousel) {
      return;
    }
    const container = scrollRef.current;
    const track = trackRef.current;
    if (!container || !track) {
      return;
    }

    const totalTrackWidth = track.scrollWidth;
    const loopWidth = totalTrackWidth / 2;
    if (!Number.isFinite(loopWidth) || loopWidth <= 0) {
      return;
    }

    let frameId = 0;
    let lastTimestamp = performance.now();
    const speedPxPerSecond = loopWidth / Math.max(animationSeconds ?? 1, 1);

    if (container.scrollLeft >= loopWidth) {
      container.scrollLeft = container.scrollLeft % loopWidth;
    }

    const tick = (timestamp: number) => {
      const elapsedMs = timestamp - lastTimestamp;
      lastTimestamp = timestamp;

      if (Date.now() >= autoScrollResumeAtRef.current) {
        container.scrollLeft += (speedPxPerSecond * elapsedMs) / 1000;
        if (container.scrollLeft >= loopWidth) {
          container.scrollLeft -= loopWidth;
        }
      }

      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [animationSeconds, isAnimatedCarousel, renderedItems.length]);
  const beginInteraction = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const container = scrollRef.current;
    dragStateRef.current.pointerId = event.pointerId;
    dragStateRef.current.startX = event.clientX;
    dragStateRef.current.startY = event.clientY;
    dragStateRef.current.startScrollLeft = container?.scrollLeft ?? 0;
    autoScrollResumeAtRef.current = Date.now() + 1800;
    event.currentTarget.setPointerCapture(event.pointerId);
  }, []);
  const trackInteraction = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current.pointerId !== event.pointerId) {
      return;
    }
    const container = scrollRef.current;
    if (!container) {
      return;
    }
    const deltaX = event.clientX - dragStateRef.current.startX;
    const deltaY = event.clientY - dragStateRef.current.startY;
    container.scrollLeft = dragStateRef.current.startScrollLeft - deltaX;
    autoScrollResumeAtRef.current = Date.now() + 1800;
    if (Math.abs(deltaX) > 8 || Math.abs(deltaY) > 8) {
      dragStateRef.current.suppressClickUntil = Date.now() + 250;
    }
  }, []);
  const endInteraction = React.useCallback((event?: React.PointerEvent<HTMLDivElement>) => {
    if (
      event &&
      dragStateRef.current.pointerId === event.pointerId &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragStateRef.current.pointerId = -1;
    autoScrollResumeAtRef.current = Date.now() + 1400;
  }, []);
  const handleItemClick = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>, onClick?: () => void) => {
      if (!onClick) {
        return;
      }
      if (Date.now() < dragStateRef.current.suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      onClick();
    },
    []
  );

  if (visibleItems.length === 0) {
    return null;
  }

  return (
    <div
      ref={scrollRef}
      className="scrollbar-hide overflow-x-auto pb-1"
      onPointerDown={beginInteraction}
      onPointerMove={trackInteraction}
      onPointerUp={event => endInteraction(event)}
      onPointerCancel={event => endInteraction(event)}
      onPointerEnter={() => {
        autoScrollResumeAtRef.current = Date.now() + 900;
      }}
      onPointerLeave={() => {
        autoScrollResumeAtRef.current = Date.now() + 1200;
      }}
      onWheel={event => {
        const container = scrollRef.current;
        if (!container || container.scrollWidth <= container.clientWidth) {
          return;
        }
        const dominantDelta =
          Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        if (dominantDelta === 0) {
          return;
        }
        autoScrollResumeAtRef.current = Date.now() + 1800;
        container.scrollLeft += dominantDelta;
        event.preventDefault();
      }}
    >
      <div
        ref={trackRef}
        className={`flex w-max gap-3 pr-2 ${centerTrack && !isAnimatedCarousel ? 'mx-auto' : ''}`}
      >
        {renderedItems.map((item, index) => (
          <RailCard
            key={`${item.id}-${index}`}
            item={item}
            index={index}
            handleItemClick={handleItemClick}
          />
        ))}
      </div>
    </div>
  );
});

import React from 'react';

import type { LucideIcon } from 'lucide-react';
import { ChevronRight } from 'lucide-react';

export interface AglitCardRailItem {
  id: string;
  title: string;
  description?: string;
  eyebrow?: string;
  actionLabel?: string;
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

export const AglitCardRail = React.memo(function AglitCardRail({
  items,
  animationSeconds = 180,
  centerTrack = false,
}: AglitCardRailProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const [isInteracting, setIsInteracting] = React.useState(false);
  const dragStateRef = React.useRef({
    pointerId: -1,
    startX: 0,
    startY: 0,
    suppressClickUntil: 0,
  });
  const visibleItems = React.useMemo(
    () => items.filter(item => item.title.trim().length > 0),
    [items]
  );
  const loopItems = React.useMemo(
    () => (visibleItems.length > 1 ? [...visibleItems, ...visibleItems] : visibleItems),
    [visibleItems]
  );
  const beginInteraction = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    dragStateRef.current.pointerId = event.pointerId;
    dragStateRef.current.startX = event.clientX;
    dragStateRef.current.startY = event.clientY;
    setIsInteracting(true);
  }, []);
  const trackInteraction = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current.pointerId !== event.pointerId) {
      return;
    }
    const deltaX = Math.abs(event.clientX - dragStateRef.current.startX);
    const deltaY = Math.abs(event.clientY - dragStateRef.current.startY);
    if (deltaX > 8 || deltaY > 8) {
      dragStateRef.current.suppressClickUntil = Date.now() + 250;
    }
  }, []);
  const endInteraction = React.useCallback(() => {
    dragStateRef.current.pointerId = -1;
    setIsInteracting(false);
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
      className="overflow-x-auto pb-1"
      onMouseEnter={() => setIsInteracting(true)}
      onMouseLeave={() => setIsInteracting(false)}
      onPointerDown={beginInteraction}
      onPointerMove={trackInteraction}
      onPointerUp={endInteraction}
      onPointerCancel={endInteraction}
      onWheel={event => {
        const container = scrollRef.current;
        if (!container || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
          return;
        }
        container.scrollLeft += event.deltaY;
        event.preventDefault();
      }}
    >
      <style>
        {`
          @keyframes aglit-card-rail-loop {
            from { transform: translateX(0); }
            to { transform: translateX(-50%); }
          }
        `}
      </style>
      <div
        className={`flex w-max gap-3 pr-2 ${centerTrack ? 'mx-auto' : ''}`}
        style={
          visibleItems.length > 1 && !isInteracting
            ? { animation: `aglit-card-rail-loop ${animationSeconds}s linear infinite` }
            : undefined
        }
      >
        {loopItems.map((item, index) => {
          const Icon = item.icon;
          const shouldCenterContent = item.centerContent === true;
          const isCompact = item.compact === true;
          const isItalicTitle = item.italicTitle === true;
          const isSimpleCenteredCard =
            shouldCenterContent && !item.eyebrow && !item.description && !item.actionLabel;
          const renderKey = `${item.id}-${index}`;
          const baseCardClassName = isCompact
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
            <>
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
                    shouldCenterContent ? 'justify-center text-center' : ''
                  }`}
                >
                  {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 text-slate-300" /> : null}
                  <p
                    className={`text-[12px] font-medium leading-[1.2rem] text-slate-100 ${
                      shouldCenterContent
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
                  className={`mt-1 text-[10px] leading-4 text-slate-400 line-clamp-2 ${
                    shouldCenterContent ? 'text-center' : ''
                  }`}
                >
                  {item.description}
                </p>
              ) : null}
              {item.actionLabel ? (
                <div className="mt-auto inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100">
                  <span>{item.actionLabel}</span>
                  <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
                </div>
              ) : null}
            </>
          );

          if (item.onClick) {
            return (
              <button
                key={renderKey}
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
              key={renderKey}
              className={`flex ${baseCardClassName} shrink-0 flex-col rounded-2xl border border-slate-400/20 bg-slate-900/35 ${
                shouldCenterContent ? 'items-center justify-center text-center' : 'text-left'
              }`}
            >
              {content}
            </div>
          );
        })}
      </div>
    </div>
  );
});

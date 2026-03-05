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
  const visibleItems = React.useMemo(
    () => items.filter(item => item.title.trim().length > 0),
    [items]
  );
  const loopItems = React.useMemo(
    () => (visibleItems.length > 1 ? [...visibleItems, ...visibleItems] : visibleItems),
    [visibleItems]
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
      onTouchStart={() => setIsInteracting(true)}
      onTouchEnd={() => setIsInteracting(false)}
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
          const content = isSimpleCenteredCard ? (
            <div className="flex h-full w-full items-center justify-center">
              <div className="flex w-full max-w-[10.5rem] items-center justify-center gap-1 text-center">
                {Icon ? <Icon className="h-3 w-3 shrink-0 text-slate-50" /> : null}
                <p
                  className={`line-clamp-2 max-w-[9.25rem] text-center text-[12px] font-semibold leading-[1.1rem] text-slate-50 ${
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
                  {Icon ? <Icon className="h-3 w-3 shrink-0 text-slate-50" /> : null}
                  <p
                    className={`text-[12px] font-semibold leading-[1.1rem] text-slate-50 ${
                      shouldCenterContent
                        ? 'text-center line-clamp-2 max-w-[9.5rem]'
                        : 'line-clamp-3'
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
                  className={`mt-1 text-[9px] leading-3 text-slate-400 line-clamp-2 ${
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
                onClick={item.onClick}
                disabled={item.disabled}
                className={`group flex ${isCompact ? 'h-[4rem]' : 'h-[5.5rem]'} w-[12.5rem] shrink-0 flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 ${isCompact ? 'px-2 py-1.5' : 'px-2.5 py-2'} transition hover:border-sky-400/45 hover:bg-slate-950/85 disabled:cursor-not-allowed disabled:opacity-60 ${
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
              className={`flex ${isCompact ? 'h-[4rem]' : 'h-[5.5rem]'} w-[12.5rem] shrink-0 flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 ${isCompact ? 'px-2 py-1.5' : 'px-2.5 py-2'} ${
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

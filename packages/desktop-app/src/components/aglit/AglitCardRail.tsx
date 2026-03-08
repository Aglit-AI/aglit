import React from 'react';

import type { LucideIcon } from 'lucide-react';
import { ChevronRight, Music4, Sparkles } from 'lucide-react';

import { HomeBackgroundOverlayCard } from '../chat/dialog/HomeBackgroundMetadata';

const SUGGESTION_CARD_WIDTH_CLASS = 'w-[232px]';
const SUGGESTION_CARD_HEIGHT_CLASS = 'h-[60px]';
const FALLBACK_AUTO_SCROLL_PX_PER_SECOND = 1.2;
const LOOP_COPY_COUNT = 3;

const isInteractiveEventTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof Element)) {
    return false;
  }
  return Boolean(target.closest('button, a, input, select, textarea, [role="button"]'));
};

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
  thumbUrl?: string;
  icon?: LucideIcon;
  centerContent?: boolean;
  compact?: boolean;
  italicTitle?: boolean;
  disabled?: boolean;
  variant?: 'default' | 'image-pill' | 'music-wave' | 'news-tile';
  pillLocation?: string;
  waveformBars?: number[];
  isPersonalized?: boolean;
  onClick?: () => void;
}

interface AglitCardRailProps {
  items: readonly AglitCardRailItem[];
  animationSeconds?: number;
  autoScrollPxPerSecond?: number;
  centerTrack?: boolean;
  autoScrollMode?: 'loop' | 'bounce';
  autoScrollDirection?: 'left' | 'right';
  scrollWithVerticalWheel?: boolean;
  onNeedMoreItems?: () => void;
}

type RenderedRailItem = {
  item: AglitCardRailItem;
  key: string;
};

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
  const isImagePill = item.variant === 'image-pill';
  const isMusicWave = item.variant === 'music-wave';
  const isNewsTile = item.variant === 'news-tile';
  const personalizedBadge = item.isPersonalized ? (
    <div className="pointer-events-none absolute right-1.5 top-1.5 z-20 inline-flex h-4 w-4 items-center justify-center rounded-full bg-slate-950/78 text-sky-200 shadow-[0_10px_20px_-14px_rgba(14,165,233,0.8)] backdrop-blur-xl">
      <Sparkles className="h-2.5 w-2.5" />
    </div>
  ) : null;

  if (isImagePill) {
    const imagePillContent = (
      <div className="relative inline-flex">
        {personalizedBadge}
        <HomeBackgroundOverlayCard
          background={{
            mediaType: 'image',
            filePath: '',
            assetUrl: hasImage ? (item.imageUrl as string) : '',
            prompt: item.title,
          }}
          multilinePrompt={true}
          promptLines={2}
          className={`${SUGGESTION_CARD_HEIGHT_CLASS} ${SUGGESTION_CARD_WIDTH_CLASS} max-w-none`}
        />
      </div>
    );

    if (item.onClick) {
      return (
        <button
          key={`${item.id}-${index}`}
          type="button"
          onClick={event => handleItemClick(event, item.onClick)}
          disabled={item.disabled}
          className="group inline-flex shrink-0 bg-transparent p-0 text-left transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {imagePillContent}
        </button>
      );
    }

    return (
      <div
        key={`${item.id}-${index}`}
        className="inline-flex shrink-0 bg-transparent p-0 text-left"
      >
        {imagePillContent}
      </div>
    );
  }

  if (isMusicWave) {
    const waveformBars =
      Array.isArray(item.waveformBars) && item.waveformBars.length > 0
        ? item.waveformBars
        : [0.3, 0.48, 0.72, 0.58, 0.38, 0.65, 0.54, 0.34, 0.52, 0.4, 0.6, 0.44];
    const musicWaveContent = (
      <div
        className={`relative flex ${SUGGESTION_CARD_HEIGHT_CLASS} ${SUGGESTION_CARD_WIDTH_CLASS} overflow-hidden rounded-[16px] border border-blue-900/55 bg-slate-950/86 text-slate-100 shadow-[0_20px_48px_-28px_rgba(0,0,0,0.88)] backdrop-blur-xl`}
      >
        {personalizedBadge}
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(34,211,238,0.14),transparent_36%),linear-gradient(135deg,rgba(2,6,23,0.88),rgba(15,23,42,0.92))]" />
        <div className="absolute inset-0 flex items-center justify-center gap-[2px] overflow-hidden px-3 py-2 opacity-70">
          {waveformBars.map((level, waveIndex) => (
            <span
              key={`${item.id}-wave-${waveIndex}`}
              className="w-[4px] rounded-full bg-gradient-to-t from-blue-600 via-sky-400 to-cyan-100 shadow-[0_0_10px_rgba(56,189,248,0.55)]"
              style={{
                height: `${Math.round(12 + level * 24)}px`,
                opacity: 0.55 + level * 0.35,
              }}
            />
          ))}
        </div>
        <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(2,6,23,0.88),rgba(2,6,23,0.52),rgba(2,6,23,0.88))]" />
        <div
          className={`relative flex min-w-0 flex-1 items-center py-1.5 pl-3 ${
            item.isPersonalized ? 'pr-6' : 'pr-3'
          }`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="inline-flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-blue-900/55 bg-slate-900/70 shadow-[0_12px_24px_-18px_rgba(15,23,42,0.95)]">
              {hasImage ? (
                <img
                  src={item.imageUrl}
                  alt=""
                  className="h-full w-full object-cover"
                  loading="lazy"
                  onError={() => setImageFailed(true)}
                />
              ) : (
                <Music4 className="h-4 w-4 text-cyan-100" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 min-w-0 text-[10px] font-medium leading-4 text-slate-100">
                {item.title}
              </p>
              {item.description ? (
                <p className="mt-0.5 line-clamp-1 text-[10px] text-slate-300">{item.description}</p>
              ) : null}
            </div>
          </div>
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
          className="group inline-flex shrink-0 bg-transparent p-0 text-left transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {musicWaveContent}
        </button>
      );
    }

    return (
      <div
        key={`${item.id}-${index}`}
        className="inline-flex shrink-0 bg-transparent p-0 text-left"
      >
        {musicWaveContent}
      </div>
    );
  }

  if (isNewsTile) {
    const newsContent = (
      <div
        className={`relative flex ${SUGGESTION_CARD_HEIGHT_CLASS} ${SUGGESTION_CARD_WIDTH_CLASS} overflow-hidden rounded-[16px] bg-slate-950/86 text-slate-100 shadow-[0_20px_48px_-28px_rgba(0,0,0,0.88)] backdrop-blur-xl`}
      >
        {personalizedBadge}
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(96,165,250,0.2),transparent_36%),linear-gradient(135deg,rgba(15,23,42,0.9),rgba(30,41,59,0.92))]" />
        <div className="absolute -right-2 -top-3 h-14 w-14 rounded-full bg-sky-400/10 blur-xl" />
        <div className="absolute -bottom-4 left-10 h-12 w-12 rounded-full bg-blue-500/10 blur-xl" />
        <div
          className={`relative flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-3 ${
            item.isPersonalized ? 'pr-6' : 'pr-3'
          }`}
        >
          <div className="inline-flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-slate-800/75 bg-slate-900/78 shadow-[0_12px_24px_-18px_rgba(15,23,42,0.95)]">
            {typeof item.thumbUrl === 'string' && item.thumbUrl.trim().length > 0 ? (
              <img
                src={item.thumbUrl}
                alt=""
                className="h-full w-full object-cover"
                loading="lazy"
              />
            ) : Icon ? (
              <Icon className="h-4 w-4 text-sky-200" />
            ) : null}
          </div>
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-[10px] font-medium leading-4 text-slate-100">
              {item.title}
            </p>
          </div>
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
          className="group inline-flex shrink-0 bg-transparent p-0 text-left transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {newsContent}
        </button>
      );
    }

    return (
      <div
        key={`${item.id}-${index}`}
        className="inline-flex shrink-0 bg-transparent p-0 text-left"
      >
        {newsContent}
      </div>
    );
  }
  if (isCompact) {
    const compactContent = (
      <div
        className={`relative flex ${SUGGESTION_CARD_HEIGHT_CLASS} ${SUGGESTION_CARD_WIDTH_CLASS} overflow-hidden rounded-[16px] border border-slate-700/60 bg-slate-950/86 text-slate-100 shadow-[0_20px_48px_-28px_rgba(0,0,0,0.88)] backdrop-blur-xl`}
      >
        {personalizedBadge}
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(125,211,252,0.16),transparent_34%),linear-gradient(135deg,rgba(15,23,42,0.9),rgba(15,23,42,0.94))]" />
        <div
          className={`relative flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-3 ${
            item.isPersonalized ? 'pr-6' : 'pr-3'
          }`}
        >
          <div className="inline-flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-white/16 bg-slate-900/70 shadow-[0_12px_24px_-18px_rgba(15,23,42,0.95)]">
            {hasImage ? (
              <img
                src={item.imageUrl}
                alt=""
                className="h-full w-full object-cover"
                loading="lazy"
                onError={() => setImageFailed(true)}
              />
            ) : Icon ? (
              <Icon className="h-4 w-4 text-sky-200" />
            ) : null}
          </div>
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-[10px] font-medium leading-4 text-slate-100">
              {item.title}
            </p>
          </div>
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
          className="group inline-flex shrink-0 bg-transparent p-0 text-left transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {compactContent}
        </button>
      );
    }

    return (
      <div
        key={`${item.id}-${index}`}
        className="inline-flex shrink-0 bg-transparent p-0 text-left"
      >
        {compactContent}
      </div>
    );
  }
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
  autoScrollPxPerSecond,
  centerTrack = false,
  autoScrollMode = 'loop',
  autoScrollDirection = 'left',
  scrollWithVerticalWheel = false,
  onNeedMoreItems,
}: AglitCardRailProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const autoScrollResumeAtRef = React.useRef(0);
  const isHoveringRef = React.useRef(false);
  const requestMoreItemsReadyRef = React.useRef(true);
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
  const isAnimatedCarousel = Boolean(
    (animationSeconds || autoScrollPxPerSecond) && visibleItems.length > 1
  );
  const loopCopyCount = isAnimatedCarousel && autoScrollMode === 'loop' ? LOOP_COPY_COUNT : 1;
  const renderedItems = React.useMemo<RenderedRailItem[]>(() => {
    if (!isAnimatedCarousel || autoScrollMode !== 'loop') {
      return visibleItems.map((item, index) => ({
        item,
        key: `${item.id}-${index}`,
      }));
    }
    return Array.from({ length: loopCopyCount }, (_, copyIndex) =>
      visibleItems.map((item, itemIndex) => ({
        item,
        key: `${item.id}-${copyIndex}-${itemIndex}`,
      }))
    ).flat();
  }, [autoScrollMode, isAnimatedCarousel, loopCopyCount, visibleItems]);
  const [layoutVersion, setLayoutVersion] = React.useState(0);

  React.useEffect(() => {
    const container = scrollRef.current;
    const track = trackRef.current;
    if (!container || !track || typeof ResizeObserver === 'undefined') {
      return;
    }
    let frameId = 0;
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(() => {
        setLayoutVersion(version => version + 1);
      });
    });
    observer.observe(container);
    observer.observe(track);
    return () => {
      window.cancelAnimationFrame(frameId);
      observer.disconnect();
    };
  }, [renderedItems.length]);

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
    if (!Number.isFinite(totalTrackWidth) || totalTrackWidth <= 0) {
      return;
    }
    const maxScrollLeft = Math.max(0, totalTrackWidth - container.clientWidth);
    if (maxScrollLeft <= 0) {
      return;
    }
    const loopWidth =
      autoScrollMode === 'loop' && loopCopyCount > 0 ? totalTrackWidth / loopCopyCount : 0;
    const loopRightBoundary =
      autoScrollMode === 'loop' ? Math.min(loopWidth * 2, maxScrollLeft) : maxScrollLeft;
    const nearingBoundaryThresholdPx =
      autoScrollMode === 'loop' && loopWidth > 0 ? Math.max(140, loopWidth * 0.18) : 160;

    let frameId = 0;
    let lastTimestamp = performance.now();
    const speedDistancePx = autoScrollMode === 'loop' && loopWidth > 0 ? loopWidth : maxScrollLeft;
    const speedPxPerSecond =
      typeof autoScrollPxPerSecond === 'number' && autoScrollPxPerSecond > 0
        ? autoScrollPxPerSecond
        : animationSeconds && animationSeconds > 0
          ? speedDistancePx / animationSeconds
          : FALLBACK_AUTO_SCROLL_PX_PER_SECOND;
    // 'right' = new items enter from the right = scrollLeft increases (content moves left)
    // 'left'  = new items enter from the left  = scrollLeft decreases (content moves right)
    const forwardDirection = autoScrollDirection === 'right' ? 1 : -1;
    let direction = forwardDirection;
    let virtualScrollLeft = container.scrollLeft;
    const maybeRequestMoreItems = (scrollLeft: number) => {
      if (typeof onNeedMoreItems !== 'function') {
        return;
      }
      const isNearBoundary =
        autoScrollMode === 'loop' && loopWidth > 0
          ? forwardDirection > 0
            ? scrollLeft >= loopRightBoundary - nearingBoundaryThresholdPx
            : scrollLeft <= nearingBoundaryThresholdPx
          : maxScrollLeft > 0 &&
            scrollLeft >= Math.max(0, maxScrollLeft - nearingBoundaryThresholdPx);

      if (isNearBoundary) {
        if (requestMoreItemsReadyRef.current) {
          requestMoreItemsReadyRef.current = false;
          onNeedMoreItems();
        }
        return;
      }

      const hasMovedAwayFromBoundary =
        autoScrollMode === 'loop' && loopWidth > 0
          ? forwardDirection > 0
            ? scrollLeft < loopRightBoundary - nearingBoundaryThresholdPx * 1.5
            : scrollLeft > nearingBoundaryThresholdPx * 1.5
          : scrollLeft < Math.max(0, maxScrollLeft - nearingBoundaryThresholdPx * 1.5);
      if (hasMovedAwayFromBoundary) {
        requestMoreItemsReadyRef.current = true;
      }
    };

    if (autoScrollMode === 'loop' && loopWidth > 0) {
      const preferredStart = Math.min(loopWidth, maxScrollLeft);
      // Only reset if the position is clearly invalid (negative or beyond max).
      // Don't reset just because it's outside the preferred range — that causes
      // random jumps when the effect re-runs due to items changing.
      if (container.scrollLeft < 0 || container.scrollLeft > maxScrollLeft) {
        container.scrollLeft = preferredStart;
      } else if (container.scrollLeft === 0 && forwardDirection > 0) {
        // Fresh mount: start at the preferred position so the loop has runway in both directions
        container.scrollLeft = preferredStart;
      }
      virtualScrollLeft = container.scrollLeft;
    } else if (autoScrollMode === 'bounce' && maxScrollLeft > 0) {
      container.scrollLeft = forwardDirection > 0 ? 0 : maxScrollLeft;
      virtualScrollLeft = container.scrollLeft;
    }
    maybeRequestMoreItems(virtualScrollLeft);

    const tick = (timestamp: number) => {
      const elapsedMs = Math.min(timestamp - lastTimestamp, 100);
      lastTimestamp = timestamp;
      const paused = isHoveringRef.current || Date.now() < autoScrollResumeAtRef.current;
      if (paused) {
        virtualScrollLeft = container.scrollLeft;
      }

      if (!paused) {
        if (Math.abs(container.scrollLeft - virtualScrollLeft) > 1) {
          virtualScrollLeft = container.scrollLeft;
        }
        if (autoScrollMode === 'loop' && loopWidth > 0) {
          virtualScrollLeft += (forwardDirection * (speedPxPerSecond * elapsedMs)) / 1000;
          if (forwardDirection > 0 && virtualScrollLeft >= loopRightBoundary) {
            virtualScrollLeft -= loopWidth;
          } else if (forwardDirection < 0 && virtualScrollLeft <= 0) {
            virtualScrollLeft += loopWidth;
          }
          if (virtualScrollLeft < 0) {
            virtualScrollLeft = 0;
          } else if (virtualScrollLeft > maxScrollLeft) {
            virtualScrollLeft = maxScrollLeft;
          }
          container.scrollLeft = virtualScrollLeft;
        } else if (maxScrollLeft > 0) {
          virtualScrollLeft += (direction * (speedPxPerSecond * elapsedMs)) / 1000;
          if (virtualScrollLeft >= maxScrollLeft) {
            virtualScrollLeft = maxScrollLeft;
            direction = -1;
          } else if (virtualScrollLeft <= 0) {
            virtualScrollLeft = 0;
            direction = 1;
          }
          container.scrollLeft = virtualScrollLeft;
        }
      }

      maybeRequestMoreItems(container.scrollLeft);

      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [
    animationSeconds,
    autoScrollDirection,
    autoScrollMode,
    autoScrollPxPerSecond,
    isAnimatedCarousel,
    layoutVersion,
    loopCopyCount,
    renderedItems.length,
    onNeedMoreItems,
  ]);
  const beginInteraction = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    if (isInteractiveEventTarget(event.target)) {
      autoScrollResumeAtRef.current = Date.now() + 900;
      return;
    }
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
  const getWheelScrollDelta = React.useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      if (event.shiftKey) {
        return event.deltaY;
      }

      const absDeltaX = Math.abs(event.deltaX);
      const absDeltaY = Math.abs(event.deltaY);
      if (absDeltaX > 2 && absDeltaX >= absDeltaY * 2) {
        return event.deltaX;
      }
      if (scrollWithVerticalWheel) {
        return event.deltaY;
      }
      if (absDeltaY > 0) {
        return 0;
      }
      return event.deltaX;
    },
    [scrollWithVerticalWheel]
  );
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
      onMouseEnter={() => {
        isHoveringRef.current = true;
      }}
      onMouseLeave={() => {
        isHoveringRef.current = false;
      }}
      onPointerDown={beginInteraction}
      onPointerMove={trackInteraction}
      onPointerUp={event => endInteraction(event)}
      onPointerCancel={event => endInteraction(event)}
      onWheel={event => {
        const container = scrollRef.current;
        if (!container) {
          return;
        }
        const maxScrollLeft = container.scrollWidth - container.clientWidth;
        if (maxScrollLeft <= 0) {
          return;
        }
        const scrollDelta = getWheelScrollDelta(event);
        if (scrollDelta === 0) {
          return;
        }
        if (
          (scrollDelta < 0 && container.scrollLeft <= 0) ||
          (scrollDelta > 0 && container.scrollLeft >= maxScrollLeft)
        ) {
          return;
        }
        // Normalize deltaMode: 0=pixels (default), 1=lines (~40px), 2=pages
        const pixelDelta =
          event.deltaMode === 1
            ? scrollDelta * 40
            : event.deltaMode === 2
              ? scrollDelta * 400
              : scrollDelta;
        if (pixelDelta === 0) {
          return;
        }
        autoScrollResumeAtRef.current = Date.now() + 1800;
        container.scrollLeft += pixelDelta;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div
        ref={trackRef}
        className={`flex w-max gap-3 pr-2 ${centerTrack && !isAnimatedCarousel ? 'mx-auto' : ''}`}
      >
        {renderedItems.map(({ item, key }, index) => (
          <RailCard key={key} item={item} index={index} handleItemClick={handleItemClick} />
        ))}
      </div>
    </div>
  );
});

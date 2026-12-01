import { type CSSProperties, type ReactNode, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { FolderGit2, ListTodo } from 'lucide-react';

import {
  CHAT_COMPANION_PAGE_LABELS,
  type ChatCompanionPage,
  useChatCompanionPageStore,
} from '@/stores/chatCompanionPageStore';

export const PAGE_STREAM_ICONS = { tasks: ListTodo, projects: FolderGit2 } satisfies Record<ChatCompanionPage, unknown>;

type Rect = { top: number; left: number; width: number; height: number };

/** Viewport rectangle of an element, kept current as it resizes, scrolls or moves in its layout. */
export function useElementViewportRect(element: HTMLElement | null) {
  const [rect, setRect] = useState<Rect | null>(null);
  useLayoutEffect(() => {
    if (!element) {
      setRect(null);
      return;
    }
    const update = () => {
      const { top, left, width, height } = element.getBoundingClientRect();
      setRect(current => current && current.top === top && current.left === left && current.width === width && current.height === height
        ? current : { top, left, width, height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    // Thumbnails can move without resizing, e.g. when the chat panel is dragged wider.
    const poll = window.setInterval(update, 250);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      window.clearInterval(poll);
    };
  }, [element]);
  return rect;
}

// Last stage size, so a thumbnail previews the page laid out as it appears on the stage.
let lastStageSize = { width: 1200, height: 760 };

export interface PageStreamFrame {
  onStage: boolean;
  /** Fixed viewport box the page is clipped to. */
  outer: CSSProperties;
  /** Page layout box, scaled down to fit a thumbnail. */
  inner: CSSProperties;
}

/**
 * Where a page stream draws: filling the chat stage when selected, otherwise scaled into its
 * thumbnail as a live preview. Null when neither is on screen.
 */
export function usePageStreamFrame(page: ChatCompanionPage, enabled = true): PageStreamFrame | null {
  const stage = useChatCompanionPageStore(state => (state.stage?.page === page ? state.stage.element : null));
  const thumbnail = useChatCompanionPageStore(state => (state.thumbnail?.page === page ? state.thumbnail.element : null));
  const rect = useElementViewportRect(enabled ? (stage ?? thumbnail) : null);
  if (!rect || rect.width <= 2 || rect.height <= 2) return null;
  if (stage) {
    lastStageSize = { width: rect.width, height: rect.height };
    return { onStage: true, outer: rect, inner: { width: '100%', height: '100%' } };
  }
  // Inset inside the thumbnail border and fit the stage layout's width.
  const outer = { top: rect.top + 1, left: rect.left + 1, width: rect.width - 2, height: rect.height - 2, borderRadius: 7 };
  return {
    onStage: false,
    outer,
    inner: {
      width: lastStageSize.width,
      height: lastStageSize.height,
      transform: `scale(${outer.width / lastStageSize.width})`,
      transformOrigin: '0 0',
    },
  };
}

/** Classes and attributes shared by every page stream frame. */
export const pageStreamFrameProps = (frame: PageStreamFrame) => ({
  // Above the chat page's z-20 shell. The stage never overlaps the chat drawer, and a thumbnail
  // preview passes clicks through to its card.
  className: `fixed z-[21] overflow-hidden bg-[var(--aglit-color-surface)] ${frame.onStage ? '' : 'pointer-events-none'}`,
  style: frame.outer,
  inert: !frame.onStage || undefined,
  'aria-hidden': !frame.onStage || undefined,
  'data-aglit-page-stream': frame.onStage ? 'stage' : 'thumbnail',
});

/** The thumbnail's label, redrawn above the live preview that covers the card. */
export function PageStreamThumbnailLabel({ page }: { page: ChatCompanionPage }) {
  const Icon = PAGE_STREAM_ICONS[page];
  return (
    <div className="stream-preview-label pointer-events-none absolute bottom-1 right-0.5 z-20 flex h-6 items-center gap-1.5 rounded-md shadow-sm">
      <span className="flex h-[14px] w-[14px] shrink-0 items-center justify-center"><Icon className="h-full w-full text-slate-100" /></span>
      <span className="stream-preview-label-text truncate text-[10px] font-semibold leading-none">{CHAT_COMPANION_PAGE_LABELS[page]}</span>
    </div>
  );
}

/**
 * Renders a page owned by the chat page as a page stream. It stays mounted in the app's page
 * stream layer while moving between the stage and its thumbnail, so its state survives switching.
 */
export function PageStreamSurface({ page, enabled = true, children }: { page: ChatCompanionPage; enabled?: boolean; children: ReactNode }) {
  const layer = useChatCompanionPageStore(state => state.layer);
  const frame = usePageStreamFrame(page, enabled);
  if (!layer) return null;
  return createPortal(
    <div {...(frame ? pageStreamFrameProps(frame) : { hidden: true })}>
      <div className="flex min-h-0 flex-col" style={frame?.inner}>{children}</div>
      {frame && !frame.onStage && <PageStreamThumbnailLabel page={page} />}
    </div>,
    layer,
  );
}

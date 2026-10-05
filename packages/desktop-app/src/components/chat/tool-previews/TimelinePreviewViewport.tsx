import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

import type { ToolExecutionRecord } from '@aglit-ai/types';
import { Maximize2 } from 'lucide-react';

import { ToolDetailDialog } from '../ToolDetailDialog';
import { TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX } from './TimelineToolPreviewContext';

/** One stable, non-interactive thumbnail with a keyboard-accessible detail action. */
export function TimelinePreviewViewport({
  children,
  execution,
  sessionId,
  onOpen,
  className = '',
}: {
  children: ReactNode;
  execution: ToolExecutionRecord;
  sessionId?: string | null;
  onOpen?: (execution: ToolExecutionRecord) => void;
  className?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    // Thumbnails are inert: always show the latest output. The detail dialog owns
    // interactive scrolling, so reading earlier output there is never interrupted.
    const followOutput = () => {
      // Set inner scroll areas first, then align their containing thumbnail.
      const viewports = [...content.querySelectorAll<HTMLElement>('div, pre')].reverse();
      viewports.push(content);
      for (const viewport of viewports) {
        if (viewport.clientHeight <= 0 || viewport.scrollHeight <= viewport.clientHeight) continue;
        const overflow = getComputedStyle(viewport).overflowY;
        if (overflow === 'auto' || overflow === 'scroll' || overflow === 'hidden') {
          viewport.scrollTop = viewport.scrollHeight;
        }
      }
    };
    let frame: number | null = null;
    const scheduleFollow = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        followOutput();
      });
    };
    followOutput();
    const mutations = new MutationObserver(scheduleFollow);
    mutations.observe(content, { childList: true, characterData: true, subtree: true });
    const resize =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleFollow);
    resize?.observe(content);
    content.addEventListener('load', scheduleFollow, true);
    return () => {
      mutations.disconnect();
      resize?.disconnect();
      content.removeEventListener('load', scheduleFollow, true);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [execution.id]);
  return (
    <>
      <div
        data-prevent-assistant-dialog
        data-timeline-tool-preview-card
        className={`group relative w-full min-w-0 overflow-hidden rounded text-neutral-900 ${className}`}
        style={{ height: TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX }}
      >
        <div
          ref={contentRef}
          inert
          aria-hidden="true"
          className="pointer-events-none h-full overflow-hidden"
        >
          {children}
        </div>
        <button
          type="button"
          aria-label="Open larger tool preview"
          aria-haspopup="dialog"
          className="absolute inset-0 cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500"
          onClick={event => {
            event.stopPropagation();
            if (onOpen) onOpen(execution);
            else setIsOpen(true);
          }}
        >
          <span className="absolute right-1.5 top-1.5 rounded bg-white/30 p-1 text-neutral-600/50 transition-colors group-hover:bg-white/70 group-hover:text-neutral-900 group-focus-within:bg-white/70 group-focus-within:text-neutral-900">
            <Maximize2 size={12} aria-hidden="true" />
          </span>
        </button>
      </div>
      {isOpen && (
        <ToolDetailDialog
          execution={execution}
          sessionId={sessionId}
          onClose={() => setIsOpen(false)}
        />
      )}
    </>
  );
}

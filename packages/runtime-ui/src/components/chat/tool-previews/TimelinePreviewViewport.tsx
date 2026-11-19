import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

import type { ToolExecutionRecord } from '@aglit-ai/types';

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
    // Start static previews at the beginning. Only an executing tool follows new
    // output; the larger dialog owns interactive history scrolling.
    const isStreaming = execution.toolExecutionContext?.status === 'executing' && !execution.isError;
    const alignOutput = (followLatest: boolean) => {
      // Set inner scroll areas first, then align their containing thumbnail.
      const viewports = [...content.querySelectorAll<HTMLElement>('div, pre')].reverse();
      viewports.push(content);
      for (const viewport of viewports) {
        if (viewport.clientHeight <= 0) continue;
        const overflow = getComputedStyle(viewport).overflowY;
        if (overflow === 'auto' || overflow === 'scroll' || overflow === 'hidden') {
          // Hidden containers are clipping shells, not output scrollers. Following
          // their bottom scrolls the command and its top padding behind the edge.
          viewport.scrollTop = followLatest && overflow !== 'hidden' ? viewport.scrollHeight : 0;
        }
      }
    };
    let frame: number | null = null;
    const scheduleFollow = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        alignOutput(isStreaming);
      });
    };
    alignOutput(false);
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
  }, [execution.id, execution.isError, execution.toolExecutionContext?.status]);
  return (
    <>
      <div
        data-prevent-assistant-dialog
        data-timeline-tool-preview-card
        className={`group relative w-full min-w-0 overflow-hidden rounded text-neutral-900 ${className}`}
        style={{ maxHeight: TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX }}
      >
        <div
          ref={contentRef}
          inert
          aria-hidden="true"
          className="pointer-events-none overflow-hidden"
          style={{ maxHeight: TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX }}
        >
          {children}
        </div>
        <button
          type="button"
          aria-label="Open larger tool preview"
          aria-haspopup="dialog"
          className="absolute inset-0 cursor-zoom-in rounded border-0 bg-transparent p-0 shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500"
          onClick={event => {
            event.stopPropagation();
            const images = contentRef.current?.querySelectorAll<HTMLButtonElement>(
              'button[data-expandable-image]'
            );
            const image = event.detail === 0 ? images?.[0] : Array.from(images ?? []).find(button => {
              const rect = button.getBoundingClientRect();
              return event.clientX >= rect.left && event.clientX < rect.right &&
                event.clientY >= rect.top && event.clientY < rect.bottom;
            });
            if (image) image.click();
            else if (onOpen) onOpen(execution);
            else setIsOpen(true);
          }}
        />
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

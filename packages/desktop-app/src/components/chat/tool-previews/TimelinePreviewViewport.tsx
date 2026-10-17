import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

import type { ToolExecutionRecord } from '@aglit-ai/types';

import { ToolDetailDialog } from '../ToolDetailDialog';
import { TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX } from './TimelineToolPreviewContext';
import { ToolExecutionPreviewFocusProvider, useToolPreviewFocus } from './preview-focus';

/** One stable, non-interactive thumbnail with a keyboard-accessible detail action. */
function TimelinePreviewViewportContent({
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
  const focusSavedTarget = useToolPreviewFocus();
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
          aria-label={focusSavedTarget ? "Focus saved target" : "Open larger tool preview"}
          aria-haspopup="dialog"
          className="absolute inset-0 cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500"
          onClick={event => {
            event.stopPropagation();
            if (focusSavedTarget) focusSavedTarget();
            else if (onOpen) onOpen(execution);
            else setIsOpen(true);
          }}
        />
        {focusSavedTarget ? (
          <button type="button" className="absolute bottom-2 right-2 rounded bg-black/75 px-2 py-1 text-[10px] text-white"
            aria-label="Open saved tool audit" onClick={event => {
              event.stopPropagation();
              if (onOpen) onOpen(execution); else setIsOpen(true);
            }}>Audit</button>
        ) : null}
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

/** Primary thumbnail activation and saved audit have separate controls. */
export function TimelinePreviewViewport(props: Parameters<typeof TimelinePreviewViewportContent>[0]) {
  return (
    <ToolExecutionPreviewFocusProvider execution={props.execution} sessionId={props.sessionId}
      enabled={props.execution.result != null && props.execution.metadata?.isExecuting !== true}>
      <TimelinePreviewViewportContent {...props} />
    </ToolExecutionPreviewFocusProvider>
  );
}

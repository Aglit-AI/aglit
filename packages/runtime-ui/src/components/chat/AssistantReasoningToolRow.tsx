import React, { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import type {
  LiveStream,
  SessionPausedAction,
  ToolAnnotation,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { ExternalLink } from 'lucide-react';

import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from './FormattedToolRequestAndResponse';
import { TimelinePreviewViewport } from './tool-previews/TimelinePreviewViewport';
import { HoverScrollTitle } from './shared/HoverScrollTitle';
import {
  TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX,
  TimelineToolPreviewProvider,
} from './tool-previews/TimelineToolPreviewContext';

export type ToolSegment = {
  key: string;
  timestamp: Date;
  kind: 'tool';
  model: string;
  text: string;
  tool: ToolExecutionRecord;
  toolDisplayName: string;
  stream: LiveStream | null;
  streamId: string | null;
  frameTimestamp: number | null;
  frameSrc: string | null;
  overlay: { xPercent: number; yPercent: number } | null;
  streamLabel: string | null;
  streamIcon: string | null;
  annotation: ToolAnnotation | null;
  isError: boolean;
  timedOut: boolean;
};

const LazyPreview = ({
  children,
  minHeight = 200,
}: {
  children: ReactNode;
  minHeight?: number;
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    if (isVisible) {
      return;
    }
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setIsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '250px 0px 250px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [isVisible]);

  if (isVisible) {
    return <div ref={containerRef}>{children}</div>;
  }

  return (
    <div ref={containerRef} className="w-full" style={{ minHeight }}>
      <div className="h-full w-full border border-neutral-200 bg-neutral-50">
        <div className="h-full w-full animate-pulse bg-neutral-100" />
      </div>
    </div>
  );
};

type AssistantReasoningToolRowProps = {
  row: ToolSegment;
  timestampLabel: string;
  sessionId?: string | null;
  onToolClick?: (tool: ToolExecutionRecord) => void;
  onStreamPreviewClick?: (streamId: string, frameTimestamp?: number | null) => void;
  /** Current pending tool approval (to show loading state on matching pill) */
  pendingToolApproval?: SessionPausedAction | null;
  /** Whether the tool is currently being approved (show spinner) */
  isApproving?: boolean;
};

export const AssistantReasoningToolRow = React.memo(
  function AssistantReasoningToolRow({
    row,
    timestampLabel,
    sessionId,
    onToolClick,
    onStreamPreviewClick,
  }: AssistantReasoningToolRowProps) {

    const canOpenStream = Boolean(row.streamId && onStreamPreviewClick);
    const hasFormatted = hasFormattedView(row.tool);
    const previewMinHeight = TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX;
    const timelinePreviewValue = useMemo(
      () => ({
        frameSrc: row.frameSrc,
        frameTimestamp: row.frameTimestamp,
        streamId: row.streamId,
        streamSessionId: row.stream?.sessionId ?? sessionId ?? null,
      }),
      [row.frameSrc, row.frameTimestamp, row.stream?.sessionId, row.streamId, sessionId]
    );
    const cleanedTimestampLabel = timestampLabel.replace(/,/g, '');

    const previewNode = hasFormatted ? (
      <LazyPreview minHeight={previewMinHeight}>
        <TimelinePreviewViewport execution={row.tool} sessionId={sessionId} onOpen={onToolClick}>
          <TimelineToolPreviewProvider value={timelinePreviewValue}>
            <FormattedToolRequestAndResponse
              execution={row.tool}
              showRequest={true}
              showResponse={true}
              sessionId={sessionId}
            />
          </TimelineToolPreviewProvider>
        </TimelinePreviewViewport>
        {canOpenStream && (
          <div className="mt-2 border-t border-neutral-200 pt-2">
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                onStreamPreviewClick?.(row.streamId!, row.frameTimestamp);
              }}
              className="flex items-center gap-1.5 text-xs text-neutral-700 transition-colors hover:text-neutral-950"
            >
              <ExternalLink size={12} />
              View live stream
            </button>
          </div>
        )}
      </LazyPreview>
    ) : canOpenStream ? (
      <LazyPreview minHeight={previewMinHeight}>
        <TimelinePreviewViewport execution={row.tool} sessionId={sessionId} onOpen={onToolClick}>
          <div className="py-2 text-center text-xs text-neutral-600">{row.toolDisplayName}</div>
        </TimelinePreviewViewport>
        <div className="mt-2 border-t border-neutral-200 pt-2">
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              onStreamPreviewClick?.(row.streamId!, row.frameTimestamp);
            }}
            className="flex items-center gap-1.5 text-xs text-neutral-700 transition-colors hover:text-neutral-950"
          >
            <ExternalLink size={12} />
            View live stream
          </button>
        </div>
      </LazyPreview>
    ) : null;

    const dotColorClass = row.isError
      ? 'border-red-500 bg-red-500/20'
      : row.timedOut
        ? 'border-amber-500 bg-amber-500/20'
        : 'border-neutral-400 bg-white';

    return (
      <div className="relative pb-6 pl-6 last:pb-2">
        <span className="pointer-events-none absolute left-2 top-3 inline-flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center">
          <span className={`h-2.5 w-2.5 rounded-full border-2 ${dotColorClass}`} />
        </span>
        <div className="bg-white px-3 py-2.5 text-[11px] text-neutral-800 sm:text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {!previewNode ? (
              <button type="button" onClick={() => onToolClick?.(row.tool)}
                className="min-w-0 border-0 bg-transparent p-0 text-left font-medium text-neutral-950 hover:underline">
                {row.text || row.toolDisplayName}
              </button>
            ) : null}
            <span className="shrink-0 whitespace-nowrap text-right text-[8px] leading-tight text-neutral-400">
              {cleanedTimestampLabel}
            </span>
            {row.model && <span className="min-w-0 break-words text-[8px] leading-tight text-[var(--aglit-color-secondary)]">{row.model}</span>}
          </div>
          {previewNode ? <div className="mt-2">{previewNode}</div> : null}
        </div>
      </div>
    );
  },
  (previous, next) => {
    // Timeline segment objects may be rebuilt by unrelated stream updates.
    // Compare their fields, including the execution/result reference, rather than
    // remounting or discarding an updated historical preview.
    const keys = Object.keys(previous.row) as (keyof ToolSegment)[];
    return (
      keys.length === Object.keys(next.row).length &&
      keys.every(key => previous.row[key] === next.row[key]) &&
      previous.timestampLabel === next.timestampLabel &&
      previous.sessionId === next.sessionId &&
      previous.onToolClick === next.onToolClick &&
      previous.onStreamPreviewClick === next.onStreamPreviewClick &&
      previous.pendingToolApproval === next.pendingToolApproval &&
      previous.isApproving === next.isApproving
    );
  }
);

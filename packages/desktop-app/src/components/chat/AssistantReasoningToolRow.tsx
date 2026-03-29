import React, { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import type {
  LiveStream,
  SessionPausedAction,
  ToolAnnotation,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { ExternalLink } from 'lucide-react';

import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from './FormattedToolRequestAndResponse';
import { ToolExecutionPill, isToolExecutionHiddenFromPill } from './shared/ToolExecutionPill';
import { buildToolPillExecutions } from './shared/executeToolsModel';

export type ToolSegment = {
  key: string;
  timestamp: Date;
  kind: 'tool';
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

const TERMINAL_APP_ID = WELL_KNOWN_APP_IDS.TERMINAL;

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
      <div className="h-full w-full rounded-[14px] border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.34),rgba(2,6,23,0.28))] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] backdrop-blur-[12px]">
        <div className="h-full w-full animate-pulse rounded-[14px] bg-white/[0.04]" />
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

export const AssistantReasoningToolRow: React.FC<AssistantReasoningToolRowProps> = ({
  row,
  timestampLabel,
  sessionId,
  onToolClick,
  onStreamPreviewClick,
  pendingToolApproval,
  isApproving,
}) => {
  const summaryRef = useRef<HTMLDivElement | null>(null);
  const reasoningRef = useRef<HTMLParagraphElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const timestampRef = useRef<HTMLSpanElement | null>(null);
  const [stackSummary, setStackSummary] = useState(false);
  const toolPillEntries = useMemo(
    () =>
      buildToolPillExecutions([row.tool], row.timestamp, {
        hideFromPill: isToolExecutionHiddenFromPill,
      }),
    [row.timestamp, row.tool]
  );

  const canOpenStream = Boolean(row.streamId && onStreamPreviewClick);
  const hasFormatted = hasFormattedView(row.tool);
  const preferImageOnly =
    row.tool.toolName === 'p1_custom' ||
    row.tool.toolName.startsWith('custom_') ||
    (typeof row.tool.metadata?.resolvedToolId === 'string' &&
      row.tool.metadata.resolvedToolId.startsWith('custom_'));
  const previewMinHeight = row.stream?.appId === TERMINAL_APP_ID ? 240 : 200;
  const cleanedTimestampLabel = timestampLabel.replace(/,/g, '');

  useEffect(() => {
    const measure = () => {
      const containerWidth = summaryRef.current?.clientWidth ?? 0;
      const pillWidth = pillRef.current?.offsetWidth ?? 0;
      const timestampWidth = timestampRef.current?.offsetWidth ?? 0;
      if (!containerWidth) {
        return;
      }

      const hasPill = toolPillEntries.length > 0;
      const horizontalGapCount = (hasPill ? 1 : 0) + 1;
      const gapWidth = horizontalGapCount * 8;
      const minInlineReasoningWidth = 200;
      const availableReasoningWidth = containerWidth - pillWidth - timestampWidth - gapWidth;
      const shouldStack = availableReasoningWidth < minInlineReasoningWidth;
      setStackSummary(current => (current === shouldStack ? current : shouldStack));
    };

    measure();

    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(() => {
      measure();
    });

    if (summaryRef.current) {
      observer.observe(summaryRef.current);
    }
    if (reasoningRef.current) {
      observer.observe(reasoningRef.current);
    }
    if (pillRef.current) {
      observer.observe(pillRef.current);
    }
    if (timestampRef.current) {
      observer.observe(timestampRef.current);
    }

    return () => observer.disconnect();
  }, [cleanedTimestampLabel, row.text, toolPillEntries.length]);

  const previewNode = hasFormatted ? (
    <LazyPreview minHeight={previewMinHeight}>
      <div className="w-full rounded-[14px] border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.4),rgba(2,6,23,0.35))] p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] backdrop-blur-[14px]">
        <FormattedToolRequestAndResponse
          execution={row.tool}
          showResponse={true}
          sessionId={sessionId}
          preferImageOnly={preferImageOnly}
        />
        {canOpenStream && (
          <div className="mt-2 border-t border-white/10 pt-2">
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                onStreamPreviewClick?.(row.streamId!, row.frameTimestamp);
              }}
              className="flex items-center gap-1.5 text-xs text-sky-300 transition-colors hover:text-sky-200"
            >
              <ExternalLink size={12} />
              View live stream
            </button>
          </div>
        )}
      </div>
    </LazyPreview>
  ) : canOpenStream ? (
    <LazyPreview minHeight={previewMinHeight}>
      <div className="w-full rounded-[14px] border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.4),rgba(2,6,23,0.35))] p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] backdrop-blur-[14px]">
        <div className="py-2 text-center text-xs text-slate-300">{row.toolDisplayName}</div>
        <div className="mt-2 border-t border-white/10 pt-2">
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              onStreamPreviewClick?.(row.streamId!, row.frameTimestamp);
            }}
            className="flex items-center gap-1.5 text-xs text-sky-300 transition-colors hover:text-sky-200"
          >
            <ExternalLink size={12} />
            View live stream
          </button>
        </div>
      </div>
    </LazyPreview>
  ) : null;

  const dotColorClass = row.isError
    ? 'border-red-400 bg-red-400/20'
    : row.timedOut
      ? 'border-amber-400 bg-amber-400/20'
      : 'border-sky-300/80 bg-slate-950/70';

  return (
    <div className="relative pb-6 pl-6 last:pb-2">
      <span className="pointer-events-none absolute left-2 top-3 inline-flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center">
        <span className={`h-2.5 w-2.5 rounded-full border-2 ${dotColorClass}`} />
      </span>
      <div className="rounded-[14px] border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.38),rgba(2,6,23,0.34))] px-3 py-2.5 text-[11px] text-slate-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] backdrop-blur-[12px] sm:text-xs">
        <div
          ref={summaryRef}
          className={
            stackSummary
              ? 'flex flex-col items-start gap-1.5'
              : 'flex items-center gap-2 overflow-hidden'
          }
        >
          <p
            ref={reasoningRef}
            className={
              stackSummary
                ? 'w-full text-[11px] italic leading-relaxed text-slate-300 sm:text-xs'
                : 'min-w-0 flex-1 text-[11px] italic leading-relaxed text-slate-300 sm:text-xs'
            }
          >
            {row.text}
          </p>
          {toolPillEntries.length > 0 && (
            <div
              ref={pillRef}
              className={
                stackSummary
                  ? 'w-full flex flex-wrap items-start gap-1.5'
                  : 'flex shrink-0 items-center gap-1.5 self-center'
              }
            >
              {toolPillEntries.map((entry, index) => {
                const metadata =
                  entry.pillTool.metadata && typeof entry.pillTool.metadata === 'object'
                    ? (entry.pillTool.metadata as Record<string, unknown>)
                    : null;
                const isChildApproving =
                  Boolean(isApproving) ||
                  (typeof metadata?.executeToolsParentExecutionId === 'string' &&
                    row.tool.id === metadata.executeToolsParentExecutionId) ||
                  (typeof metadata?.parentExecutionId === 'string' &&
                    row.tool.id === metadata.parentExecutionId);
                const nestedExecutionId =
                  typeof metadata?.nestedExecutionId === 'string' ? metadata.nestedExecutionId : '';
                return (
                  <ToolExecutionPill
                    key={`${row.tool.id || row.tool.toolUseId || row.tool.toolName || 'tool-row'}-${nestedExecutionId || entry.pillTool.id || entry.pillTool.toolUseId || entry.pillTool.toolName || index}-${index}`}
                    tool={entry.pillTool}
                    toolIndex={entry.sourceToolIndex}
                    pendingToolApproval={pendingToolApproval}
                    isApproving={isChildApproving}
                    executeToolsChildren={entry.executeToolsChildren}
                    onToolClick={onToolClick}
                    visualState={{ isError: row.isError, timedOut: row.timedOut }}
                  />
                );
              })}
            </div>
          )}
          <span
            ref={timestampRef}
            className={
              stackSummary
                ? 'w-full text-[8px] leading-tight text-slate-500'
                : 'shrink-0 self-center whitespace-nowrap text-right text-[8px] leading-tight text-slate-500'
            }
          >
            {cleanedTimestampLabel}
          </span>
        </div>
        {previewNode ? <div className="mt-2">{previewNode}</div> : null}
      </div>
    </div>
  );
};

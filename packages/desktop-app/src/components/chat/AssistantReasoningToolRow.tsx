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
import { TimelineToolPreviewProvider } from './tool-previews/TimelineToolPreviewContext';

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

const resolveRawToolContext = (tool: ToolExecutionRecord): string | null => {
  const toolNameCandidate = tool.toolId || tool.toolName;
  const toolName = typeof toolNameCandidate === 'string' ? toolNameCandidate.trim() : '';
  const args =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const action = typeof args?.action === 'string' ? args.action.trim() : '';
  const parts = [toolName, action].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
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
      <div className="h-full w-full rounded-[14px] border border-neutral-200 bg-neutral-50">
        <div className="h-full w-full animate-pulse rounded-[14px] bg-neutral-100" />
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
  const previewMinHeight = row.stream?.appId === TERMINAL_APP_ID ? 180 : 150;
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
      <div className="w-full rounded-[14px] border border-neutral-200 bg-white p-3 shadow-sm">
        <TimelineToolPreviewProvider value={timelinePreviewValue}>
          <FormattedToolRequestAndResponse
            execution={row.tool}
            showResponse={true}
            sessionId={sessionId}
            preferImageOnly={preferImageOnly}
          />
        </TimelineToolPreviewProvider>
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
      </div>
    </LazyPreview>
  ) : canOpenStream ? (
    <LazyPreview minHeight={previewMinHeight}>
      <div className="w-full rounded-[14px] border border-neutral-200 bg-white p-3 shadow-sm">
        <div className="py-2 text-center text-xs text-neutral-600">{row.toolDisplayName}</div>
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
      <div className="rounded-[14px] border border-neutral-200 bg-white px-3 py-2.5 text-[11px] text-neutral-800 shadow-sm sm:text-xs">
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
                ? 'w-full text-[11px] italic leading-relaxed text-neutral-600 sm:text-xs'
                : 'min-w-0 flex-1 text-[11px] italic leading-relaxed text-neutral-600 sm:text-xs'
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
                const previewPresentation =
                  toolPillEntries.length === 1 && row.streamLabel
                    ? {
                        label: row.streamLabel.replace(/\s*\n\s*/g, ' · '),
                        icon: row.streamIcon,
                        secondaryLabel: resolveRawToolContext(entry.pillTool),
                      }
                    : undefined;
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
                    presentationOverride={previewPresentation}
                  />
                );
              })}
            </div>
          )}
          <span
            ref={timestampRef}
            className={
              stackSummary
                ? 'w-full text-[8px] leading-tight text-neutral-400'
                : 'shrink-0 self-center whitespace-nowrap text-right text-[8px] leading-tight text-neutral-400'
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

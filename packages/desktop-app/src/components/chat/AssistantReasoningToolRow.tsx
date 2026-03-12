import React, { type ReactNode, useEffect, useRef, useState } from 'react';

import type {
  LiveStream,
  SessionPausedAction,
  ToolAnnotation,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import {
  AlertCircle,
  Bot,
  Clock,
  ExternalLink,
  Globe,
  Loader2,
  Settings,
  Terminal,
  Wrench,
} from 'lucide-react';

import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from './FormattedToolRequestAndResponse';
import { resolveCoreToolPillGlyph } from './shared/ToolPillGlyph';
import { ToolPillIcon } from './shared/ToolPillIcon';
import {
  doesExecutionMatchPendingApproval,
  resolveToolAppIcon,
  resolveToolOperationLabel,
} from './utils/toolDisplay';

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

const getSpecialSystemIcon = (toolId: string): React.ReactNode | null => {
  const normalized = toolId.toLowerCase();
  if (!normalized.startsWith('p1_system_')) {
    return null;
  }
  const iconClass = 'h-3.5 w-3.5 text-white';
  if (
    normalized.includes('create_or_update_tool') ||
    normalized.includes('publish_local_agent_tool') ||
    normalized.includes('unpublish_local_agent_tool')
  ) {
    return <Wrench className={iconClass} />;
  }
  if (normalized.includes('browser_profile')) {
    return <Globe className={iconClass} />;
  }
  if (normalized.includes('terminal_profile') || normalized.includes('container_profile')) {
    return <Terminal className={iconClass} />;
  }
  if (normalized.includes('agent')) {
    return <Bot className={iconClass} />;
  }
  return <Settings className={iconClass} />;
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
      <div className="h-full w-full rounded-xl border border-slate-800/50 bg-slate-900/40">
        <div className="h-full w-full animate-pulse rounded-xl bg-slate-800/30" />
      </div>
    </div>
  );
};

type AssistantReasoningToolRowProps = {
  row: ToolSegment;
  timestampLabel: string;
  liveStreams: LiveStream[];
  resolveStreamById?: (streamId: string) => LiveStream | null;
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
  liveStreams,
  resolveStreamById,
  onToolClick,
  onStreamPreviewClick,
  pendingToolApproval,
  isApproving,
}) => {
  const interactive = typeof onToolClick === 'function';
  const truncatedDisplayName =
    row.toolDisplayName.length > 26 ? `${row.toolDisplayName.slice(0, 23)}…` : row.toolDisplayName;
  const toolName = typeof row.tool?.toolName === 'string' ? row.tool.toolName : '';
  const specialSystemIcon = toolName ? getSpecialSystemIcon(toolName) : null;
  const coreToolGlyph = resolveCoreToolPillGlyph(toolName);
  const resolvedToolIcon = resolveToolAppIcon(row.tool, pendingToolApproval);
  const toolIcon =
    specialSystemIcon || coreToolGlyph
      ? null
      : row.streamIcon ||
        resolvedToolIcon ||
        row.stream?.appIcon ||
        null;
  const actionLabel = resolveToolOperationLabel(row.tool);

  // Check if this tool matches the current pending approval
  const isPendingApproval = doesExecutionMatchPendingApproval(row.tool, pendingToolApproval);
  const showLoadingState = isPendingApproval || isApproving;

  const getPillStyleClass = (): string => {
    if (row.isError) {
      return 'border-red-500/60 bg-red-500/10 text-red-200';
    }
    if (row.timedOut) {
      return 'border-amber-500/60 bg-amber-500/10 text-amber-200';
    }
    if (showLoadingState) {
      return 'border-amber-500/60 bg-amber-500/10 text-amber-200';
    }
    if (interactive) {
      return 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:border-sky-500/60 hover:bg-slate-700/60 hover:text-sky-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900';
    }
    return 'border-slate-700/60 bg-slate-900/50 text-slate-300';
  };
  const pillClass = [
    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors shrink-0',
    getPillStyleClass(),
  ].join(' ');

  const statusIcon = row.isError ? (
    <AlertCircle size={12} className="text-red-300" aria-hidden="true" />
  ) : row.timedOut ? (
    <Clock size={12} className="text-amber-300" aria-hidden="true" />
  ) : showLoadingState ? (
    <Loader2 size={12} className="text-amber-300 animate-spin" aria-hidden="true" />
  ) : null;

  const pillContent = (
    <>
      {specialSystemIcon ? (
        specialSystemIcon
      ) : coreToolGlyph ? (
        coreToolGlyph
      ) : toolIcon ? (
        <ToolPillIcon src={toolIcon} className="rounded-[3px]" />
      ) : (
        <Wrench size={12} className="text-white" aria-hidden="true" />
      )}
      <span className="font-medium">{truncatedDisplayName}</span>
      {actionLabel && <span className="text-slate-400 font-normal">· {actionLabel}</span>}
      {statusIcon}
    </>
  );

  const handleToolClick = () => {
    if (interactive) {
      onToolClick?.(row.tool);
    }
  };

  const canOpenStream = Boolean(row.streamId && onStreamPreviewClick);
  const hasFormatted = hasFormattedView(row.tool);
  const previewMinHeight = row.stream?.appId === TERMINAL_APP_ID ? 240 : 200;

  const previewNode = hasFormatted ? (
    <LazyPreview minHeight={previewMinHeight}>
      <div className="w-full rounded-xl border border-slate-700/60 bg-slate-950/60 p-3">
        <FormattedToolRequestAndResponse
          execution={row.tool}
          showResponse={true}
          liveStreams={liveStreams}
          resolveStreamById={resolveStreamById}
        />
        {canOpenStream && (
          <div className="mt-2 border-t border-slate-700/40 pt-2">
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                onStreamPreviewClick?.(row.streamId!, row.frameTimestamp);
              }}
              className="flex items-center gap-1.5 text-xs text-sky-400 transition-colors hover:text-sky-300"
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
      <div className="w-full rounded-xl border border-slate-700/60 bg-slate-950/60 p-3">
        <div className="py-2 text-center text-xs text-slate-400">{row.toolDisplayName}</div>
        <div className="mt-2 border-t border-slate-700/40 pt-2">
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              onStreamPreviewClick?.(row.streamId!, row.frameTimestamp);
            }}
            className="flex items-center gap-1.5 text-xs text-sky-400 transition-colors hover:text-sky-300"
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
      : 'border-sky-400 bg-slate-900';

  return (
    <div className="relative pb-6 pl-1 last:pb-2 sm:pl-1.5">
      <span className="pointer-events-none absolute left-0 top-3 inline-flex h-4 w-4 -translate-y-1/2 items-center justify-center">
        <span className={`h-2.5 w-2.5 rounded-full border-2 ${dotColorClass}`} />
      </span>
      <div className="ml-6 flex flex-col gap-1.5 text-[11px] sm:text-xs text-slate-300">
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 text-[11px] sm:text-xs leading-relaxed text-slate-400 italic">
            {row.text}
          </p>
          <span className="shrink-0 text-right text-[8px] text-slate-500 leading-tight">
            {(() => {
              // Split into date and time parts, keep time+AM/PM together
              const clean = timestampLabel.replace(/,/g, '');
              const parts = clean.split(' ');
              const timeIdx = parts.findIndex(p => p.includes(':'));
              if (timeIdx > 0) {
                const dateParts = parts.slice(0, timeIdx).join(' ');
                const timeParts = parts.slice(timeIdx).join(' ');
                return (
                  <>
                    <span className="block">{dateParts}</span>
                    <span className="block">{timeParts}</span>
                  </>
                );
              }
              return clean;
            })()}
          </span>
        </div>
        <div className="flex items-center">
          {interactive ? (
            <button type="button" onClick={handleToolClick} className={pillClass}>
              {pillContent}
            </button>
          ) : (
            <span className={pillClass}>{pillContent}</span>
          )}
        </div>
        {previewNode}
      </div>
    </div>
  );
};

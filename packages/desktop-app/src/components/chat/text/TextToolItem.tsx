import React, { Fragment, useMemo, useRef, useState } from 'react';

import type {
  LiveStream,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { deriveStreamTitle, TOOL_ICON_BROWSER, TOOL_ICON_SYSTEM, TOOL_ICON_TERMINAL } from '@aglit-ai/types';
import { AlertCircle, AlertTriangle, Globe, Loader2, Terminal, User, Wrench } from 'lucide-react';

import { computeNormalizedAnnotationBox, extractAnnotationMetadata } from '../../../utils/annotationMetadata';
import { SecureImage } from '../../shared/SecureMedia';
import {
  formatToolReasonText,
  resolvePendingToolReason,
  resolveToolReason,
} from '../utils/toolReason';
import {
  doesExecutionMatchPendingApproval,
  resolveToolAppIcon,
  resolveToolDisplayName,
  resolveToolOperationLabel,
} from '../utils/toolDisplay';
import { computeClickOverlay, resolveToolPreviewFrame } from '../utils/toolPreview';
import { flattenStructuredData } from '../utils/flattenStructuredData';
import { canonicalizeToolIdentifier, normalizeToolIdentifier, resolveToolExecutionKey } from '../toolIdentifiers';
import MarkdownRenderer from '../../MarkdownRenderer';

import { resolveFormattedToolReason, resolveToolId } from './textTimelineUtils';

type RenderToolContentBlocks = (content: any[], fallbackText: string | null) => React.ReactNode;
type GetToolResultText = (raw: any) => string;
type GetToolResultContentItems = (raw: any) => any[];
type GetToolExpandedPlainText = (items: any[], preview: string, raw: any) => string | null;
type GetToolResultImages = (
  contentItems: any[],
  basePath: string | null,
  resolveStreamById?: (id: string) => LiveStream | null
) => Array<{ src: string; alt: string } | null>;
type GetToolResultAnnotation = (contentItems: any[]) => any | null;

interface ToolItemProps {
  execution: ToolExecutionRecord;
  toolKey: string;
  isExpanded: boolean;
  pendingToolApproval?: SessionPausedAction | null;
  onApproveTool?: (executionId: string, payload?: unknown) => Promise<void>;
  onRejectTool?: (executionId: string) => Promise<void>;
  onLiveStreamPreviewOpen?: (streamId: string, frameTimestamp?: number | null) => void;
  onSetSelectedTool?: (tool: ToolExecutionRecord | null) => void;
  formatTimestamp: (date: Date) => string;
  liveStreams: LiveStream[];
  resolveStreamById?: (streamId: string) => LiveStream | null;
  inDialog?: boolean;
  forceExpanded?: boolean;
  expandedTools?: Set<number>;
  setExpandedTools?: React.Dispatch<React.SetStateAction<Set<number>>>;
  getToolResultText: GetToolResultText;
  getToolResultContentItems: GetToolResultContentItems;
  renderToolContentBlocks: RenderToolContentBlocks;
  getToolExpandedPlainText: GetToolExpandedPlainText;
  getToolResultImages: GetToolResultImages;
  getToolResultAnnotation: GetToolResultAnnotation;
  latestAssistantMessageId: string | null;
  sessionId: string;
}

export const ToolItem: React.FC<ToolItemProps> = ({
  execution,
  toolKey,
  isExpanded,
  pendingToolApproval,
  onApproveTool,
  onRejectTool,
  onLiveStreamPreviewOpen,
  onSetSelectedTool,
  formatTimestamp,
  liveStreams,
  resolveStreamById,
  inDialog = false,
  forceExpanded = false,
  expandedTools,
  setExpandedTools,
  getToolResultText,
  getToolResultContentItems,
  renderToolContentBlocks,
  getToolExpandedPlainText,
  getToolResultImages,
  getToolResultAnnotation,
  latestAssistantMessageId,
  sessionId,
}) => {
  const isToolExpanded = forceExpanded || expandedTools?.has(Number(toolKey));
  const rawToolName = execution.displayName || execution.toolName || 'Unnamed tool';
  const displayToolName = rawToolName.length > 28 ? `${rawToolName.slice(0, 28)}…` : rawToolName;
  const rawArgs = execution.arguments as unknown;
  const hasDetailedArgs = useMemo(() => {
    if (rawArgs === null || rawArgs === undefined) return false;
    if (['string', 'number', 'boolean'].includes(typeof rawArgs)) return String(rawArgs).length > 0;
    if (Array.isArray(rawArgs)) return rawArgs.length > 0;
    if (typeof rawArgs === 'object') return Object.keys(rawArgs as Record<string, unknown>).length > 0;
    return false;
  }, [rawArgs]);
  const flattenedArgsLines = hasDetailedArgs ? flattenStructuredData(rawArgs, 'arguments') : [];
  const fullArgsText = flattenedArgsLines.join('\n');
  const fullToolData = (execution as any).fullToolData;
  const rawResultData =
    (fullToolData && typeof fullToolData === 'object'
      ? (fullToolData as any).response
      : undefined) ?? execution.result;
  const previewText = getToolResultText(rawResultData);
  const toolContentItems = getToolResultContentItems(rawResultData);
  const previewContentItems =
    !isToolExpanded && toolContentItems.length > 0
      ? (() => {
          for (let i = toolContentItems.length - 1; i >= 0; i -= 1) {
            const candidate = toolContentItems[i];
            if (candidate && typeof candidate === 'object' && (candidate as any).type && (candidate as any).type !== 'text') {
              return [candidate];
            }
          }
          return [toolContentItems[toolContentItems.length - 1]];
        })()
      : toolContentItems;
  const resultPreview = previewText;
  const expandedPlainText = getToolExpandedPlainText(toolContentItems, resultPreview, rawResultData);
  const rawExpandedPayload =
    (fullToolData && typeof fullToolData === 'object' ? fullToolData : undefined) ??
    rawResultData ??
    execution.result;
  const rawExpandedText = (() => {
    if (rawExpandedPayload === null || rawExpandedPayload === undefined) return null;
    if (typeof rawExpandedPayload === 'string') return rawExpandedPayload;
    try {
      return JSON.stringify(rawExpandedPayload, null, 2);
    } catch {
      return String(rawExpandedPayload);
    }
  })();

  const [showRawResponse, setShowRawResponse] = useState(false);

  const formattedToolReason = resolveFormattedToolReason(execution, pendingToolApproval);
  const executionMetadata = (execution as any).metadata as Record<string, unknown> | undefined;
  const isTerminalTool = Boolean(executionMetadata?.isTerminalStream);
  const toolId = resolveToolId(execution);
  const toolArgs = execution.arguments as Record<string, unknown> | undefined;
  const terminalAction =
    (typeof toolArgs?.action === 'string' && (toolArgs.action as string)) ||
    (typeof executionMetadata?.action === 'string' && (executionMetadata.action as string)) ||
    undefined;
  const isOpenTerminalTool = toolId === 'p1_terminal' && terminalAction === 'open';
  const hasInteractiveTerminalSession =
    isTerminalTool &&
    typeof executionMetadata?.terminalSessionId === 'string' &&
    (executionMetadata.terminalSessionId as string).trim().length > 0;

  if (hasInteractiveTerminalSession && !inDialog) {
    return null;
  }

  const isRejected = execution.approvalStatus === 'rejected';
  const rejectionMessage = (() => {
    const result = execution.result as Record<string, unknown> | undefined;
    if (result && typeof result === 'object') {
      const errorValue = 'error' in result ? result.error : undefined;
      if (typeof errorValue === 'string' && errorValue.trim().length > 0) {
        return errorValue;
      }
    }
    const metadataMessage = (execution as any).metadata?.errorMessage;
    if (typeof metadataMessage === 'string' && metadataMessage.trim().length > 0) {
      return metadataMessage;
    }
    return undefined;
  })();

  const pendingMatches = doesExecutionMatchPendingApproval(execution, pendingToolApproval);

  const hasResult = (() => {
    if (isOpenTerminalTool) return false;
    if (previewContentItems.length > 0) return true;
    if (isRejected) return Boolean(resultPreview || rejectionMessage);
    if (resultPreview) return true;
    const resultValue = rawResultData ?? execution.result;
    if (typeof resultValue === 'string') {
      const trimmed = resultValue.trim();
      if (toolContentItems.length > 0) return true;
      return trimmed.length > 0 && trimmed.toUpperCase() !== 'PENDING_APPROVAL';
    }
    if (Array.isArray(resultValue)) return resultValue.length > 0;
    if (resultValue && typeof resultValue === 'object') {
      if (Array.isArray((resultValue as any).content)) {
        return (resultValue as any).content.length > 0;
      }
      return Object.keys(resultValue as Record<string, unknown>).length > 0;
    }
    return false;
  })();

  const rawExecuting = (execution as any).metadata?.isExecuting;
  const isExecutingFlag = rawExecuting === true;
  const isExecuting = Boolean(isExecutingFlag && !isRejected);
  const awaitingApproval = Boolean(
    pendingMatches || (execution.requiresApproval && execution.approvalStatus === 'pending')
  );
  const showPendingState = awaitingApproval && !isExecuting;

  const resultContainerClass = execution.isError
    ? 'border-red-500/40 bg-red-500/15'
    : 'border-slate-700/40 bg-slate-900/40';

  const containerClass = inDialog
    ? 'px-4 py-4'
    : 'rounded-2xl border border-slate-700/60 bg-slate-800/60 px-4 py-4 shadow-[0_12px_28px_rgba(15,23,42,0.25)]';

  const renderResultContent = (): React.ReactNode => {
    if (inDialog && showRawResponse) {
      return rawExpandedText ? (
        <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
          {rawExpandedText}
        </pre>
      ) : (
        <span className="text-xs text-slate-500 italic">No raw result data available.</span>
      );
    }

    if (isTerminalTool && (!hasResult || showPendingState)) {
      return null;
    }

    if (isTerminalTool) {
      const meta = executionMetadata?.terminal as Record<string, unknown> | undefined;
      const rawInput = meta?.rawInputDisplay || meta?.rawInput;
      const rawOutput = meta?.rawOutput || meta?.output;

      const command = typeof rawInput === 'string' ? rawInput.trim() : null;
      const output = typeof rawOutput === 'string' ? rawOutput.trim() : null;

      if (command || output) {
        return (
          <div className="space-y-2">
            {command && (
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">Input</div>
                <pre className="whitespace-pre-wrap bg-slate-950/60 p-3 text-[11px] font-mono text-slate-300 border-l-2 border-sky-500/50">
                  <span className="text-sky-400">~ </span>
                  {command}
                </pre>
              </div>
            )}
            {output && (
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">
                  Output
                </div>
                <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200">
                  {output.length > 8000
                    ? `${output.slice(0, 8000)}\n\n... (truncated, ${((output.length - 8000) / 1024).toFixed(1)}KB more)`
                    : output}
                </pre>
              </div>
            )}
          </div>
        );
      }
    }

    if (isRejected) {
      return (
        <span className="text-xs text-rose-300">
          {rejectionMessage ?? 'Tool execution was rejected by the user.'}
        </span>
      );
    }

    if (rawExpandedText) {
      return (
        <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
          {rawExpandedText}
        </pre>
      );
    }

    if (expandedPlainText) {
      return (
        <pre className="max-h-48 overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
          {expandedPlainText}
        </pre>
      );
    }

    return (
      <span className="text-xs text-slate-500 italic">No additional result content recorded.</span>
    );
  };

  const previewBrowserItems = isToolExpanded
    ? []
    : previewContentItems.filter(
        contentItem => contentItem && typeof contentItem === 'object' && (contentItem as any).type !== 'text'
      );
  const browserContentBlock =
    !isToolExpanded && isBrowserToolExecution(execution) && previewBrowserItems.length > 0
      ? renderToolContentBlocks(previewBrowserItems, null)
      : null;

  const rawExecuting = (execution as any).metadata?.isExecuting;
  const isExecutingFlag = rawExecuting === true;
  const isExecutingRunning = Boolean(isExecutingFlag && !isRejected);
  const awaitingApproval = Boolean(
    pendingMatches || (execution.requiresApproval && execution.approvalStatus === 'pending')
  );
  const showPendingState = awaitingApproval && !isExecutingRunning;

  const toolContentBlocks = renderToolContentBlocks(toolContentItems, resultPreview);

  const toolResultImages = getToolResultImages(toolContentItems, null, resolveStreamById);
  const hasImages = toolResultImages.some(Boolean);
  const toolAnnotation = getToolResultAnnotation(toolContentItems);
  const annotationBox = computeNormalizedAnnotationBox(toolAnnotation?.box ?? null);
  const annotationMetadata = extractAnnotationMetadata(toolAnnotation?.metadata);

  const isApprovalPending = pendingMatches || execution.approvalStatus === 'pending';
  const isApprovalRejected = execution.approvalStatus === 'rejected';
  const showApprovalControls = Boolean(
    pendingToolApproval &&
    pendingToolApproval.status === 'pending' &&
    execution.requiresApproval &&
    onApproveTool &&
    onRejectTool
  );

  return (
    <div className={containerClass}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
        <Wrench size={12} className="text-slate-200" />
        <span className="font-semibold text-slate-200" title={rawToolName}>
          {displayToolName}
        </span>
        <span className="text-xs text-slate-500">{formatTimestamp(execution.timestamp)}</span>
        {execution.duration != null && (
          <>
            <span className="opacity-60">•</span>
            <span>{Math.round(execution.duration)}ms</span>
          </>
        )}
        {isApprovalRejected ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-rose-200">
            Rejected
          </span>
        ) : execution.isError ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-200">
            Error
          </span>
        ) : showPendingState ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-200">
            Pending
          </span>
        ) : isExecutingRunning ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-blue-500/40 bg-blue-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-blue-200">
            <Loader2 className="h-3 w-3 animate-spin" />
            Executing
          </span>
        ) : hasResult || execution.approvalStatus === 'approved' ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-200">
            Done
          </span>
        ) : (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-500/40 bg-slate-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-200">
            Pending
          </span>
        )}
      </div>

      {formattedToolReason && !inDialog && (
        <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-200">
            Reason (required)
          </div>
          <p className="mt-1 whitespace-pre-wrap text-xs text-amber-700 dark:text-amber-100">
            {formattedToolReason}
          </p>
        </div>
      )}

      <div className="mt-3 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
        <div className="text-[11px] uppercase tracking-wide text-slate-400 mb-2">Arguments</div>
        {hasDetailedArgs ? (
          <pre className="whitespace-pre-wrap bg-slate-950/40 p-3 text-[11px] font-mono text-slate-200/80 max-h-60 overflow-auto">
            {fullArgsText}
          </pre>
        ) : (
          <span className="block text-[11px] text-slate-500">No structured arguments captured.</span>
        )}
      </div>

      {isExecutingRunning ? (
        <div className="mt-3 rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3">
          <div className="flex items-center gap-2 text-sm text-blue-200">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Executing tool in background...</span>
          </div>
        </div>
      ) : (
        hasResult &&
        !showPendingState && (
          <div className={`mt-3 rounded-lg border ${resultContainerClass}`}>
            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-700/40">
              <span
                className={
                  execution.isError
                    ? 'text-[11px] uppercase tracking-wide text-rose-200'
                    : 'text-[11px] uppercase tracking-wide text-slate-400'
                }
              >
                Result
              </span>
              {inDialog && (
                <button
                  type="button"
                  className="text-[11px] uppercase tracking-wide text-slate-400 hover:text-slate-200"
                  onClick={() => setShowRawResponse(!showRawResponse)}
                >
                  {showRawResponse ? 'Show Markdown' : 'Show Raw'}
                </button>
              )}
            </div>
            <div className={`px-4 py-3 ${inDialog ? 'max-h-[30vh] overflow-y-auto' : ''}`}>
              <div className="text-sm text-slate-200">{renderResultContent()}</div>
            </div>
          </div>
        )
      )}

      {browserContentBlock}

      {toolContentBlocks && isToolExpanded && (
        <div className="mt-3 space-y-3">
          {Array.isArray(toolContentBlocks)
            ? (toolContentBlocks as React.ReactNode[])
            : [toolContentBlocks]}
        </div>
      )}

      {hasImages && annotationBox && annotationMetadata && (
        <div className="mt-3 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <div className="text-[11px] uppercase tracking-wide text-slate-400 mb-2">Annotations</div>
          <div className="space-y-2">
            <div>
              <div className="text-[11px] uppercase tracking-wide text-slate-500">Bounding Box</div>
              <div className="text-[11px] text-slate-300">
                x: {annotationBox.x.toFixed(2)}, y: {annotationBox.y.toFixed(2)}, w:{' '}
                {annotationBox.width.toFixed(2)}, h: {annotationBox.height.toFixed(2)}
              </div>
            </div>
            {annotationMetadata && Object.keys(annotationMetadata).length > 0 && (
              <div>
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Metadata</div>
                <pre className="whitespace-pre-wrap bg-slate-950/40 p-3 text-[11px] font-mono text-slate-200/80 max-h-40 overflow-auto">
                  {JSON.stringify(annotationMetadata, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}

      {showApprovalControls && !isApprovalPending && !isApprovalRejected && (
        <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-amber-400">
            <AlertTriangle size={12} />
            <span>Approval required</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-200">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-emerald-100 hover:border-emerald-400 hover:text-white"
              onClick={() => onApproveTool?.(execution.id as string)}
            >
              Approve
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded border border-rose-500/50 bg-rose-500/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-rose-100 hover:border-rose-400 hover:text-white"
              onClick={() => onRejectTool?.(execution.id as string)}
            >
              Reject
            </button>
          </div>
        </div>
      )}

      {showPendingState && isApprovalPending && pendingToolApproval && (
        <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-amber-400">
            <AlertTriangle size={12} />
            <span>Awaiting approval</span>
          </div>
          {pendingToolApproval.message && (
            <p className="mt-2 text-xs text-amber-100">{pendingToolApproval.message}</p>
          )}
          <div className="mt-2 flex items-center gap-2 text-[11px] text-amber-200">
            <span>Action:</span>
            <span className="font-semibold">{pendingToolApproval.id}</span>
          </div>
        </div>
      )}

      {toolResultImages.length > 0 && (
        <div className="mt-3 flex gap-3 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent">
          {toolResultImages.map((img, idx) => {
            if (!img) return null;
            return (
              <div key={`${toolKey}-img-${idx}`} className="relative overflow-hidden rounded-xl border border-slate-700/60 bg-slate-900/50">
                <SecureImage
                  src={img.src}
                  alt={img.alt}
                  className="h-48 w-80 object-cover"
                  onSignedUrlReady={() => {}}
                />
                {annotationBox && (
                  <div
                    className="absolute border-2 border-amber-400/80 bg-amber-400/10"
                    style={{
                      top: `${annotationBox.y * 100}%`,
                      left: `${annotationBox.x * 100}%`,
                      width: `${annotationBox.width * 100}%`,
                      height: `${annotationBox.height * 100}%`,
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {inDialog ? null : (
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            className="text-xs text-slate-400 underline underline-offset-4 hover:text-slate-200"
            onClick={() => {
              if (setExpandedTools) {
                setExpandedTools(prev => {
                  const next = new Set(prev);
                  if (isToolExpanded) {
                    next.delete(Number(toolKey));
                  } else {
                    next.add(Number(toolKey));
                  }
                  return next;
                });
              }
            }}
          >
            {isToolExpanded ? 'Collapse' : 'Expand'}
          </button>
          <button
            type="button"
            className="text-xs text-sky-400 underline underline-offset-4 hover:text-sky-300"
            onClick={() => onSetSelectedTool?.(execution)}
          >
            View details
          </button>
        </div>
      )}
    </div>
  );
};

// Helpers

const resolveFormattedToolReason = (
  execution: ToolExecutionRecord,
  pendingToolApproval: SessionPausedAction | null | undefined
): string | null => {
  const formatted = formatToolReasonText(execution);
  if (formatted) {
    return formatted;
  }
  const pendingReason = resolvePendingToolReason(execution, pendingToolApproval ?? null);
  if (pendingReason) {
    return pendingReason;
  }
  return resolveToolReason(execution);
};

const resolveToolId = (execution: ToolExecutionRecord): string => {
  const resolvedFromMetadata = (execution.metadata as Record<string, unknown> | undefined)?.resolvedToolId;
  if (typeof resolvedFromMetadata === 'string' && resolvedFromMetadata.trim().length > 0) {
    return resolvedFromMetadata;
  }
  return execution.toolId || execution.toolName || 'unknown_tool';
};

export const isBrowserToolExecution = (execution: ToolExecutionRecord): boolean => {
  const normalizedToolId = normalizeToolIdentifier(execution.toolId || execution.toolName || '');
  return normalizedToolId.startsWith('p1_browser') || normalizedToolId.startsWith('p1_app_browser');
};

export const getToolResultImagesDefault: GetToolResultImages = (contentItems, basePath, resolveStreamById) => {
  if (!Array.isArray(contentItems) || contentItems.length === 0) {
    return [];
  }

  return contentItems
    .map(item => {
      if (!item || typeof item !== 'object') {
        return null;
      }
      const { type } = item as any;
      if (type === 'image' && typeof (item as any).url === 'string') {
        const url = (item as any).url as string;
        return { src: basePath ? `${basePath}${url}` : url, alt: (item as any).alt || 'Image' };
      }
      if (type === 'live_stream_frame') {
        const streamId = (item as any).streamId;
        if (typeof streamId === 'string') {
          const stream = resolveStreamById?.(streamId);
          const framePath = (item as any).path as string | undefined;
          if (stream && framePath) {
            return { src: framePath, alt: stream.windowName || stream.appName || 'Live stream frame' };
          }
        }
      }
      return null;
    })
    .filter(Boolean);
};

export const getToolResultAnnotationDefault: GetToolResultAnnotation = contentItems => {
  if (!Array.isArray(contentItems)) return null;
  for (const item of contentItems) {
    if (item && typeof item === 'object' && (item as any).type === 'annotation') {
      return item as any;
    }
  }
  return null;
};

export const renderToolContentBlocksDefault: RenderToolContentBlocks = (
  contentItems,
  fallbackText
) => {
  const blocks: React.ReactNode[] = [];

  const pushBlock = (node: React.ReactNode) => {
    if (!node) return;
    blocks.push(<Fragment key={blocks.length}>{node}</Fragment>);
  };

  if (!contentItems || contentItems.length === 0) {
    if (fallbackText) {
      return (
        <pre className="max-h-96 whitespace-pre-wrap overflow-y-auto overflow-x-auto bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200">
          {fallbackText}
        </pre>
      );
    }
    return null;
  }

  contentItems.forEach(contentItem => {
    if (!contentItem || typeof contentItem !== 'object') {
      return;
    }
    const type = (contentItem as any).type as string | undefined;
    if (type === 'text' && typeof (contentItem as any).text === 'string') {
      pushBlock(
        <MarkdownRenderer
          content={(contentItem as any).text as string}
          className="prose prose-invert prose-sm max-w-none"
          enableBreaks
        />
      );
      return;
    }
    if (type === 'live_stream_frame' && typeof (contentItem as any).path === 'string') {
      const annotation = (contentItem as any).annotation as any;
      const annotationBox = computeNormalizedAnnotationBox(annotation?.box ?? null);
      const annotationMetadata = extractAnnotationMetadata(annotation?.metadata);
      const label = (contentItem as any).label || (contentItem as any).displayName;
      pushBlock(
        <div className="space-y-2">
          <div className="text-xs text-slate-300">{label || 'Live stream frame'}</div>
          <SecureImage src={(contentItem as any).path as string} alt={label || 'Frame'} />
          {annotationBox && annotationMetadata ? (
            <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
              <div className="text-[11px] uppercase tracking-wide text-slate-500 mb-2">Annotations</div>
              <div className="space-y-2">
                <div className="text-[11px] text-slate-300">
                  x: {annotationBox.x.toFixed(2)}, y: {annotationBox.y.toFixed(2)}, w:{' '}
                  {annotationBox.width.toFixed(2)}, h: {annotationBox.height.toFixed(2)}
                </div>
                <pre className="whitespace-pre-wrap bg-slate-950/40 p-3 text-[11px] font-mono text-slate-200/80 max-h-40 overflow-auto">
                  {JSON.stringify(annotationMetadata, null, 2)}
                </pre>
              </div>
            </div>
          ) : null}
        </div>
      );
      return;
    }
    if (type === 'image' && typeof (contentItem as any).url === 'string') {
      const url = (contentItem as any).url as string;
      pushBlock(
        <div className="space-y-2">
          <SecureImage src={url} alt={(contentItem as any).alt || 'Image'} />
          {(contentItem as any).caption ? (
            <div className="text-xs text-slate-400">{(contentItem as any).caption as string}</div>
          ) : null}
        </div>
      );
      return;
    }
    if (type === 'file' && typeof (contentItem as any).url === 'string') {
      const url = (contentItem as any).url as string;
      pushBlock(
        <div className="space-y-1 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">File</div>
          <a className="text-sky-300 underline" href={url} target="_blank" rel="noreferrer">
            {(contentItem as any).name || 'Download file'}
          </a>
        </div>
      );
      return;
    }
  });

  return <div className="flex flex-col gap-4">{blocks}</div>;
};

export const getToolResultTextDefault: GetToolResultText = raw => {
  if (!raw) return '';
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    return raw
      .map(entry => {
        if (entry && typeof entry === 'object') {
          if (typeof (entry as any).text === 'string') return (entry as any).text as string;
          if (Array.isArray((entry as any).content)) {
            return (entry as any).content.map((item: any) => (item as any)?.text ?? '').join('\n');
          }
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof raw === 'object') {
    try {
      return JSON.stringify(raw);
    } catch {
      return String(raw);
    }
  }
  return '';
};

export const getToolResultContentItemsDefault: GetToolResultContentItems = raw => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw as any[];
  if (typeof raw === 'object' && (raw as any).content) {
    const content = (raw as any).content;
    return Array.isArray(content) ? content : [content];
  }
  return [];
};

export const getToolExpandedPlainTextDefault: GetToolExpandedPlainText = (items, preview, raw) => {
  if (typeof raw === 'string') return raw;
  if (preview) return preview;
  if (!items || items.length === 0) return null;
  const textParts: string[] = [];
  items.forEach(item => {
    if (!item || typeof item !== 'object') return;
    if ((item as any).type === 'text' && typeof (item as any).text === 'string') {
      textParts.push((item as any).text as string);
    }
  });
  return textParts.length ? textParts.join('\n') : null;
};

export const resolveToolIdForComparison = (execution: ToolExecutionRecord): string => {
  return execution.toolId || execution.toolName || resolveToolExecutionKey(execution, '');
};

export const deriveStreamLabel = (stream: LiveStream | null, preview: { metadataLabel?: string } | null, resolvedStreamId: string | null): string | null => {
  return (
    stream?.windowName ||
    stream?.appName ||
    preview?.metadataLabel ||
    resolvedStreamId ||
    null
  );
};

export const deriveStreamIcon = (stream: LiveStream | null, preview: { streamIcon?: string } | null): string | null => {
  return preview?.streamIcon || stream?.appIcon || null;
};

export const resolveToolId = (tool: ToolExecutionRecord): string =>
  tool.toolId || tool.toolName || resolveToolExecutionKey(tool, '');

export const resolveSpecialIcon = (toolName: string): React.ReactNode | null => {
  const normalized = toolName.toLowerCase();
  if (!normalized.startsWith('p1_system_')) {
    return null;
  }
  const iconClass = 'h-3.5 w-3.5 text-sky-300';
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
    return <User className={iconClass} />;
  }
  return <AlertCircle className={iconClass} />;
};

export const resolveToolPreview = (
  tool: ToolExecutionRecord,
  liveStreams: LiveStream[],
  resolveStreamById?: (streamId: string) => LiveStream | null
) => {
  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  const args = (tool.arguments || {}) as Record<string, unknown>;
  const previewMeta = (() => {
    const meta = (tool as any)._meta;
    return meta && typeof meta === 'object' ? (meta as Record<string, any>) : undefined;
  })();
  const preview = resolveToolPreviewFrame({
    normalizedToolId,
    args,
    metadata: previewMeta,
    streams: liveStreams,
    resolveStreamById,
  });
  return { normalizedToolId, args, preview, previewMeta };
};

export const resolveStreamForExecution = (
  execution: ToolExecutionRecord,
  liveStreams: LiveStream[],
  resolveStreamById?: (streamId: string) => LiveStream | null
): { stream: LiveStream | null; streamId: string | null; frameTimestamp: number | null } => {
  const { preview, previewMeta, args } = resolveToolPreview(execution, liveStreams, resolveStreamById);
  const candidateStream =
    preview.stream ??
    (preview.streamId ? resolveStreamById?.(preview.streamId) : null) ??
    (previewMeta?.streamId ? resolveStreamById?.(previewMeta.streamId) : null) ??
    (previewMeta?.windowId ? resolveStreamById?.(previewMeta.windowId) : null) ??
    (typeof (execution.metadata as any)?.windowId === 'string'
      ? resolveStreamById?.((execution.metadata as any).windowId as string)
      : null) ??
    (typeof args.streamId === 'string' ? resolveStreamById?.(args.streamId) : null) ??
    (typeof args.windowId === 'string' ? resolveStreamById?.(args.windowId) : null) ??
    null;

  const resolvedStreamId =
    candidateStream?.streamId ??
    preview.streamId ??
    previewMeta?.streamId ??
    previewMeta?.windowId ??
    (typeof (execution.metadata as any)?.streamId === 'string'
      ? ((execution.metadata as any).streamId as string)
      : null) ??
    (typeof (execution.metadata as any)?.windowId === 'string'
      ? ((execution.metadata as any).windowId as string)
      : null) ??
    (typeof args.streamId === 'string' ? (args.streamId as string) : null) ??
    (typeof args.windowId === 'string' ? (args.windowId as string) : null) ??
    null;

  const derivedFrameTimestamp =
    preview.frame && typeof preview.frame.timestamp === 'number'
      ? preview.frame.timestamp
      : candidateStream?.frames?.[candidateStream.frames.length - 1]?.timestamp ?? null;

  return { stream: candidateStream ?? null, streamId: resolvedStreamId, frameTimestamp: derivedFrameTimestamp };
};

export const summarizeUserAction = (execution: ToolExecutionRecord, liveStreams: LiveStream[], resolveStreamById?: (id: string) => LiveStream | null) => {
  const toolName = execution.toolName || '';
  const canonicalToolName = canonicalizeToolIdentifier(toolName);
  const args = execution.arguments as Record<string, unknown> | undefined;

  const pickString = (...values: unknown[]): string | undefined => {
    for (const value of values) {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
    return undefined;
  };

  const describeActionTarget = (exe: ToolExecutionRecord): string => {
    const { stream } = resolveStreamForExecution(exe, liveStreams, resolveStreamById);
    if (stream) {
      const title = deriveStreamTitle(stream.appName, stream.windowName);
      return title && title !== 'Stream' ? title : stream.windowName || stream.appName || 'Desktop';
    }

    const metadata = (exe.metadata as Record<string, unknown>) ?? {};
    const fallbackAppName = pickString(metadata.appName, args?.appName, metadata.appId, args?.appId);
    const fallbackWindowName = pickString(
      metadata.windowTitle,
      metadata.windowName,
      args?.windowTitle,
      args?.windowName
    );
    const derived = deriveStreamTitle(fallbackAppName ?? null, fallbackWindowName ?? null);
    if (derived && derived !== 'Stream') {
      return derived;
    }
    if (fallbackAppName || fallbackWindowName) {
      return fallbackAppName ?? fallbackWindowName ?? 'Desktop';
    }
    return 'Desktop';
  };

  if (canonicalToolName === 'p1_desktop') {
    const action = typeof args?.action === 'string' ? (args.action as string) : '';
    if (action === 'click') {
      const x = typeof args?.x === 'number' ? Math.round(args.x as number) : null;
      const y = typeof args?.y === 'number' ? Math.round(args.y as number) : null;
      const targetLabel = describeActionTarget(execution);
      if (x !== null && y !== null) {
        return `Clicked ${targetLabel} at (${x}, ${y})`;
      }
      return `Clicked ${targetLabel}`;
    }

    if (action === 'type') {
      const text = typeof args?.text === 'string' ? (args.text as string) : '';
      const target = describeActionTarget(execution);
      if (!text) {
        return `Typed into ${target}`;
      }
      const preview = text.length > 40 ? `${text.slice(0, 37)}…` : text;
      return `Typed “${preview}” into ${target}`;
    }

    if (action === 'scroll') {
      const direction = typeof args?.direction === 'string' ? (args.direction as string) : 'scroll';
      const amount = typeof args?.amount === 'number' ? Math.round(args.amount as number) : undefined;
      const targetLabel = describeActionTarget(execution);
      if (amount) {
        return `Scrolled ${targetLabel} ${direction} ${amount}px`;
      }
      return `Scrolled ${targetLabel} ${direction}`;
    }

    if (action === 'move_cursor') {
      const x = typeof args?.x === 'number' ? Math.round(args.x as number) : null;
      const y = typeof args?.y === 'number' ? Math.round(args.y as number) : null;
      const targetLabel = describeActionTarget(execution);
      if (x !== null && y !== null) {
        return `Moved cursor in ${targetLabel} to (${x}, ${y})`;
      }
      return `Moved cursor in ${targetLabel}`;
    }
  }

  return null;
};


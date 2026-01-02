import { useTypedTranslation } from '@/i18n';

import { memo, useEffect, useMemo, useState } from 'react';

import { LiveStream, SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { FileText, Terminal, Tv } from 'lucide-react';

import { Dialog } from '../Dialog';
import { SecureImage } from '../shared/SecureMedia';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from './FormattedToolRequestAndResponse';
import { ToolLiveStreamPreview } from './live-stream/ToolLiveStreamPreview';

interface ToolDetailDialogProps {
  /** Tool execution record - required for completed tools, derived from pending approval for approvals */
  execution: ToolExecutionRecord | null;
  /** Pending approval action - when provided, shows approve/reject buttons */
  pendingApproval?: SessionPausedAction | null;
  /** Callback when dialog is closed */
  onClose: () => void;
  /** Optional: Tool reason/description */
  toolReason?: string | null;
  /** Stream preview data */
  streamPreview?: {
    frameSrc: string | null;
    overlay: { xPercent: number; yPercent: number } | null;
    streamLabel: string | null;
    streamIcon: string | null;
    /** Stream ID - allows resolving frames from the stream when frameSrc is not available */
    streamId?: string | null;
  } | null;
  /** Approval handlers */
  onApprove?: () => void;
  onReject?: () => void;
  /** Loading states for approval actions */
  isApproving?: boolean;
  isRejecting?: boolean;
  /** Timestamp formatter */
  formatTimestamp?: (date: Date) => string;
  /** Agent mode - auto-approve tools */
  onToggleAgentMode?: () => void;
  /** Whether agent mode is currently enabled */
  isAgentModeEnabled?: boolean;
  /** Function to resolve asset paths to URLs */
  resolveAssetUrl?: (path: string) => string;
  /** Live streams connected to the session (for annotated previews) */
  liveStreams?: LiveStream[];
  /** Lookup helper for on-demand stream resolution */
  resolveStreamById?: (streamId: string) => LiveStream | null;
  /** Callback when "View live stream" is clicked - receives streamId and optional frameTimestamp */
  onViewStream?: (streamId: string, frameTimestamp?: number | null) => void;
}

type TabType = 'request' | 'response';

const EMPTY_STREAMS: LiveStream[] = [];

/**
 * Generate a curl command that represents the tool invocation
 */
function generateCurlCommand(toolName: string, args: Record<string, any>): string {
  const jsonBody = JSON.stringify(
    {
      toolName,
      parameters: args,
    },
    null,
    2
  );

  // Escape single quotes in the JSON for shell safety
  const escapedJson = jsonBody.replace(/'/g, "'\\''");

  return `curl -X POST 'http://localhost:49117/api/mcp/tools/execute' \\
  -H 'Content-Type: application/json' \\
  -d '${escapedJson}'`;
}

/**
 * Unified dialog for displaying tool execution details and handling tool approvals.
 * Supports both completed tool executions and pending approval states.
 */
function ToolDetailDialogComponent({
  execution,
  pendingApproval,
  onClose,
  toolReason,
  streamPreview,
  onApprove,
  onReject,
  isApproving = false,
  isRejecting = false,
  onToggleAgentMode,
  isAgentModeEnabled = false,
  resolveAssetUrl,
  liveStreams = EMPTY_STREAMS,
  resolveStreamById,
}: ToolDetailDialogProps): React.ReactElement | null {
  const { t } = useTypedTranslation();
  const [activeTab, setActiveTab] = useState<TabType>('request');
  const [viewMode, setViewMode] = useState<'formatted' | 'curl' | 'stream'>('formatted');
  const [formattedTabsReady, setFormattedTabsReady] = useState<{
    request: boolean;
    response: boolean;
  }>({
    request: false,
    response: false,
  });

  // Determine if we're showing an approval or a completed execution
  const isApprovalMode = Boolean(pendingApproval && !execution?.result);

  // Get tool info - rely on displayName from the execution or approval
  const toolName = execution?.toolName || pendingApproval?.tool?.name || 'Tool';
  const toolDisplayName = execution?.displayName || pendingApproval?.tool?.displayName || toolName;
  const isSystemTool = toolName.startsWith('p1_system_');

  // Extract before/after frames from execution metadata
  // beforeFrame: state before tool executed (for Request tab)
  // afterFrame: state after tool executed (for Response tab)
  const { beforeFrame, afterFrame } = useMemo(() => {
    // Check result._meta first (where tool execution interceptor stores frames)
    const resultMeta = execution?.result?._meta as Record<string, any> | undefined;
    // Also check execution-level _meta
    const execMeta = (execution as Record<string, any> | undefined)?._meta as
      | Record<string, any>
      | undefined;
    // Check execution.metadata as well
    const execMetadata = execution?.metadata as Record<string, any> | undefined;
    // Check pendingApproval tool metadata
    const approvalTool = pendingApproval?.tool as Record<string, any> | undefined;
    const approvalMeta = approvalTool?._meta as Record<string, any> | undefined;
    const approvalMetadata = approvalTool?.metadata as Record<string, any> | undefined;
    // Check pendingApproval-level metadata
    const pendingMeta = (pendingApproval as Record<string, any> | undefined)?._meta as
      | Record<string, any>
      | undefined;
    const pendingMetadata = (pendingApproval as Record<string, any> | undefined)?.metadata as
      | Record<string, any>
      | undefined;

    let before: { path: string; timestamp?: number } | null = null;
    let after: { path: string; timestamp?: number } | null = null;

    // Check all metadata sources for before/after frames
    for (const meta of [
      resultMeta,
      execMeta,
      execMetadata,
      approvalMeta,
      approvalMetadata,
      pendingMeta,
      pendingMetadata,
    ]) {
      if (!meta) continue;

      // Look for explicit beforeFrame
      if (!before && meta.beforeFrame?.path) {
        before = meta.beforeFrame;
      }

      // Look for explicit afterFrame or latestFrame (which is the after frame)
      if (!after) {
        if (meta.afterFrame?.path) {
          after = meta.afterFrame;
        } else if (meta.latestFrame?.path) {
          after = meta.latestFrame;
        } else if (meta.frame?.path) {
          after = meta.frame;
        } else if (meta.visualFrame?.path) {
          after = meta.visualFrame;
        }
      }

      // Check path keys as fallback for after frame
      if (!after) {
        const pathKeys = [
          'latestFramePath',
          'framePath',
          'screenshotPath',
          'thumbnailPath',
          'sessionAssetUri',
          'snapshotPath',
        ] as const;
        for (const key of pathKeys) {
          const path = meta[key];
          if (typeof path === 'string' && path.trim()) {
            after = { path: path.trim(), timestamp: meta.timestamp ?? Date.now() };
            break;
          }
        }
      }
    }

    return { beforeFrame: before, afterFrame: after };
  }, [execution, pendingApproval]);

  // Check if stream preview is available
  const allowStreamPreview = !(isApprovalMode && isSystemTool);
  const hasStreamPreview =
    allowStreamPreview &&
    Boolean(
      streamPreview?.frameSrc || streamPreview?.streamId || beforeFrame?.path || afterFrame?.path
    );

  // Get frame source for Request tab (before frame) - fallback to stream preview
  const beforeFrameSrc = useMemo(() => {
    if (beforeFrame?.path) {
      return resolveAssetUrl ? resolveAssetUrl(beforeFrame.path) : beforeFrame.path;
    }
    // For pending approvals, the stream preview shows current state (effectively "before")
    if (streamPreview?.frameSrc) return streamPreview.frameSrc;
    return null;
  }, [beforeFrame?.path, streamPreview?.frameSrc, resolveAssetUrl]);

  // Get frame source for Response tab (after frame)
  const afterFrameSrc = useMemo(() => {
    if (afterFrame?.path) {
      return resolveAssetUrl ? resolveAssetUrl(afterFrame.path) : afterFrame.path;
    }
    return null;
  }, [afterFrame?.path, resolveAssetUrl]);

  // Determine if we have a formatted view available
  const showFormattedRequest = execution ? hasFormattedView(execution) : false;

  // Extract arguments for curl view
  const toolArguments = execution?.arguments || pendingApproval?.tool?.arguments || {};
  const hasArguments = Object.keys(toolArguments).length > 0;
  const memoizedCurlCommand = useMemo(
    () => generateCurlCommand(toolName, toolArguments),
    [toolName, toolArguments]
  );

  // Extract result for JSON view
  const toolResult = useMemo(() => {
    if (!execution?.result) return null;
    const result = execution.result;
    if (typeof result === 'object' && result !== null) {
      return result;
    }
    return { value: result };
  }, [execution?.result]);

  const hasResult = Boolean(toolResult) && !isApprovalMode;
  const memoizedResultJson = useMemo(
    () => (toolResult ? JSON.stringify(toolResult, null, 2) : null),
    [toolResult]
  );

  const handleApproveClick = () => {
    if (isApproving || isRejecting) {
      return;
    }
    onClose();
    onApprove?.();
  };

  const handleRejectClick = () => {
    if (isApproving || isRejecting) {
      return;
    }
    onClose();
    onReject?.();
  };

  useEffect(() => {
    if (
      !formattedTabsReady.request &&
      activeTab === 'request' &&
      viewMode === 'formatted' &&
      showFormattedRequest &&
      execution
    ) {
      setFormattedTabsReady(prev => ({ ...prev, request: true }));
    }
  }, [formattedTabsReady.request, activeTab, viewMode, showFormattedRequest, execution]);

  useEffect(() => {
    if (
      !formattedTabsReady.response &&
      activeTab === 'response' &&
      viewMode === 'formatted' &&
      showFormattedRequest &&
      execution
    ) {
      setFormattedTabsReady(prev => ({ ...prev, response: true }));
    }
  }, [formattedTabsReady.response, activeTab, viewMode, showFormattedRequest, execution]);

  useEffect(() => {
    if (!allowStreamPreview && viewMode === 'stream') {
      setViewMode('formatted');
    }
  }, [allowStreamPreview, viewMode]);

  // Compact header with tool name, tabs, and view mode icons
  const compactHeader = (
    <div className="px-3 py-1.5 bg-slate-900/95 border-b border-slate-700/50 flex-shrink-0">
      {/* Top row: tool name and reason */}
      <div className="flex items-center gap-2 min-w-0 mb-1.5">
        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-700/80 text-slate-300 border border-slate-600/40 shrink-0">
          {toolDisplayName}
        </span>
        {toolReason && (
          <span className="text-[10px] text-slate-400 truncate">{toolReason}</span>
        )}
        {!toolReason && isApprovalMode && (
          <span className="text-[10px] text-amber-400/80">{t('common.toolDetail.approvalRequired')}</span>
        )}
      </div>
      {/* Bottom row: tabs and view mode */}
      <div className="flex items-center justify-between gap-2">
        {/* Tabs */}
        <div className="flex gap-0.5">
          <button
            type="button"
            onClick={() => setActiveTab('request')}
            className={`px-1.5 py-0.5 text-[9px] font-medium rounded transition-colors ${
              activeTab === 'request'
                ? 'bg-slate-700/60 text-slate-200'
                : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            {t('common.toolDetail.tabs.request')}
          </button>
          {hasResult && (
            <button
              type="button"
              onClick={() => setActiveTab('response')}
              className={`px-1.5 py-0.5 text-[9px] font-medium rounded transition-colors ${
                activeTab === 'response'
                  ? 'bg-slate-700/60 text-slate-200'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              {t('common.toolDetail.tabs.response')}
            </button>
          )}
        </div>
        {/* View mode icons */}
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setViewMode('formatted')}
            title={t('common.toolDetail.viewModes.formatted')}
            className={`p-0.5 rounded transition-colors ${
              viewMode === 'formatted' ? 'text-sky-400' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            <FileText size={10} />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('curl')}
            title={t('common.toolDetail.viewModes.curl')}
            className={`p-0.5 rounded transition-colors ${
              viewMode === 'curl' ? 'text-sky-400' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            <Terminal size={10} />
          </button>
          {hasStreamPreview && (
            <button
              type="button"
              onClick={() => setViewMode('stream')}
              title={t('common.toolDetail.viewModes.liveStream')}
              className={`p-0.5 rounded transition-colors ${
                viewMode === 'stream' ? 'text-sky-400' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              <Tv size={10} />
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <Dialog
      isOpen
      onClose={onClose}
      maxWidth="md"
      showCloseButton
      headerContent={compactHeader}
      variant="floating-window"
      contentClassName="px-2 py-1.5"
    >
      <div className="flex flex-col max-h-[55vh]">
        {/* Content */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {/* Request Tab */}
          {activeTab === 'request' && (
            <div>
              {viewMode === 'stream' && hasStreamPreview ? (
                <ToolLiveStreamPreview
                  frameSrc={beforeFrameSrc}
                  overlay={streamPreview?.overlay ?? null}
                  streamLabel={
                    streamPreview?.streamLabel
                      ? `${streamPreview.streamLabel} (${t('common.toolDetail.stream.before')})`
                      : t('common.toolDetail.stream.before')
                  }
                  streamIcon={streamPreview?.streamIcon ?? undefined}
                  streamId={streamPreview?.streamId}
                  resolveStreamById={resolveStreamById}
                  resolveAssetUrl={resolveAssetUrl}
                  emptyLabel={t('common.toolDetail.stream.beforeFrameEmpty')}
                  hideHeader
                />
              ) : viewMode === 'stream' && beforeFrameSrc ? (
                <div className="relative w-full">
                  <SecureImage
                    src={beforeFrameSrc}
                    alt={t('common.toolDetail.stream.before')}
                    className="w-full max-h-[40vh] rounded object-contain bg-slate-950"
                    loading="lazy"
                  />
                </div>
              ) : viewMode === 'curl' ? (
                <pre className="rounded border border-slate-700/40 bg-slate-800/40 p-2 max-h-[40vh] overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300">
                  {memoizedCurlCommand}
                </pre>
              ) : showFormattedRequest && execution && formattedTabsReady.request ? (
                <FormattedToolRequestAndResponse
                  execution={execution}
                  showResponse={false}
                  liveStreams={liveStreams}
                  resolveStreamById={resolveStreamById}
                  hideStreamPreview
                />
              ) : showFormattedRequest && execution ? (
                <div className="rounded border border-slate-700/40 bg-slate-800/40 p-2 text-[11px] text-slate-400">
                  {t('common.toolDetail.preparingPreview')}
                </div>
              ) : hasArguments ? (
                <pre className="rounded border border-slate-700/40 bg-slate-800/40 p-2 max-h-60 overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300">
                  {memoizedCurlCommand}
                </pre>
              ) : (
                <p className="text-[11px] text-slate-500 italic">
                  {t('common.toolDetail.noArguments')}
                </p>
              )}
            </div>
          )}

          {/* Response Tab */}
          {activeTab === 'response' && hasResult && (
            <div
              className={`rounded border ${
                execution?.isError
                  ? 'border-red-500/30 bg-red-500/10'
                  : 'border-slate-700/40 bg-slate-800/40'
              } p-2`}
            >
              {viewMode === 'stream' && hasStreamPreview ? (
                <ToolLiveStreamPreview
                  frameSrc={afterFrameSrc}
                  overlay={streamPreview?.overlay ?? null}
                  streamLabel={
                    streamPreview?.streamLabel
                      ? `${streamPreview.streamLabel} (${t('common.toolDetail.stream.after')})`
                      : t('common.toolDetail.stream.after')
                  }
                  streamIcon={streamPreview?.streamIcon ?? undefined}
                  streamId={streamPreview?.streamId}
                  resolveStreamById={resolveStreamById}
                  resolveAssetUrl={resolveAssetUrl}
                  emptyLabel={t('common.toolDetail.stream.afterFrameEmpty')}
                  hideHeader
                />
              ) : viewMode === 'stream' && afterFrameSrc ? (
                <div className="relative w-full">
                  <SecureImage
                    src={afterFrameSrc}
                    alt={t('common.toolDetail.stream.after')}
                    className="w-full max-h-[40vh] rounded object-contain bg-slate-950"
                    loading="lazy"
                  />
                </div>
              ) : viewMode === 'curl' ? (
                <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300">
                  {memoizedResultJson ?? '{}'}
                </pre>
              ) : showFormattedRequest && execution && formattedTabsReady.response ? (
                <FormattedToolRequestAndResponse
                  execution={execution}
                  showResponse={true}
                  liveStreams={liveStreams}
                  resolveStreamById={resolveStreamById}
                  hideStreamPreview
                />
              ) : showFormattedRequest && execution ? (
                <div className="text-[11px] text-slate-400">
                  {t('common.toolDetail.preparingPreview')}
                </div>
              ) : (
                <ResultContent execution={execution} result={toolResult} />
              )}
            </div>
          )}
        </div>

        {/* Compact approval buttons */}
        {isApprovalMode && onApprove && onReject && (
          <div className="flex-shrink-0 pt-2 border-t border-slate-700/30 mt-2">
            <div className="flex w-full items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onToggleAgentMode?.();
                  if (!isAgentModeEnabled) {
                    onClose();
                    onApprove?.();
                  }
                }}
                disabled={!onToggleAgentMode}
                className={`flex-1 py-1.5 px-2 text-[11px] font-medium rounded transition disabled:opacity-60 ${
                  isAgentModeEnabled
                    ? 'border border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                    : 'bg-sky-600/80 text-white hover:bg-sky-500/80'
                }`}
              >
                {isAgentModeEnabled ? t('common.toolDetail.approval.agentModeOn') : t('common.toolDetail.approval.approveAll')}
              </button>
              <button
                type="button"
                className="flex-1 py-1.5 px-2 text-[11px] font-medium rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-60"
                onClick={handleApproveClick}
                disabled={isApproving || isRejecting}
              >
                {isApproving ? '...' : t('common.toolDetail.approval.approve')}
              </button>
              <button
                type="button"
                className="py-1.5 px-2 text-[11px] font-medium rounded border border-slate-600/40 text-slate-400 hover:bg-slate-700/40 disabled:opacity-60"
                onClick={handleRejectClick}
                disabled={isApproving || isRejecting}
              >
                {isRejecting ? '...' : t('common.toolDetail.approval.reject')}
              </button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Helper component to render result content with appropriate formatting
 * Memoized to prevent re-renders when parent re-renders with same result
 */
const ResultContent = memo(function ResultContent({
  execution,
  result,
}: {
  execution: ToolExecutionRecord | null;
  result: any;
}): React.ReactElement {
  const { t } = useTypedTranslation();

  // Try to extract text content from MCP-style result
  if (result && typeof result === 'object') {
    // Check for content array (MCP format)
    if (Array.isArray(result.content)) {
      const textItems = result.content.filter(
        (item: any) => item?.type === 'text' && typeof item.text === 'string'
      );
      if (textItems.length > 0) {
        return (
          <div className="space-y-1 max-h-60 overflow-auto">
            {textItems.map((item: any, idx: number) => (
              <pre key={idx} className="whitespace-pre-wrap text-[10px] font-mono text-slate-300">
                {item.text}
              </pre>
            ))}
          </div>
        );
      }
    }

    // Check for error
    if (result.isError || execution?.isError) {
      const errorText =
        result.error ||
        (Array.isArray(result.content)
          ? result.content.find((c: any) => c?.type === 'text')?.text
          : null) ||
        t('common.toolDetail.errorOccurred');
      return (
        <pre className="whitespace-pre-wrap text-[10px] font-mono text-rose-300 max-h-60 overflow-auto">
          {typeof errorText === 'string' ? errorText : JSON.stringify(errorText, null, 2)}
        </pre>
      );
    }
  }

  // Fallback to stringified result
  const displayText = typeof result === 'string' ? result : JSON.stringify(result, null, 2);

  return (
    <pre className="max-h-60 overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300">
      {displayText}
    </pre>
  );
});

export const ToolDetailDialog = memo(ToolDetailDialogComponent);
ToolDetailDialog.displayName = 'ToolDetailDialog';

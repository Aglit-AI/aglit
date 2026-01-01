import { useTypedTranslation } from '@/i18n';

import { memo, useEffect, useMemo, useRef, useState } from 'react';

import { LiveStream, SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { Clock, FileText, Terminal, Timer, Tv } from 'lucide-react';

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
  const [showSettings, setShowSettings] = useState(false);
  const [formattedTabsReady, setFormattedTabsReady] = useState<{
    request: boolean;
    response: boolean;
  }>({
    request: false,
    response: false,
  });
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const settingsPopoverRef = useRef<HTMLDivElement>(null);

  // Close popover when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        showSettings &&
        settingsPopoverRef.current &&
        settingsButtonRef.current &&
        !settingsPopoverRef.current.contains(event.target as Node) &&
        !settingsButtonRef.current.contains(event.target as Node)
      ) {
        setShowSettings(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showSettings]);

  // Format duration helper
  const formatDuration = (ms: number): string => {
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    const minutes = Math.floor(ms / 60000);
    const seconds = Math.round((ms % 60000) / 1000);
    return `${minutes}m ${seconds}s`;
  };

  // Format timestamp helper
  const formatTimestampLocal = (date: Date): string => {
    return new Date(date).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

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

  // Tab button component
  const TabButton = ({ tab, label }: { tab: TabType; label: string }) => (
    <button
      type="button"
      onClick={() => setActiveTab(tab)}
      className={`px-3 py-1.5 text-sm font-medium transition-colors ${
        activeTab === tab
          ? 'text-sky-300 border-b-2 border-sky-400'
          : 'text-slate-400 hover:text-slate-200'
      }`}
    >
      {label}
    </button>
  );

  const dialogHeader = (
    <div className="px-4 sm:px-8 py-4 sm:py-5 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20 flex-shrink-0">
      {/* Title row */}
      <div className="w-full">
        <div className="overflow-hidden relative">
          <button
            ref={settingsButtonRef}
            type="button"
            onClick={() => setShowSettings(!showSettings)}
            className="text-left w-full"
          >
            <h2 className="text-base font-semibold text-slate-100 leading-snug hover:text-white transition-colors cursor-pointer line-clamp-3 flex flex-wrap items-baseline gap-3">
              <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-slate-700/80 text-slate-200 border border-slate-600/50 shrink-0">
                {toolDisplayName}
              </span>
              {toolReason && <span className="text-slate-300 font-normal">{toolReason}</span>}
              {!toolReason && isApprovalMode && (
                <span className="text-slate-300 font-normal">
                  {t('common.toolDetail.approvalRequired')}
                </span>
              )}
            </h2>
          </button>
          {/* Settings Popover - shown when title is clicked */}
          {showSettings && (
            <div
              ref={settingsPopoverRef}
              className="absolute top-full left-0 mt-2 z-50 min-w-[240px] rounded-lg border border-slate-700/60 bg-slate-900/95 backdrop-blur-xl shadow-xl"
            >
              <div className="p-3 space-y-2">
                {/* Timestamp */}
                {execution?.timestamp && (
                  <div className="flex items-center gap-2 text-xs">
                    <Clock size={12} className="text-slate-500 shrink-0" />
                    <span className="text-slate-400">{t('common.toolDetail.timestamp')}</span>
                    <span className="text-slate-200 font-mono">
                      {formatTimestampLocal(execution.timestamp)}
                    </span>
                  </div>
                )}
                {/* Duration */}
                {execution?.duration !== undefined && execution.duration > 0 && (
                  <div className="flex items-center gap-2 text-xs">
                    <Timer size={12} className="text-slate-500 shrink-0" />
                    <span className="text-slate-400">{t('common.toolDetail.duration')}</span>
                    <span className="text-slate-200 font-mono">
                      {formatDuration(execution.duration)}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  // Tabs row (Request | Response)
  const tabsRow = (
    <div className="flex gap-1 mb-2 pb-2 border-b border-slate-700/40">
      <TabButton tab="request" label={t('common.toolDetail.tabs.request')} />
      {hasResult && <TabButton tab="response" label={t('common.toolDetail.tabs.response')} />}
    </div>
  );

  // View mode pills (Formatted | cURL | Live Stream)
  const viewModePills = (
    <div className="flex items-center gap-1 bg-slate-800/60 rounded-lg p-0.5 mb-3 w-fit">
      <button
        type="button"
        onClick={() => setViewMode('formatted')}
        className={`flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-medium transition-colors ${
          viewMode === 'formatted'
            ? 'bg-sky-500/20 text-sky-300'
            : 'text-slate-400 hover:text-slate-200'
        }`}
      >
        <FileText size={12} />
        {t('common.toolDetail.viewModes.formatted')}
      </button>
      <button
        type="button"
        onClick={() => setViewMode('curl')}
        className={`flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-medium transition-colors ${
          viewMode === 'curl' ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:text-slate-200'
        }`}
      >
        <Terminal size={12} />
        {t('common.toolDetail.viewModes.curl')}
      </button>
      {hasStreamPreview && (
        <button
          type="button"
          onClick={() => setViewMode('stream')}
          className={`flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-medium transition-colors ${
            viewMode === 'stream'
              ? 'bg-sky-500/20 text-sky-300'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Tv size={12} />
          {t('common.toolDetail.viewModes.liveStream')}
        </button>
      )}
    </div>
  );

  return (
    <Dialog isOpen onClose={onClose} maxWidth="lg" showCloseButton headerContent={dialogHeader}>
      <div className="flex flex-col max-h-[70vh]">
        {/* Tabs row */}
        {tabsRow}
        {/* View mode pills */}
        {viewModePills}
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
                    className="w-full max-h-[50vh] rounded-lg object-contain bg-slate-950"
                    loading="lazy"
                  />
                </div>
              ) : viewMode === 'curl' ? (
                <pre className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 max-h-[50vh] overflow-auto whitespace-pre-wrap text-[11px] font-mono text-slate-200">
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
                <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 text-sm text-slate-400">
                  {t('common.toolDetail.preparingPreview')}
                </div>
              ) : hasArguments ? (
                <pre className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 max-h-80 overflow-auto whitespace-pre-wrap text-[11px] font-mono text-slate-200">
                  {memoizedCurlCommand}
                </pre>
              ) : (
                <p className="text-sm text-slate-500 italic">
                  {t('common.toolDetail.noArguments')}
                </p>
              )}
            </div>
          )}

          {/* Response Tab */}
          {activeTab === 'response' && hasResult && (
            <div
              className={`rounded-lg border ${
                execution?.isError
                  ? 'border-red-500/40 bg-red-500/15'
                  : 'border-slate-700/60 bg-slate-900/60'
              } p-3`}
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
                    className="w-full max-h-[50vh] rounded-lg object-contain bg-slate-950"
                    loading="lazy"
                  />
                </div>
              ) : viewMode === 'curl' ? (
                <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap text-[11px] font-mono text-slate-200">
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
                <div className="text-sm text-slate-400">
                  {t('common.toolDetail.preparingPreview')}
                </div>
              ) : (
                <ResultContent execution={execution} result={toolResult} />
              )}
            </div>
          )}
        </div>

        {/* Approval buttons - only shown in approval mode */}
        {isApprovalMode && onApprove && onReject && (
          <div className="flex-shrink-0 pt-4 border-t border-slate-700/40 mt-4">
            <div className="flex w-full items-stretch gap-2">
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
                className={`flex-1 flex flex-col items-center justify-center rounded-lg px-3 transition disabled:opacity-60 min-h-[44px] ${
                  isAgentModeEnabled
                    ? 'border border-amber-500/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                    : 'border border-blue-400/40 bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 text-white hover:border-blue-300/60'
                }`}
              >
                <span className="text-sm font-semibold leading-tight">
                  {isAgentModeEnabled
                    ? t('common.toolDetail.approval.agentModeOn')
                    : t('common.toolDetail.approval.approveAll')}
                </span>
                <span className="text-[10px] opacity-70 leading-tight">
                  {isAgentModeEnabled
                    ? t('common.toolDetail.approval.clickToDisable')
                    : t('common.toolDetail.approval.agentMode')}
                </span>
              </button>
              <button
                type="button"
                className="flex-1 flex items-center justify-center rounded-lg border border-emerald-500/50 bg-emerald-500/20 px-3 text-sm font-semibold text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-60 min-h-[44px]"
                onClick={handleApproveClick}
                disabled={isApproving || isRejecting}
              >
                {isApproving
                  ? t('common.toolDetail.approval.approving')
                  : t('common.toolDetail.approval.approve')}
              </button>
              <button
                type="button"
                className="flex-1 flex items-center justify-center rounded-lg border border-slate-600/60 px-3 text-sm text-slate-200 hover:bg-slate-800/60 disabled:opacity-60 min-h-[44px]"
                onClick={handleRejectClick}
                disabled={isApproving || isRejecting}
              >
                {isRejecting
                  ? t('common.toolDetail.approval.rejecting')
                  : t('common.toolDetail.approval.reject')}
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
          <div className="space-y-2 max-h-80 overflow-auto">
            {textItems.map((item: any, idx: number) => (
              <pre key={idx} className="whitespace-pre-wrap text-[11px] font-mono text-slate-200">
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
        <pre className="whitespace-pre-wrap text-[11px] font-mono text-rose-300 max-h-80 overflow-auto">
          {typeof errorText === 'string' ? errorText : JSON.stringify(errorText, null, 2)}
        </pre>
      );
    }
  }

  // Fallback to stringified result
  const displayText = typeof result === 'string' ? result : JSON.stringify(result, null, 2);

  return (
    <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-[11px] font-mono text-slate-200">
      {displayText}
    </pre>
  );
});

export const ToolDetailDialog = memo(ToolDetailDialogComponent);
ToolDetailDialog.displayName = 'ToolDetailDialog';

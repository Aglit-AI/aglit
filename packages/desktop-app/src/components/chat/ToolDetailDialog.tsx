import { memo, useEffect, useMemo, useRef, useState } from 'react';

import { LiveStream, SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { Clock, Code, FileText, Timer } from 'lucide-react';

import { Dialog } from '../Dialog';
import { FormattedToolRequestAndResponse, hasFormattedView } from './FormattedToolRequestAndResponse';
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
}

type TabType = 'request' | 'response' | 'before' | 'after' | 'stream';

const EMPTY_STREAMS: LiveStream[] = [];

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
  const [activeTab, setActiveTab] = useState<TabType>('request');
  const [showJson, setShowJson] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [formattedTabsReady, setFormattedTabsReady] = useState<{ request: boolean; response: boolean }>({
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
  const headerTitle = toolReason || (isApprovalMode ? 'Tool Approval Required' : toolDisplayName);

  // Extract before/after frames from execution result _meta
  const { beforeFrame, afterFrame } = useMemo(() => {
    const meta = execution?.result?._meta as Record<string, any> | undefined;
    return {
      beforeFrame: meta?.beforeFrame ?? null,
      afterFrame: meta?.afterFrame ?? meta?.latestFrame ?? null,
    };
  }, [execution?.result]);

  const hasBeforeFrame = Boolean(beforeFrame?.path);
  const hasAfterFrame = Boolean(afterFrame?.path);

  // Default to "after" tab when afterFrame is available (e.g., when viewing proof)
  useEffect(() => {
    if (hasAfterFrame && activeTab === 'request') {
      setActiveTab('after');
    }
  }, [hasAfterFrame, activeTab]);

  // Check if stream preview is available (only show Stream tab if no before/after frames)
  const hasStreamPreview = Boolean(
    streamPreview?.frameSrc || streamPreview?.streamLabel
  );

  // Determine if we have a formatted view available
  const showFormattedRequest = execution ? hasFormattedView(execution) : false;

  // Extract arguments for JSON view
  const toolArguments = execution?.arguments || pendingApproval?.tool?.arguments || {};
  const hasArguments = Object.keys(toolArguments).length > 0;
  const memoizedArgumentsJson = useMemo(
    () => (hasArguments ? JSON.stringify(toolArguments, null, 2) : '{}'),
    [toolArguments, hasArguments]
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
      !showJson &&
      showFormattedRequest &&
      execution
    ) {
      setFormattedTabsReady(prev => ({ ...prev, request: true }));
    }
  }, [formattedTabsReady.request, activeTab, showJson, showFormattedRequest, execution]);

  useEffect(() => {
    if (
      !formattedTabsReady.response &&
      activeTab === 'response' &&
      !showJson &&
      showFormattedRequest &&
      execution
    ) {
      setFormattedTabsReady(prev => ({ ...prev, response: true }));
    }
  }, [formattedTabsReady.response, activeTab, showJson, showFormattedRequest, execution]);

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
      {/* Title row with Agent Mode button */}
      <div className="flex items-start gap-3">
        <div className="flex-1 overflow-hidden relative">
          <button
            ref={settingsButtonRef}
            type="button"
            onClick={() => setShowSettings(!showSettings)}
            className="text-left w-full"
          >
            <h2 className="text-base font-semibold text-slate-100 leading-snug hover:text-white transition-colors cursor-pointer line-clamp-3">
              {headerTitle}
            </h2>
          </button>
        {/* Settings Popover - shown when title is clicked */}
        {showSettings && (
          <div
            ref={settingsPopoverRef}
            className="absolute top-full left-0 mt-2 z-50 min-w-[240px] rounded-lg border border-slate-700/60 bg-slate-900/95 backdrop-blur-xl shadow-xl"
          >
            <div className="p-3 space-y-3">
              {/* View Mode Toggle */}
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">View Mode</span>
                <div className="flex items-center gap-1 bg-slate-800/60 rounded-lg p-0.5">
                  <button
                    type="button"
                    onClick={() => setShowJson(false)}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-medium transition-colors ${
                      !showJson
                        ? 'bg-sky-500/20 text-sky-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <FileText size={12} />
                    Formatted
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowJson(true)}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-medium transition-colors ${
                      showJson
                        ? 'bg-sky-500/20 text-sky-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Code size={12} />
                    JSON
                  </button>
                </div>
              </div>
              {/* Divider - only show if we have timestamp/duration */}
              {(execution?.timestamp || (execution?.duration !== undefined && execution.duration > 0)) && (
                <div className="border-t border-slate-700/40" />
              )}
              {/* Timestamp */}
              {execution?.timestamp && (
                <div className="flex items-center gap-2 text-xs">
                  <Clock size={12} className="text-slate-500 shrink-0" />
                  <span className="text-slate-400">Timestamp:</span>
                  <span className="text-slate-200 font-mono">
                    {formatTimestampLocal(execution.timestamp)}
                  </span>
                </div>
              )}
              {/* Duration */}
              {execution?.duration !== undefined && execution.duration > 0 && (
                <div className="flex items-center gap-2 text-xs">
                  <Timer size={12} className="text-slate-500 shrink-0" />
                  <span className="text-slate-400">Duration:</span>
                  <span className="text-slate-200 font-mono">
                    {formatDuration(execution.duration)}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
        </div>
        {/* Agent Mode Button */}
        <button
          type="button"
          className={`shrink-0 group inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
            isAgentModeEnabled
              ? 'border-amber-500/50 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
              : 'border-slate-600/70 bg-slate-900/30 text-slate-100 hover:bg-slate-800/70'
          }`}
          onClick={onToggleAgentMode}
          disabled={!onToggleAgentMode}
        >
          <span className={`text-[11px] font-semibold leading-none whitespace-nowrap ${!isAgentModeEnabled ? 'assistant-text-glow' : ''}`}>
            {isAgentModeEnabled ? 'Agent Mode On' : 'Agent Mode'}
          </span>
          <svg
            className="h-3.5 w-3.5 text-slate-200 transition-transform group-hover:translate-x-0.5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1.6}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>
      {/* Tabs row */}
      <div className="flex gap-1 mt-3 -mb-[21px]">
        <TabButton tab="request" label="Request" />
        {hasResult && <TabButton tab="response" label="Response" />}
        {hasBeforeFrame && <TabButton tab="before" label="Before" />}
        {hasAfterFrame && <TabButton tab="after" label="After" />}
        {hasStreamPreview && !hasBeforeFrame && !hasAfterFrame && (
          <TabButton tab="stream" label="Stream" />
        )}
      </div>
    </div>
  );

  return (
    <Dialog
      isOpen
      onClose={onClose}
      maxWidth="lg"
      showCloseButton
      headerContent={dialogHeader}
    >
      <div className="flex flex-col max-h-[70vh]">
        {/* Content */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {/* Request Tab */}
          {activeTab === 'request' && (
            <div>
              {showJson ? (
                <pre className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 max-h-[50vh] overflow-auto whitespace-pre-wrap text-[11px] font-mono text-slate-200">
                  {memoizedArgumentsJson}
                </pre>
              ) : showFormattedRequest && execution && formattedTabsReady.request ? (
                <FormattedToolRequestAndResponse
                  execution={execution}
                  showResponse={false}
                  liveStreams={liveStreams}
                  resolveStreamById={resolveStreamById}
                />
              ) : showFormattedRequest && execution ? (
                <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 text-sm text-slate-400">
                  Preparing preview…
                </div>
              ) : hasArguments ? (
                <pre className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 max-h-80 overflow-auto whitespace-pre-wrap text-[11px] font-mono text-slate-200">
                  {memoizedArgumentsJson}
                </pre>
              ) : (
                <p className="text-sm text-slate-500 italic">No arguments</p>
              )}
            </div>
          )}

          {/* Response Tab */}
          {activeTab === 'response' && hasResult && (
            <div className={`rounded-lg border ${
              execution?.isError
                ? 'border-red-500/40 bg-red-500/15'
                : 'border-slate-700/60 bg-slate-900/60'
            } p-3`}>
              {showJson ? (
                <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap text-[11px] font-mono text-slate-200">
                  {memoizedResultJson ?? '{}'}
                </pre>
              ) : showFormattedRequest && execution && formattedTabsReady.response ? (
                <FormattedToolRequestAndResponse
                  execution={execution}
                  showResponse={true}
                  liveStreams={liveStreams}
                  resolveStreamById={resolveStreamById}
                />
              ) : showFormattedRequest && execution ? (
                <div className="text-sm text-slate-400">Preparing preview…</div>
              ) : (
                <ResultContent
                  execution={execution}
                  result={toolResult}
                />
              )}
            </div>
          )}

          {/* Before Tab */}
          {activeTab === 'before' && hasBeforeFrame && beforeFrame && (
            <ToolLiveStreamPreview
              frameSrc={resolveAssetUrl ? resolveAssetUrl(beforeFrame.path) : beforeFrame.path}
              overlay={null}
              streamLabel="Before"
              emptyLabel="No before snapshot available"
            />
          )}

          {/* After Tab */}
          {activeTab === 'after' && hasAfterFrame && afterFrame && (
            <ToolLiveStreamPreview
              frameSrc={resolveAssetUrl ? resolveAssetUrl(afterFrame.path) : afterFrame.path}
              overlay={streamPreview?.overlay ?? null}
              streamLabel="After"
              emptyLabel="No after snapshot available"
            />
          )}

          {/* Stream Tab */}
          {activeTab === 'stream' && hasStreamPreview && streamPreview && (
            <ToolLiveStreamPreview
              frameSrc={streamPreview.frameSrc}
              overlay={streamPreview.overlay}
              streamLabel={streamPreview.streamLabel ?? undefined}
              streamIcon={streamPreview.streamIcon ?? undefined}
              emptyLabel="Waiting for live stream frame…"
            />
          )}
        </div>

        {/* Footer with view toggle - always shown */}
        <div className="mt-4 flex items-center justify-between gap-4">
          {isApprovalMode ? (
            <p className="text-xs text-slate-400">
              Enable Agent Mode to auto approve all tools.
            </p>
          ) : (
            <div className="flex-1" />
          )}
          <div className="flex items-center gap-1 bg-slate-800/60 rounded-lg p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowJson(false)}
              className={`flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-medium transition-colors ${
                !showJson
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <FileText size={12} />
              Formatted
            </button>
            <button
              type="button"
              onClick={() => setShowJson(true)}
              className={`flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-medium transition-colors ${
                showJson
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Code size={12} />
              JSON
            </button>
          </div>
        </div>

        {/* Approval buttons - only shown in approval mode */}
        {isApprovalMode && onApprove && onReject && (
          <div className="flex-shrink-0 pt-4 border-t border-slate-700/40 mt-4">
            <div className="flex w-full items-center gap-3">
              <button
                type="button"
                className="flex-1 rounded-lg border border-slate-600/60 px-4 py-2 text-center text-sm text-slate-200 hover:bg-slate-800/60 disabled:opacity-60"
                onClick={handleRejectClick}
                disabled={isApproving || isRejecting}
              >
                {isRejecting ? 'Rejecting…' : 'Reject'}
              </button>
              <button
                type="button"
                className="flex-1 rounded-lg border border-emerald-500/50 bg-emerald-500/20 px-4 py-2 text-center text-sm font-semibold text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-60"
                onClick={handleApproveClick}
                disabled={isApproving || isRejecting}
              >
                {isApproving ? 'Approving…' : 'Approve'}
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
              <pre
                key={idx}
                className="whitespace-pre-wrap text-[11px] font-mono text-slate-200"
              >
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
        'An error occurred';
      return (
        <pre className="whitespace-pre-wrap text-[11px] font-mono text-rose-300 max-h-80 overflow-auto">
          {typeof errorText === 'string' ? errorText : JSON.stringify(errorText, null, 2)}
        </pre>
      );
    }
  }

  // Fallback to stringified result
  const displayText =
    typeof result === 'string'
      ? result
      : JSON.stringify(result, null, 2);

  return (
    <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-[11px] font-mono text-slate-200">
      {displayText}
    </pre>
  );
});

export const ToolDetailDialog = memo(ToolDetailDialogComponent);
ToolDetailDialog.displayName = 'ToolDetailDialog';

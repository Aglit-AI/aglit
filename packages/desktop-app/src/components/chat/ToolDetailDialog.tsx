import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useTypedTranslation } from '@/i18n';

import { memo, useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom';

import {
  LiveStream,
  SessionPausedAction,
  ToolExecutionRecord,
  deriveToolIcon,
  getToolSchema,
} from '@aglit-ai/types';
import { Code2, FileText, Image, X } from 'lucide-react';

import { AnchoredDialog } from '../AnchoredDialog';
import { SecureImage } from '../shared/SecureMedia';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from './FormattedToolRequestAndResponse';
import { ToolLiveStreamPreview } from './live-stream/ToolLiveStreamPreview';
import { ToolExecutionPill } from './shared/ToolExecutionPill';
import { resolveCoreToolPillGlyph } from './shared/ToolPillGlyph';
import { ToolPillIcon } from './shared/ToolPillIcon';
import { buildExecuteToolsChildren } from './shared/toolExecutionPillUtils';
import { resolveToolAppIcon, resolveToolDisplayName } from './utils/toolDisplay';
import {
  resolvePendingApprovalRequest,
  resolvePendingToolReason,
  resolveToolReason,
} from './utils/toolReason';

interface ToolDetailDialogProps {
  /** Tool execution record - required for completed tools, derived from pending approval for approvals */
  execution: ToolExecutionRecord | null;
  /** Pending approval action - when provided, shows approve/reject buttons */
  pendingApproval?: SessionPausedAction | null;
  /** Callback when dialog is closed */
  onClose: () => void;
  /** Optional: Approval request prompt */
  approvalRequest?: string | null;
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
const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

const sanitizeApprovalIconSrc = (src?: string | null): string | null => {
  if (typeof src !== 'string') {
    return null;
  }
  const trimmed = src.trim();
  if (!trimmed) {
    return null;
  }
  if (
    /^data:image\/(png|jpe?g|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[a-z0-9+/=\s]+$/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'https:') {
      return trimmed;
    }
    if (url.protocol === 'http:' && LOCALHOST_HOSTNAMES.has(url.hostname.toLowerCase())) {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
};

/**
 * Generate a help text that demonstrates how to invoke tools via IPC
 */
function generateCurlCommand(toolName: string, args: Record<string, any>): string {
  const argsJson = JSON.stringify(args, null, 2);
  return `Use the local SDK (IPC) to execute this tool instead of raw HTTP.
AGLIT_SDK_IPC_CONFIG_PATH=\${AGLIT_SDK_IPC_CONFIG_PATH:-"\${HOME}/.aglit-ai/ipc/sdk-ipc.json"}
node - <<'NODE'
const { executeTool } = require('@aglit-ai/sdk');

(async () => {
  const toolName = '${toolName}';
  const requestId = 'docs-' + toolName + '-' + Date.now();
  const response = await executeTool({
    agentId: process.env.AGLIT_AGENT_ID || 'root-agent',
    request: {
      jsonrpc: '2.0',
      id: requestId,
      params: {
        name: toolName,
        arguments: ${argsJson.replace(/[\\`$]/g, '\\$&')},
      },
      context: {
        agentId: process.env.AGLIT_AGENT_ID || 'root-agent',
        sessionId: 'docs-session',
      },
    },
  });
  console.log(JSON.stringify(response, null, 2));
})();
NODE`;
}

/**
 * Unified dialog for displaying tool execution details and handling tool approvals.
 * Supports both completed tool executions and pending approval states.
 */
function ToolDetailDialogComponent({
  execution,
  pendingApproval,
  onClose,
  approvalRequest,
  streamPreview,
  onApprove,
  onReject,
  isApproving = false,
  isRejecting = false,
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
  const isManualApproval = isApprovalMode && pendingApproval?.type === 'manual';
  const manualActions = isManualApproval ? (pendingApproval?.manualActions ?? []) : [];
  const primaryActionLabel = isManualApproval
    ? (manualActions[0]?.label ?? 'Done')
    : t('common.toolDetail.approval.approve');
  const secondaryActionLabel = isManualApproval
    ? (manualActions[1]?.label ?? manualActions[0]?.label ?? 'Find alternative')
    : t('common.toolDetail.approval.reject');

  // Get tool info - use display name from execution, approval, or schema
  const rawToolName = execution?.toolName || pendingApproval?.tool?.name || 'Tool';
  const toolDisplayName = useMemo(() => {
    // Try to get display name from execution or pending approval
    if (execution) {
      const displayName = resolveToolDisplayName(execution, pendingApproval);
      if (displayName) return displayName;
    }
    if (pendingApproval?.tool) {
      const pendingExecution = {
        toolName: pendingApproval.tool.name,
        arguments: pendingApproval.tool.arguments,
      } as ToolExecutionRecord;
      const pendingDisplayName = resolveToolDisplayName(pendingExecution, pendingApproval);
      if (pendingDisplayName) {
        return pendingDisplayName;
      }
    }
    // Fall back to pending approval's display name
    if (pendingApproval?.tool?.displayName) {
      return pendingApproval.tool.displayName;
    }
    // Fall back to schema displayName for the tool
    const schema = getToolSchema(rawToolName);
    if (schema?.displayName && typeof schema.displayName === 'string') {
      return schema.displayName.trim();
    }
    // Fall back to raw tool name
    return rawToolName;
  }, [execution, pendingApproval, rawToolName]);
  const isSystemTool = rawToolName.startsWith('p1_system_');
  const toolIcon = useMemo(() => {
    if (execution) {
      return resolveToolAppIcon(execution, pendingApproval);
    }
    if (pendingApproval?.tool) {
      const pendingExecution = {
        toolName: pendingApproval.tool.name,
        arguments: pendingApproval.tool.arguments,
      } as ToolExecutionRecord;
      return resolveToolAppIcon(pendingExecution, pendingApproval);
    }
    return null;
  }, [execution, pendingApproval]);
  const safeToolIcon = useMemo(() => sanitizeApprovalIconSrc(toolIcon), [toolIcon]);
  const explicitApprovalRequest =
    typeof approvalRequest === 'string' && approvalRequest.trim().length > 0
      ? approvalRequest.trim()
      : null;
  const proposalReason = useMemo(() => {
    if (explicitApprovalRequest) return explicitApprovalRequest;
    return resolvePendingApprovalRequest(pendingApproval);
  }, [explicitApprovalRequest, pendingApproval]);
  const fallbackToolReason = useMemo(() => {
    if (pendingApproval) {
      return resolvePendingToolReason(pendingApproval);
    }
    if (execution) {
      return resolveToolReason(execution);
    }
    return null;
  }, [execution, pendingApproval]);
  const executeToolsChildren = useMemo(() => {
    if (execution) {
      return buildExecuteToolsChildren(
        execution,
        0,
        execution.timestamp ?? pendingApproval?.createdAt ?? Date.now()
      );
    }
    if (pendingApproval?.tool) {
      return buildExecuteToolsChildren(
        {
          toolName: pendingApproval.tool.name,
          toolId: pendingApproval.tool.resolvedId ?? pendingApproval.tool.name,
          arguments: pendingApproval.tool.arguments,
          timestamp: pendingApproval.createdAt,
        } as unknown as ToolExecutionRecord,
        0,
        pendingApproval.createdAt
      );
    }
    return [] as ToolExecutionRecord[];
  }, [execution, pendingApproval]);
  const isExecuteToolsBatch = executeToolsChildren.length > 0;
  const [selectedExecuteToolsChildId, setSelectedExecuteToolsChildId] = useState<string | null>(
    null
  );
  useEffect(() => {
    if (!isExecuteToolsBatch) {
      setSelectedExecuteToolsChildId(null);
      return;
    }
    const stillExists = executeToolsChildren.some(
      child => child.id === selectedExecuteToolsChildId
    );
    if (!stillExists) {
      setSelectedExecuteToolsChildId(executeToolsChildren[0]?.id ?? null);
    }
  }, [executeToolsChildren, isExecuteToolsBatch, selectedExecuteToolsChildId]);
  const selectedExecuteToolsChild = useMemo(() => {
    if (!isExecuteToolsBatch) {
      return null;
    }
    return (
      executeToolsChildren.find(child => child.id === selectedExecuteToolsChildId) ??
      executeToolsChildren[0] ??
      null
    );
  }, [executeToolsChildren, isExecuteToolsBatch, selectedExecuteToolsChildId]);
  const selectedExecuteToolsChildHasFormattedView = selectedExecuteToolsChild
    ? hasFormattedView(selectedExecuteToolsChild)
    : false;
  const selectedExecuteToolsChildCurlCommand = useMemo(() => {
    if (!selectedExecuteToolsChild) {
      return null;
    }
    return generateCurlCommand(
      selectedExecuteToolsChild.toolName || 'tool',
      selectedExecuteToolsChild.arguments || {}
    );
  }, [selectedExecuteToolsChild]);
  const executeToolsHeaderLabel = isExecuteToolsBatch
    ? `${executeToolsChildren.length} tool${executeToolsChildren.length === 1 ? '' : 's'}`
    : null;
  const executeToolsHeaderIcons = useMemo(() => {
    if (!isExecuteToolsBatch) {
      return [];
    }
    return executeToolsChildren.slice(0, 5).map((childTool, childIdx) => {
      const childToolId = String(childTool.toolId || childTool.toolName || `tool-${childIdx}`);
      const glyph = resolveCoreToolPillGlyph(childToolId, 'h-3.5 w-3.5 shrink-0 text-white');
      const icon = resolveToolAppIcon(childTool, null) || deriveToolIcon(childToolId);
      return {
        key: `${childTool.id || childTool.toolName || childIdx}-${childIdx}`,
        glyph,
        icon,
      };
    });
  }, [executeToolsChildren, isExecuteToolsBatch]);
  const approvalButtonBase =
    'inline-flex flex-1 basis-0 min-w-0 items-center justify-center rounded-full px-4 py-2 text-[11px] font-semibold transition disabled:opacity-60';
  const secondaryFooterButtonClass =
    'rounded-full border border-slate-600/80 bg-slate-900/70 px-4 py-2 text-[11px] font-medium text-slate-100 transition hover:border-slate-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-50';
  const primaryFooterButtonClass =
    'rounded-full border border-cyan-300/30 bg-gradient-to-r from-cyan-300 via-sky-300 to-blue-300 px-4 py-2 text-[11px] font-semibold text-slate-950 shadow-[0_16px_30px_-20px_rgba(125,211,252,0.9)] transition hover:from-cyan-200 hover:via-sky-200 hover:to-blue-200 disabled:cursor-not-allowed disabled:opacity-50';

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
    () => generateCurlCommand(rawToolName, toolArguments),
    [rawToolName, toolArguments]
  );

  // Build "Tool: Action" label (e.g., "Browser: Navigate")
  const toolActionLabel = useMemo(() => {
    if (executeToolsHeaderLabel) {
      return executeToolsHeaderLabel;
    }
    const action = (toolArguments as Record<string, unknown>)?.action;
    const actionStr = typeof action === 'string' ? action : null;
    const formattedAction = actionStr
      ? actionStr.charAt(0).toUpperCase() + actionStr.slice(1).replace(/_/g, ' ')
      : null;
    return formattedAction ? `${toolDisplayName}: ${formattedAction}` : toolDisplayName;
  }, [executeToolsHeaderLabel, toolDisplayName, toolArguments]);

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
  const summaryText =
    proposalReason ??
    fallbackToolReason ??
    (!hasResult && !isApprovalMode
      ? 'Tool execution is in progress.'
      : execution?.isError
        ? 'The tool reported an error.'
        : 'Review the tool request and response.');
  const headerText = toolActionLabel;
  const headerDescription = isApprovalMode ? undefined : summaryText;
  const dialogId = pendingApproval?.id ?? execution?.id ?? null;

  useEscapeToClose(true, onClose, 100015);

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

  useEffect(() => {
    setViewMode(hasStreamPreview ? 'stream' : 'formatted');
  }, [dialogId, hasStreamPreview]);

  // Tabs for Request/Response with view mode toggle integrated
  const tabBar = (
    <div className="flex items-center justify-between border-b border-slate-700/40 px-3">
      {/* Tabs */}
      <div className="flex">
        <button
          type="button"
          onClick={() => setActiveTab('request')}
          className={`px-2 py-1.5 text-[10px] font-medium border-b-2 -mb-px transition-colors ${
            activeTab === 'request'
              ? 'border-sky-500 text-sky-400'
              : 'border-transparent text-slate-500 hover:text-slate-300'
          }`}
        >
          {t('common.toolDetail.tabs.request')}
        </button>
        {hasResult && (
          <button
            type="button"
            onClick={() => setActiveTab('response')}
            className={`px-2 py-1.5 text-[10px] font-medium border-b-2 -mb-px transition-colors ${
              activeTab === 'response'
                ? 'border-sky-500 text-sky-400'
                : 'border-transparent text-slate-500 hover:text-slate-300'
            }`}
          >
            {t('common.toolDetail.tabs.response')}
          </button>
        )}
      </div>
      {/* View mode icons and close button */}
      <div className="flex items-center gap-0.5">
        {hasStreamPreview && (
          <button
            type="button"
            onClick={() => setViewMode('stream')}
            title={t('common.toolDetail.viewModes.liveStream')}
            className={`p-1 rounded transition-colors ${
              viewMode === 'stream'
                ? 'bg-slate-700/50 text-sky-400'
                : 'text-slate-500 hover:text-slate-300 hover:bg-slate-700/30'
            }`}
          >
            <Image size={12} />
          </button>
        )}
        <button
          type="button"
          onClick={() => setViewMode('formatted')}
          title={t('common.toolDetail.viewModes.formatted')}
          className={`p-1 rounded transition-colors ${
            viewMode === 'formatted'
              ? 'bg-slate-700/50 text-sky-400'
              : 'text-slate-500 hover:text-slate-300 hover:bg-slate-700/30'
          }`}
        >
          <FileText size={12} />
        </button>
        <button
          type="button"
          onClick={() => setViewMode('curl')}
          title={t('common.toolDetail.viewModes.curl')}
          className={`p-1 rounded transition-colors ${
            viewMode === 'curl'
              ? 'bg-slate-700/50 text-sky-400'
              : 'text-slate-500 hover:text-slate-300 hover:bg-slate-700/30'
          }`}
        >
          <Code2 size={12} />
        </button>
      </div>
    </div>
  );

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[100015]">
      <button
        type="button"
        className="absolute inset-0 bg-slate-950/62 backdrop-blur-[3px] transition-opacity"
        aria-label={t('dialogs.closeDialog')}
        onClick={onClose}
      />
      <div className="relative flex h-full items-center justify-center px-3 py-4 sm:px-6 sm:py-8 pointer-events-none">
        <div className="pointer-events-auto">
          <AnchoredDialog
            isOpen={true}
            onClose={onClose}
            title={headerText}
            description={headerDescription}
            widthClassName="w-[min(92vw,40rem)]"
            compact={true}
            hideHeader={isApprovalMode}
            footer={
              isApprovalMode && onApprove && onReject ? (
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    className={`${approvalButtonBase} ${secondaryFooterButtonClass}`}
                    onClick={handleRejectClick}
                    disabled={isApproving || isRejecting}
                  >
                    {isRejecting ? 'Rejecting...' : secondaryActionLabel}
                  </button>
                  <button
                    type="button"
                    className={`${approvalButtonBase} ${primaryFooterButtonClass}`}
                    onClick={handleApproveClick}
                    disabled={isApproving || isRejecting}
                  >
                    {isApproving ? 'Approving...' : primaryActionLabel}
                  </button>
                </div>
              ) : null
            }
          >
            <div className="flex max-h-[80vh] flex-col">
              {isApprovalMode ? (
                <div className="mt-1">
                  <div className="relative pr-9">
                    <button
                      type="button"
                      className="absolute right-0 top-0 inline-flex h-7 w-7 items-center justify-center rounded-full border border-slate-700/80 bg-slate-900/85 text-slate-300 transition hover:border-slate-500 hover:text-white"
                      onClick={onClose}
                      aria-label={t('dialogs.closeDialog')}
                    >
                      <X className="h-4 w-4" />
                    </button>
                    <div className="dashboard-title text-sm font-semibold text-white">
                      <span className="inline-flex items-center gap-2">
                        {isExecuteToolsBatch ? (
                          <span className="flex -space-x-1.5">
                            {executeToolsHeaderIcons.map(icon => (
                              <span
                                key={icon.key}
                                className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-slate-700/70 bg-slate-900/90"
                              >
                                {icon.glyph ? (
                                  icon.glyph
                                ) : icon.icon ? (
                                  <ToolPillIcon src={icon.icon} className="rounded-sm" />
                                ) : null}
                              </span>
                            ))}
                            {executeToolsChildren.length > executeToolsHeaderIcons.length ? (
                              <span className="ml-2 inline-flex items-center text-[10px] text-slate-400">
                                +{executeToolsChildren.length - executeToolsHeaderIcons.length}
                              </span>
                            ) : null}
                          </span>
                        ) : safeToolIcon ? (
                          <img
                            src={safeToolIcon}
                            alt=""
                            className="h-3.5 w-3.5 shrink-0 rounded-sm object-contain"
                            loading="lazy"
                            referrerPolicy="no-referrer"
                          />
                        ) : null}
                        <span>{headerText}</span>
                      </span>
                    </div>
                  </div>
                  <div className="whitespace-pre-wrap text-[11px] leading-4 text-slate-300">
                    {summaryText}
                  </div>
                </div>
              ) : null}

              <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-700/50 bg-slate-950/40">
                {tabBar}
                <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3">
                  {activeTab === 'request' && (
                    <div>
                      {isExecuteToolsBatch && selectedExecuteToolsChild ? (
                        <div className="space-y-3">
                          <div className="-mx-1 overflow-x-auto px-1 pb-1">
                            <div className="flex w-max min-w-full flex-nowrap gap-2">
                              {executeToolsChildren.map(childTool => {
                                const isSelected = childTool.id === selectedExecuteToolsChild.id;
                                return (
                                  <div
                                    key={childTool.id}
                                    className={
                                      isSelected
                                        ? 'rounded-full ring-1 ring-sky-400/70 ring-offset-1 ring-offset-slate-950'
                                        : ''
                                    }
                                  >
                                    <ToolExecutionPill
                                      tool={childTool}
                                      toolIndex={0}
                                      onToolClick={() =>
                                        setSelectedExecuteToolsChildId(childTool.id)
                                      }
                                      maxLabelLength={40}
                                    />
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                          <div className="rounded-xl border border-slate-700/50 bg-slate-900/40 p-3">
                            <div className="mb-2 flex items-center gap-2 text-[11px] text-slate-300">
                              <span className="font-semibold">
                                {resolveToolDisplayName(selectedExecuteToolsChild, null) ??
                                  selectedExecuteToolsChild.toolName}
                              </span>
                              {resolveToolReason(selectedExecuteToolsChild) ? (
                                <span className="text-slate-500">
                                  {resolveToolReason(selectedExecuteToolsChild)}
                                </span>
                              ) : null}
                            </div>
                            {viewMode === 'curl' ? (
                              <pre className="rounded bg-slate-800/60 p-2 max-h-[40vh] overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed">
                                {selectedExecuteToolsChildCurlCommand ?? '{}'}
                              </pre>
                            ) : selectedExecuteToolsChildHasFormattedView ? (
                              <FormattedToolRequestAndResponse
                                execution={selectedExecuteToolsChild}
                                showResponse={false}
                                liveStreams={liveStreams}
                                resolveStreamById={resolveStreamById}
                                hideStreamPreview
                              />
                            ) : (
                              <pre className="rounded bg-slate-800/60 p-2 max-h-[40vh] overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed">
                                {selectedExecuteToolsChildCurlCommand ?? '{}'}
                              </pre>
                            )}
                          </div>
                        </div>
                      ) : viewMode === 'stream' && hasStreamPreview ? (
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
                          preferLiveStreamFrames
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
                        <pre className="rounded bg-slate-800/60 p-2 max-h-[40vh] overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed">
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
                        <div className="text-[10px] text-slate-500">
                          {t('common.toolDetail.preparingPreview')}
                        </div>
                      ) : hasArguments ? (
                        <pre className="rounded bg-slate-800/60 p-2 max-h-[40vh] overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed">
                          {memoizedCurlCommand}
                        </pre>
                      ) : (
                        <p className="text-[10px] text-slate-500 italic">
                          {t('common.toolDetail.noArguments')}
                        </p>
                      )}
                    </div>
                  )}

                  {activeTab === 'response' && hasResult ? (
                    <div className={execution?.isError ? 'text-rose-300' : ''}>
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
                          preferLiveStreamFrames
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
                        <pre className="rounded bg-slate-800/60 p-2 max-h-[40vh] overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed">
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
                        <div className="text-[10px] text-slate-500">
                          {t('common.toolDetail.preparingPreview')}
                        </div>
                      ) : (
                        <ResultContent execution={execution} result={toolResult} />
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </AnchoredDialog>
        </div>
      </div>
    </div>,
    document.body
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
          <div className="space-y-1 max-h-[35vh] overflow-auto">
            {textItems.map((item: any, idx: number) => (
              <pre
                key={idx}
                className="whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed"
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
        t('common.toolDetail.errorOccurred');
      return (
        <pre className="whitespace-pre-wrap text-[10px] font-mono text-rose-300 max-h-[35vh] overflow-auto leading-relaxed">
          {typeof errorText === 'string' ? errorText : JSON.stringify(errorText, null, 2)}
        </pre>
      );
    }
  }

  // Fallback to stringified result
  const displayText = typeof result === 'string' ? result : JSON.stringify(result, null, 2);

  return (
    <pre className="max-h-[35vh] overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed">
      {displayText}
    </pre>
  );
});

export const ToolDetailDialog = memo(ToolDetailDialogComponent);
ToolDetailDialog.displayName = 'ToolDetailDialog';

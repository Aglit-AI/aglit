import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useTypedTranslation } from '@/i18n';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';

import { memo, useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom';

import {
  LiveStream,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { Code2, FileText, Image } from 'lucide-react';

import { AnchoredDialog } from '../AnchoredDialog';
import { SecureImage } from '../shared/SecureMedia';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
  hasMeaningfulFormattedRequest,
} from './FormattedToolRequestAndResponse';
import { ToolLiveStreamPreview } from './live-stream/ToolLiveStreamPreview';
import {
  ToolBatchAvatarStack,
  ToolPresentationIcon,
} from './shared/ToolPresentationPrimitives';
import {
  buildExecuteToolsChildren,
  shouldHideToolExecutionPill,
} from './shared/toolExecutionPillUtils';
import {
  type ToolPresentationModel,
  useToolPresentationStore,
} from '../../stores/toolPresentationStore';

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
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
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
  const secondaryActionLabel = isManualApproval
    ? (manualActions[1]?.label ?? manualActions[0]?.label ?? 'Find alternative')
    : t('common.toolDetail.approval.reject');

  const buildExecutionFromPendingApproval = useToolPresentationStore(
    (state: {
      buildExecutionFromPendingApproval: (
        pendingApproval: SessionPausedAction | null | undefined
      ) => ToolExecutionRecord | null;
    }) => state.buildExecutionFromPendingApproval
  );
  const resolvePresentation = useToolPresentationStore(
    (state: {
      resolvePresentation: (params: {
        execution?: ToolExecutionRecord | null;
        pendingApproval?: SessionPausedAction | null;
      }) => ToolPresentationModel;
    }) => state.resolvePresentation
  );
  const previewExecution = useMemo(
    () => execution ?? buildExecutionFromPendingApproval(pendingApproval),
    [execution, buildExecutionFromPendingApproval, pendingApproval]
  );
  const rootPresentation = useMemo(
    () =>
      resolvePresentation({
        execution: previewExecution,
        pendingApproval,
      }),
    [resolvePresentation, previewExecution, pendingApproval]
  );
  const explicitApprovalRequest =
    typeof approvalRequest === 'string' && approvalRequest.trim().length > 0
      ? approvalRequest.trim()
      : null;
  const proposalReason = useMemo(() => {
    if (explicitApprovalRequest) return explicitApprovalRequest;
    return rootPresentation.approvalRequest;
  }, [explicitApprovalRequest, rootPresentation.approvalRequest]);
  const fallbackToolReason = rootPresentation.reason;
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
          metadata: {
            ...(pendingApproval.tool.metadata ?? {}),
            agentId: pendingApproval.agentId,
            sessionId: pendingApproval.sessionId ?? null,
          },
          timestamp: pendingApproval.createdAt,
        } as unknown as ToolExecutionRecord,
        0,
        pendingApproval.createdAt
      );
    }
    return [] as ToolExecutionRecord[];
  }, [execution, pendingApproval]);
  const visibleExecuteToolsChildren = useMemo(
    () => executeToolsChildren.filter(child => !shouldHideToolExecutionPill(child)),
    [executeToolsChildren]
  );
  const hasVisibleExecuteToolsChildren = visibleExecuteToolsChildren.length > 0;
  const isExecuteToolsBatch = visibleExecuteToolsChildren.length > 1;
  const [selectedExecuteToolsChildId, setSelectedExecuteToolsChildId] = useState<string | null>(
    null
  );
  useEffect(() => {
    if (!isExecuteToolsBatch) {
      setSelectedExecuteToolsChildId(null);
      return;
    }
    const stillExists = visibleExecuteToolsChildren.some(
      child => child.id === selectedExecuteToolsChildId
    );
    if (!stillExists) {
      setSelectedExecuteToolsChildId(visibleExecuteToolsChildren[0]?.id ?? null);
    }
  }, [visibleExecuteToolsChildren, isExecuteToolsBatch, selectedExecuteToolsChildId]);
  const selectedExecuteToolsChild = useMemo(() => {
    if (!hasVisibleExecuteToolsChildren) {
      return null;
    }
    return (
      visibleExecuteToolsChildren.find(child => child.id === selectedExecuteToolsChildId) ??
      visibleExecuteToolsChildren[0] ??
      null
    );
  }, [visibleExecuteToolsChildren, hasVisibleExecuteToolsChildren, selectedExecuteToolsChildId]);
  const detailExecution = hasVisibleExecuteToolsChildren
    ? (selectedExecuteToolsChild ?? previewExecution)
    : previewExecution;
  const detailPresentation = useMemo(
    () =>
      resolvePresentation({
        execution: detailExecution,
      }),
    [detailExecution, resolvePresentation]
  );
  const presentation = isExecuteToolsBatch ? rootPresentation : detailPresentation;
  const rawToolName = presentation.rawToolName;
  const isSystemTool = rawToolName.startsWith('p1_system_');
  const toolIcon = presentation.icon;
  const headerToolGlyph = presentation.glyph;
  const primaryActionLabel = isExecuteToolsBatch
    ? 'Approve All'
    : isManualApproval
      ? (manualActions[0]?.label ?? 'Done')
      : t('common.toolDetail.approval.approve');
  const executeToolsHeaderLabel = isExecuteToolsBatch
    ? `${visibleExecuteToolsChildren.length} tool${visibleExecuteToolsChildren.length === 1 ? '' : 's'}`
    : null;
  const executeToolsHeaderIcons = useMemo(() => {
    if (!isExecuteToolsBatch) {
      return [];
    }
    return visibleExecuteToolsChildren.slice(0, 5).map((childTool, childIdx) => {
      const childPresentation = resolvePresentation({ execution: childTool });
      return {
        key: `${childTool.id || childTool.toolName || childIdx}-${childIdx}`,
        glyph: childPresentation.glyph,
        icon: childPresentation.icon,
      };
    });
  }, [visibleExecuteToolsChildren, isExecuteToolsBatch, resolvePresentation]);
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

  const showFormattedRequest = previewExecution ? hasFormattedView(previewExecution) : false;
  const detailHasMeaningfulRequestContent = detailExecution
    ? hasMeaningfulFormattedRequest(detailExecution)
    : false;
  const detailToolArguments = detailExecution?.arguments || {};
  const detailHasArguments = Object.keys(detailToolArguments).length > 0;
  const detailCurlCommand = useMemo(
    () => generateCurlCommand(detailPresentation.rawToolName, detailToolArguments),
    [detailPresentation.rawToolName, detailToolArguments]
  );

  const toolActionLabel = useMemo(() => {
    if (executeToolsHeaderLabel) {
      return executeToolsHeaderLabel;
    }
    return detailPresentation.actionTitle;
  }, [executeToolsHeaderLabel, detailPresentation.actionTitle]);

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
  const hasRequestTab =
    isExecuteToolsBatch ||
    hasStreamPreview ||
    detailHasMeaningfulRequestContent ||
    (developerModeEnabled && detailHasArguments);
  const hasDetailsPanel = hasRequestTab || hasResult;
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
  const headerDescription = isApprovalMode
    ? (proposalReason ?? fallbackToolReason ?? undefined)
    : summaryText;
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
      detailHasMeaningfulRequestContent &&
      detailExecution
    ) {
      setFormattedTabsReady(prev => ({ ...prev, request: true }));
    }
  }, [
    formattedTabsReady.request,
    activeTab,
    viewMode,
    detailHasMeaningfulRequestContent,
    detailExecution,
  ]);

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
    if (!developerModeEnabled && viewMode === 'curl') {
      setViewMode(hasStreamPreview ? 'stream' : 'formatted');
    }
  }, [developerModeEnabled, hasStreamPreview, viewMode]);

  useEffect(() => {
    setViewMode(hasStreamPreview ? 'stream' : 'formatted');
  }, [dialogId, hasStreamPreview]);

  useEffect(() => {
    if (!hasRequestTab && activeTab === 'request' && hasResult) {
      setActiveTab('response');
      return;
    }
    if (!hasResult && activeTab === 'response' && hasRequestTab) {
      setActiveTab('request');
    }
  }, [activeTab, hasRequestTab, hasResult]);

  // Tabs for Request/Response with view mode toggle integrated
  const tabBar = (
    <div className="flex items-center justify-between border-b border-slate-700/40 px-3">
      {/* Tabs */}
      <div className="flex">
        {hasRequestTab && (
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
        )}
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
        {developerModeEnabled && (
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
        )}
      </div>
    </div>
  );
  const headerTitle = (
    <span className="inline-flex items-center gap-2">
      {isExecuteToolsBatch ? (
        <ToolBatchAvatarStack
          items={executeToolsHeaderIcons.map(icon => ({
            key: icon.key,
            presentation: { glyph: icon.glyph, icon: icon.icon },
          }))}
          totalCount={visibleExecuteToolsChildren.length}
          avatarClassName="inline-flex h-5 w-5 items-center justify-center rounded-full border border-slate-700/70 bg-slate-900/90"
          overflowClassName="ml-2 inline-flex items-center text-[10px] text-slate-400"
        />
      ) : headerToolGlyph || toolIcon ? (
        <ToolPresentationIcon
          presentation={{ glyph: headerToolGlyph, icon: toolIcon }}
          iconClassName="rounded-sm"
        />
      ) : null}
      <span>{headerText}</span>
    </span>
  );
  const batchHeaderTabs = isExecuteToolsBatch ? (
    <div className="-mx-1 overflow-x-auto px-1 pb-1">
      <div className="flex w-max min-w-full gap-2">
        {visibleExecuteToolsChildren.map(childTool => {
          const childPresentation = resolvePresentation({ execution: childTool });
          const isSelected = childTool.id === selectedExecuteToolsChild?.id;
          return (
            <button
              key={childTool.id ?? childTool.toolName}
              type="button"
              onClick={() => setSelectedExecuteToolsChildId(childTool.id ?? null)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                isSelected
                  ? 'border-sky-400/70 bg-sky-500/12 text-sky-100'
                  : 'border-slate-700/70 bg-slate-900/80 text-slate-300 hover:border-slate-500 hover:text-white'
              }`}
              title={childPresentation.actionTitle}
            >
              <ToolPresentationIcon
                presentation={childPresentation}
                iconClassName="rounded-sm"
              />
              <span className="whitespace-nowrap">{childPresentation.actionTitle}</span>
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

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
            title={headerTitle}
            description={headerDescription}
            headerExtra={batchHeaderTabs}
            widthClassName="w-[min(92vw,40rem)]"
            compact={true}
            uniformSurface={true}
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
              {hasDetailsPanel && (
                <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-700/50 bg-slate-950/55">
                  {tabBar}
                  <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3">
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
                        ) : developerModeEnabled && viewMode === 'curl' ? (
                          <pre className="rounded bg-slate-800/60 p-2 max-h-[40vh] overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed">
                            {detailCurlCommand}
                          </pre>
                        ) : detailHasMeaningfulRequestContent &&
                          detailExecution &&
                          formattedTabsReady.request ? (
                          <FormattedToolRequestAndResponse
                            execution={detailExecution}
                            showResponse={false}
                            liveStreams={liveStreams}
                            resolveStreamById={resolveStreamById}
                            hideStreamPreview
                          />
                        ) : detailHasMeaningfulRequestContent && detailExecution ? (
                          <div className="text-[10px] text-slate-500">
                            {t('common.toolDetail.preparingPreview')}
                          </div>
                        ) : developerModeEnabled && detailHasArguments ? (
                          <pre className="rounded bg-slate-800/60 p-2 max-h-[40vh] overflow-auto whitespace-pre-wrap text-[10px] font-mono text-slate-300 leading-relaxed">
                            {detailCurlCommand}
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
                        ) : developerModeEnabled && viewMode === 'curl' ? (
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
              )}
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

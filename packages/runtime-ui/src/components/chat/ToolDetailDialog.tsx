import { ToolPreviewBodyProvider } from './tools/components/ToolPreviewHeader';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useTypedTranslation } from '@/i18n';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';

import { type ReactNode, memo, useContext, useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom';

import {
  LiveStream,
  SessionPausedAction,
  ToolExecutionRecord,
  isNativeApprovalPausedAction,
} from '@aglit-ai/types';
import { Code2, FileText, Image } from 'lucide-react';

import { useLiveStreamStore } from '../../stores/liveStreamStore';
import {
  type ToolPresentationModel,
  useToolPresentationStore,
} from '../../stores/toolPresentationStore';
import { AnchoredDialog } from '../AnchoredDialog';
import { Dialog } from '../Dialog';
import { OverlayLayerContext } from '../overlayLayer';
import { ExpandableSecureImage } from '../shared/ExpandableSecureMedia';
import { ApprovalRequestFallback, hasApprovalRequestFallback } from './ApprovalRequestFallback';
import { isStandardVisualAction } from './tool-previews/StandardVisualActionPreview';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
  hasMeaningfulFormattedRequest,
  isSystemPromptRequest,
} from './FormattedToolRequestAndResponse';
import { ToolLiveStreamPreview } from './live-stream/ToolLiveStreamPreview';
import { isTerminalTranscriptPath } from './live-stream/terminalAssetPath';
import { isToolExecutionHiddenFromPill } from './shared/ToolExecutionPill';
import { ToolPillDisplay } from './shared/ToolPillDisplay';
import {
  buildExecuteToolsChildren,
  executeToolsChildRequiresApproval,
} from './shared/executeToolsModel';
import { resolveToolDetailExecution } from './shared/toolDetailExecution';
import { getNativeActionExecutions } from './shared/nativeActionExecutions';
import { StandardToolPreview } from './tool-previews/StandardToolPreview';
import { readableToolSummary } from './tool-previews/readable-tool-summary';
import { resolveToolPreviewFrame, resolveToolPreviewMetadata } from './utils/toolPreview';

interface ToolDetailDialogProps {
  approvalNavigation?: ReactNode;
  inlineApproval?: boolean;
  canDecide?: boolean;
  approvalContext?: ReactNode;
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
    /** Session ID hint for resolving the stream */
    streamSessionId?: string | null;
    /** Explicit terminal session/window identifier for live PTY previews */
    terminalSessionId?: string | null;
  } | null;
  /** Approval handlers */
  onApprove?: () => void;
  onReject?: (reason: string) => void;
  /** Loading states for approval actions */
  isApproving?: boolean;
  isRejecting?: boolean;
  /** Function to resolve asset paths to URLs */
  resolveAssetUrl?: (path: string) => string;
  /** Session ID hint for store-backed stream resolution */
  sessionId?: string | null;
  /** Optional initial tab override for visual previews/tests */
  initialTab?: TabType;
  /** Optional flag to skip deferred formatted tab mounting for static renders */
  forceFormattedTabsReady?: boolean;
  /** Optional: render inline instead of using a portal (useful for visual previews/tests) */
  renderInline?: boolean;
  /** Optional: allow clicks to pass through the backdrop outside the dialog panel */
  allowBackgroundInteraction?: boolean;
}

type TabType = 'request' | 'response';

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
    employeeId: process.env.AGLIT_EMPLOYEE_ID || 'root-agent',
    request: {
      jsonrpc: '2.0',
      id: requestId,
      params: {
        name: toolName,
        arguments: ${argsJson.replace(/[\\`$]/g, '\\$&')},
      },
      context: {
        employeeId: process.env.AGLIT_EMPLOYEE_ID || 'root-agent',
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
  approvalNavigation,
  inlineApproval = false,
  canDecide = true,
  approvalContext,
  execution: rawExecution,
  pendingApproval,
  onClose,
  approvalRequest,
  streamPreview,
  onApprove,
  onReject,
  isApproving = false,
  isRejecting = false,
  resolveAssetUrl,
  sessionId = null,
  initialTab,
  renderInline = false,
  allowBackgroundInteraction = false,
}: ToolDetailDialogProps): React.ReactElement | null {
  const parentZIndex = useContext(OverlayLayerContext);
  const overlayZIndex = Math.max(100015, parentZIndex + 1);
  const execution = useMemo(() => resolveToolDetailExecution(rawExecution), [rawExecution]);
  const { t } = useTypedTranslation();
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
  const [activeTab, setActiveTab] = useState<TabType>(
    () => initialTab ?? (execution?.result != null ? 'response' : 'request')
  );
  const [viewMode, setViewMode] = useState<'formatted' | 'curl' | 'stream'>('formatted');

  // Determine if we're showing an approval or a completed execution
  const isApprovalMode = Boolean(
    isNativeApprovalPausedAction(pendingApproval) && !execution?.result
  );
  const useApprovalDialog = Boolean(approvalNavigation || (isApprovalMode && onApprove && onReject));
  const [askingForRejection, setAskingForRejection] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const secondaryActionLabel = t('common.toolDetail.approval.reject');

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
      const nativeActions = getNativeActionExecutions(execution);
      if (nativeActions.length) return [execution, ...nativeActions];
      return buildExecuteToolsChildren(
        execution,
        0,
        execution.timestamp ?? pendingApproval?.createdAt ?? Date.now()
      );
    }
    if (pendingApproval?.tool) {
      const metadataRecord =
        pendingApproval.tool.metadata && typeof pendingApproval.tool.metadata === 'object'
          ? (pendingApproval.tool.metadata as Record<string, unknown>)
          : null;
      const pendingSessionId =
        typeof pendingApproval.sessionId === 'string' && pendingApproval.sessionId.trim().length > 0
          ? pendingApproval.sessionId.trim()
          : typeof metadataRecord?.sessionId === 'string' &&
              metadataRecord.sessionId.trim().length > 0
            ? metadataRecord.sessionId.trim()
            : null;
      const pendingResolvedToolId =
        typeof pendingApproval.tool.presentation?.resolvedToolId === 'string' &&
        pendingApproval.tool.presentation.resolvedToolId.trim().length > 0
          ? pendingApproval.tool.presentation.resolvedToolId.trim()
          : pendingApproval.tool.name;
      return buildExecuteToolsChildren(
        {
          toolName: pendingApproval.tool.name,
          toolId: pendingResolvedToolId,
          presentation: pendingApproval.tool.presentation,
          arguments: pendingApproval.tool.arguments,
          metadata: {
            ...(pendingApproval.tool.metadata ?? {}),
            employeeId: pendingApproval.employeeId,
            ...(pendingSessionId ? { sessionId: pendingSessionId } : {}),
          },
          timestamp: pendingApproval.createdAt,
        } as unknown as ToolExecutionRecord,
        0,
        pendingApproval.createdAt
      );
    }
    return [] as ToolExecutionRecord[];
  }, [execution, pendingApproval]);
  const visibleExecuteToolsChildren = useMemo(() => {
    const nonHiddenChildren = executeToolsChildren.filter(
      child => !isToolExecutionHiddenFromPill(child)
    );
    if (!isApprovalMode) {
      return nonHiddenChildren;
    }
    const approvalRequiredChildren = nonHiddenChildren.filter(executeToolsChildRequiresApproval);
    return approvalRequiredChildren.length > 0 ? approvalRequiredChildren : nonHiddenChildren;
  }, [executeToolsChildren, isApprovalMode]);
  const hasVisibleExecuteToolsChildren = visibleExecuteToolsChildren.length > 0;
  const isExecuteToolsBatch = visibleExecuteToolsChildren.length > 1;
  const [selectedExecuteToolsChildId, setSelectedExecuteToolsChildId] = useState<string | null>(
    null
  );
  const selectedExecuteToolsChild = useMemo(() => {
    if (!hasVisibleExecuteToolsChildren) {
      return null;
    }
    if (!isExecuteToolsBatch) {
      return visibleExecuteToolsChildren[0] ?? null;
    }
    if (!selectedExecuteToolsChildId) {
      return visibleExecuteToolsChildren[0] ?? null;
    }
    return (
      visibleExecuteToolsChildren.find(child => child.id === selectedExecuteToolsChildId) ??
      visibleExecuteToolsChildren[0] ??
      null
    );
  }, [
    visibleExecuteToolsChildren,
    hasVisibleExecuteToolsChildren,
    isExecuteToolsBatch,
    selectedExecuteToolsChildId,
  ]);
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
  const primaryActionLabel = isExecuteToolsBatch
    ? 'Approve request'
    : t('common.toolDetail.approval.approve');
  const approvalButtonBase =
    'inline-flex flex-1 basis-0 min-w-0 items-center justify-center rounded-full px-4 py-2 text-[11px] font-semibold transition disabled:opacity-60';
  const secondaryFooterButtonClass =
    'rounded-full border border-neutral-300 bg-white px-4 py-2 text-[11px] font-medium text-neutral-800 transition hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50';
  const primaryFooterButtonClass =
    'rounded-full border border-neutral-950 bg-neutral-950 px-4 py-2 text-[11px] font-semibold text-white shadow-sm transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50';

  // Extract before/after frames from execution metadata
  // beforeFrame: state before tool executed (for Request tab)
  // afterFrame: state after tool executed (for Response tab)
  const { beforeFrame, afterFrame } = useMemo(() => {
    // Check result._meta first (where tool execution interceptor stores frames)
    const resultMeta = detailExecution?.result?._meta as Record<string, any> | undefined;
    // Also check execution-level _meta
    const execMeta = (detailExecution as Record<string, any> | undefined)?._meta as
      | Record<string, any>
      | undefined;
    // Check execution.metadata as well
    const execMetadata = detailExecution?.metadata as Record<string, any> | undefined;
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
  }, [detailExecution, pendingApproval]);

  const previewExecutionArgs =
    previewExecution?.arguments && typeof previewExecution.arguments === 'object'
      ? (previewExecution.arguments as Record<string, unknown>)
      : null;
  const previewAction =
    typeof previewExecutionArgs?.action === 'string'
      ? previewExecutionArgs.action.trim().toLowerCase()
      : null;
  const isChatSessionRetrieval =
    (rawToolName === 'p1_chat' && previewAction === 'get') || rawToolName === 'p1_chat_get';

  // Check if stream preview is available. Session retrieval is data-only; session-scoped
  // image metadata belongs to the retrieved chat and must not become this tool's preview.
  const allowStreamPreview = !(isApprovalMode && isSystemTool) && !isChatSessionRetrieval;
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
    if (streamPreview?.frameSrc) return streamPreview.frameSrc;
    if (beforeFrame?.path) {
      return resolveAssetUrl ? resolveAssetUrl(beforeFrame.path) : beforeFrame.path;
    }
    return null;
  }, [afterFrame?.path, beforeFrame?.path, streamPreview?.frameSrc, resolveAssetUrl]);

  const detailHasMeaningfulRequestContent = detailExecution
    ? hasMeaningfulFormattedRequest(detailExecution)
    : false;
  const detailToolArguments = detailExecution?.arguments || {};
  const detailHasArguments = Object.keys(detailToolArguments).length > 0;
  const detailHasVisibleArguments = hasApprovalRequestFallback(detailToolArguments);
  const isExecuteToolsDialog =
    (typeof previewExecutionArgs?.action === 'string' &&
      previewExecutionArgs.action.trim().toLowerCase() === 'execute_tools') ||
    hasVisibleExecuteToolsChildren;
  const detailHasRenderableRequestContent =
    isExecuteToolsDialog && !detailHasArguments ? false : detailHasMeaningfulRequestContent;
  const isNativeComputerApproval = isApprovalMode &&
    ['p1_computer_use', 'p1_codex_computer'].includes(detailPresentation.rawToolName);
  const showApprovalRequestFallback =
    isApprovalMode &&
    ((isNativeComputerApproval && !isSystemPromptRequest(detailExecution)) || !detailHasRenderableRequestContent);
  const isVisualRequest = isStandardVisualAction(
    detailPresentation.rawToolName,
    detailToolArguments.action,
    detailExecution?.metadata
  );
  const isTerminalTool =
    detailPresentation.rawToolName === 'p1_terminal' ||
    detailPresentation.rawToolName.startsWith('p1_terminal_');
  const preferredRequestViewMode = useMemo<'formatted' | 'stream'>(() => {
    if (isTerminalTool) {
      return 'formatted';
    }
    if (isApprovalMode && !isNativeComputerApproval && isVisualRequest && hasStreamPreview) {
      return 'stream';
    }
    if (isApprovalMode && (detailHasRenderableRequestContent || showApprovalRequestFallback)) {
      return 'formatted';
    }
    return hasStreamPreview ? 'stream' : 'formatted';
  }, [
    detailHasRenderableRequestContent,
    hasStreamPreview,
    isApprovalMode,
    isNativeComputerApproval,
    isTerminalTool,
    isVisualRequest,
    showApprovalRequestFallback,
  ]);
  const detailCurlCommand = useMemo(
    () => generateCurlCommand(detailPresentation.rawToolName, detailToolArguments),
    [detailPresentation.rawToolName, detailToolArguments]
  );
  const memoizedRequestArgsJson = useMemo(
    () => (detailHasArguments ? JSON.stringify(detailToolArguments, null, 2) : null),
    [detailHasArguments, detailToolArguments]
  );
  const responseExecution = useMemo(() => {
    if (!hasVisibleExecuteToolsChildren) {
      return execution;
    }
    return selectedExecuteToolsChild?.result ? selectedExecuteToolsChild : null;
  }, [execution, hasVisibleExecuteToolsChildren, selectedExecuteToolsChild]);
  const showFormattedResponse = responseExecution ? hasFormattedView(responseExecution) : false;
  const showStructuredRequestFallback = detailHasVisibleArguments && !detailHasRenderableRequestContent;

  // Extract result for JSON view
  const toolResult = useMemo(() => {
    if (!responseExecution?.result) return null;
    const result = responseExecution.result;
    if (typeof result === 'object' && result !== null) {
      return result;
    }
    return { value: result };
  }, [responseExecution?.result]);

  const hasResult = !isApprovalMode && Boolean(toolResult);
  const hasRequestTab = (
    hasStreamPreview ||
    detailHasRenderableRequestContent ||
    showStructuredRequestFallback ||
    showApprovalRequestFallback ||
    (developerModeEnabled && detailHasArguments));
  const hasDetailsPanel = hasRequestTab || hasResult;
  const memoizedResultJson = useMemo(
    () => (toolResult ? JSON.stringify(toolResult, null, 2) : null),
    [toolResult]
  );
  const headerDescription = [presentation.displayName, presentation.operationLabel].filter(Boolean).join(' · ');
  const dialogId = pendingApproval?.id ?? execution?.id ?? null;
  const pendingMetadataRecord =
    pendingApproval?.tool?.metadata && typeof pendingApproval.tool.metadata === 'object'
      ? (pendingApproval.tool.metadata as Record<string, unknown>)
      : null;
  const derivedSessionId = useMemo(() => {
    const candidates: Array<unknown> = [
      sessionId,
      execution?.sessionId,
      execution?.metadata?.sessionId,
      pendingApproval?.sessionId,
      pendingMetadataRecord?.sessionId,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
    return null;
  }, [
    execution?.metadata?.sessionId,
    execution?.sessionId,
    pendingApproval?.sessionId,
    pendingMetadataRecord?.sessionId,
    sessionId,
  ]);
  const effectiveResolveStreamById = useMemo(() => {
    return (streamId: string): LiveStream | null => {
      const trimmed = streamId.trim();
      if (!trimmed) {
        return null;
      }
      const state = useLiveStreamStore.getState();
      if (derivedSessionId) {
        const sessionMatch = state.streams[derivedSessionId]?.[trimmed];
        if (sessionMatch) {
          return sessionMatch;
        }
      }
      for (const sessionStreams of Object.values(state.streams)) {
        const match = sessionStreams?.[trimmed];
        if (match) {
          return match;
        }
      }
      return null;
    };
  }, [derivedSessionId]);

  const detailSessionStreams = useLiveStreamStore(state =>
    derivedSessionId ? state.streams[derivedSessionId] : undefined
  );
  const detailPreviewStreamId = useMemo(() => {
    if (streamPreview?.streamId) return streamPreview.streamId;
    if (!detailExecution) return undefined;
    const framePaths = new Set([beforeFrame?.path, afterFrame?.path].filter(Boolean));
    const frameMatches = Object.values(detailSessionStreams ?? {}).filter(stream =>
      stream.frames?.some(frame => frame.type === 'visual' && framePaths.has(frame.path))
    );
    if (frameMatches.length === 1) return frameMatches[0].streamId;
    return resolveToolPreviewFrame({
      normalizedToolId: rawToolName,
      args: detailExecution.arguments ?? {},
      metadata: resolveToolPreviewMetadata(detailExecution),
      executionId: detailExecution.id,
      streams: Object.values(detailSessionStreams ?? {}),
      resolveStreamById: effectiveResolveStreamById,
    })?.streamId;
  }, [afterFrame?.path, beforeFrame?.path, detailExecution, detailSessionStreams, effectiveResolveStreamById, rawToolName, streamPreview?.streamId]);

  useEscapeToClose(!useApprovalDialog && !inlineApproval, onClose, overlayZIndex);

  const handleApproveClick = () => {
    if (isApproving || isRejecting) {
      return;
    }
    onApprove?.();
  };

  const handleRejectClick = () => {
    if (isApproving || isRejecting) {
      return;
    }
    setAskingForRejection(true);
  };

  useEffect(() => {
    if (!allowStreamPreview && viewMode === 'stream') {
      setViewMode('formatted');
    }
  }, [allowStreamPreview, viewMode]);

  useEffect(() => {
    if ((!developerModeEnabled || isNativeComputerApproval) && viewMode === 'curl') {
      setViewMode(preferredRequestViewMode);
    }
  }, [developerModeEnabled, isNativeComputerApproval, preferredRequestViewMode, viewMode]);

  const preferredResponseViewMode =
    hasResult &&
    (!afterFrameSrc || isTerminalTranscriptPath(afterFrameSrc)) &&
    responseExecution?.metadata?.isExecuting !== true
      ? 'formatted'
      : preferredRequestViewMode;
  useEffect(() => {
    setViewMode(activeTab === 'response' ? preferredResponseViewMode : preferredRequestViewMode);
  }, [dialogId, activeTab, preferredRequestViewMode, preferredResponseViewMode]);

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
    <div className="flex items-center justify-between border-b border-neutral-200 px-3">
      {/* Tabs */}
      <div className="flex">
        {hasRequestTab && (
          <button
            type="button"
            onClick={() => setActiveTab('request')}
            className={`px-2 py-1.5 text-[10px] font-medium border-b-2 -mb-px transition-colors ${
              activeTab === 'request'
                ? 'border-neutral-950 text-neutral-950'
                : 'border-transparent text-neutral-500 hover:text-neutral-800'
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
                ? 'border-neutral-950 text-neutral-950'
                : 'border-transparent text-neutral-500 hover:text-neutral-800'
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
                ? 'bg-neutral-100 text-neutral-950'
                : 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800'
            }`}
          >
            <Image size={12} />
          </button>
        )}
        {(hasStreamPreview || developerModeEnabled) && <button
          type="button"
          onClick={() => setViewMode('formatted')}
          title={t('common.toolDetail.viewModes.formatted')}
          className={`p-1 rounded transition-colors ${
            viewMode === 'formatted'
              ? 'bg-neutral-100 text-neutral-950'
              : 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800'
          }`}
        >
          <FileText size={12} />
        </button>}
        {developerModeEnabled && !isNativeComputerApproval && (
          <button
            type="button"
            onClick={() => setViewMode('curl')}
            title={t('common.toolDetail.viewModes.curl')}
            className={`p-1 rounded transition-colors ${
              viewMode === 'curl'
                ? 'bg-neutral-100 text-neutral-950'
                : 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800'
            }`}
          >
            <Code2 size={12} />
          </button>
        )}
      </div>
    </div>
  );
  const headerToolExecution = isExecuteToolsBatch ? previewExecution : detailExecution;
  const headerTitle = (
    <span className="inline-flex max-w-full min-w-0 flex-col items-start gap-1.5 whitespace-normal">
      {approvalContext && <span className="break-words text-sm font-semibold text-neutral-950">{approvalContext}</span>}
      <span className="inline-flex items-center gap-2 min-w-0">
        {headerToolExecution ? (
          <ToolPillDisplay
            tool={headerToolExecution}
            pendingToolApproval={isExecuteToolsBatch ? null : pendingApproval}
            executeToolsChildren={isApprovalMode ? undefined : visibleExecuteToolsChildren}
            maxLabelLength={96}
          />
        ) : null}
      </span>
    </span>
  );
  const batchHeaderTabs = isExecuteToolsBatch && isApprovalMode ? (
    <label className="mt-2 block text-xs text-neutral-600">
      Requested actions
      <select value={selectedExecuteToolsChild?.id ?? ''}
        onChange={event => setSelectedExecuteToolsChildId(event.target.value)}
        className="mt-1 block w-full rounded-lg border border-neutral-300 bg-white px-2 py-1.5 text-sm text-neutral-950">
        {visibleExecuteToolsChildren.map(child => (
          <option key={child.id} value={child.id}>{child.metadata?.source === 'open_automation'
            ? `Native action: ${String(child.metadata.nativeTool ?? 'device action')}${child.isError ? ' (failed)' : ''}`
            : resolvePresentation({ execution: child }).actionTitle}</option>
        ))}
      </select>
    </label>
  ) : isExecuteToolsBatch ? (
    <div className="-mx-1 overflow-x-auto px-1 pb-1">
      <div className="flex w-max min-w-full gap-2">
        {visibleExecuteToolsChildren.map(childTool => {
          const isSelected = childTool.id === selectedExecuteToolsChild?.id;
          return (
            <button
              key={childTool.id ?? childTool.toolName}
              type="button"
              onClick={() => setSelectedExecuteToolsChildId(childTool.id ?? null)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                isSelected
                  ? 'border-neutral-950 bg-neutral-950 text-white'
                  : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-400 hover:text-neutral-950'
              }`}
              title={resolvePresentation({ execution: childTool }).actionTitle}
            >
              {childTool.metadata?.source === 'open_automation' ? (
                <span>{String(childTool.metadata.nativeTool ?? 'Device action').replaceAll('_', ' ')}{childTool.isError ? ' (failed)' : ''}</span>
              ) : <ToolPillDisplay tool={childTool} maxLabelLength={56} />}
            </button>
          );
        })}
      </div>
    </div>
  ) : null;
  const rawApprovalImage =
    (typeof pendingApproval?.approvalImage === 'string' && pendingApproval.approvalImage.trim()) ||
    (typeof pendingApproval?.tool?.arguments?.x_aglit_ai_tool_approval_image === 'string'
      ? pendingApproval.tool.arguments.x_aglit_ai_tool_approval_image.trim()
      : '');
  const approvalImageSrc = rawApprovalImage
    ? resolveAssetUrl
      ? resolveAssetUrl(rawApprovalImage)
      : rawApprovalImage
    : null;

  const footer =
    isApprovalMode && onApprove && onReject ? askingForRejection ? (
      <form className="space-y-2" onSubmit={event => {
        event.preventDefault();
        if (canDecide && !isApproving && !isRejecting) onReject(rejectionReason.trim());
      }}>
        <label className="block text-sm text-neutral-800">Rejection reason (optional)
          <textarea rows={3} maxLength={2000} value={rejectionReason} autoFocus
            disabled={isRejecting} onChange={event => setRejectionReason(event.target.value)}
            className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-base text-neutral-950" />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className={secondaryFooterButtonClass} disabled={isRejecting}
            onClick={() => { setAskingForRejection(false); setRejectionReason(''); }}>Cancel</button>
          <button type="submit" className={primaryFooterButtonClass} disabled={!canDecide || isApproving || isRejecting}>
            {isRejecting ? 'Rejecting…' : 'Confirm rejection'}
          </button>
        </div>
      </form>
    ) : (
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          className={`${approvalButtonBase} ${secondaryFooterButtonClass}`}
          data-testid="tool-approval-reject-button"
          onClick={handleRejectClick}
          disabled={!canDecide || isApproving || isRejecting}
        >
          {isRejecting ? 'Rejecting...' : secondaryActionLabel}
        </button>
        <button
          type="button"
          className={`${approvalButtonBase} ${primaryFooterButtonClass}`}
          data-testid="tool-approval-approve-button"
          onClick={handleApproveClick}
          disabled={!canDecide || isApproving || isRejecting}
        >
          {isApproving ? 'Approving...' : primaryActionLabel}
        </button>
      </div>
    ) : null;
  const body = (
    <div className={`flex min-h-0 flex-col ${useApprovalDialog || inlineApproval ? '' : 'h-full'}`}>
      {isApprovalMode && approvalImageSrc ? (
        <div className="mt-2 shrink-0 overflow-hidden rounded-xl border border-neutral-200 bg-black">
          <ExpandableSecureImage
            src={approvalImageSrc}
            alt="Approval context"
            dialogTitle="Approval context"
            className="max-h-[28vh] w-full object-contain"
            loading="eager"
          />
        </div>
      ) : null}
      {hasDetailsPanel && (
        <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/70 bg-transparent text-foreground">
          {tabBar}
          <div
            className={`min-h-0 overflow-y-auto px-3 py-2 ${isApprovalMode ? '' : 'flex-1 [&_.h-36]:h-[40vh] [&_.max-h-36]:max-h-[40vh]'}`}
            style={{ WebkitTouchCallout: 'none' }}
            onContextMenu={event => event.preventDefault()}
            data-tool-detail-artifact-content
          >
            {activeTab === 'request' && (
              <div className="pr-1">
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
                    streamId={detailPreviewStreamId}
                    streamSessionId={streamPreview?.streamSessionId ?? derivedSessionId}
                    terminalSessionId={streamPreview?.terminalSessionId}
                    resolveStreamById={effectiveResolveStreamById}
                    resolveAssetUrl={resolveAssetUrl}
                    preferLiveStreamFrames
                    emptyLabel={t('common.toolDetail.stream.beforeFrameEmpty')}
                    emptyFallback={isApprovalMode ? (
                      <ApprovalRequestFallback args={detailToolArguments} reason={proposalReason ?? fallbackToolReason} nativeComputer={isNativeComputerApproval} actionLabel={detailPresentation.operationLabel} previewUnavailable />
                    ) : undefined}
                    hideHeader
                  />
                ) : viewMode === 'stream' && beforeFrameSrc ? (
                  <div className="relative w-full">
                    <ExpandableSecureImage
                      src={beforeFrameSrc}
                      alt={t('common.toolDetail.stream.before')}
                      dialogTitle={t('common.toolDetail.stream.before')}
                      className="w-full max-h-[40vh] rounded bg-black object-contain"
                      loading="lazy"
                    />
                  </div>
                ) : developerModeEnabled && !isNativeComputerApproval && viewMode === 'curl' ? (
                  <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap rounded bg-neutral-100 p-2 font-mono text-[10px] leading-relaxed text-neutral-700">
                    {detailCurlCommand}
                  </pre>
                ) : showApprovalRequestFallback || showStructuredRequestFallback ? (
                  <ApprovalRequestFallback
                    args={detailToolArguments}
                    reason={proposalReason ?? fallbackToolReason}
                    nativeComputer={isNativeComputerApproval} actionLabel={detailPresentation.operationLabel}
                  />
                ) : detailHasRenderableRequestContent && detailExecution ? (
                  <FormattedToolRequestAndResponse
                    execution={detailExecution}
                    showHeader={false}
                    showResponse={false}
                    sessionId={derivedSessionId}
                    showApprovalFallback={isApprovalMode}
                  />
                ) : detailHasArguments ? (
                  developerModeEnabled ? (
                    <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap rounded bg-neutral-100 p-2 font-mono text-[10px] leading-relaxed text-neutral-700">
                      {memoizedRequestArgsJson ?? '{}'}
                    </pre>
                  ) : null
                ) : (
                  <p className="text-[10px] italic text-neutral-500">
                    {t('common.toolDetail.noArguments')}
                  </p>
                )}
              </div>
            )}

            {activeTab === 'response' && hasResult ? (
              <div className={`pr-1 ${execution?.isError ? 'text-rose-700' : ''}`}>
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
                    streamId={detailPreviewStreamId}
                    streamSessionId={streamPreview?.streamSessionId ?? derivedSessionId}
                    terminalSessionId={streamPreview?.terminalSessionId}
                    resolveStreamById={effectiveResolveStreamById}
                    resolveAssetUrl={resolveAssetUrl}
                    preferLiveStreamFrames
                    emptyLabel={t('common.toolDetail.stream.afterFrameEmpty')}
                    hideHeader
                  />
                ) : viewMode === 'stream' && afterFrameSrc ? (
                  <div className="relative w-full">
                    <ExpandableSecureImage
                      src={afterFrameSrc}
                      alt={t('common.toolDetail.stream.after')}
                      dialogTitle={t('common.toolDetail.stream.after')}
                      className="w-full max-h-[40vh] rounded bg-black object-contain"
                      loading="lazy"
                    />
                  </div>
                ) : developerModeEnabled && viewMode === 'curl' ? (
                  <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap rounded bg-neutral-100 p-2 font-mono text-[10px] leading-relaxed text-neutral-700">
                    {memoizedResultJson ?? '{}'}
                  </pre>
                ) : showFormattedResponse && responseExecution ? (
                  <FormattedToolRequestAndResponse
                    execution={responseExecution}
                    showHeader={false}
                    showResponse={true}
                    sessionId={derivedSessionId}
                  />
                ) : (
                  <ResultContent
                    execution={responseExecution ?? execution}
                    result={toolResult}
                    showRawJson={developerModeEnabled}
                    fallbackTitle={detailPresentation.actionTitle}
                  />
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );

  if (inlineApproval) {
    return (
      <ToolPreviewBodyProvider value={true}>
        <div className="min-w-0 space-y-3">
          <div className="font-semibold">{headerTitle}</div>
          {batchHeaderTabs}
          {body}
          {footer}
        </div>
      </ToolPreviewBodyProvider>
    );
  }

  if (useApprovalDialog) {
    return (
      <ToolPreviewBodyProvider value={true}>
        <Dialog isOpen onClose={onClose} title={approvalNavigation ? 'Needs Attention' : headerTitle}
          showHeaderIcon={false} maxWidth="2xl" zIndex={overlayZIndex} fullScreenOnCompact
          footer={footer} footerClassName="px-4 py-3 sm:px-6" contentClassName="px-4 py-3 sm:px-6">
          <OverlayLayerContext.Provider value={overlayZIndex}>
            {approvalNavigation}
            {approvalNavigation ? <div className="mt-3 font-semibold">{headerTitle}</div> : null}
            {batchHeaderTabs}
            {body}
          </OverlayLayerContext.Provider>
        </Dialog>
      </ToolPreviewBodyProvider>
    );
  }

  const dialogContent = (
    <OverlayLayerContext.Provider value={overlayZIndex}>
    <ToolPreviewBodyProvider value={true}>
    <div
      style={{ zIndex: overlayZIndex }}
      className={`fixed inset-0 ${
        allowBackgroundInteraction ? 'pointer-events-none' : ''
      }`.trim()}
    >
      {allowBackgroundInteraction ? (
        <div
          className="pointer-events-none absolute inset-0 bg-black/65 backdrop-blur-[3px] transition-opacity"
          aria-hidden="true"
        />
      ) : (
        <button
          type="button"
          className="absolute inset-0 bg-black/65 backdrop-blur-[3px] transition-opacity"
          aria-label={t('dialogs.closeDialog')}
          onClick={onClose}
        />
      )}
      <div className="relative flex h-full items-center justify-center px-3 py-4 sm:px-6 sm:py-8 pointer-events-none">
        <div className="pointer-events-auto">
          <AnchoredDialog
            isOpen={true}
            onClose={onClose}
            title={headerTitle}
            description={isApprovalMode ? undefined : headerDescription}
            headerExtra={batchHeaderTabs}
            widthClassName={isApprovalMode ? 'w-[min(92vw,40rem)]' : 'w-[min(92vw,56rem)]'}
            className="flex max-h-[82vh] select-text flex-col bg-white text-neutral-950"
            bodyClassName="flex flex-1 min-h-0 flex-col overflow-hidden px-3 pb-3 pt-2"
            compact={true}
            uniformSurface={true}
            footer={footer}
          >
            {body}
          </AnchoredDialog>
        </div>
      </div>
    </div>
    </ToolPreviewBodyProvider>
    </OverlayLayerContext.Provider>
  );

  if (renderInline) {
    return dialogContent;
  }
  return ReactDOM.createPortal(dialogContent, document.body);
}

/**
 * Helper component to render result content with appropriate formatting
 * Memoized to prevent re-renders when parent re-renders with same result
 */
const ResultContent = memo(function ResultContent({
  execution,
  result,
  showRawJson,
  fallbackTitle,
}: {
  execution: ToolExecutionRecord | null;
  result: any;
  showRawJson: boolean;
  fallbackTitle: string;
}): React.ReactElement | null {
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
                className="whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-neutral-700"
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
        <pre className="whitespace-pre-wrap text-[10px] font-mono text-rose-700 max-h-[35vh] overflow-auto leading-relaxed">
          {typeof errorText === 'string'
            ? errorText
            : showRawJson
              ? JSON.stringify(errorText, null, 2)
              : t('common.toolDetail.errorOccurred')}
        </pre>
      );
    }
  }

  // Fallback to stringified result in developer mode only.
  if (typeof result === 'string') {
    return (
      <pre className="max-h-[35vh] overflow-auto whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-neutral-700">
        {result}
      </pre>
    );
  }
  if (!showRawJson) {
    return (
      <StandardToolPreview
        fallbackTitle={fallbackTitle}
        isError={Boolean(execution?.isError)}
        summary={
          readableToolSummary(result) ??
          (execution?.isError
            ? 'The action could not be completed. Open tool details for more information.'
            : 'The action completed successfully.')
        }
      />
    );
  }

  return (
    <pre className="max-h-[35vh] overflow-auto whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-neutral-700">
      {JSON.stringify(result, null, 2)}
    </pre>
  );
});

export const ToolDetailDialog = memo(ToolDetailDialogComponent);
ToolDetailDialog.displayName = 'ToolDetailDialog';

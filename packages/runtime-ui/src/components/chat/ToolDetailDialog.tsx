import { ToolPreviewBodyProvider } from './tools/components/ToolPreviewHeader';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useTypedTranslation } from '@/i18n';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';

import { type ReactNode, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import {
  LiveStream,
  SessionPausedAction,
  ToolExecutionRecord,
  buildEmployeeChatPath,
  isApprovalAssetInScope,
  isNativeApprovalPausedAction,
  readApprovalResource,
} from '@aglit-ai/types';
import { Code2, Maximize2 } from 'lucide-react';

import { useLiveStreamStore } from '../../stores/liveStreamStore';
import {
  type ToolPresentationModel,
  useToolPresentationStore,
} from '../../stores/toolPresentationStore';
import { AnchoredDialog } from '../AnchoredDialog';
import { Dialog } from '../Dialog';
import { NotificationChatTitleLink } from '../NotificationChatLink';
import { ExpandableSecureImage } from '../shared/ExpandableSecureMedia';
import { OverlayLayerContext } from '../overlayLayer';
import { primaryApprovalActionClass, secondaryApprovalActionClass } from '../approvalActionStyles';
import { ApprovalRequestFallback, hasApprovalRequestFallback } from './ApprovalRequestFallback';
import { ApprovalResourceAction, approvalContextActionClass } from './ApprovalResourceAction';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
  hasMeaningfulFormattedRequest,
  isSystemPromptRequest,
} from './FormattedToolRequestAndResponse';
import { StreamAuditDialog } from './dialog/StreamAuditDialog';
import { isToolExecutionHiddenFromPill } from './shared/ToolExecutionPill';
import { ToolPillDisplay } from './shared/ToolPillDisplay';
import {
  buildExecuteToolsChildren,
  executeToolsChildRequiresApproval,
} from './shared/executeToolsModel';
import { resolveToolDetailExecution } from './shared/toolDetailExecution';
import { getNativeActionExecutions, getNativeActionLabel } from './shared/nativeActionExecutions';
import { StandardToolPreview } from './tool-previews/StandardToolPreview';
import { readableToolSummary } from './tool-previews/readable-tool-summary';
import { resolveToolPreviewFrame, resolveToolPreviewMetadata } from './utils/toolPreview';
import { useVisibleFilePreviewExecution } from './useVisibleFilePreviewExecution';
import { getSessionFileActivityItems } from './live-stream/sessionFileActivityStream';

const toAuditTimestamp = (value: unknown): number | undefined => {
  const timestamp = typeof value === 'number' ? value
    : value instanceof Date ? value.getTime()
    : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? timestamp : undefined;
};

interface ToolDetailDialogProps {
  approvalNavigation?: ReactNode;
  approvalSecondaryAction?: ReactNode;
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
  /** Require a written reason before a rejection can be sent. */
  requireRejectionReason?: boolean;
  /** Changing this value opens the rejection form (for example from a swipe). */
  rejectRequestKey?: number;
  /** Loading states for approval actions */
  isApproving?: boolean;
  isRejecting?: boolean;
  /** Function to resolve asset paths to URLs */
  resolveAssetUrl?: (path: string) => string;
  /** Session ID hint for store-backed stream resolution */
  sessionId?: string | null;
  /** Explicit owner of the chat containing this execution. */
  employeeId?: string | null;
  deviceId?: string | null;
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
  approvalSecondaryAction,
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
  requireRejectionReason = false,
  rejectRequestKey = 0,
  isApproving = false,
  isRejecting = false,
  resolveAssetUrl,
  sessionId = null,
  employeeId = null,
  deviceId = null,
  initialTab,
  renderInline = false,
  allowBackgroundInteraction = false,
}: ToolDetailDialogProps): React.ReactElement | null {
  const parentZIndex = useContext(OverlayLayerContext);
  const overlayZIndex = Math.max(100015, parentZIndex + 1);
  const auditSourceExecution = useMemo(() => resolveToolDetailExecution(rawExecution) ?? {
    id: '', toolName: '', arguments: {},
  } as ToolExecutionRecord, [rawExecution]);
  const { previewRef: auditPreviewRef, execution: hydratedExecution } = useVisibleFilePreviewExecution(
    auditSourceExecution,
    sessionId ?? (typeof auditSourceExecution.sessionId === 'string' ? auditSourceExecution.sessionId : undefined),
    Boolean(rawExecution)
  );
  const execution = rawExecution ? hydratedExecution : null;
  const { t } = useTypedTranslation();
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
  const [activeTab, setActiveTab] = useState<TabType>(
    () => initialTab ?? (execution?.result != null ? 'response' : 'request')
  );
  const [viewMode, setViewMode] = useState<'formatted' | 'curl'>('formatted');
  const [auditOpen, setAuditOpen] = useState(false);

  // Determine if we're showing an approval or a completed execution
  const isApprovalMode = Boolean(
    isNativeApprovalPausedAction(pendingApproval) && !execution?.result
  );
  const useApprovalDialog = Boolean(approvalNavigation || (isApprovalMode && onApprove && onReject));
  const [askingForRejection, setAskingForRejection] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const secondaryActionLabel = t('common.toolDetail.approval.reject');
  useEffect(() => {
    if (rejectRequestKey > 0) setAskingForRejection(true);
  }, [rejectRequestKey]);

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
  const approvalQuestion = rootPresentation.approvalRequest ?? explicitApprovalRequest;
  const fallbackToolReason = rootPresentation.reason;
  const nativeActionHistory = useRef<{ id: string | undefined; actions: ToolExecutionRecord[] }>({
    id: undefined, actions: [],
  });
  const executeToolsChildren = useMemo(() => {
    if (nativeActionHistory.current.id !== execution?.id) {
      nativeActionHistory.current = { id: execution?.id, actions: [] };
    }
    if (execution) {
      // Compact refreshes and single-record hydration do not include sibling
      // receipts. Keep the actions already shown for this invocation.
      const nativeActions = [...new Map([
        ...nativeActionHistory.current.actions,
        ...getNativeActionExecutions(execution),
      ].map(child => [child.id, child])).values()];
      nativeActionHistory.current.actions = nativeActions;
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
  const actionStripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = actionStripRef.current;
    if (!strip) return;
    const onWheel = (event: WheelEvent) => {
      // Preserve native horizontal trackpad gestures and browser zoom.
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1);
      const next = Math.max(0, Math.min(strip.scrollWidth - strip.clientWidth, strip.scrollLeft + delta));
      if (next === strip.scrollLeft) return;
      strip.scrollLeft = next;
      event.preventDefault();
      event.stopPropagation();
    };
    strip.addEventListener('wheel', onWheel, { passive: false });
    return () => strip.removeEventListener('wheel', onWheel);
  }, [isExecuteToolsBatch, isApprovalMode]);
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
      detailExecution ? resolveToolPreviewMetadata(detailExecution) : undefined,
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
          'imageAssetUri',
        ] as const;
        for (const key of pathKeys) {
          const path = meta[key];
          if (typeof path === 'string' && path.trim()) {
            after = { path: path.trim(), timestamp: meta.timestamp ?? detailExecution?.timestamp };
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
  const approvalResource = isApprovalMode ? readApprovalResource(pendingApproval?.approvalResource) : undefined;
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
        return sessionMatch ?? null;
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
    if (!detailExecution) return undefined;
    if (rawToolName === 'p1_file' || rawToolName.startsWith('p1_file_')) {
      const args = detailExecution.arguments ?? {};
      const metadata = resolveToolPreviewMetadata(detailExecution);
      const filePath = [args.file_path, args.filePath, args.path, metadata?.filePath]
        .find(value => typeof value === 'string' && value.trim());
      if (typeof filePath === 'string') {
        const file = getSessionFileActivityItems(Object.values(detailSessionStreams ?? {}), derivedSessionId)
          .find(item => item.filePath === filePath.trim());
        if (file) return file.stream.streamId;
      }
    }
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
    })?.streamId ?? streamPreview?.streamId;
  }, [afterFrame?.path, beforeFrame?.path, detailExecution, detailSessionStreams, derivedSessionId, effectiveResolveStreamById, rawToolName, streamPreview?.streamId]);

  const rawApprovalImage =
    (typeof pendingApproval?.approvalImage === 'string' && pendingApproval.approvalImage.trim()) ||
    (typeof pendingApproval?.tool?.arguments?.x_aglit_ai_tool_approval_image === 'string'
      ? pendingApproval.tool.arguments.x_aglit_ai_tool_approval_image.trim()
      : '');
  const approvalFrame = useMemo(() => isApprovalMode && rawApprovalImage && employeeId && derivedSessionId &&
    isApprovalAssetInScope(rawApprovalImage, employeeId, derivedSessionId)
    ? { path: rawApprovalImage, timestamp: detailExecution?.timestamp } : null,
  [isApprovalMode, rawApprovalImage, employeeId, derivedSessionId, detailExecution?.timestamp]);
  const auditEvidence = activeTab === 'request' ? beforeFrame ?? approvalFrame : afterFrame;
  const auditStream = useMemo<LiveStream | null>(() => {
    if (!allowStreamPreview) return null;
    const existing = detailPreviewStreamId ? detailSessionStreams?.[detailPreviewStreamId] : null;
    if (existing?.frames?.length) {
      const metadata = detailExecution ? resolveToolPreviewMetadata(detailExecution) : undefined;
      return {
        ...existing,
        sessionId: existing.sessionId || derivedSessionId || '',
        employeeId: existing.employeeId ||
          (typeof metadata?.employeeId === 'string' ? metadata.employeeId : undefined) ||
          employeeId || '',
      };
    }
    if (!auditEvidence?.path || !/\.(png|jpe?g|webp|gif)(?:[?#]|$)/i.test(auditEvidence.path) || !detailExecution) return null;
    const timestamp = toAuditTimestamp(auditEvidence.timestamp ?? detailExecution.timestamp);
    if (timestamp === undefined) return null;
    // A saved result screenshot can outlive its target/stream record.
    return {
      streamId: `tool-audit-${detailExecution.id}`,
      appId: 'desktop',
      appName: 'Saved tool evidence',
      windowId: '',
      windowName: detailPresentation.actionTitle,
      sessionId: derivedSessionId ?? '',
      employeeId: employeeId || '',
      timestamp,
      status: 'ended',
      targetAvailability: 'unavailable',
      captureTransport: 'native-screenshot-frames',
      frames: [{ type: 'visual', path: auditEvidence.path, timestamp }],
    };
  }, [allowStreamPreview, auditEvidence, detailExecution, detailPresentation.actionTitle, detailPreviewStreamId, detailSessionStreams, derivedSessionId, employeeId]);
  const matchingAuditFrame = auditStream?.frames?.find(frame =>
    frame.type !== 'file' && frame.path === auditEvidence?.path
  );
  const auditTimestamp = toAuditTimestamp(matchingAuditFrame?.timestamp ?? (activeTab === 'request'
    ? beforeFrame?.timestamp ?? detailExecution?.timestamp
    : afterFrame?.timestamp ?? detailExecution?.timestamp));
  const auditCaption = auditTimestamp
    ? `${detailPresentation.actionTitle} · ${activeTab === 'request' ? 'Request' : 'Response'} · ${new Date(auditTimestamp).toLocaleString()}`
    : detailPresentation.actionTitle;

  useEscapeToClose(!useApprovalDialog && !inlineApproval && !auditOpen, onClose, overlayZIndex);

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
    setViewMode('formatted');
    setAuditOpen(false);
  }, [dialogId, activeTab, detailExecution?.id, developerModeEnabled]);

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
    <div className="flex items-center justify-between border-b border-[var(--aglit-line-soft)] px-3">
      {/* Tabs */}
      <div className="flex">
        {hasRequestTab && (
          <button
            type="button"
            onClick={() => setActiveTab('request')}
            className={`px-2 py-1.5 text-[10px] font-medium border-b-2 -mb-px transition-colors ${
              activeTab === 'request'
                ? 'border-[var(--aglit-color-primary)] text-[var(--aglit-color-text)]'
                : 'border-transparent text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-text)]'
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
                ? 'border-[var(--aglit-color-primary)] text-[var(--aglit-color-text)]'
                : 'border-transparent text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-text)]'
            }`}
          >
            {t('common.toolDetail.tabs.response')}
          </button>
        )}
      </div>
      {/* View mode icons and close button */}
      <div className="flex items-center gap-0.5">
        {developerModeEnabled && !isNativeComputerApproval && (
          <button
            type="button"
            onClick={() => setViewMode(mode => mode === 'curl' ? 'formatted' : 'curl')}
            title={t('common.toolDetail.viewModes.curl')}
            className={`p-1 rounded transition-colors ${
              viewMode === 'curl'
                ? 'bg-[var(--aglit-color-raised)] text-[var(--aglit-color-text)]'
                : 'text-[var(--aglit-color-secondary)] hover:bg-[var(--aglit-color-raised)] hover:text-[var(--aglit-color-text)]'
            }`}
          >
            <Code2 size={12} />
          </button>
        )}
      </div>
    </div>
  );
  const resourceLabel = approvalResource?.label;
  const resourceMatch = resourceLabel && approvalQuestion
    ? new RegExp(resourceLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu').exec(approvalQuestion)
    : null;
  const resourceAction = approvalResource && employeeId && derivedSessionId && (
    !approvalResource.uri.startsWith('/session-assets/') ||
    isApprovalAssetInScope(approvalResource.uri, employeeId, derivedSessionId)
  ) ? (
    <ApprovalResourceAction
      key={approvalResource.uri}
      inline
      resource={resourceMatch ? { ...approvalResource, label: resourceMatch[0] } : approvalResource}
      scope={{ employeeId, sessionId: derivedSessionId, deviceId: deviceId ?? undefined }}
    />
  ) : null;
  const canInspectAudit = Boolean(auditStream || (isApprovalMode && detailExecution));
  const headerActions = resourceAction || canInspectAudit ? (
    <span className="ml-auto inline-flex min-w-0 max-w-[60%] shrink-0 items-center justify-end gap-x-1 whitespace-normal">
      {resourceAction}
      {canInspectAudit ? (
        <button
          type="button"
          onClick={() => setAuditOpen(true)}
          title="View audit details for this tool"
          aria-label="View audit evidence"
          className={isApprovalMode ? "inline-flex min-h-7 shrink-0 items-center gap-1 rounded border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] px-1.5 text-xs font-medium text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500" : approvalContextActionClass}
        >
          {isApprovalMode ? 'Audit' : <Maximize2 size={14} aria-hidden="true" />}
        </button>
      ) : null}
    </span>
  ) : null;
  const headerToolExecution = isExecuteToolsBatch ? previewExecution : detailExecution;
  const headerTitle = (
    <span className="inline-flex max-w-full min-w-0 flex-col items-start gap-1.5 whitespace-normal">
      {isApprovalMode && typeof approvalContext === 'string' && approvalContext && employeeId && derivedSessionId ? (
        <NotificationChatTitleLink
          href={buildEmployeeChatPath(employeeId, { sessionId: derivedSessionId, deviceId })}
          label={approvalContext}
          onOpen={onClose}
        />
      ) : approvalContext && <span className="break-words text-sm font-semibold text-[var(--aglit-color-text)]">{approvalContext}</span>}
      <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-x-1">
        {headerToolExecution ? (
          <ToolPillDisplay
            tool={headerToolExecution}
            pendingToolApproval={isExecuteToolsBatch ? null : pendingApproval}
            executeToolsChildren={isApprovalMode ? undefined : visibleExecuteToolsChildren}
            maxLabelLength={96}
          />
        ) : null}
        {headerActions}
      </span>
    </span>
  );
  const batchHeaderTabs = isExecuteToolsBatch && isApprovalMode ? (
    <label className="mt-2 block text-xs text-[var(--aglit-color-secondary)]">
      Requested actions
      <select value={selectedExecuteToolsChild?.id ?? ''}
        onChange={event => setSelectedExecuteToolsChildId(event.target.value)}
        className="mt-1 block w-full rounded-lg border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] px-2 py-1.5 text-sm text-[var(--aglit-color-text)]">
        {visibleExecuteToolsChildren.map(child => (
          <option key={child.id} value={child.id}>{child.metadata?.source === 'open_automation'
            ? `${getNativeActionLabel(child)}${child.isError ? ' (failed)' : ''}`
            : resolvePresentation({ execution: child }).actionTitle}</option>
        ))}
      </select>
    </label>
  ) : isExecuteToolsBatch ? (
    <div ref={actionStripRef} tabIndex={0} aria-label="Tool actions"
      className="-mx-1 max-w-full overflow-x-auto overscroll-x-contain px-1 pb-1">
      <div className="flex w-max flex-nowrap gap-2">
        {visibleExecuteToolsChildren.map(childTool => {
          const isSelected = childTool.id === selectedExecuteToolsChild?.id;
          return (
            <button
              key={childTool.id ?? childTool.toolName}
              type="button"
              onClick={() => setSelectedExecuteToolsChildId(childTool.id ?? null)}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                isSelected
                  ? 'border-[var(--aglit-color-primary)] bg-[var(--aglit-color-primary)] text-[var(--aglit-color-on-primary)]'
                  : 'border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] text-[var(--aglit-color-text)] hover:border-[var(--aglit-color-focus)] hover:text-[var(--aglit-color-text)]'
              }`}
              title={childTool.metadata?.source === 'open_automation'
                ? getNativeActionLabel(childTool)
                : resolvePresentation({ execution: childTool }).actionTitle}
            >
              {childTool.metadata?.source === 'open_automation' ? (
                <span>{getNativeActionLabel(childTool)}{childTool.isError ? ' (failed)' : ''}</span>
              ) : <ToolPillDisplay tool={childTool} maxLabelLength={56} />}
            </button>
          );
        })}
      </div>
    </div>
  ) : null;
  const approvalImageSrc = rawApprovalImage
    ? resolveAssetUrl
      ? resolveAssetUrl(rawApprovalImage)
      : rawApprovalImage
    : null;

  const footer =
    isApprovalMode && onApprove && onReject ? askingForRejection ? (
      <form className="space-y-2" onSubmit={event => {
        event.preventDefault();
        if (requireRejectionReason && !rejectionReason.trim()) return;
        if (canDecide && !isApproving && !isRejecting) onReject(rejectionReason.trim());
      }}>
        <label className="block text-sm text-[var(--aglit-color-text)]">{requireRejectionReason ? 'Why are you rejecting this?' : 'Rejection reason (optional)'}
          <textarea rows={3} maxLength={2000} value={rejectionReason} autoFocus required={requireRejectionReason}
            placeholder={requireRejectionReason ? 'Tell the employee what to do instead…' : undefined}
            disabled={isRejecting} onChange={event => setRejectionReason(event.target.value)}
            className="mt-1 w-full rounded-lg border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] px-3 py-2 text-base text-[var(--aglit-color-text)]" />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className={secondaryApprovalActionClass} disabled={isRejecting}
            onClick={() => { setAskingForRejection(false); setRejectionReason(''); }}>Cancel</button>
          <button type="submit" className={primaryApprovalActionClass}
            disabled={!canDecide || isApproving || isRejecting || (requireRejectionReason && !rejectionReason.trim())}>
            {isRejecting ? 'Rejecting…' : 'Confirm rejection'}
          </button>
        </div>
      </form>
    ) : (
      <div className="flex items-center justify-end gap-2">
        {approvalSecondaryAction}
        <button
          type="button"
          className={`${approvalButtonBase} ${secondaryApprovalActionClass}`}
          data-testid="tool-approval-reject-button"
          onClick={handleRejectClick}
          disabled={!canDecide || isApproving || isRejecting}
        >
          {isRejecting ? 'Rejecting...' : secondaryActionLabel}
        </button>
        <button
          type="button"
          className={`${approvalButtonBase} ${primaryApprovalActionClass}`}
          data-testid="tool-approval-approve-button"
          onClick={handleApproveClick}
          disabled={!canDecide || isApproving || isRejecting}
        >
          {isApproving ? 'Approving...' : primaryActionLabel}
        </button>
      </div>
    ) : null;
  const body = (
    <div ref={auditPreviewRef} className={`flex min-h-0 flex-col ${useApprovalDialog || inlineApproval ? '' : 'h-full'}`}>
      {isApprovalMode && (approvalQuestion || resourceAction) ? (
        <p className="shrink-0 whitespace-pre-wrap text-sm font-medium leading-5 text-[var(--aglit-color-text)] [overflow-wrap:anywhere]">
          {approvalQuestion && resourceAction && resourceMatch ? (
            <>{approvalQuestion.slice(0, resourceMatch.index)}{resourceAction}{approvalQuestion.slice(resourceMatch.index + resourceMatch[0].length)}</>
          ) : (
            <>{approvalQuestion}{approvalQuestion && resourceAction ? '\n' : null}{resourceAction}</>
          )}
        </p>
      ) : null}
      {isApprovalMode ? batchHeaderTabs : null}
      {isApprovalMode && approvalImageSrc ? (
        <div className="mt-2 shrink-0 overflow-hidden rounded-xl border border-[var(--aglit-line-soft)] bg-black">
          <ExpandableSecureImage
            src={approvalImageSrc}
            alt="Approval context"
            dialogTitle="Approval context"
            className="max-h-[28vh] w-full object-contain"
            loading="eager"
          />
        </div>
      ) : null}
      {auditOpen && auditStream ? (
        <OverlayLayerContext.Provider value={overlayZIndex}>
          <StreamAuditDialog
            isOpen
            stream={auditStream}
            sessionId={derivedSessionId}
            employeeId={auditStream.employeeId}
            deviceId={auditStream.registeredDeviceId ?? deviceId}
            startFrame={auditTimestamp}
            auditCaption={auditCaption}
            auditExecution={detailExecution}
            interactionBlocked
            onLiveOpened={() => { setAuditOpen(false); onClose(); }}
            onClose={() => setAuditOpen(false)}
          />
        </OverlayLayerContext.Provider>
      ) : null}
      {auditOpen && !auditStream && detailExecution ? (
        <Dialog isOpen onClose={() => setAuditOpen(false)} title="Tool audit" maxWidth="md" zIndex={overlayZIndex + 1}>
          <dl className="grid gap-2 text-sm">
            <div><dt className="font-medium">Tool</dt><dd>{detailExecution.toolName}</dd></div>
            <div><dt className="font-medium">Execution ID</dt><dd className="break-all">{detailExecution.id}</dd></div>
            {auditTimestamp !== undefined && <div><dt className="font-medium">Requested</dt><dd>{new Date(auditTimestamp).toLocaleString()}</dd></div>}
          </dl>
          <p className="mt-3 text-sm text-[var(--aglit-color-secondary)]">No saved visual evidence is available for this request.</p>
        </Dialog>
      ) : null}
      {hasDetailsPanel && (
        <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--aglit-line-soft)] bg-transparent text-[var(--aglit-color-text)]">
          {tabBar}
          <div
            className={`min-h-0 overflow-y-auto px-3 py-2 ${isApprovalMode ? '' : 'flex-1 [&_.h-36]:h-[40vh] [&_.max-h-36]:max-h-[40vh] [&_[data-file-preview-image]_img]:max-h-none'}`}
            style={{ WebkitTouchCallout: 'none' }}
            onContextMenu={event => event.preventDefault()}
            data-tool-detail-artifact-content
          >
            {activeTab === 'request' && (
              <div className="pr-1">
                {developerModeEnabled && !isNativeComputerApproval && viewMode === 'curl' ? (
                  <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap rounded bg-[var(--aglit-color-raised)] p-2 font-mono text-[10px] leading-relaxed text-[var(--aglit-color-text)]">
                    {detailCurlCommand}
                  </pre>
                ) : showApprovalRequestFallback || showStructuredRequestFallback ? (
                  <ApprovalRequestFallback
                    args={detailToolArguments}
                    reason={fallbackToolReason}
                    showApprovalQuestion={!isApprovalMode || !approvalQuestion}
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
                    <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap rounded bg-[var(--aglit-color-raised)] p-2 font-mono text-[10px] leading-relaxed text-[var(--aglit-color-text)]">
                      {memoizedRequestArgsJson ?? '{}'}
                    </pre>
                  ) : null
                ) : (
                  <p className="text-[10px] italic text-[var(--aglit-color-secondary)]">
                    {t('common.toolDetail.noArguments')}
                  </p>
                )}
              </div>
            )}

            {activeTab === 'response' && hasResult ? (
              <div className={`pr-1 ${execution?.isError ? 'text-rose-700' : ''}`}>
                {developerModeEnabled && viewMode === 'curl' ? (
                  <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap rounded bg-[var(--aglit-color-raised)] p-2 font-mono text-[10px] leading-relaxed text-[var(--aglit-color-text)]">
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
            headerExtra={isApprovalMode ? undefined : batchHeaderTabs}
            widthClassName={isApprovalMode ? 'w-[min(92vw,40rem)]' : 'w-[min(92vw,56rem)]'}
            className="flex max-h-[82vh] select-text flex-col bg-[var(--aglit-color-surface)] text-[var(--aglit-color-text)]"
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
                className="whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-[var(--aglit-color-text)]"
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
      <pre className="max-h-[35vh] overflow-auto whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-[var(--aglit-color-text)]">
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
    <pre className="max-h-[35vh] overflow-auto whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-[var(--aglit-color-text)]">
      {JSON.stringify(result, null, 2)}
    </pre>
  );
});

export const ToolDetailDialog = memo(ToolDetailDialogComponent);
ToolDetailDialog.displayName = 'ToolDetailDialog';

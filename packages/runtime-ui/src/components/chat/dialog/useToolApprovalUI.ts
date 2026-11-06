/**
 * useToolApprovalUI - Tool Approval UI State Management
 *
 * Manages UI-specific state for tool approval dialogs:
 * - Approval state synchronized with the controller's authoritative pending state
 * - Dismissed approval tracking
 * - Avatar mode dialog visibility
 * - Combined approval/rejection loading state
 *
 * Takes data from the controller (pendingToolApproval, loading states)
 * and provides a clean interface for the UI.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream, SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import {
  createToolPresentation,
  deriveStreamTitle,
  getToolSchema,
  isNativeApprovalPausedAction,
} from '@aglit-ai/types';
import { deriveStreamTargetHints, getStreamTitle } from '../../../stores/liveStreamStore';
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import {
  computeClickOverlay,
  deriveOverlayFromAnnotations,
  resolveToolPreviewFrame,
} from '../utils/toolPreview';
import { resolvePendingApprovalRequest } from '../utils/toolReason';

interface UseToolApprovalUIOptions {
  pendingToolApproval: SessionPausedAction | null;
  approvingToolId: string | null;
  rejectingToolId: string | null;
  isVoiceMode: boolean;
  autoApproveTools: boolean;

  liveStreams: LiveStream[];
  sessionIdForStreams: string | null;
  approvalOwnerSessionId: string | null;
  currentSessionToolExecutions?: ToolExecutionRecord[];
  initialSessionToolExecutions?: ToolExecutionRecord[];
  getStreamFromStore: (sessionId: string, streamId: string) => LiveStream | null;
  onApprovalDialogShown?: (approval: SessionPausedAction) => void;
  handleApproveTool?: (
    toolExecutionId: string,
    options?: {
      pendingApproval?: SessionPausedAction;
      manualActionId?: string;
      silent?: boolean;
    }
  ) => Promise<void>;
}

interface ApprovalLoadingState {
  isApproving: boolean;
  isRejecting: boolean;
}

interface UseToolApprovalUIResult {
  effectivePendingApproval: SessionPausedAction | null;
  visiblePendingApproval: SessionPausedAction | null;
  effectivePendingApprovalId: string | null;
  showAvatarApprovalDialog: boolean;
  setShowAvatarApprovalDialog: (show: boolean) => void;
  dismissedApprovalId: string | null;
  dismissApproval: () => void;
  clearDismissedApproval: () => void;
  clearStickyApproval: () => void;
  approvalLoadingState: ApprovalLoadingState;
  shouldShowApprovalDialog: boolean;
  approvalRequestText: string | null;
  approvalMockExecution: ToolExecutionRecord | null;
  approvalPreview: {
    frameSrc: string | null;
    overlay: { xPercent: number; yPercent: number } | null;
    streamLabel: string | null;
    streamIcon: string | null;
    streamId: string | null;
    streamSessionId: string | null;
    terminalSessionId: string | null;
  } | null;
  suppressPendingApproval: (approvalId: string) => void;
  handleAvatarApproveTool: () => void;
  handleAvatarViewApprovalDetails: () => void;
}

const toIdentifierString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
};

const toRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const normalizeApprovalPreviewArgs = (
  args: Record<string, unknown>,
  normalizedToolId: string
): Record<string, unknown> => {
  if (!normalizedToolId.startsWith('custom_')) {
    return args;
  }
  const nestedPayload = toRecord(args.payload);
  if (!nestedPayload) {
    return args;
  }
  return {
    ...args,
    ...nestedPayload,
  };
};

const hasPreviewPayloadAsset = (previewPayload: Record<string, unknown> | null): boolean => {
  if (!previewPayload) {
    return false;
  }
  if (previewPayload.asset) {
    return true;
  }
  if (Array.isArray(previewPayload.attachments) && previewPayload.attachments.length > 0) {
    return true;
  }
  if (
    Array.isArray(previewPayload.fields) &&
    previewPayload.fields.some(entry => {
      const record = toRecord(entry);
      return record?.type === 'asset';
    })
  ) {
    return true;
  }
  return false;
};

const isClickToolIdentifier = (id: string): boolean =>
  id.includes('_click') || id.endsWith('click') || id.includes('pointer');

const DISMISSED_APPROVALS_KEY = 'aglit:tool-approval-dismissals:v1';
const dismissalKey = (sessionId: string, approvalId: string) =>
  JSON.stringify([sessionId, approvalId]);
const readDismissedApprovals = (): string[] => {
  try {
    const value = JSON.parse(sessionStorage.getItem(DISMISSED_APPROVALS_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(-100) : [];
  } catch {
    return [];
  }
};
const rememberDismissal = (key: string, dismissed: boolean) => {
  try {
    const keys = readDismissedApprovals().filter(item => item !== key);
    if (dismissed) keys.push(key);
    sessionStorage.setItem(DISMISSED_APPROVALS_KEY, JSON.stringify(keys.slice(-100)));
  } catch {
    // Restricted storage still retains the mounted hook's dismissal state.
  }
};

export const isApprovalDialogDismissed = (sessionId: string, approvalId: string): boolean =>
  readDismissedApprovals().includes(dismissalKey(sessionId, approvalId));

export const rememberApprovalDialogDismissals = (sessionId: string, approvalIds: string[]) => {
  for (const id of approvalIds) rememberDismissal(dismissalKey(sessionId, id), true);
};

export function useToolApprovalUI({
  pendingToolApproval,
  approvingToolId,
  rejectingToolId,

  liveStreams,
  sessionIdForStreams,
  approvalOwnerSessionId,
  currentSessionToolExecutions = [],
  initialSessionToolExecutions = [],
  getStreamFromStore,
  onApprovalDialogShown,
  handleApproveTool,
}: UseToolApprovalUIOptions): UseToolApprovalUIResult {
  const [dismissedApprovalId, setDismissedApprovalId] = useState<string | null>(null);
  const [suppressedPendingApprovalId, setSuppressedPendingApprovalId] = useState<string | null>(
    null
  );
  const [showAvatarApprovalDialog, setShowAvatarApprovalDialog] = useState(false);

  // Manual interactions are raw chat-input waiters, not tool approvals. This also rejects stale
  // persisted request_clarification records that still contain the legacy synthetic "Continue"
  // action; those choices must never revive the approval dialog.
  const normalizedApprovalOwnerSessionId = approvalOwnerSessionId?.trim() || null;
  const normalizedPendingApprovalSessionId = pendingToolApproval?.sessionId?.trim() || null;
  const effectivePendingApproval =
    isNativeApprovalPausedAction(pendingToolApproval) &&
    normalizedApprovalOwnerSessionId !== null &&
    normalizedPendingApprovalSessionId === normalizedApprovalOwnerSessionId
      ? pendingToolApproval
      : null;
  const effectivePendingApprovalId = effectivePendingApproval?.id ?? null;
  const lastAutoOpenedApprovalIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!effectivePendingApprovalId) {
      // Pending state can briefly disappear during a refresh. Preserve dismissal
      // and auto-open history when the same request is replayed.
      if (showAvatarApprovalDialog) {
        setShowAvatarApprovalDialog(false);
      }
      return;
    }
    if (dismissedApprovalId && dismissedApprovalId !== effectivePendingApprovalId) {
      setDismissedApprovalId(null);
    }
  }, [dismissedApprovalId, effectivePendingApprovalId, showAvatarApprovalDialog]);

  useEffect(() => {
    if (!effectivePendingApproval || effectivePendingApproval.status !== 'pending') {
      return;
    }
    const approvalId = effectivePendingApproval.id;
    if (!approvalId) {
      return;
    }
    // Reconnects can remount the dialog; dismissal is a tab-scoped UI preference,
    // never an approval decision or a change to authoritative pending state.
    if (
      normalizedApprovalOwnerSessionId &&
      isApprovalDialogDismissed(normalizedApprovalOwnerSessionId, approvalId)
    ) {
      setDismissedApprovalId(approvalId);
      return;
    }
    if (lastAutoOpenedApprovalIdRef.current === approvalId) {
      return;
    }
    lastAutoOpenedApprovalIdRef.current = approvalId;
    setShowAvatarApprovalDialog(true);
  }, [effectivePendingApproval, normalizedApprovalOwnerSessionId]);

  const dismissApproval = useCallback(() => {
    if (effectivePendingApprovalId) {
      setDismissedApprovalId(effectivePendingApprovalId);
      if (normalizedApprovalOwnerSessionId) {
        rememberDismissal(
          dismissalKey(normalizedApprovalOwnerSessionId, effectivePendingApprovalId),
          true
        );
      }
    }
  }, [effectivePendingApprovalId, normalizedApprovalOwnerSessionId]);

  const clearDismissedApproval = useCallback(() => {
    if (normalizedApprovalOwnerSessionId && effectivePendingApprovalId) {
      rememberDismissal(
        dismissalKey(normalizedApprovalOwnerSessionId, effectivePendingApprovalId),
        false
      );
    }
    setDismissedApprovalId(null);
  }, [effectivePendingApprovalId, normalizedApprovalOwnerSessionId]);

  const clearStickyApproval = useCallback(() => {
    setShowAvatarApprovalDialog(false);
    setSuppressedPendingApprovalId(null);
  }, []);

  const suppressPendingApproval = useCallback((approvalId: string) => {
    setSuppressedPendingApprovalId(prev => (prev === approvalId ? prev : approvalId));
  }, []);

  const approvalLoadingState = useMemo((): ApprovalLoadingState => {
    const pendingId = effectivePendingApproval?.id ?? null;
    return {
      isApproving: approvingToolId === pendingId,
      isRejecting: rejectingToolId === pendingId,
    };
  }, [approvingToolId, effectivePendingApproval?.id, rejectingToolId]);

  useEffect(() => {
    if (!pendingToolApproval || pendingToolApproval.status === 'pending') {
      return;
    }
    setSuppressedPendingApprovalId(prev =>
      prev === pendingToolApproval.id ? prev : pendingToolApproval.id
    );
  }, [pendingToolApproval]);

  useEffect(() => {
    setSuppressedPendingApprovalId(prev => {
      if (!prev) {
        return prev;
      }
      if (!effectivePendingApproval) {
        return prev;
      }
      if (effectivePendingApproval.id !== prev) {
        return null;
      }
      return prev;
    });
  }, [effectivePendingApproval]);

  useEffect(() => {
    setSuppressedPendingApprovalId(null);
  }, [sessionIdForStreams]);

  useEffect(() => {
    if (
      pendingToolApproval ||
      !effectivePendingApproval ||
      effectivePendingApproval.status !== 'pending'
    ) {
      return;
    }
    const approvalId = effectivePendingApproval.id;
    const executionCandidates = [...currentSessionToolExecutions, ...initialSessionToolExecutions];
    const matchingExecution = executionCandidates.find(execution => execution.id === approvalId);
    if (!matchingExecution) {
      return;
    }
    const metadata =
      matchingExecution.metadata && typeof matchingExecution.metadata === 'object'
        ? (matchingExecution.metadata as Record<string, unknown>)
        : {};
    const topLevelApprovalStatus =
      typeof matchingExecution.approvalStatus === 'string'
        ? matchingExecution.approvalStatus.toLowerCase()
        : null;
    const metadataApprovalStatus =
      typeof metadata.approvalStatus === 'string' ? metadata.approvalStatus.toLowerCase() : null;
    const metadataLifecycleStatus =
      typeof metadata.status === 'string' ? metadata.status.toLowerCase() : null;
    const hasCompletedAt = typeof metadata.completedAt === 'string';
    const hasResolvedApprovalStatus =
      (topLevelApprovalStatus && topLevelApprovalStatus !== 'pending') ||
      (metadataApprovalStatus && metadataApprovalStatus !== 'pending');
    const hasResolvedLifecycleStatus =
      metadataLifecycleStatus !== null &&
      metadataLifecycleStatus !== 'pending' &&
      metadataLifecycleStatus !== 'pending_approval';
    if (!hasCompletedAt && !hasResolvedApprovalStatus && !hasResolvedLifecycleStatus) {
      return;
    }
    setSuppressedPendingApprovalId(prev => (prev === approvalId ? prev : approvalId));
    clearStickyApproval();
  }, [
    clearStickyApproval,
    currentSessionToolExecutions,
    effectivePendingApproval,
    initialSessionToolExecutions,
    pendingToolApproval,
  ]);

  const isPendingApprovalSuppressed =
    Boolean(effectivePendingApproval) &&
    effectivePendingApproval?.status === 'pending' &&
    suppressedPendingApprovalId === effectivePendingApprovalId;
  // Keep the authoritative approval visible while the decision request is in flight. The dialog
  // owns its loading/disabled state through approvalLoadingState and should disappear only after
  // the backend confirms the decision. This makes request failures retryable instead of looking
  // successful while the approval remains pending server-side.
  const visiblePendingApproval = isPendingApprovalSuppressed ? null : effectivePendingApproval;

  const shouldShowApprovalDialog = useMemo(
    () =>
      Boolean(
        effectivePendingApproval &&
        effectivePendingApproval.status === 'pending' &&
        dismissedApprovalId !== effectivePendingApprovalId &&
        showAvatarApprovalDialog
      ),
    [

      dismissedApprovalId,
      effectivePendingApproval,
      effectivePendingApprovalId,
      showAvatarApprovalDialog,
    ]
  );

  const lastTrackedApprovalDialogIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!onApprovalDialogShown || !shouldShowApprovalDialog || !effectivePendingApproval) {
      return;
    }
    const approvalId = effectivePendingApproval.id;
    if (!approvalId) {
      return;
    }
    if (lastTrackedApprovalDialogIdRef.current === approvalId) {
      return;
    }
    lastTrackedApprovalDialogIdRef.current = approvalId;
    onApprovalDialogShown(effectivePendingApproval);
  }, [effectivePendingApproval, onApprovalDialogShown, shouldShowApprovalDialog]);

  const approvalRequestText = useMemo(
    () => resolvePendingApprovalRequest(effectivePendingApproval),
    [effectivePendingApproval]
  );

  const resolvedApprovalPreview = useMemo(() => {
    const approvalSource = effectivePendingApproval;
    if (!approvalSource || !shouldShowApprovalDialog) {
      return null;
    }
    const args =
      approvalSource.tool?.arguments && typeof approvalSource.tool.arguments === 'object'
        ? (approvalSource.tool.arguments as Record<string, unknown>)
        : {};
    const normalizedToolId = normalizeToolIdentifier(
      approvalSource.tool?.presentation?.resolvedToolId ?? approvalSource.tool?.name
    );
    if (!normalizedToolId) {
      return null;
    }
    const previewArgs = normalizeApprovalPreviewArgs(args, normalizedToolId);
    const toolMeta =
      approvalSource.tool && typeof approvalSource.tool === 'object'
        ? ((approvalSource.tool as Record<string, unknown>).metadata as
            | Record<string, unknown>
            | undefined)
        : undefined;
    const targetSessionId = approvalSource.sessionId ?? sessionIdForStreams;
    const hints = deriveStreamTargetHints(previewArgs, [toolMeta]);
    const pausedStreamId = toIdentifierString(approvalSource.streamId);
    const streamIdFromArgs =
      typeof (previewArgs.streamId ?? previewArgs.streamID) === 'string'
        ? ((previewArgs.streamId ?? previewArgs.streamID) as string)
        : undefined;
    const explicitStreamId = pausedStreamId || streamIdFromArgs || hints.streamId || null;
    const previewResolution = resolveToolPreviewFrame({
      normalizedToolId,
      args: previewArgs,
      metadata: toolMeta,
      executionId: approvalSource.id,
      streams: liveStreams,
      resolveStreamById: explicitStreamId
        ? streamId =>
            (targetSessionId ? getStreamFromStore(targetSessionId, streamId) : null) ??
            liveStreams.find(entry => entry.streamId === streamId) ??
            null
        : undefined,
    });
    const stream = previewResolution.stream;
    const frame = previewResolution.frame;
    const trimLabel = (value: unknown): string | null => {
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };
    const isBrowserTabPreview = Boolean(
      normalizedToolId.startsWith('p1_browser') &&
      (stream?.tabId ||
        stream?.tabName ||
        toolMeta?.tabId ||
        toolMeta?.targetTabId ||
        toolMeta?.tabName)
    );
    const websiteLabel = trimLabel(toolMeta?.displayName) ?? trimLabel(toolMeta?.website);
    const tabTitle =
      trimLabel(stream?.tabName) ??
      trimLabel(toolMeta?.tabName) ??
      trimLabel(stream?.windowName) ??
      trimLabel(approvalSource.windowName);
    const fallbackStreamLabel =
      approvalSource.appName || approvalSource.windowName
        ? deriveStreamTitle(approvalSource.appName ?? '', approvalSource.windowName ?? '')
        : null;
    const streamLabel =
      stream && frame
        ? isBrowserTabPreview
          ? (() => {
              const primary =
                websiteLabel && websiteLabel.toLowerCase() !== 'browser'
                  ? websiteLabel
                  : (trimLabel(stream.appName) ?? 'Browser');
              if (tabTitle && tabTitle.toLowerCase() !== primary.toLowerCase()) {
                return `${primary}\n${tabTitle}`;
              }
              return primary;
            })()
          : getStreamTitle(stream)
        : frame
          ? (previewResolution.metadataLabel ?? fallbackStreamLabel)
          : null;
    const streamIcon = previewResolution.streamIcon ?? approvalSource.appIcon ?? null;
    const resolvedStreamId = previewResolution.streamId ?? explicitStreamId ?? null;
    const resolvedStreamSessionId = targetSessionId ?? stream?.sessionId ?? null;
    const resolvedTerminalSessionId = normalizedToolId.startsWith('p1_terminal')
      ? (toIdentifierString(toolMeta?.terminalSessionId) ??
        toIdentifierString(toolMeta?.windowId) ??
        toIdentifierString(previewArgs.windowId) ??
        null)
      : null;
    if (!frame) {
      return {
        frameSrc: null,
        overlay: null,
        streamLabel,
        streamIcon,
        streamId: resolvedStreamId,
        streamSessionId: resolvedStreamSessionId,
        terminalSessionId: resolvedTerminalSessionId,
      };
    }
    const frameSrc = resolveSessionAssetSrc([frame.path]) ?? frame.path;
    const overlay =
      stream && isClickToolIdentifier(normalizedToolId)
        ? (computeClickOverlay(previewArgs, frame) ?? deriveOverlayFromAnnotations(stream, frame))
        : null;
    return {
      frameSrc,
      overlay,
      streamLabel,
      streamIcon,
      streamId: resolvedStreamId,
      streamSessionId: resolvedStreamSessionId,
      terminalSessionId: resolvedTerminalSessionId,
    };
  }, [
    effectivePendingApproval,
    getStreamFromStore,
    liveStreams,
    sessionIdForStreams,
    shouldShowApprovalDialog,
  ]);

  const retainedApprovalPreviewRef = useRef<{
    approvalId: string;
    preview: NonNullable<UseToolApprovalUIResult['approvalPreview']>;
  } | null>(null);
  const approvalPreview = useMemo(() => {
    const approvalId = effectivePendingApproval?.id ?? null;
    if (!approvalId || !resolvedApprovalPreview) {
      if (!approvalId) {
        retainedApprovalPreviewRef.current = null;
      }
      return resolvedApprovalPreview;
    }

    const retained = retainedApprovalPreviewRef.current;
    if (resolvedApprovalPreview.frameSrc) {
      retainedApprovalPreviewRef.current = {
        approvalId,
        preview: resolvedApprovalPreview,
      };
      return resolvedApprovalPreview;
    }
    if (retained?.approvalId !== approvalId || !retained.preview.frameSrc) {
      return resolvedApprovalPreview;
    }

    return {
      ...resolvedApprovalPreview,
      frameSrc: retained.preview.frameSrc,
      overlay: resolvedApprovalPreview.overlay ?? retained.preview.overlay,
      streamLabel: resolvedApprovalPreview.streamLabel ?? retained.preview.streamLabel,
      streamIcon: resolvedApprovalPreview.streamIcon ?? retained.preview.streamIcon,
      streamId: resolvedApprovalPreview.streamId ?? retained.preview.streamId,
      streamSessionId: resolvedApprovalPreview.streamSessionId ?? retained.preview.streamSessionId,
      terminalSessionId:
        resolvedApprovalPreview.terminalSessionId ?? retained.preview.terminalSessionId,
    };
  }, [effectivePendingApproval?.id, resolvedApprovalPreview]);

  const approvalMockExecution = useMemo<ToolExecutionRecord | null>(() => {
    if (!effectivePendingApproval) return null;
    const pendingTool = effectivePendingApproval.tool;
    const pendingArguments =
      pendingTool && pendingTool.arguments && typeof pendingTool.arguments === 'object'
        ? (pendingTool.arguments as Record<string, unknown>)
        : null;
    if (!pendingArguments) return null;
    const toolId = pendingTool?.presentation?.resolvedToolId ?? pendingTool?.name ?? 'pending_tool';
    const schema = typeof toolId === 'string' ? getToolSchema(toolId) : null;
    const schemaDisplayName =
      schema?.displayName && typeof schema.displayName === 'string'
        ? schema.displayName.trim()
        : null;
    const pendingMetadata =
      pendingTool?.metadata && typeof pendingTool.metadata === 'object'
        ? (pendingTool.metadata as Record<string, unknown>)
        : null;
    const explicitPreviewPayload =
      toRecord(pendingMetadata?.previewPayload) ?? toRecord(pendingMetadata?.preview);
    const previewPayload =
      approvalPreview?.frameSrc && !hasPreviewPayloadAsset(explicitPreviewPayload)
        ? {
            ...(explicitPreviewPayload ?? {}),
            asset: {
              kind: 'image',
              url: approvalPreview.frameSrc,
              label: approvalPreview.streamLabel ?? 'Current view',
            },
          }
        : explicitPreviewPayload;
    const pendingSessionId =
      typeof effectivePendingApproval.sessionId === 'string' &&
      effectivePendingApproval.sessionId.trim().length > 0
        ? effectivePendingApproval.sessionId.trim()
        : typeof pendingMetadata?.sessionId === 'string' &&
            pendingMetadata.sessionId.trim().length > 0
          ? pendingMetadata.sessionId.trim()
          : null;
    const toolName = toolId;
    const presentation =
      pendingTool?.presentation ??
      createToolPresentation({
        toolName,
        resolvedToolId: pendingTool?.presentation?.resolvedToolId ?? pendingTool?.name ?? toolId,
        displayName: schemaDisplayName ?? 'Tool',
        actionLabel:
          typeof pendingMetadata?.actionLabel === 'string'
            ? pendingMetadata.actionLabel
            : undefined,
        appIcon: effectivePendingApproval?.appIcon,
        appId: effectivePendingApproval?.appId,
      });
    return {
      id: effectivePendingApproval.id,
      toolName,
      presentation,
      arguments: pendingArguments,
      result: null,
      isError: false,
      timestamp: effectivePendingApproval.createdAt,
      filePath: '',
      metadata: {
        ...(pendingMetadata ?? {}),
        ...(previewPayload ? { previewPayload } : {}),
        ...(effectivePendingApproval?.employeeId ? { employeeId: effectivePendingApproval.employeeId } : {}),
        ...(pendingSessionId ? { sessionId: pendingSessionId } : {}),
        resolvedToolId: pendingTool?.presentation?.resolvedToolId ?? pendingTool?.name ?? toolId,
        ...(effectivePendingApproval?.appIcon ? { appIcon: effectivePendingApproval.appIcon } : {}),
        ...(effectivePendingApproval?.appId ? { appId: effectivePendingApproval.appId } : {}),
        ...(effectivePendingApproval?.appName ? { appName: effectivePendingApproval.appName } : {}),
        ...(approvalPreview?.streamLabel
          ? {
              streamLabel: approvalPreview.streamLabel,
              windowName: approvalPreview.streamLabel,
            }
          : {}),
        ...(effectivePendingApproval?.windowName
          ? { windowName: effectivePendingApproval.windowName }
          : {}),
        ...(effectivePendingApproval?.tabName ? { tabName: effectivePendingApproval.tabName } : {}),
      },
    };
  }, [approvalPreview?.frameSrc, approvalPreview?.streamLabel, effectivePendingApproval]);

  const handleAvatarApproveTool = useCallback(() => {
    if (!effectivePendingApproval || !handleApproveTool) {
      return;
    }
    void handleApproveTool(effectivePendingApproval.id, {
      pendingApproval: effectivePendingApproval,
    });
  }, [effectivePendingApproval, handleApproveTool]);

  const handleAvatarViewApprovalDetails = useCallback(() => {
    if (!effectivePendingApproval) {
      return;
    }
    clearDismissedApproval();
    setShowAvatarApprovalDialog(true);
  }, [clearDismissedApproval, effectivePendingApproval]);

  return {
    effectivePendingApproval,
    visiblePendingApproval,
    effectivePendingApprovalId,
    showAvatarApprovalDialog,
    setShowAvatarApprovalDialog,
    dismissedApprovalId,
    dismissApproval,
    clearDismissedApproval,
    clearStickyApproval,
    approvalLoadingState,
    shouldShowApprovalDialog,
    approvalRequestText,
    approvalMockExecution,
    approvalPreview,
    suppressPendingApproval,
    handleAvatarApproveTool,
    handleAvatarViewApprovalDetails,
  };
}

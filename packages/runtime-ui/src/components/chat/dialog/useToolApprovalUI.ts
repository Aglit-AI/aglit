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
  getToolDisplayMetadata,
  isNativeApprovalPausedAction,
} from '@aglit-ai/types';
import { resolvePendingApprovalRequest } from '../utils/toolReason';
import { resolveApprovalPreview, toRecord, type ApprovalPreview } from './approvalPreview';

interface UseToolApprovalUIOptions {
  pendingToolApproval: SessionPausedAction | null;
  approvingToolId: string | null;
  rejectingToolId: string | null;
  isVoiceMode: boolean;
  autoApproveTools: boolean;
  autoOpenApprovalDialog: boolean;

  liveStreams: LiveStream[];
  sessionIdForStreams: string | null;
  approvalOwnerSessionId: string | null;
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
  approvalPreview: ApprovalPreview | null;
  handleAvatarApproveTool: () => void;
  handleAvatarViewApprovalDetails: () => void;
}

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
  autoOpenApprovalDialog,

  liveStreams,
  sessionIdForStreams,
  approvalOwnerSessionId,
  getStreamFromStore,
  onApprovalDialogShown,
  handleApproveTool,
}: UseToolApprovalUIOptions): UseToolApprovalUIResult {
  const [dismissedApprovalId, setDismissedApprovalId] = useState<string | null>(null);
  const [showAvatarApprovalDialog, setShowAvatarApprovalDialog] = useState(false);

  // Manual interactions are raw chat-input waiters, not tool approvals. This also rejects stale
  // persisted request_clarification records that still contain the legacy synthetic "Continue"
  // action; those choices must never revive the approval dialog.
  const normalizedApprovalOwnerSessionId = approvalOwnerSessionId?.trim() || null;
  const normalizedPendingApprovalSessionId = pendingToolApproval?.sessionId?.trim() || null;
  const effectivePendingApproval =
    isNativeApprovalPausedAction(pendingToolApproval) &&
    pendingToolApproval.status === 'pending' &&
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
    if (!autoOpenApprovalDialog || !effectivePendingApproval) {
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
  }, [autoOpenApprovalDialog, effectivePendingApproval, normalizedApprovalOwnerSessionId]);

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
  }, []);

  const approvalLoadingState = useMemo((): ApprovalLoadingState => {
    const pendingId = effectivePendingApproval?.id ?? null;
    return {
      isApproving: approvingToolId === pendingId,
      isRejecting: rejectingToolId === pendingId,
    };
  }, [approvingToolId, effectivePendingApproval?.id, rejectingToolId]);

  // Keep the authoritative approval visible while the decision request is in flight. The dialog
  // owns its loading/disabled state through approvalLoadingState and should disappear only after
  // the backend confirms the decision. This makes request failures retryable instead of looking
  // successful while the approval remains pending server-side.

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

  const resolvedApprovalPreview = useMemo(() => effectivePendingApproval
    ? resolveApprovalPreview(effectivePendingApproval, { sessionIdForStreams, liveStreams, getStreamFromStore })
    : null, [effectivePendingApproval, getStreamFromStore, liveStreams, sessionIdForStreams]);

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
    const schema = typeof toolId === 'string' ? getToolDisplayMetadata(toolId) : null;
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
    handleAvatarApproveTool,
    handleAvatarViewApprovalDetails,
  };
}

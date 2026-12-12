import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { isNativeApprovalPausedAction } from '@aglit-ai/types';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import type { ApprovalOwnerScope } from '../../../api/sessionRequestScope';
import {
  approvePendingToolRequest,
  rejectPendingToolRequest,
} from '../../../utils/chatApprovalRequests';
import { requireTouchId, shouldRequireTouchId } from '../../../utils/touchId';
import { disconnectedApprovalMessage, isDisconnectedApprovalError } from '../../../utils/disconnectedApproval';
import { resolveSessionActionEmployeeId } from './resolveInvocationEmployeeId';

type ExecuteToolResult = {
  success: boolean;
  isError?: boolean;
  error?: string;
  result?: {
    providerActive?: boolean;
  };
};

type UseToolApprovalsParams = {
  approvalOwnerScope?: ApprovalOwnerScope;
  biometricToolApprovalEnabled: boolean;
  pendingToolApproval: SessionPausedAction | null;
  setPendingToolApproval: Dispatch<SetStateAction<SessionPausedAction | null>>;
  setApprovingToolId: Dispatch<SetStateAction<string | null>>;
  setRejectingToolId: Dispatch<SetStateAction<string | null>>;
  currentSessionId: string | null;
  currentSessionEmployeeId?: string | null;
  storeSessionKey: string | null;
  sessionId: string | null;
  clearPausedAction: (sessionId: string) => void;
  rememberResolvedApproval: (id: string) => void;
  showError: (message: string) => void;
  info: (message: string) => void;
  approvalTimeoutRef: MutableRefObject<NodeJS.Timeout | null>;
  lastToolApprovalAuthAtRef: MutableRefObject<number | null>;
  toolApprovalTouchIdTtlMs: number;
  isStalePendingApprovalError: (value: unknown) => boolean;
  onApproveSuccess?: (result: ExecuteToolResult) => void;
  updateToolExecutionRecord?: (
    targetSessionId: string,
    executionId: string,
    updater: (previous?: ToolExecutionRecord) => ToolExecutionRecord | null
  ) => void;
};

type ApprovalOptions = {
  silent?: boolean;
  skipBiometric?: boolean;
  pendingApproval?: SessionPausedAction;
  manualActionId?: string;
};

const isWindowsPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /windows/i.test(navigator.userAgent);
};

export const useToolApprovals = ({
  approvalOwnerScope,
  biometricToolApprovalEnabled,
  pendingToolApproval,
  setPendingToolApproval,
  setApprovingToolId,
  setRejectingToolId,
  currentSessionId,
  currentSessionEmployeeId,
  storeSessionKey,
  sessionId,
  clearPausedAction,
  rememberResolvedApproval,
  showError,
  info,
  approvalTimeoutRef,
  lastToolApprovalAuthAtRef,
  toolApprovalTouchIdTtlMs,
  isStalePendingApprovalError,
  onApproveSuccess,
  updateToolExecutionRecord,
}: UseToolApprovalsParams) => {
  const resolveApprovalOwnerScope = useCallback(
    (targetSessionId: string | null) =>
      targetSessionId === currentSessionId ? approvalOwnerScope : undefined,
    [approvalOwnerScope, currentSessionId]
  );
  const resolveApprovalSessionId = useCallback(
    (approval: SessionPausedAction | null | undefined): string | null => {
      const candidates = [
        approval?.sessionId ?? null,
        currentSessionId ?? null,
        storeSessionKey ?? null,
        sessionId ?? null,
      ];
      for (const candidate of candidates) {
        const normalized = typeof candidate === 'string' ? candidate.trim() : '';
        if (normalized) {
          return normalized;
        }
      }
      return null;
    },
    [currentSessionId, sessionId, storeSessionKey]
  );

  const resolveApprovalEmployeeId = useCallback(
    (approval: SessionPausedAction, approvalSessionId: string | null) =>
      approvalSessionId
        ? resolveSessionActionEmployeeId(
            approvalSessionId,
            useSessionConversationStore
              .getState()
              .getConversation(approvalSessionId, resolveApprovalOwnerScope(approvalSessionId)),
            currentSessionId ? { id: currentSessionId, employeeId: currentSessionEmployeeId } : null,
            approval.employeeId
          )
        : approval.employeeId,
    [currentSessionEmployeeId, currentSessionId, resolveApprovalOwnerScope]
  );

  const updateLocalApprovalExecution = useCallback(
    (
      approval: SessionPausedAction | null | undefined,
      toolExecutionId: string,
      nextApprovalStatus: 'pending' | 'approved' | 'rejected',
      options?: { rejectionReason?: string }
    ) => {
      const targetSessionId = resolveApprovalSessionId(approval);
      if (!targetSessionId || !updateToolExecutionRecord) {
        return;
      }

      updateToolExecutionRecord(targetSessionId, toolExecutionId, previous => {
        if (!previous) {
          return null;
        }

        const previousMetadata =
          previous.metadata && typeof previous.metadata === 'object' ? previous.metadata : {};
        const nextMetadata: Record<string, unknown> = {
          ...previousMetadata,
          approvalStatus: nextApprovalStatus,
          pendingApproval: nextApprovalStatus === 'pending',
          isPendingApproval: nextApprovalStatus === 'pending',
        };

        if (nextApprovalStatus === 'approved') {
          nextMetadata.isExecuting = true;
          nextMetadata.status = 'executing';
          delete nextMetadata.completedAt;
          delete nextMetadata.errorMessage;
          delete nextMetadata.reason;
          delete nextMetadata.x_aglit_ai_rejection_reason;
        } else if (nextApprovalStatus === 'rejected') {
          nextMetadata.isExecuting = false;
          nextMetadata.status = 'rejected';
          nextMetadata.completedAt = new Date().toISOString();
          if (options?.rejectionReason) {
            nextMetadata.errorMessage = options.rejectionReason;
            nextMetadata.reason = options.rejectionReason;
            nextMetadata.x_aglit_ai_rejection_reason = options.rejectionReason;
          }
        } else {
          nextMetadata.isExecuting = false;
          nextMetadata.status = 'pending_approval';
          delete nextMetadata.completedAt;
        }

        const nextResult =
          nextApprovalStatus === 'rejected'
            ? {
                ...(previous.result && typeof previous.result === 'object' ? previous.result : {}),
                error: options?.rejectionReason ?? 'Rejected by user',
              }
            : previous.result;

        return {
          ...previous,
          result: nextResult,
          isError: nextApprovalStatus === 'rejected' ? true : previous.isError,
          approvalStatus: nextApprovalStatus,
          metadata: nextMetadata,
        };
      });
    },
    [resolveApprovalSessionId, updateToolExecutionRecord]
  );

  const handleApproveTool = useCallback(
    async (toolExecutionId: string, options?: ApprovalOptions) => {
      const approval = options?.pendingApproval ?? pendingToolApproval;
      if (!approval) {
        return;
      }
      const approvalSessionId = resolveApprovalSessionId(approval);
      const silent = options?.silent ?? false;
      if (approval.executionDisconnected) {
        if (!silent) showError(disconnectedApprovalMessage);
        return;
      }
      const clearResolvedApprovalState = () => {
        rememberResolvedApproval(toolExecutionId);
        setApprovingToolId(null);
        setRejectingToolId(null);
        setPendingToolApproval(prev => (prev && prev.id === toolExecutionId ? null : prev));
        if (approval.sessionId) {
          clearPausedAction(approval.sessionId);
        } else if (currentSessionId) {
          clearPausedAction(currentSessionId);
        } else if (storeSessionKey) {
          clearPausedAction(storeSessionKey);
        }
        if (approvalTimeoutRef.current) {
          clearTimeout(approvalTimeoutRef.current);
          approvalTimeoutRef.current = null;
        }
      };

      try {
        const shouldPromptClientBiometric =
          biometricToolApprovalEnabled &&
          shouldRequireTouchId() &&
          isWindowsPlatform() &&
          !options?.skipBiometric;
        if (shouldPromptClientBiometric) {
          const lastAuthAt = lastToolApprovalAuthAtRef.current ?? 0;
          if (Date.now() - lastAuthAt > toolApprovalTouchIdTtlMs) {
            const result = await requireTouchId('Approve tool execution');
            if (!result.success) {
              const errorText = (result.error ?? '').toLowerCase();
              const unavailableOnWindows =
                !result.supported ||
                errorText.includes('not available') ||
                errorText.includes('not supported') ||
                errorText.includes('setup failed');
              if (unavailableOnWindows) {
                console.warn(
                  '[ChatDialogController] Windows Hello unavailable; continuing tool approval without biometric challenge',
                  { error: result.error }
                );
              } else {
                if (!silent) {
                  showError('Biometric approval was cancelled. Please try again.');
                }
                return;
              }
            } else {
              lastToolApprovalAuthAtRef.current = Date.now();
            }
          }
        }

        setApprovingToolId(toolExecutionId);

        const approveResult = (await approvePendingToolRequest({
          toolExecutionId,
          employeeId: resolveApprovalEmployeeId(approval, approvalSessionId) ?? approval.employeeId,
          sessionId: approvalSessionId ?? undefined,
          ...(resolveApprovalOwnerScope(approvalSessionId)
            ? { ownerScope: resolveApprovalOwnerScope(approvalSessionId) }
            : {}),
          ...(options?.manualActionId ? { manualActionId: options.manualActionId } : {}),
        })) as ExecuteToolResult;

        if (!approveResult.success || approveResult.isError) {
          if (isStalePendingApprovalError(approveResult.error)) {
            console.warn(
              '[ChatDialogController] Approval already resolved upstream; clearing local pending state',
              {
                toolExecutionId,
                error: approveResult.error,
              }
            );
            clearResolvedApprovalState();
            return;
          }
          throw new Error(approveResult.error || 'Tool approval request failed');
        }

        updateLocalApprovalExecution(approval, toolExecutionId, 'approved');
        onApproveSuccess?.(approveResult);
        setApprovingToolId(null);
        setRejectingToolId(null);
        setPendingToolApproval(prev => (prev && prev.id === toolExecutionId ? null : prev));
        rememberResolvedApproval(toolExecutionId);
        if (approval.sessionId) {
          clearPausedAction(approval.sessionId);
        } else if (currentSessionId) {
          clearPausedAction(currentSessionId);
        } else if (storeSessionKey) {
          clearPausedAction(storeSessionKey);
        }
      } catch (error) {
        if (isStalePendingApprovalError(error)) {
          console.warn(
            '[ChatDialogController] Approval already resolved during approval request; clearing local pending state',
            {
              toolExecutionId,
              error: error instanceof Error ? error.message : String(error),
            }
          );
          clearResolvedApprovalState();
          return;
        }
        const disconnected = isDisconnectedApprovalError(error);
        console.error('❌ Failed to approve tool', error);
        if (!silent) {
          showError(disconnected ? disconnectedApprovalMessage : 'Unable to approve tool. Please try again.');
        }
        updateLocalApprovalExecution(approval, toolExecutionId, 'pending');
        setPendingToolApproval(prev =>
          prev && prev.id === toolExecutionId
            ? { ...prev, status: 'pending' as const, ...(disconnected ? { executionDisconnected: true } : {}) }
            : prev
        );
        setApprovingToolId(null);
        setRejectingToolId(null);
        if (approvalTimeoutRef.current) {
          clearTimeout(approvalTimeoutRef.current);
          approvalTimeoutRef.current = null;
        }
      }
    },
    [
      biometricToolApprovalEnabled,
      pendingToolApproval,
      rememberResolvedApproval,
      setApprovingToolId,
      setRejectingToolId,
      setPendingToolApproval,
      clearPausedAction,
      currentSessionId,
      storeSessionKey,
      approvalTimeoutRef,
      lastToolApprovalAuthAtRef,
      toolApprovalTouchIdTtlMs,
      isStalePendingApprovalError,
      showError,
      info,
      onApproveSuccess,
      resolveApprovalEmployeeId,
      resolveApprovalOwnerScope,
      updateLocalApprovalExecution,
    ]
  );

  const handleRejectTool = useCallback(
    async (
      toolExecutionId: string,
      reason?: string,
      pendingApprovalOverride?: SessionPausedAction
    ) => {
      const approval = pendingApprovalOverride ?? pendingToolApproval;
      if (!approval) {
        return false;
      }
      const approvalSessionId = resolveApprovalSessionId(approval);

      if (!isNativeApprovalPausedAction(approval)) {
        return false;
      }

      setRejectingToolId(toolExecutionId);
      updateLocalApprovalExecution(approval, toolExecutionId, 'rejected', {
        rejectionReason: reason?.trim() || 'Rejected by user',
      });
      const clearResolvedRejectionState = () => {
        setPendingToolApproval(null);
        rememberResolvedApproval(toolExecutionId);
        if (approval.sessionId) {
          clearPausedAction(approval.sessionId);
        } else if (currentSessionId) {
          clearPausedAction(currentSessionId);
        } else if (storeSessionKey) {
          clearPausedAction(storeSessionKey);
        }
        setRejectingToolId(null);
      };

      try {
        const rejectResult = (await rejectPendingToolRequest({
          toolExecutionId,
          employeeId: resolveApprovalEmployeeId(approval, approvalSessionId) ?? approval.employeeId,
          sessionId: approvalSessionId ?? undefined,
          ...(resolveApprovalOwnerScope(approvalSessionId)
            ? { ownerScope: resolveApprovalOwnerScope(approvalSessionId) }
            : {}),
          reason: reason?.trim() || 'Rejected by user',
        })) as ExecuteToolResult;

        if (!rejectResult.success || rejectResult.isError) {
          if (isStalePendingApprovalError(rejectResult.error)) {
            console.warn(
              '[ChatDialogController] Rejection target already resolved upstream; clearing local pending state',
              {
                toolExecutionId,
                error: rejectResult.error,
              }
            );
            clearResolvedRejectionState();
            return true;
          }
          throw new Error(rejectResult.error || 'Tool rejection request failed');
        }

        clearResolvedRejectionState();
        return true;
      } catch (error) {
        if (isStalePendingApprovalError(error)) {
          console.warn(
            '[ChatDialogController] Rejection target already resolved during rejection request; clearing local pending state',
            {
              toolExecutionId,
              error: error instanceof Error ? error.message : String(error),
            }
          );
          clearResolvedRejectionState();
          return true;
        }
        console.error('❌ Failed to reject tool', error);
        showError('Unable to reject tool. Please try again.');
        updateLocalApprovalExecution(approval, toolExecutionId, 'pending');
        setRejectingToolId(null);
        return false;
      }
    },
    [
      pendingToolApproval,
      resolveApprovalEmployeeId,
      resolveApprovalOwnerScope,
      handleApproveTool,
      biometricToolApprovalEnabled,
      setPendingToolApproval,
      rememberResolvedApproval,
      clearPausedAction,
      currentSessionId,
      storeSessionKey,
      setRejectingToolId,
      isStalePendingApprovalError,
      info,
      showError,
      updateLocalApprovalExecution,
    ]
  );

  const acknowledgeApprovalResolution = useCallback(
    (toolExecutionId?: string | null, options?: { sessionId?: string | null }) => {
      const resolvedId =
        typeof toolExecutionId === 'string' && toolExecutionId.trim().length > 0
          ? toolExecutionId.trim()
          : null;
      if (resolvedId) {
        rememberResolvedApproval(resolvedId);
      }

      const candidateSessionIds = [
        options?.sessionId ?? null,
        pendingToolApproval?.sessionId ?? null,
        currentSessionId ?? null,
        storeSessionKey ?? null,
        sessionId ?? null,
      ];
      for (const candidate of candidateSessionIds) {
        const normalized = typeof candidate === 'string' ? candidate.trim() : '';
        if (!normalized) {
          continue;
        }
        clearPausedAction(normalized);
      }

      setPendingToolApproval(prev => {
        if (!prev) {
          return prev;
        }
        if (resolvedId && prev.id !== resolvedId) {
          return prev;
        }
        return null;
      });

      setApprovingToolId(null);
      setRejectingToolId(null);
    },
    [
      pendingToolApproval?.sessionId,
      currentSessionId,
      storeSessionKey,
      sessionId,
      rememberResolvedApproval,
      clearPausedAction,
      setPendingToolApproval,
      setApprovingToolId,
      setRejectingToolId,
    ]
  );

  return {
    handleApproveTool,
    handleRejectTool,
    acknowledgeApprovalResolution,
  };
};

import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { SessionPausedAction } from '@aglit-ai/types';
import { executeTool } from '../../../hooks/useToolsAPI';
import { requireTouchId, shouldRequireTouchId } from '../../../utils/touchId';

type ExecuteToolResult = {
  success: boolean;
  isError?: boolean;
  error?: string;
};

type UseToolApprovalsParams = {
  biometricToolApprovalEnabled: boolean;
  pendingToolApproval: SessionPausedAction | null;
  setPendingToolApproval: Dispatch<SetStateAction<SessionPausedAction | null>>;
  setApprovingToolId: Dispatch<SetStateAction<string | null>>;
  setRejectingToolId: Dispatch<SetStateAction<string | null>>;
  currentSessionId: string | null;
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
  onApproveSuccess?: () => void;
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
  biometricToolApprovalEnabled,
  pendingToolApproval,
  setPendingToolApproval,
  setApprovingToolId,
  setRejectingToolId,
  currentSessionId,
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
}: UseToolApprovalsParams) => {
  const handleApproveTool = useCallback(
    async (toolExecutionId: string, options?: ApprovalOptions) => {
      const approval = options?.pendingApproval ?? pendingToolApproval;
      if (!approval) {
        return;
      }
      const silent = options?.silent ?? false;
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
        setPendingToolApproval(prev =>
          prev && prev.id === toolExecutionId ? { ...prev, status: 'approved' as const } : prev
        );

        const approveResult = (await executeTool({
          toolName: 'p1_approvals',
          args: {
            action: 'approve',
            toolExecutionId,
            sessionId: approval.sessionId ?? currentSessionId ?? undefined,
            ...(options?.manualActionId ? { manualActionId: options.manualActionId } : {}),
          },
          agentId: 'root-agent',
          sessionId: approval.sessionId ?? currentSessionId ?? storeSessionKey ?? undefined,
          x_aglit_ai_tool_reason: 'UI: Approve pending tool',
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

        onApproveSuccess?.();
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

        if (!silent) {
          info('Tool approved. Executing…');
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
        console.error('❌ Failed to approve tool', error);
        if (!silent) {
          showError('Unable to approve tool. Please try again.');
        }
        setPendingToolApproval(prev =>
          prev && prev.id === toolExecutionId ? { ...prev, status: 'pending' as const } : prev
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
    ]
  );

  const handleRejectTool = useCallback(
    async (
      toolExecutionId: string,
      reason?: string,
      pendingApprovalOverride?: SessionPausedAction,
      manualActionIdOverride?: string
    ) => {
      const approval = pendingApprovalOverride ?? pendingToolApproval;
      if (!approval) {
        return false;
      }

      if (approval.type === 'manual') {
        const targetActionId =
          manualActionIdOverride ||
          approval.manualActions?.[1]?.id ||
          approval.manualActions?.[0]?.id ||
          undefined;
        await handleApproveTool(toolExecutionId, {
          pendingApproval: approval,
          manualActionId: targetActionId,
          silent: true,
          skipBiometric: !biometricToolApprovalEnabled,
        });
        setRejectingToolId(null);
        return true;
      }

      setRejectingToolId(toolExecutionId);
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
        const rejectResult = (await executeTool({
          toolName: 'p1_approvals',
          args: {
            action: 'reject',
            toolExecutionId,
            reason: reason?.trim() || 'Rejected by user',
            sessionId: approval.sessionId ?? currentSessionId ?? undefined,
          },
          agentId: 'root-agent',
          sessionId: approval.sessionId ?? currentSessionId ?? storeSessionKey ?? undefined,
          x_aglit_ai_tool_reason: 'UI: Reject pending tool',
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
        info('Request canceled. You can continue with a follow-up message.');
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
        setRejectingToolId(null);
        return false;
      }
    },
    [
      pendingToolApproval,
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

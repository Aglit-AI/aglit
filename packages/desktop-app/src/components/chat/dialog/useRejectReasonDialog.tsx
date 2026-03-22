/**
 * useRejectReasonDialog - Reject Reason Dialog Logic
 *
 * Encapsulates the reject reason dialog state and rendering for tool rejections.
 * Provides a clean interface for showing/hiding the dialog and handling submissions.
 */
import { useCallback } from 'react';

import type { SessionPausedAction } from '@aglit-ai/types';

import { Dialog } from '../../Dialog';

interface ApprovalLoadingState {
  isApproving: boolean;
  isRejecting: boolean;
}

interface UseRejectReasonDialogProps {
  /** Whether the dialog is currently open */
  showRejectReasonDialog: boolean;
  /** Setter to control dialog visibility */
  setShowRejectReasonDialog: React.Dispatch<React.SetStateAction<boolean>>;
  /** Current reject reason text */
  rejectReason: string;
  /** Setter for reject reason text */
  setRejectReason: React.Dispatch<React.SetStateAction<string>>;
  /** The pending approval to reject (null if none) */
  effectivePendingApproval: SessionPausedAction | null;
  /** Loading state for approval/rejection operations */
  approvalLoadingState: ApprovalLoadingState;
  /** Handler to reject the tool with a reason */
  handleRejectTool: (
    toolId: string,
    reason: string,
    pendingApproval?: SessionPausedAction
  ) => Promise<boolean>;
  /** Handler to approve/reject manual actions via approvals tool */
  handleApproveTool: (
    toolExecutionId: string,
    options?: {
      pendingApproval?: SessionPausedAction;
      manualActionId?: string;
    }
  ) => Promise<void>;
  /** Callback to clear sticky pending approval after successful rejection */
  onRejectionComplete?: () => void;
}

interface UseRejectReasonDialogResult {
  /** Opens the reject reason dialog */
  handleShowRejectDialog: () => void;
  /** Closes the reject reason dialog and clears the reason */
  handleCloseRejectDialog: () => void;
  /** Request tool rejection, opening dialog when needed */
  requestToolRejection: (
    toolExecutionId: string,
    options?: {
      initialReason?: string;
      pendingApproval?: SessionPausedAction | null;
    }
  ) => Promise<void>;
  /** The dialog JSX element (or null if not visible) */
  rejectReasonDialog: React.ReactNode;
}

export function useRejectReasonDialog({
  showRejectReasonDialog,
  setShowRejectReasonDialog,
  rejectReason,
  setRejectReason,
  effectivePendingApproval,
  approvalLoadingState,
  handleRejectTool,
  handleApproveTool,
  onRejectionComplete,
}: UseRejectReasonDialogProps): UseRejectReasonDialogResult {
  const handleShowRejectDialog = useCallback(() => {
    setShowRejectReasonDialog(true);
  }, [setShowRejectReasonDialog]);

  const handleCloseRejectDialog = useCallback(() => {
    setShowRejectReasonDialog(false);
    setRejectReason('');
  }, [setShowRejectReasonDialog, setRejectReason]);

  const handleSubmitReject = useCallback(async () => {
    if (approvalLoadingState.isRejecting || !effectivePendingApproval) {
      return;
    }
    // Pass effectivePendingApproval as third arg so rejection works even after app restart
    // when pendingToolApproval in controller state might be null but stickyPendingApproval is set
    const didReject = await handleRejectTool(
      effectivePendingApproval.id,
      rejectReason,
      effectivePendingApproval
    );
    if (didReject) {
      setShowRejectReasonDialog(false);
      setRejectReason('');
      // Notify parent to clear sticky state
      onRejectionComplete?.();
    }
  }, [
    approvalLoadingState.isRejecting,
    effectivePendingApproval,
    handleRejectTool,
    rejectReason,
    setShowRejectReasonDialog,
    setRejectReason,
    onRejectionComplete,
  ]);

  const requestToolRejection = useCallback(
    async (
      toolExecutionId: string,
      options?: {
        initialReason?: string;
        pendingApproval?: SessionPausedAction | null;
      }
    ): Promise<void> => {
      const approval =
        options?.pendingApproval ??
        (effectivePendingApproval?.id === toolExecutionId ? effectivePendingApproval : null);

      if (approval && approval.type === 'manual') {
        const manualActionId =
          approval.manualActions?.[1]?.id ?? approval.manualActions?.[0]?.id ?? undefined;
        await handleApproveTool(toolExecutionId, {
          pendingApproval: approval,
          manualActionId,
        });
        return;
      }

      if (approval) {
        setRejectReason(options?.initialReason?.trim() ?? '');
        handleShowRejectDialog();
        return;
      }

      await handleRejectTool(toolExecutionId, options?.initialReason ?? '');
    },
    [
      effectivePendingApproval,
      handleApproveTool,
      handleRejectTool,
      handleShowRejectDialog,
      setRejectReason,
    ]
  );

  const rejectReasonDialog =
    showRejectReasonDialog && effectivePendingApproval ? (
      <Dialog
        isOpen
        onClose={handleCloseRejectDialog}
        title="Reject Tool"
        maxWidth="md"
        zIndex={100002}
      >
        <div className="space-y-4 text-sm text-blue-50/90">
          <p className="text-slate-300">
            Provide an optional reason for rejecting this tool. The reason will be shown to the
            assistant so it can understand why and adjust its approach.
          </p>
          <textarea
            className="w-full rounded-lg border border-slate-600/60 bg-slate-800/60 px-3 py-2 text-sm text-slate-100 placeholder-slate-400 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            rows={3}
            placeholder="e.g., I don't want to modify that file, try a different approach..."
            value={rejectReason}
            onChange={e => setRejectReason(e.target.value)}
            autoFocus
          />
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              className="rounded-lg border border-slate-600/60 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800/60"
              onClick={handleCloseRejectDialog}
              disabled={approvalLoadingState.isRejecting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="rounded-lg border border-red-500/50 bg-red-500/20 px-4 py-2 text-sm font-semibold text-red-100 hover:bg-red-500/30"
              onClick={handleSubmitReject}
              disabled={
                approvalLoadingState.isApproving ||
                approvalLoadingState.isRejecting ||
                !effectivePendingApproval
              }
            >
              {approvalLoadingState.isRejecting ? 'Rejecting...' : 'Reject Tool'}
            </button>
          </div>
        </div>
      </Dialog>
    ) : null;

  return {
    handleShowRejectDialog,
    handleCloseRejectDialog,
    requestToolRejection,
    rejectReasonDialog,
  };
}

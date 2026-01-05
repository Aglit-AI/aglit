/**
 * useToolApprovalUI - Tool Approval UI State Management
 *
 * Manages UI-specific state for tool approval dialogs:
 * - Sticky approval state (keeps dialog visible when backend clears early)
 * - Dismissed approval tracking
 * - Avatar mode dialog visibility
 * - Combined approval/rejection loading state
 *
 * Takes data from the controller (pendingToolApproval, loading states)
 * and provides a clean interface for the UI.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { SessionPausedAction } from '@aglit-ai/types';

interface UseToolApprovalUIOptions {
  /** Pending tool approval from controller (SSE events) */
  pendingToolApproval: SessionPausedAction | null;
  /** Tool ID currently being approved (loading state) */
  approvingToolId: string | null;
  /** Tool ID currently being rejected (loading state) */
  rejectingToolId: string | null;
  /** Whether we're in voice/avatar mode */
  isVoiceMode: boolean;
}

interface ApprovalLoadingState {
  isApproving: boolean;
  isRejecting: boolean;
}

interface UseToolApprovalUIResult {
  /** The effective pending approval (includes sticky state) */
  effectivePendingApproval: SessionPausedAction | null;
  /** ID of the effective pending approval */
  effectivePendingApprovalId: string | null;
  /** Whether the approval dialog should be shown in avatar mode */
  showAvatarApprovalDialog: boolean;
  /** Set avatar approval dialog visibility */
  setShowAvatarApprovalDialog: (show: boolean) => void;
  /** ID of the dismissed approval (to prevent re-showing) */
  dismissedApprovalId: string | null;
  /** Dismiss the current approval dialog */
  dismissApproval: () => void;
  /** Clear the dismissed approval ID (re-show the dialog) */
  clearDismissedApproval: () => void;
  /** Clear the sticky approval state (force close dialog) */
  clearStickyApproval: () => void;
  /** Loading state for the current approval */
  approvalLoadingState: ApprovalLoadingState;
}

export function useToolApprovalUI({
  pendingToolApproval,
  approvingToolId,
  rejectingToolId,
  isVoiceMode,
}: UseToolApprovalUIOptions): UseToolApprovalUIResult {
  // Keep the latest pending approval sticky so the dialog doesn't disappear if the backend clears it early
  const [stickyPendingApproval, setStickyPendingApproval] = useState<SessionPausedAction | null>(
    null
  );
  const [dismissedApprovalId, setDismissedApprovalId] = useState<string | null>(null);
  const [showAvatarApprovalDialog, setShowAvatarApprovalDialog] = useState(false);

  // Sync sticky state with pendingToolApproval
  useEffect(() => {
    if (pendingToolApproval) {
      setStickyPendingApproval(pendingToolApproval);
      // If approval has been resolved (approved/rejected), clear sticky after a short delay
      // This allows the UI to show the approved/rejected state briefly
      if (pendingToolApproval.status !== 'pending') {
        const timeout = setTimeout(() => setStickyPendingApproval(null), 100);
        return () => clearTimeout(timeout);
      }
      return;
    }
    // When pendingToolApproval becomes null:
    // - If sticky is still 'pending', keep it (backend cleared early)
    // - If sticky was already resolved (approved/rejected), clear it
    setStickyPendingApproval((prev: SessionPausedAction | null) =>
      prev && prev.status === 'pending' ? prev : null
    );
  }, [pendingToolApproval]);

  const effectivePendingApproval = pendingToolApproval ?? stickyPendingApproval;
  const effectivePendingApprovalId = effectivePendingApproval?.id ?? null;

  // Clear dismissed state when approval changes or is cleared
  useEffect(() => {
    if (!effectivePendingApprovalId) {
      if (dismissedApprovalId !== null) {
        setDismissedApprovalId(null);
      }
      if (showAvatarApprovalDialog) {
        setShowAvatarApprovalDialog(false);
      }
      return;
    }
    if (dismissedApprovalId && dismissedApprovalId !== effectivePendingApprovalId) {
      setDismissedApprovalId(null);
    }
  }, [dismissedApprovalId, effectivePendingApprovalId, showAvatarApprovalDialog]);

  // Clear avatar approval dialog when exiting voice mode
  useEffect(() => {
    if (!isVoiceMode && showAvatarApprovalDialog) {
      setShowAvatarApprovalDialog(false);
    }
  }, [isVoiceMode, showAvatarApprovalDialog]);

  const dismissApproval = useCallback(() => {
    if (effectivePendingApprovalId) {
      setDismissedApprovalId(effectivePendingApprovalId);
    }
  }, [effectivePendingApprovalId]);

  const clearDismissedApproval = useCallback(() => {
    setDismissedApprovalId(null);
  }, []);

  const clearStickyApproval = useCallback(() => {
    setStickyPendingApproval(null);
  }, []);

  const approvalLoadingState = useMemo((): ApprovalLoadingState => {
    const pendingId = effectivePendingApproval?.id ?? null;
    return {
      isApproving: approvingToolId === pendingId,
      isRejecting: rejectingToolId === pendingId,
    };
  }, [approvingToolId, effectivePendingApproval?.id, rejectingToolId]);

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
  };
}

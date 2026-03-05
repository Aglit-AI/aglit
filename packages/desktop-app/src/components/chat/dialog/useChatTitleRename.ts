/**
 * useChatTitleRename - Chat Title Rename Logic
 *
 * Encapsulates all logic for renaming a chat session:
 * - Dialog state management (open/close, value)
 * - Title submission via p1_chat tool
 * - Sync with session after rename
 *
 * Extracted from ChatDialog.tsx to reduce component complexity.
 */
import { useCallback, useEffect, useState } from 'react';

import { executeTool } from '../../../hooks/useToolsAPI';
import { useSessionHistoryStore } from '../../../stores/sessionHistoryStore';
import { stripPastedTags } from '../PastedContentInput';

interface UseChatTitleRenameOptions {
  /** Agent ID for the session */
  agentId: string | null;
  /** Current session ID (from controller or props) */
  sessionId: string | null;
  /** Current session title to display */
  sessionTitle: string;
  /** Function to reconnect/refresh the current session */
  reconnectSession: () => Promise<void>;
  /** Show error toast */
  showError: (message: string) => void;
  /** Whether rename actions are allowed */
  canRename: boolean;
  // Dialog state from useDialogState
  renameDialogOpen: boolean;
  setRenameDialogOpen: (open: boolean) => void;
  renameValue: string;
  setRenameValue: (value: string) => void;
  renameSubmitting: boolean;
  setRenameSubmitting: (submitting: boolean) => void;
}

interface UseChatTitleRenameResult {
  /** Props to spread onto ChatRenameDialog */
  renameDialogProps: {
    isOpen: boolean;
    onClose: () => void;
    value: string;
    onChange: (value: string) => void;
    onSave: () => void;
    submitting: boolean;
  };
  /** Handler for saving title (used by settings dialog inline save) */
  handleSaveChatTitle: (newTitle: string) => Promise<void>;
  /** Whether rename is currently in progress */
  renameSubmitting: boolean;
  /** Title to display while rename is in-flight (prevents transient fallback flicker) */
  displaySessionTitle: string;
}

export function useChatTitleRename({
  agentId,
  sessionId,
  sessionTitle,
  reconnectSession,
  showError,
  canRename,
  renameDialogOpen,
  setRenameDialogOpen,
  renameValue,
  setRenameValue,
  renameSubmitting,
  setRenameSubmitting,
}: UseChatTitleRenameOptions): UseChatTitleRenameResult {
  const refreshSessionHistory = useSessionHistoryStore(state => state.loadRecentConversations);
  const [optimisticSessionTitle, setOptimisticSessionTitle] = useState<string | null>(null);
  const displaySessionTitle = optimisticSessionTitle ?? sessionTitle;

  // Sync rename value when dialog opens
  useEffect(() => {
    if (renameDialogOpen) {
      setRenameValue(stripPastedTags(displaySessionTitle));
    }
  }, [displaySessionTitle, renameDialogOpen, setRenameValue]);

  // Clear optimistic title once server/session state catches up.
  useEffect(() => {
    if (!optimisticSessionTitle) {
      return;
    }
    if (stripPastedTags(sessionTitle).trim() === optimisticSessionTitle) {
      setOptimisticSessionTitle(null);
    }
  }, [optimisticSessionTitle, sessionTitle]);

  // Session switched; discard prior optimistic rename state.
  useEffect(() => {
    setOptimisticSessionTitle(null);
  }, [sessionId]);

  // Core rename handler
  const handleSaveChatTitle = useCallback(
    async (newTitle: string) => {
      const targetSessionId = sessionId;
      const trimmedTitle = newTitle.trim();

      if (!targetSessionId) {
        showError('Session has not started yet.');
        return;
      }

      if (!trimmedTitle) {
        showError('Please enter a chat name.');
        return;
      }

      try {
        setRenameSubmitting(true);
        setOptimisticSessionTitle(trimmedTitle);
        const result = await executeTool({
          toolName: 'p1_chat',
          args: {
            action: 'rename',
            sessionId: targetSessionId,
            agentId: agentId ?? '',
            title: trimmedTitle,
          },
          agentId: agentId ?? undefined,
          x_aglit_ai_tool_reason: 'UI: Rename chat session',
        });
        if (!result.success) {
          throw new Error(result.error || 'Failed to rename chat');
        }
        await reconnectSession();
        await refreshSessionHistory(undefined, agentId ?? undefined).catch(() => {});
      } catch (error) {
        console.error('[useChatTitleRename] Failed to rename chat:', error);
        setOptimisticSessionTitle(null);
        showError('Failed to rename chat.');
      } finally {
        setRenameSubmitting(false);
      }
    },
    [agentId, refreshSessionHistory, reconnectSession, sessionId, setRenameSubmitting, showError]
  );

  // Close handler for dialog
  const handleClose = useCallback(() => {
    if (!renameSubmitting) {
      setRenameDialogOpen(false);
    }
  }, [renameSubmitting, setRenameDialogOpen]);

  // Save handler that closes dialog on success
  const handleSaveAndClose = useCallback(() => {
    if (!canRename) return;
    void handleSaveChatTitle(renameValue).then(() => {
      setRenameDialogOpen(false);
    });
  }, [canRename, handleSaveChatTitle, renameValue, setRenameDialogOpen]);

  return {
    renameDialogProps: {
      isOpen: renameDialogOpen,
      onClose: handleClose,
      value: renameValue,
      onChange: setRenameValue,
      onSave: handleSaveAndClose,
      submitting: renameSubmitting,
    },
    handleSaveChatTitle,
    renameSubmitting,
    displaySessionTitle,
  };
}

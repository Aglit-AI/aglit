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
import type { SessionConversation } from '@aglit-ai/types';

import { executeTool } from '../../../hooks/useToolsAPI';
import { useSessionHistoryStore } from '../../../stores/sessionHistoryStore';
import {
  selectScopedConversation,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import { useUpdateTask } from '../../../hooks/useTasks';
import { stripPastedTags } from '../PastedContentInput';
import { propagateChatTitle } from '../../../utils/chatTitlePropagation';

interface UseChatTitleRenameOptions {
  /** Agent ID for the session */
  employeeId: string | null;
  deviceId?: string | null;
  /** Current session ID (from controller or props) */
  sessionId: string | null;
  currentSession?: SessionConversation | null;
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
  employeeId,
  deviceId: explicitDeviceId,
  sessionId,
  currentSession,
  sessionTitle,
  reconnectSession: _reconnectSession,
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
  const descriptor = useWebChatDockStore(state =>
    state.chats.find(
      chat =>
        chat.sessionId === sessionId &&
        chat.employeeId === employeeId &&
        (!explicitDeviceId || chat.deviceId === explicitDeviceId)
    )
  );
  const conversation = useSessionConversationStore(state =>
    sessionId
      ? explicitDeviceId
        ? selectScopedConversation(state.conversations, sessionId, {
            deviceId: explicitDeviceId,
            employeeId,
          })
        : state.conversations[sessionId]
      : undefined
  );
  const context = conversation?.sessionContext as Record<string, unknown> | undefined;
  const taskId =
    descriptor?.taskId ?? (typeof context?.taskId === 'string' ? context.taskId : undefined);
  const deviceId =
    explicitDeviceId ??
    descriptor?.deviceId ??
    (typeof context?.deviceId === 'string' ? context.deviceId : undefined);
  const updateTask = useUpdateTask(
    deviceId ? { deviceId, employeeId: employeeId ?? undefined } : undefined
  );
  const [optimisticSessionTitle, setOptimisticSessionTitle] = useState<string | null>(null);
  const storedTitle = context?.titleSource === 'explicit' ? conversation?.title : undefined;
  const resolvedSessionTitle = storedTitle || sessionTitle;
  const displaySessionTitle = optimisticSessionTitle ?? resolvedSessionTitle;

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
    if (stripPastedTags(resolvedSessionTitle).trim() === optimisticSessionTitle) {
      setOptimisticSessionTitle(null);
    }
  }, [optimisticSessionTitle, resolvedSessionTitle]);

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
        let savedTitle = trimmedTitle;
        if (taskId) {
          await updateTask.mutateAsync({ taskId, updates: { name: trimmedTitle } });
        } else {
          const result = await executeTool({
            toolName: 'p1_chat',
            args: {
              action: 'rename',
              session_id: targetSessionId,
              employee_id: employeeId ?? '',
              title: trimmedTitle,
            },
            employeeId: employeeId ?? 'root-agent',
            deviceId: deviceId ?? undefined,
            x_aglit_ai_tool_reason: 'Rename chat session from Console',
          });
          if (!result.success) {
            throw new Error(result.error || 'Failed to rename chat');
          }
          if (typeof result.data?.title === 'string' && result.data.title.trim()) {
            savedTitle = result.data.title.trim();
            setOptimisticSessionTitle(savedTitle);
          }
        }
        if (employeeId) {
          propagateChatTitle(
            targetSessionId,
            employeeId,
            savedTitle,
            taskId,
            deviceId ? { deviceId } : undefined,
            currentSession
          );
        }
        void refreshSessionHistory(undefined, employeeId ?? undefined, undefined, {
          force: true,
        }).catch(() => {});
      } catch (error) {
        console.error('[useChatTitleRename] Failed to rename chat:', error);
        setOptimisticSessionTitle(null);
        showError('Failed to rename chat.');
        throw error;
      } finally {
        setRenameSubmitting(false);
      }
    },
    [
      employeeId,
      deviceId,
      currentSession,
      taskId,
      updateTask,
      refreshSessionHistory,
      sessionId,
      setRenameSubmitting,
      showError,
    ]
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
    void handleSaveChatTitle(renameValue)
      .then(() => setRenameDialogOpen(false))
      .catch(() => {});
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

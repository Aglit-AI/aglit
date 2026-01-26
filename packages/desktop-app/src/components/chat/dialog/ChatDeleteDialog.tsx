/**
 * ChatDeleteDialog - Delete Chat Confirmation Dialog
 *
 * Handles deletion flow (tool call + history refresh) locally to keep ChatDialog slim.
 */
import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import { useToast } from '../../../hooks/useToast';
import { executeTool } from '../../../hooks/useToolsAPI';
import { useSessionHistoryStore } from '../../../stores/sessionHistoryStore';
import { Dialog } from '../../Dialog';
import { useChatSettingsStore } from './chatSettingsStore';

export interface ChatDeleteDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** Session ID to delete; dialog guards against null */
  sessionId: string | null;
  agentId?: string;
  onDeleted?: () => void;
  /** Optional hook to run before deletion (e.g., abort streaming) */
  beforeDelete?: () => Promise<void> | void;
  /** Session title to show in the confirmation message */
  sessionTitle: string;
}

export const ChatDeleteDialog = memo(function ChatDeleteDialog({
  isOpen,
  onClose,
  sessionId,
  agentId,
  onDeleted,
  beforeDelete,
  sessionTitle,
}: ChatDeleteDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const { success: showSuccess, error: showError } = useToast();
  const refreshHistory = useSessionHistoryStore(state => state.loadRecentConversations);
  const updateSettingsSession = useChatSettingsStore(state => state.updateSession);

  // Sync deleteDisabled into settings store for the active session
  useEffect(() => {
    if (!sessionId) return;
    updateSettingsSession(sessionId, { deleteDisabled: submitting });
  }, [sessionId, submitting, updateSettingsSession]);

  const handleDelete = useCallback(async () => {
    if (!sessionId) {
      showError('Session has not started yet.');
      return;
    }
    const targetSessionId = sessionId as string;
    try {
      setSubmitting(true);
      if (beforeDelete) {
        await beforeDelete();
      }
      const args: any = agentId
        ? { action: 'delete', sessionId: targetSessionId, agentId }
        : { action: 'delete', sessionId: targetSessionId };
      const result = await executeTool({
        toolName: 'p1_chat',
        args,
        agentId,
        x_aglit_ai_tool_reason: 'UI: Delete chat session',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to delete chat');
      }
      await refreshHistory(undefined, agentId).catch(() => {});
      showSuccess('Chat deleted.');
      onClose();
      onDeleted?.();
    } catch (error) {
      console.error('❌ Failed to delete chat:', error);
      showError('Failed to delete chat.');
    } finally {
      setSubmitting(false);
    }
  }, [
    agentId,
    beforeDelete,
    onClose,
    onDeleted,
    refreshHistory,
    sessionId,
    showError,
    showSuccess,
  ]);

  const dialogTitle = useMemo(
    () => (sessionTitle ? `Delete "${sessionTitle}"?` : 'Delete chat?'),
    [sessionTitle]
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {
        if (submitting) {
          return;
        }
        onClose();
      }}
      title={dialogTitle}
      maxWidth="sm"
    >
      <div className="space-y-4 text-sm text-slate-200">
        <p>This removes the transcript, attachments, recordings, and live-stream assets for</p>
        <div className="rounded-lg border border-slate-700/60 bg-slate-800/70 px-3 py-2 text-sm font-semibold text-white">
          {sessionTitle || 'this chat'}
        </div>
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100">
          This action cannot be undone.
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg border border-slate-700/70 px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-800/80 disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleDelete}
            disabled={submitting}
            className="rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-rose-500 disabled:opacity-60"
          >
            {submitting ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </Dialog>
  );
});

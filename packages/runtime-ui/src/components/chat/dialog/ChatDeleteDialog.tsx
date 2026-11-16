/**
 * ChatDeleteDialog - Delete Chat Confirmation Dialog
 *
 * Handles deletion flow (tool call + history refresh) locally to keep ChatDialog slim.
 */
import { useTypedTranslation } from '@/i18n';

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
  employeeId?: string;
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
  employeeId,
  onDeleted,
  beforeDelete,
  sessionTitle,
}: ChatDeleteDialogProps) {
  const { t } = useTypedTranslation();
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
      showError(t('chat.deleteDialog.errors.sessionNotStarted'));
      return;
    }
    const targetSessionId = sessionId as string;
    try {
      setSubmitting(true);
      if (beforeDelete) {
        await beforeDelete();
      }
      const args: any = employeeId
        ? { action: 'delete', sessionId: targetSessionId, employeeId }
        : { action: 'delete', sessionId: targetSessionId };
      const result = await executeTool({
        toolName: 'p1_chat',
        args,
        employeeId,
        x_aglit_ai_tool_reason: 'Delete chat session from Console',
      });
      if (!result.success) {
        throw new Error(result.error || t('chat.deleteDialog.errors.failedDeleteChat'));
      }
      await refreshHistory(undefined, employeeId).catch(() => {});
      showSuccess(t('chat.deleteDialog.success.chatDeleted'));
      onClose();
      onDeleted?.();
    } catch (error) {
      console.error('❌ Failed to delete chat:', error);
      showError(t('chat.deleteDialog.errors.failedDeleteChat'));
    } finally {
      setSubmitting(false);
    }
  }, [
    employeeId,
    beforeDelete,
    onClose,
    onDeleted,
    refreshHistory,
    sessionId,
    showError,
    showSuccess,
    t,
  ]);

  const dialogTitle = useMemo(
    () =>
      sessionTitle
        ? t('chat.deleteDialog.titleWithName', { name: sessionTitle })
        : t('chat.deleteDialog.titleDefault'),
    [sessionTitle, t]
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
        <p>{t('chat.deleteDialog.description')}</p>
        <div className="rounded-lg border border-slate-700/60 bg-slate-800/70 px-3 py-2 text-sm font-semibold text-white">
          {sessionTitle || t('chat.deleteDialog.thisChat')}
        </div>
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100">
          {t('chat.deleteDialog.warningCannotUndo')}
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg border border-slate-700/70 px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-800/80 disabled:opacity-60"
          >
            {t('common.action.cancel')}
          </button>
          <button
            type="button"
            onClick={handleDelete}
            disabled={submitting}
            className="rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-rose-500 disabled:opacity-60"
          >
            {submitting ? t('chat.deleteDialog.deleting') : t('common.action.delete')}
          </button>
        </div>
      </div>
    </Dialog>
  );
});

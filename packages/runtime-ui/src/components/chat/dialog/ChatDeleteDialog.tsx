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
  deviceId?: string | null;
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
  deviceId,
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
      if (!employeeId) throw new Error(t('chat.deleteDialog.errors.failedDeleteChat'));
      const args = { action: 'delete' as const, session_id: targetSessionId, employee_id: employeeId };
      const result = await executeTool({
        toolName: 'p1_chat',
        args,
        employeeId,
        deviceId: deviceId ?? undefined,
        x_aglit_ai_tool_reason: 'Delete chat session from Console',
      });
      if (!result.success) {
        throw new Error(result.error || t('chat.deleteDialog.errors.failedDeleteChat'));
      }
      void refreshHistory(undefined, employeeId, undefined, { force: true }).catch(() => {});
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
    deviceId,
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
      showHeaderIcon={false}
      sheetOnCompact
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={onClose}
            disabled={submitting}
            className="min-h-11 rounded-lg border border-neutral-300 px-4 text-sm font-medium text-neutral-800 hover:bg-neutral-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60"
          >
            {t('common.action.cancel')}
          </button>
          <button
            type="button"
            onClick={handleDelete}
            disabled={submitting}
            className="min-h-11 rounded-lg bg-rose-700 px-4 text-sm font-semibold text-white hover:bg-rose-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700 disabled:opacity-60"
          >
            {submitting ? t('chat.deleteDialog.deleting') : 'Delete chat'}
          </button>
        </div>
      }
    >
      <div className="space-y-2 text-sm leading-6 text-neutral-700">
        <p>This permanently removes the chat and its message history.</p>
        <p className="font-semibold">{t('chat.deleteDialog.warningCannotUndo')}</p>
      </div>
    </Dialog>
  );
});

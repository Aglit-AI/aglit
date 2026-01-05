/**
 * ChatDeleteDialog - Delete Chat Confirmation Dialog
 *
 * Simple dialog for confirming deletion of a chat session.
 */
import { memo } from 'react';

import { Dialog } from '../../Dialog';

export interface ChatDeleteDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onDelete: () => void;
  submitting: boolean;
  /** Session title to show in the confirmation message */
  sessionTitle: string;
}

export const ChatDeleteDialog = memo(function ChatDeleteDialog({
  isOpen,
  onClose,
  onDelete,
  submitting,
  sessionTitle,
}: ChatDeleteDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {
        if (submitting) {
          return;
        }
        onClose();
      }}
      title="Delete Chat"
      maxWidth="sm"
    >
      <div className="space-y-4 text-sm text-slate-200">
        <p>
          Delete <span className="font-semibold text-white">"{sessionTitle}"</span>
          ? This removes the transcript, attachments, recordings, and live-stream assets associated
          with this session.
        </p>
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
            onClick={onDelete}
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

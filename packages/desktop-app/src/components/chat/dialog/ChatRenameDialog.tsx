/**
 * ChatRenameDialog - Rename Chat Dialog
 *
 * Simple dialog for renaming a chat session.
 */
import { memo } from 'react';

import { Dialog } from '../../Dialog';

export interface ChatRenameDialogProps {
  isOpen: boolean;
  onClose: () => void;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  submitting: boolean;
}

export const ChatRenameDialog = memo(function ChatRenameDialog({
  isOpen,
  onClose,
  value,
  onChange,
  onSave,
  submitting,
}: ChatRenameDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {
        if (submitting) {
          return;
        }
        onClose();
      }}
      title="Rename Chat"
      maxWidth="sm"
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <label htmlFor="chat-rename-input" className="block text-sm font-semibold text-slate-100">
            Chat name
          </label>
          <input
            id="chat-rename-input"
            type="text"
            value={value}
            disabled={submitting}
            onChange={event => onChange(event.target.value)}
            className="w-full rounded-lg border border-slate-700/70 bg-slate-900/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
            placeholder="Name this chat"
          />
          <p className="text-xs text-slate-400">
            This updates the session title shown in chat history.
          </p>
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
            onClick={onSave}
            disabled={submitting || value.trim().length === 0}
            className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
          >
            {submitting ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </Dialog>
  );
});

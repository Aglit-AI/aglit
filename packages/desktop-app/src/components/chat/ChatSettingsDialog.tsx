import React from 'react';
import { Dialog, ConfirmDialog } from '../universal/Dialog';
import { useChatStateStore } from '../../stores/chatStateStore';
import { Trash2 } from 'lucide-react';

interface ChatSettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  chatId: string;
  currentTitle: string;
  onNavigateHome?: () => void;
}

export function ChatSettingsDialog({
  isOpen,
  onClose,
  chatId,
  currentTitle,
  onNavigateHome
}: ChatSettingsDialogProps) {
  const { deleteChat, updateChat } = useChatStateStore();
  const [editingTitle, setEditingTitle] = React.useState(currentTitle);
  const [showDeleteConfirm, setShowDeleteConfirm] = React.useState(false);

  // Reset state when dialog opens/closes
  React.useEffect(() => {
    if (isOpen) {
      setEditingTitle(currentTitle);
      setShowDeleteConfirm(false);
    }
  }, [isOpen, currentTitle]);

  const handleSave = () => {
    if (editingTitle.trim()) {
      updateChat(chatId, { title: editingTitle.trim() });
    }
    onClose();
  };

  const handleDeleteClick = () => {
    setShowDeleteConfirm(true);
  };

  const handleConfirmDelete = () => {
    deleteChat(chatId);
    onClose();
    if (onNavigateHome) {
      onNavigateHome();
    }
  };

  return (
    <>
      <Dialog
        isOpen={isOpen && !showDeleteConfirm}
        onClose={onClose}
        title="Chat Settings"
        maxWidth="sm"
      >
        <div className="space-y-4">
          {/* Title Section */}
          <div>
            <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-200 mb-2">
              Chat Title
            </label>
            <input
              type="text"
              value={editingTitle}
              onChange={(e) => setEditingTitle(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-warm-300 dark:border-dark-surface-400 rounded-md bg-white dark:bg-dark-surface-100 text-warm-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder="Enter chat title..."
              autoFocus
            />
          </div>
        </div>

        {/* Footer */}
        <div className="mt-6 pt-4 border-t border-warm-200 dark:border-dark-surface-400 flex gap-2 justify-between">
          <button
            onClick={handleDeleteClick}
            className="flex items-center gap-2 px-4 py-2 text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded transition-colors"
          >
            <Trash2 size={14} />
            Delete
          </button>
          <button
            onClick={handleSave}
            className="px-4 py-2 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
          >
            Save
          </button>
        </div>
      </Dialog>

      <ConfirmDialog
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleConfirmDelete}
        title="Delete Chat"
        message={`Are you sure you want to delete "${currentTitle || 'this chat'}"? This action cannot be undone.`}
        confirmText="Delete"
        cancelText="Cancel"
        variant="danger"
      />
    </>
  );
}

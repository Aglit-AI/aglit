import React from 'react';
import { Dialog, ConfirmDialog } from '../universal/Dialog';
import { useChatStateStore } from '../../stores/chatStateStore';
import { Edit2, Trash2 } from 'lucide-react';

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
  const { deleteChat, updateChat, showHiddenMessages, setShowHiddenMessages } = useChatStateStore();
  const [isEditing, setIsEditing] = React.useState(false);
  const [editingTitle, setEditingTitle] = React.useState(currentTitle);
  const [showDeleteConfirm, setShowDeleteConfirm] = React.useState(false);

  // Reset state when dialog opens/closes
  React.useEffect(() => {
    if (isOpen) {
      setIsEditing(false);
      setEditingTitle(currentTitle);
      setShowDeleteConfirm(false);
    }
  }, [isOpen, currentTitle]);

  const handleEditClick = () => {
    setIsEditing(true);
  };

  const handleTitleSave = () => {
    if (editingTitle.trim()) {
      updateChat(chatId, { title: editingTitle.trim() });
    }
    setIsEditing(false);
  };

  const handleTitleCancel = () => {
    setEditingTitle(currentTitle);
    setIsEditing(false);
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

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleTitleSave();
    } else if (e.key === 'Escape') {
      handleTitleCancel();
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
            <label className="block text-sm font-medium text-warm-700 dark:text-dark-surface-300 mb-2">
              Chat Title
            </label>
            {isEditing ? (
              <div className="space-y-3">
                <input
                  type="text"
                  value={editingTitle}
                  onChange={(e) => setEditingTitle(e.target.value)}
                  onKeyDown={handleKeyPress}
                  className="w-full px-3 py-2 text-sm border border-warm-300 dark:border-dark-surface-400 rounded-md bg-white dark:bg-dark-surface-100 text-warm-900 dark:text-dark-bg-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="Enter chat title..."
                  autoFocus
                />
                <div className="flex gap-2 justify-end">
                  <button
                    onClick={handleTitleCancel}
                    className="px-3 py-1.5 text-xs text-warm-600 dark:text-dark-surface-400 hover:bg-warm-100 dark:hover:bg-dark-surface-300 rounded transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleTitleSave}
                    className="px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
                  >
                    Save
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between p-3 bg-warm-50 dark:bg-dark-surface-75 rounded-md">
                <span className="text-sm text-warm-900 dark:text-dark-bg-800 truncate">
                  {currentTitle || 'Untitled Chat'}
                </span>
                <button
                  onClick={handleEditClick}
                  className="flex items-center gap-1 px-2 py-1 text-xs text-warm-600 dark:text-dark-surface-400 hover:bg-warm-100 dark:hover:bg-dark-surface-200 rounded transition-colors"
                >
                  <Edit2 size={12} />
                  Edit
                </button>
              </div>
            )}
          </div>

          {/* Actions Section */}
          <div>
            <label className="block text-sm font-medium text-warm-700 dark:text-dark-surface-300 mb-2">
              Actions
            </label>
            <div className="flex items-center justify-between p-3 bg-warm-50 dark:bg-dark-surface-75 rounded-md mb-3">
              <div>
                <div className="text-sm text-warm-900 dark:text-dark-bg-800">Show hidden messages</div>
                <div className="text-xs text-warm-600 dark:text-dark-surface-500">Toggle debug visibility of system/tool messages</div>
              </div>
              <label className="inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={!!showHiddenMessages}
                  onChange={(e) => setShowHiddenMessages(e.target.checked)}
                />
                <div className="w-10 h-5 bg-warm-300 peer-focus:outline-none rounded-full peer dark:bg-dark-surface-300 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:w-4 after:h-4 after:bg-white after:border-warm-300 after:border after:rounded-full after:transition-all dark:border-dark-surface-400 peer-checked:bg-blue-600"></div>
              </label>
            </div>
            <button
              onClick={handleDeleteClick}
              className="flex items-center gap-2 w-full px-3 py-2 text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-md transition-colors"
            >
              <Trash2 size={14} />
              Delete Chat
            </button>
          </div>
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

import React from 'react';
import { Bot, Home, Plus, MessageSquare, Clock, X, Edit2 } from 'lucide-react';
import { View, useChatStateStore } from '../../stores/chatStateStore';
import { useAgentStore } from '../../stores/agentStore';

interface SidebarProps {
  onNavigate?: (view: View) => void;
  currentView?: View;
  className?: string;
}

export function Sidebar({ onNavigate, currentView = 'home', className = '' }: SidebarProps) {
  const { chats, currentChatId, createChat, selectChat, setCurrentView, deleteChat, updateChat } = useChatStateStore();
  const { agents, currentAgentId, setCurrentAgent } = useAgentStore();
  const [showDeleteModal, setShowDeleteModal] = React.useState(false);
  const [chatToDelete, setChatToDelete] = React.useState<string | null>(null);
  const [editingChatId, setEditingChatId] = React.useState<string | null>(null);
  const [editingTitle, setEditingTitle] = React.useState('');

  const isActiveView = (view: View) => currentView === view && currentView !== 'chat';

  // Helper to format relative time similar to previous implementation
  const formatRelativeTime = (date: Date | string | number | undefined) => {
    if (!date) return '';
    const d = date instanceof Date ? date : new Date(date);
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return `${days} days ago`;
    return d.toLocaleDateString();
  };

  const handleDeleteClick = (e: React.MouseEvent, chatId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setChatToDelete(chatId);
    setShowDeleteModal(true);
  };

  const handleConfirmDelete = () => {
    if (chatToDelete) {
      deleteChat(chatToDelete);
      // If we're deleting the currently selected chat, navigate to home
      if (chatToDelete === currentChatId) {
        setCurrentView('home');
      }
    }
    setShowDeleteModal(false);
    setChatToDelete(null);
  };

  const handleCancelDelete = () => {
    setShowDeleteModal(false);
    setChatToDelete(null);
  };

  const handleEditClick = (e: React.MouseEvent, chatId: string, currentTitle: string) => {
    e.preventDefault();
    e.stopPropagation();
    setEditingChatId(chatId);
    setEditingTitle(currentTitle);
  };

  const handleTitleSave = () => {
    if (editingChatId && editingTitle.trim()) {
      updateChat(editingChatId, { title: editingTitle.trim() });
    }
    setEditingChatId(null);
    setEditingTitle('');
  };

  const handleTitleCancel = () => {
    setEditingChatId(null);
    setEditingTitle('');
  };

  const handleTitleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleTitleSave();
    } else if (e.key === 'Escape') {
      handleTitleCancel();
    }
  };

  return (
    <aside className={`h-full w-72 px-4 py-6 border-r border-warm-300 dark:border-dark-surface-400 bg-cream-100/80 dark:bg-dark-surface-200/80 backdrop-blur ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      
      {/* Navigation - including New Agent */}

      <nav className="space-y-1 pt-4">

        <button
          onClick={() => onNavigate?.('home')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('home') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <Home size={16} />
          Home
        </button>
        <button
          onClick={() => onNavigate?.('agents')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('agents') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <Bot size={16} />
          Agents
        </button>

      </nav>

      <div className="mt-6">
        <div className="flex items-center justify-between px-2 mb-2">
          <div className="text-xs uppercase tracking-wide text-warm-600 dark:text-dark-surface-600">Recent Conversations</div>
          <button
            onClick={async () => {
              const chatId = await createChat();
              selectChat(chatId);
              setCurrentView('chat');
            }}
            className="p-1 hover:bg-warm-200 dark:hover:bg-dark-surface-300 rounded transition-colors text-warm-500 hover:text-warm-700 dark:text-dark-surface-500 dark:hover:text-dark-surface-300"
            title="New conversation"
          >
            <Plus size={12} />
          </button>
        </div>
        <div className="space-y-0.5 overflow-auto max-h-[60vh] pr-1">
          {chats.length === 0 ? (
            <div className="text-xs text-warm-600 dark:text-dark-surface-600 px-2">No conversations yet</div>
          ) : (
            chats.map((c) => {
              const updatedAt = (c as any).updatedAt || (c as any).lastUpdated || (c as any).createdAt;
              const messageCount = (c as any).messageCount ?? ((c as any).messages?.length ?? 0);
              const isSelected = currentChatId === c.id && currentView === 'chat';
              return (
                <div
                  key={c.id}
                  className={`w-full flex items-start gap-2 px-2 py-1.5 rounded-md text-sm transition text-left group ${
                    isSelected
                      ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800'
                      : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'
                  }`}
                >
                  <button
                    onClick={() => { selectChat(c.id); setCurrentView('chat'); }}
                    className="flex-1 flex items-start gap-2 min-w-0"
                    title={c.title}
                    disabled={editingChatId === c.id}
                  >
                    <MessageSquare size={14} className={`mt-0.5 flex-shrink-0 ${isSelected ? 'opacity-100' : 'opacity-60'}`} />
                    <div className="flex-1 min-w-0">
                      {editingChatId === c.id ? (
                        <input
                          type="text"
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={handleTitleKeyDown}
                          onBlur={handleTitleSave}
                          className="w-full bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded px-2 py-1 text-sm font-medium leading-snug focus:outline-none focus:ring-1 focus:ring-blue-500"
                          autoFocus
                        />
                      ) : (
                        <div className={`line-clamp-1 font-medium leading-snug text-left ${isSelected ? '' : ''}`}>{c.title}</div>
                      )}
                      <div className={`flex items-center gap-2 mt-0.5 text-xs ${isSelected ? 'text-warm-700 dark:text-dark-surface-400' : 'text-warm-500 dark:text-dark-surface-500'}`}>
                        <Clock size={12} />
                        <span>{formatRelativeTime(updatedAt)}</span>
                        {messageCount > 0 && (
                          <>
                            <span>•</span>
                            <span>{messageCount} messages</span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                  <div className="flex gap-1">
                    <button
                      onClick={(e) => handleEditClick(e, c.id, c.title)}
                      className="opacity-0 group-hover:opacity-100 p-1 hover:bg-blue-100 dark:hover:bg-blue-900/20 rounded transition-all duration-200 text-warm-500 hover:text-blue-600 dark:text-dark-surface-500 dark:hover:text-blue-400"
                      title="Rename conversation"
                    >
                      <Edit2 size={12} />
                    </button>
                    <button
                      onClick={(e) => handleDeleteClick(e, c.id)}
                      className="opacity-0 group-hover:opacity-100 p-1 hover:bg-red-100 dark:hover:bg-red-900/20 rounded transition-all duration-200 text-warm-500 hover:text-red-600 dark:text-dark-surface-500 dark:hover:text-red-400"
                      title="Delete conversation"
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      {showDeleteModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-dark-surface-200 rounded-lg shadow-xl p-6 max-w-sm mx-4">
            <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 mb-2">
              Delete Conversation
            </h3>
            <p className="text-warm-700 dark:text-dark-surface-300 mb-6">
              Are you sure you want to delete this conversation? This action is permanent and cannot be undone.
            </p>
            <div className="flex gap-3 justify-end">
              <button
                onClick={handleCancelDelete}
                className="px-4 py-2 text-warm-700 dark:text-dark-surface-300 hover:bg-warm-100 dark:hover:bg-dark-surface-300 rounded-md transition"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmDelete}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-md transition"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

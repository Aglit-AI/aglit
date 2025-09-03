import React from 'react';

import {
  AlertTriangle,
  Bot,
  Clock,
  Edit2,
  Home,
  MessageSquare,
  Plus,
  Settings,
  Trash2,
  User,
  Wrench,
  X,
} from 'lucide-react';

import { useAgentStore } from '../../stores/agentStore';
import { View, useChatStateStore } from '../../stores/chatStateStore';
import { useStreamingStore } from '../../stores/streamingStore';
import { ConfirmDialog } from './Dialog';

interface SidebarProps {
  onNavigate?: (view: View) => void;
  currentView?: View;
  className?: string;
}

export function Sidebar({ onNavigate, currentView = 'home', className = '' }: SidebarProps) {
  const {
    chats,
    currentChatId,
    createChat,
    selectChat,
    setCurrentView,
    deleteChat,
    updateChat,
    clearChats,
  } = useChatStateStore();
  const { agents, currentAgentId, setCurrentAgent } = useAgentStore();
  const { isStreaming } = useStreamingStore();
  const [showDeleteModal, setShowDeleteModal] = React.useState(false);
  const [showDeleteAllModal, setShowDeleteAllModal] = React.useState(false);
  const [showUserModal, setShowUserModal] = React.useState(false);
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

  const handleConfirmDelete = async () => {
    if (chatToDelete) {
      try {
        await deleteChat(chatToDelete);
        // If we're deleting the currently selected chat, navigate to home
        if (chatToDelete === currentChatId) {
          setCurrentView('home');
        }
      } catch (error) {
        console.error('Failed to delete chat:', error);
        // TODO: Show error message to user
      }
    }
    setShowDeleteModal(false);
    setChatToDelete(null);
  };

  const handleCancelDelete = () => {
    setShowDeleteModal(false);
    setChatToDelete(null);
  };

  const handleDeleteAllClick = () => {
    setShowDeleteAllModal(true);
  };

  const handleConfirmDeleteAll = async () => {
    await clearChats();
    setCurrentView('home');
    setShowDeleteAllModal(false);
  };

  const handleCancelDeleteAll = () => {
    setShowDeleteAllModal(false);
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
    <>
      <aside
        className={`h-full w-72 px-4 pt-6 pb-3 border-r border-warm-300 dark:border-dark-surface-400 bg-cream-100/80 dark:bg-dark-surface-200/80 backdrop-blur flex-shrink-0 flex flex-col ${className}`}
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {/* Navigation - including New Agent */}

        <nav
          className="space-y-1 pt-4"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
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
          <button
            onClick={() => onNavigate?.('tools')}
            className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('tools') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
          >
            <Wrench size={16} />
            Tools
          </button>
        </nav>

        <div
          className="mt-6 flex-1 flex flex-col min-h-0"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <div className="flex items-center justify-between px-2 mb-2">
            <div className="text-xs uppercase tracking-wide text-warm-600 dark:text-dark-surface-600">
              Recent Conversations
            </div>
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
          <div className="space-y-0.5 overflow-auto flex-1 pr-1 min-h-0">
            {chats.length === 0 ? (
              <div className="text-xs text-warm-600 dark:text-dark-surface-600 px-2">
                No conversations yet
              </div>
            ) : (
              chats.map(c => {
                const updatedAt =
                  (c as any).updatedAt || (c as any).lastUpdated || (c as any).createdAt;
                const messageCount = (c as any).messageCount ?? (c as any).messages?.length ?? 0;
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
                      onClick={() => {
                        console.log('🔄 [SIDEBAR] Clicking chat:', c.id, c.title);
                        try {
                          selectChat(c.id);
                          setCurrentView('chat');
                        } catch (error) {
                          console.error('🔄 [SIDEBAR] CRASH in chat selection:', error);
                        }
                      }}
                      className="flex-1 flex items-start gap-2 min-w-0"
                      title={c.title}
                      disabled={editingChatId === c.id}
                    >
                      <div className="relative">
                        {isStreaming(c.id) ? (
                          <span className="text-warm-500 dark:text-dark-surface-500 mt-0.5 flex-shrink-0 text-xs animate-pulse">
                            •••
                          </span>
                        ) : (
                          <MessageSquare
                            size={14}
                            className={`mt-0.5 flex-shrink-0 ${isSelected ? 'opacity-100' : 'opacity-60'}`}
                          />
                        )}
                        {c.hasNewMessages && !isSelected && c.needsUserInput && (
                          <div className="absolute -top-1 -right-1 w-2 h-2 bg-green-500 rounded-full"></div>
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        {editingChatId === c.id ? (
                          <input
                            type="text"
                            value={editingTitle}
                            onChange={e => setEditingTitle(e.target.value)}
                            onKeyDown={handleTitleKeyDown}
                            onBlur={handleTitleSave}
                            className="w-full bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded px-2 py-1 text-sm font-medium leading-snug focus:outline-none focus:ring-1 focus:ring-blue-500"
                            autoFocus
                          />
                        ) : (
                          <div
                            className={`line-clamp-1 font-medium leading-snug text-left ${isSelected ? '' : ''}`}
                          >
                            {c.title}
                          </div>
                        )}
                        <div
                          className={`flex items-center gap-2 mt-0.5 text-xs ${isSelected ? 'text-warm-700 dark:text-dark-surface-400' : 'text-warm-500 dark:text-dark-surface-500'}`}
                        >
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
                        onClick={e => handleEditClick(e, c.id, c.title)}
                        className="opacity-0 group-hover:opacity-100 p-1 hover:bg-blue-100 dark:hover:bg-blue-900/20 rounded transition-all duration-200 text-warm-500 hover:text-blue-600 dark:text-dark-surface-500 dark:hover:text-blue-400"
                        title="Rename conversation"
                      >
                        <Edit2 size={12} />
                      </button>
                      <button
                        onClick={e => handleDeleteClick(e, c.id)}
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

        {/* User Profile - Claude Style */}
        <div
          className="flex-shrink-0"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <button
            onClick={() => setShowUserModal(true)}
            className="w-full flex items-center gap-3 p-2 rounded-lg hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 transition-colors max-w-full overflow-hidden"
          >
            <div className="w-8 h-8 bg-warm-300 dark:bg-dark-surface-400 rounded-full flex items-center justify-center text-warm-700 dark:text-dark-surface-600 font-medium text-sm">
              G
            </div>
            <div className="flex-1 text-left min-w-0">
              <div className="text-sm font-medium text-warm-900 dark:text-dark-bg-800 truncate">
                Guest
              </div>
              <div className="text-xs text-warm-600 dark:text-dark-surface-500 truncate">
                Free plan
              </div>
            </div>
            <Settings size={16} className="text-warm-500 dark:text-dark-surface-500" />
          </button>
        </div>
      </aside>

      <ConfirmDialog
        isOpen={showDeleteModal}
        onClose={handleCancelDelete}
        onConfirm={handleConfirmDelete}
        title="Delete Conversation"
        message="Are you sure you want to delete this conversation? This action is permanent and cannot be undone."
        confirmText="Delete"
        cancelText="Cancel"
        variant="danger"
      />

      <ConfirmDialog
        isOpen={showDeleteAllModal}
        onClose={handleCancelDeleteAll}
        onConfirm={handleConfirmDeleteAll}
        title="Delete All Conversations"
        message="Are you sure you want to delete ALL conversations? This will permanently delete all your chat history and cannot be undone."
        confirmText="Delete All"
        cancelText="Cancel"
        variant="danger"
      />

      {/* User Settings Modal */}
      {showUserModal && (
        <div
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
          onClick={() => setShowUserModal(false)}
        >
          <div
            className="bg-white dark:bg-dark-surface-200 rounded-xl shadow-xl w-96 max-w-[90vw] max-h-[90vh] overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="p-6 border-b border-warm-200 dark:border-dark-surface-400">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 bg-warm-300 dark:bg-dark-surface-400 rounded-full flex items-center justify-center text-warm-700 dark:text-dark-surface-600 font-medium text-lg">
                  G
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800">
                    Guest Settings
                  </h2>
                  <p className="text-sm text-warm-600 dark:text-dark-surface-500">
                    Guest user • Free plan
                  </p>
                </div>
              </div>
            </div>

            <div className="p-6 space-y-4">
              <button
                onClick={() => onNavigate?.('settings')}
                className="w-full flex items-center gap-3 p-3 rounded-lg hover:bg-warm-100 dark:hover:bg-dark-surface-300 transition-colors text-left"
              >
                <Settings size={20} className="text-warm-600 dark:text-dark-surface-500" />
                <div>
                  <div className="text-sm font-medium text-warm-900 dark:text-dark-bg-800">
                    Settings
                  </div>
                  <div className="text-xs text-warm-600 dark:text-dark-surface-500">
                    Manage your preferences
                  </div>
                </div>
              </button>

              <button
                onClick={() => {
                  setShowUserModal(false);
                  handleDeleteAllClick();
                }}
                className="w-full flex items-center gap-3 p-3 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/10 transition-colors text-left"
              >
                <Trash2 size={20} className="text-red-600 dark:text-red-400" />
                <div>
                  <div className="text-sm font-medium text-red-600 dark:text-red-400">
                    Delete All Conversations
                  </div>
                  <div className="text-xs text-red-500 dark:text-red-500">
                    Permanently delete all chat history
                  </div>
                </div>
              </button>
            </div>

            <div className="p-6 border-t border-warm-200 dark:border-dark-surface-400 bg-warm-50 dark:bg-dark-surface-100">
              <button
                onClick={() => setShowUserModal(false)}
                className="w-full px-4 py-2 text-sm font-medium text-warm-700 dark:text-dark-surface-600 hover:text-warm-900 dark:hover:text-dark-bg-800 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

import React from 'react';

import {
  AlertTriangle,
  Bot,
  Building,
  Clock,
  Edit2,
  Home,
  Mail,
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
import { useMessageStore } from '../../stores/messageStore';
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
  const { isStreaming } = useMessageStore();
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
        className={`h-full w-56 px-3 pt-6 pb-3 flex-shrink-0 flex flex-col ${className}`}
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {/* Navigation - including New Agent */}

        <nav
          className="space-y-1 pt-4"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <button
            onClick={() => onNavigate?.('home')}
            className={`w-full flex items-center gap-2 px-2 py-2 rounded-lg text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('home') ? 'bg-gradient-to-r from-primary-500 to-cyan-500 text-white shadow-lg animate-pulse-glow' : 'hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300 hover:shadow-md'}`}
          >
            <Home size={14} />
            Home
          </button>
          <button
            onClick={() => onNavigate?.('agents')}
            className={`w-full flex items-center gap-2 px-2 py-2 rounded-lg text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('agents') ? 'bg-gradient-to-r from-primary-500 to-cyan-500 text-white shadow-lg animate-pulse-glow' : 'hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300 hover:shadow-md'}`}
          >
            <Bot size={14} />
            Agents
          </button>
          <button
            onClick={() => onNavigate?.('tools')}
            className={`w-full flex items-center gap-2 px-2 py-2 rounded-lg text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('tools') ? 'bg-gradient-to-r from-primary-500 to-cyan-500 text-white shadow-lg animate-pulse-glow' : 'hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300 hover:shadow-md'}`}
          >
            <Wrench size={14} />
            Tools
          </button>
        </nav>

        <div
          className="mt-6 flex-1 flex flex-col min-h-0"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <div className="flex items-center justify-between px-2 mb-2">
            <div className="text-xs font-medium uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
              Conversations
            </div>
            <button
              onClick={async () => {
                const chatId = await createChat();
                selectChat(chatId);
                setCurrentView('chat');
              }}
              className="p-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-md transition-colors text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300"
              title="New conversation"
            >
              <Plus size={14} />
            </button>
          </div>
          <div className="space-y-0.5 overflow-auto flex-1 min-h-0">
            {chats.length === 0 ? (
              <div className="text-sm text-neutral-500 dark:text-neutral-400 px-3 py-2">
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
                    className={`w-full flex items-start gap-1.5 px-1.5 py-1 rounded-lg text-xs transition-all duration-300 text-left group ${
                      isSelected
                        ? 'bg-gradient-to-r from-primary-500 to-cyan-500 text-white shadow-lg'
                        : 'hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300 hover:shadow-md'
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
                      className="flex-1 flex items-start gap-1.5 min-w-0"
                      title={c.title}
                      disabled={editingChatId === c.id}
                    >
                      <div className="relative">
                        {isStreaming(c.id) ? (
                          <span
                            className={`mt-0.5 flex-shrink-0 text-xs animate-pulse ${isSelected ? 'text-white/70' : 'text-neutral-400 dark:text-neutral-500'}`}
                          >
                            •••
                          </span>
                        ) : (
                          <MessageSquare
                            size={14}
                            className={`mt-0.5 flex-shrink-0 ${isSelected ? 'text-white/80' : 'text-neutral-400 dark:text-neutral-500'}`}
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
                            className="w-full bg-white dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-600 rounded-md px-2 py-1 text-sm font-medium leading-snug focus:outline-none focus:ring-2 focus:ring-primary-500"
                            autoFocus
                          />
                        ) : (
                          <div
                            className={`truncate font-medium leading-tight text-left ${isSelected ? '' : ''}`}
                          >
                            {c.title}
                          </div>
                        )}
                        <div
                          className={`flex items-center gap-1 mt-0.5 text-[10px] whitespace-nowrap overflow-hidden ${isSelected ? 'text-white/70' : 'text-neutral-500 dark:text-neutral-400'}`}
                        >
                          <Clock size={10} className="flex-shrink-0" />
                          <span className="flex-shrink-0">{formatRelativeTime(updatedAt)}</span>
                          {messageCount > 0 && (
                            <>
                              <span className="flex-shrink-0">•</span>
                              <Mail size={8} className="flex-shrink-0" />
                              <span className="flex-shrink-0">{messageCount}</span>
                              <span className="flex-shrink-0">•</span>
                              <Building size={8} className="flex-shrink-0" />
                              <span className="flex-shrink-0">agency</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                    <div className="flex gap-0.5">
                      <button
                        onClick={e => handleEditClick(e, c.id, c.title)}
                        className={`opacity-0 group-hover:opacity-100 p-1 rounded transition-all duration-200 ${isSelected ? 'hover:bg-white/20 text-white/70 hover:text-white' : 'hover:bg-primary-100 dark:hover:bg-primary-900/20 text-neutral-400 hover:text-primary-600 dark:text-neutral-500 dark:hover:text-primary-400'}`}
                        title="Rename conversation"
                      >
                        <Edit2 size={10} />
                      </button>
                      <button
                        onClick={e => handleDeleteClick(e, c.id)}
                        className={`opacity-0 group-hover:opacity-100 p-1 rounded transition-all duration-200 ${isSelected ? 'hover:bg-white/20 text-white/70 hover:text-white' : 'hover:bg-red-100 dark:hover:bg-red-900/20 text-neutral-400 hover:text-red-600 dark:text-neutral-500 dark:hover:text-red-400'}`}
                        title="Delete conversation"
                      >
                        <X size={10} />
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
            className="w-full flex items-center gap-2 p-2 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors max-w-full overflow-hidden"
          >
            <div className="w-6 h-6 bg-primary-500 rounded-full flex items-center justify-center text-white font-medium text-xs">
              G
            </div>
            <div className="flex-1 text-left min-w-0">
              <div className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                Guest
              </div>
              <div className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                Free plan
              </div>
            </div>
            <Settings size={12} className="text-neutral-400 dark:text-neutral-500" />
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
            className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-96 max-w-[90vw] max-h-[90vh] overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="p-6 border-b border-neutral-200 dark:border-neutral-700">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 bg-primary-500 rounded-full flex items-center justify-center text-white font-medium text-lg">
                  G
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                    Guest Settings
                  </h2>
                  <p className="text-sm text-neutral-500 dark:text-neutral-400">
                    Guest user • Free plan
                  </p>
                </div>
              </div>
            </div>

            <div className="p-6 space-y-4">
              <button
                onClick={() => onNavigate?.('settings')}
                className="w-full flex items-center gap-3 p-3 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors text-left"
              >
                <Settings size={20} className="text-neutral-600 dark:text-neutral-400" />
                <div>
                  <div className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                    Settings
                  </div>
                  <div className="text-xs text-neutral-500 dark:text-neutral-400">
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

            <div className="p-6 border-t border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900">
              <button
                onClick={() => setShowUserModal(false)}
                className="w-full px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-neutral-100 transition-colors"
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

import React from 'react';
import ReactDOM from 'react-dom';

import {
  AlertTriangle,
  Bot,
  Building,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit2,
  Globe,
  Home,
  Mail,
  MessageSquare,
  Plus,
  RefreshCw,
  Settings,
  Terminal,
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
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

export function Sidebar({
  onNavigate,
  currentView = 'home',
  className = '',
  collapsed = false,
  onToggleCollapse,
}: SidebarProps) {
  const {
    chats,
    currentChatId,
    createChat,
    setActiveChat,
    deleteChat,
    updateChat,
    clearChats,
    listChats,
  } = useChatStateStore();
  const { agents, currentAgentId, setCurrentAgent } = useAgentStore();
  const { isStreaming } = useMessageStore();
  const [showDeleteModal, setShowDeleteModal] = React.useState(false);
  const [showDeleteAllModal, setShowDeleteAllModal] = React.useState(false);

  // Check if any agents are published
  const hasPublishedAgents = agents.some(agent => agent.remoteAccessEnabled);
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

  // Memoize deduplicated chats to avoid recalculating on every render
  const deduplicatedChats = React.useMemo(() => {
    return Object.values(
      chats.reduce(
        (acc, chat) => {
          const existing = acc[chat.id];
          if (
            !existing ||
            new Date(chat.updatedAt || chat.createdAt) >
              new Date(existing.updatedAt || existing.createdAt)
          ) {
            acc[chat.id] = chat;
          }
          return acc;
        },
        {} as Record<string, (typeof chats)[0]>
      )
    );
  }, [chats]);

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
        // deleteChat already handles navigation to home for current chat
        // No need for additional navigation logic here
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
    // clearChats already sets currentView to 'home' and currentChatId to null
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
        className={`h-full ${collapsed ? 'w-14' : 'w-64'} px-3 pt-6 pb-3 flex-shrink-0 flex flex-col transition-all duration-300 sidebar-surface ${className}`}
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {/* Collapse Toggle Button */}
        {onToggleCollapse && (
          <button
            onClick={onToggleCollapse}
            className={`${collapsed ? 'mx-auto p-1.5' : 'self-end p-1.5'} rounded-md hover:bg-white/10 text-white/60 hover:text-white transition-colors`}
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={16} />}
          </button>
        )}

        {/* Navigation - including New Agent */}
        <nav
          className={`${collapsed ? 'space-y-2' : 'space-y-1'} pt-4`}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <button
            onClick={() => onNavigate?.('home')}
            className={`w-full flex items-center ${collapsed ? 'justify-center px-1.5' : 'gap-2 px-2.5'} py-2 rounded-md text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('home') ? 'sidebar-selected text-white shadow-md' : 'hover:bg-white/10 text-white/90 hover:text-white hover:shadow-sm'}`}
            title={collapsed ? 'Home' : undefined}
          >
            <Home size={14} />
            {!collapsed && 'Home'}
          </button>
          <button
            onClick={() => onNavigate?.('agents')}
            className={`w-full flex items-center ${collapsed ? 'justify-center px-1.5' : 'gap-2 px-2.5'} py-2 rounded-md text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('agents') ? 'sidebar-selected text-white shadow-md' : 'hover:bg-white/10 text-white/90 hover:text-white hover:shadow-sm'}`}
            title={collapsed ? 'Agents' : undefined}
          >
            <div className="relative">
              <Bot size={14} />
              {hasPublishedAgents && (
                <div className="absolute -top-1 -right-1">
                  <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                  <div className="absolute inset-0 w-2 h-2 bg-green-500 rounded-full animate-ping opacity-75"></div>
                  <div className="absolute inset-0 w-2 h-2 bg-green-400 rounded-full animate-pulse opacity-40"></div>
                </div>
              )}
            </div>
            {!collapsed && 'Agents'}
          </button>
          <button
            onClick={() => onNavigate?.('tools')}
            className={`w-full flex items-center ${collapsed ? 'justify-center px-1.5' : 'gap-2 px-2.5'} py-2 rounded-md text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('tools') ? 'sidebar-selected text-white shadow-md' : 'hover:bg-white/10 text-white/90 hover:text-white hover:shadow-sm'}`}
            title={collapsed ? 'Tools' : undefined}
          >
            <Wrench size={14} />
            {!collapsed && 'Tools'}
          </button>
          <button
            onClick={() => onNavigate?.('browser')}
            className={`w-full flex items-center ${collapsed ? 'justify-center px-1.5' : 'gap-2 px-2.5'} py-2 rounded-md text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('browser') ? 'sidebar-selected text-white shadow-md' : 'hover:bg-white/10 text-white/90 hover:text-white hover:shadow-sm'}`}
            title={collapsed ? 'Browsers' : undefined}
          >
            <Globe size={14} />
            {!collapsed && 'Browsers'}
          </button>
          <button
            onClick={() => onNavigate?.('terminal')}
            className={`w-full flex items-center ${collapsed ? 'justify-center px-1.5' : 'gap-2 px-2.5'} py-2 rounded-md text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('terminal') ? 'sidebar-selected text-white shadow-md' : 'hover:bg-white/10 text-white/90 hover:text-white hover:shadow-sm'}`}
            title={collapsed ? 'Terminals' : undefined}
          >
            <Terminal size={14} />
            {!collapsed && 'Terminals'}
          </button>
          <button
            onClick={() => onNavigate?.('virtual-machine')}
            className={`w-full flex items-center ${collapsed ? 'justify-center px-1.5' : 'gap-2 px-2.5'} py-2 rounded-md text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('virtual-machine') ? 'sidebar-selected text-white shadow-md' : 'hover:bg-white/10 text-white/90 hover:text-white hover:shadow-sm'}`}
            title={collapsed ? 'Virtual Machines' : undefined}
          >
            <Building size={14} />
            {!collapsed && 'Virtual Machines'}
          </button>
        </nav>

        {!collapsed && (
          <div
            className="mt-6 flex-1 flex flex-col min-h-0"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            <div className="flex items-center justify-between px-2 mb-2">
              <div className="text-xs font-medium uppercase tracking-wider text-white/70">
                Conversations
              </div>
              <button
                onClick={async () => {
                  const chatId = await createChat();
                  setActiveChat(chatId, 'chat');
                }}
                className="p-1.5 hover:bg-white/10 rounded-md transition-colors text-white/60 hover:text-white"
                title="New conversation"
              >
                <Plus size={16} />
              </button>
              <button
                onClick={async () => {
                  await listChats();
                }}
                className="p-1.5 hover:bg-white/10 rounded-md transition-colors text-white/60 hover:text-white"
                title="Refresh conversations"
              >
                <RefreshCw size={16} />
              </button>
            </div>
            <div className="space-y-0.5 overflow-auto flex-1 min-h-0">
              {deduplicatedChats.length === 0 ? (
                <div className="text-sm text-white/70 px-3 py-2">No conversations yet</div>
              ) : (
                deduplicatedChats.map(c => {
                  const updatedAt =
                    (c as any).updatedAt || (c as any).lastUpdated || (c as any).createdAt;
                  const messageCount = (c as any).messageCount ?? (c as any).messages?.length ?? 0;
                  const isSelected = currentChatId === c.id && currentView === 'chat';
                  return (
                    <div
                      key={c.id}
                      className={`w-full flex items-start gap-2 px-2 py-1.5 rounded-lg text-sm transition-all duration-300 text-left group relative ${
                        isSelected
                          ? 'sidebar-selected text-white shadow-lg'
                          : 'hover:bg-white/10 text-white/90 hover:text-white hover:shadow-md'
                      }`}
                    >
                      <button
                        onClick={() => {
                          console.log('🔄 [SIDEBAR] Clicking chat:', c.id, c.title);
                          try {
                            setActiveChat(c.id, 'chat');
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
                            <span
                              className={`mt-0.5 flex-shrink-0 text-sm animate-pulse ${isSelected ? 'text-white/70' : 'text-neutral-400 dark:text-neutral-500'}`}
                            >
                              •••
                            </span>
                          ) : (
                            <MessageSquare
                              size={16}
                              className={`mt-0.5 flex-shrink-0 ${isSelected ? 'text-white/80' : 'text-white/60'}`}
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
                            className={`flex items-center gap-1 mt-0.5 text-[11px] whitespace-nowrap overflow-hidden ${isSelected ? 'text-white/70' : 'text-white/50'}`}
                          >
                            <Clock size={12} className="flex-shrink-0" />
                            <span className="flex-shrink-0">{formatRelativeTime(updatedAt)}</span>
                            {messageCount > 0 && (
                              <>
                                <span className="flex-shrink-0">•</span>
                                <Mail size={10} className="flex-shrink-0" />
                                <span className="flex-shrink-0">{messageCount}</span>
                                <span className="flex-shrink-0">•</span>
                                <Building size={10} className="flex-shrink-0" />
                                <span className="flex-shrink-0">agency</span>
                              </>
                            )}
                          </div>
                        </div>
                      </button>

                      {/* Action buttons positioned absolutely over title area only */}
                      <div className="absolute top-0 right-0 flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity duration-200 z-10">
                        <button
                          onClick={e => handleEditClick(e, c.id, c.title)}
                          className={`p-1.5 rounded transition-all duration-200 ${isSelected ? 'hover:bg-white/20 text-white/70 hover:text-white' : 'hover:bg-white/20 text-white/60 hover:text-white'}`}
                          title="Rename conversation"
                        >
                          <Edit2 size={12} />
                        </button>
                        <button
                          onClick={e => handleDeleteClick(e, c.id)}
                          className={`p-1.5 rounded transition-all duration-200 ${isSelected ? 'hover:bg-white/20 text-white/70 hover:text-white' : 'hover:bg-red-500/20 text-white/60 hover:text-red-300'}`}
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
        )}

        {/* User Profile - At Bottom */}
        <div
          className="flex-shrink-0 mt-auto"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <button
            onClick={() => setShowUserModal(true)}
            className={`w-full flex items-center ${collapsed ? 'justify-center p-1.5' : 'gap-2 p-2'} rounded-lg hover:bg-white/10 text-white/60 hover:text-white transition-colors max-w-full overflow-hidden`}
            title={collapsed ? 'Settings' : undefined}
          >
            <User
              size={collapsed ? 12 : 16}
              className="text-white/60 hover:text-white transition-colors"
            />
            {!collapsed && (
              <>
                <div className="flex-1 text-left min-w-0">
                  <div className="text-xs font-medium text-white truncate">Guest</div>
                  <div className="text-xs text-white/60 truncate">Free plan</div>
                </div>
                <Settings size={12} className="text-white/60" />
              </>
            )}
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
      {showUserModal &&
        ReactDOM.createPortal(
          <div
            className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
            onClick={() => setShowUserModal(false)}
          >
            <div
              className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-96 max-w-[90vw] max-h-[90vh] overflow-hidden"
              onClick={e => e.stopPropagation()}
            >
              <div className="relative p-6 border-b border-neutral-200 dark:border-neutral-700">
                <button
                  onClick={() => setShowUserModal(false)}
                  className="absolute top-4 right-4 p-2 rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
                  aria-label="Close"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                  >
                    <path
                      d="M12 4L4 12M4 4l8 8"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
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
                  onClick={() => {
                    onNavigate?.('settings');
                    setShowUserModal(false);
                  }}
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
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

import React from 'react';
import ReactDOM from 'react-dom';

import {
  Bell,
  Bot,
  CheckCircle,
  ChevronLeft,
  ChevronRight,
  Crown,
  Download,
  Globe,
  Home,
  Settings,
  Terminal,
  User,
  Wrench
} from 'lucide-react';

import { User as UserType } from '@aglit-ai/types';
import { useAutoUpdater } from '../../hooks/useAutoUpdater';
import { useUserContext } from '../../hooks/useUser';
import { useAgentStatusStore } from '../../stores/agentStatusStore';
import { useAgentStore } from '../../stores/agentStore';
import { View, useChatStateStore } from '../../stores/chatStateStore';
import { useMessageStore } from '../../stores/messageStore';
import { ConfirmDialog } from './Dialog';
import { UpgradePlanDialog } from './UpgradePlanDialog';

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
  const { checkForUpdates, updateStatus, isElectron } = useAutoUpdater();
  const { subscription } = useUserContext();
  const [showDeleteModal, setShowDeleteModal] = React.useState(false);
  const [showDeleteAllModal, setShowDeleteAllModal] = React.useState(false);
  const [user, setUser] = React.useState<UserType | null>(null);
  const [isSigningIn, setIsSigningIn] = React.useState(false);
  const [isCheckingUpdates, setIsCheckingUpdates] = React.useState(false);

  // Use store for centralized agent status management
  const hasPublishedAgents = useAgentStatusStore(state => state.hasAnyPublishedAgents());

  // Refresh agent statuses when agents change
  React.useEffect(() => {
    if (agents.length > 0) {
      const agentIds = agents.map(agent => agent.id);
      useAgentStatusStore.getState().refreshAllAgents(agentIds);
    }
  }, [agents]);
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

  const handleCheckForUpdates = async () => {
    setIsCheckingUpdates(true);
    try {
      await checkForUpdates();
    } finally {
      setTimeout(() => setIsCheckingUpdates(false), 2000);
    }
  };

  const handleGoogleSignIn = async () => {
    if (isSigningIn) return;

    setIsSigningIn(true);
    try {
      // Get OAuth URL from the backend
      const response = await window.electronAPI.invoke('api', {
        method: 'GET',
        path: '/oauth/google/auth-url',
      });

      if (!response.authUrl) {
        throw new Error('Failed to get OAuth URL from server');
      }

      console.log('🔐 Opening OAuth URL:', response.authUrl);

      // Open OAuth URL in system browser
      if (window.electronAPI?.invoke) {
        await window.electronAPI.invoke('openExternal', response.authUrl);
      } else {
        window.open(response.authUrl, '_blank');
      }

      // Poll for authentication completion
      pollForAuthCompletion();
    } catch (error) {
      console.error('Google sign-in failed:', error);
      setIsSigningIn(false);
    }
  };

  const pollForAuthCompletion = async () => {
    const maxAttempts = 30;
    let attempts = 0;

    const poll = async () => {
      if (attempts >= maxAttempts) {
        console.log('⏰ OAuth polling timeout');
        setIsSigningIn(false);
        return;
      }

      try {
        // Check if user is authenticated via OAuth router
        const response = await window.electronAPI.invoke('api', {
          method: 'GET',
          path: '/oauth/user',
        });

        if (response.user) {
          const user = response.user;

          console.log('✅ OAuth completed - authenticated user:', user.email);
          setUser(user);
          setIsSigningIn(false);
          return;
        }
      } catch (error) {
        console.log('🔐 No user cookie found yet, continuing to poll...');
      }

      attempts++;
      setTimeout(poll, 3000); // Poll every 3 seconds
    };

    poll();
  };

  const handleSignOut = async () => {
    try {
      // Call the proper logout API endpoint
      await window.electronAPI.invoke('api', {
        method: 'POST',
        path: '/oauth/logout',
      });

      setUser(null);
      console.log('✅ User signed out successfully');
    } catch (error) {
      console.error('Sign out failed:', error);
      // Clear local state anyway
      setUser(null);
    }
  };

  // Check if user is already logged in on component mount
  React.useEffect(() => {
    const checkAuthStatus = async () => {
      try {
        // Check if user is authenticated via OAuth router
        const response = await window.electronAPI.invoke('api', {
          method: 'GET',
          path: '/oauth/user',
        });

        if (response.user) {
          setUser(response.user);
          console.log('✅ Found existing user session:', response.user.email);
        }
      } catch (error) {
        // User not authenticated, stay as guest
        console.log('🔐 No existing user session found');
      }
    };

    checkAuthStatus();
  }, []);

  return (
    <>
      <aside
        className={`h-full ${collapsed ? 'w-14' : 'w-48'} px-3 pt-6 pb-3 flex-shrink-0 flex flex-col transition-all duration-300 sidebar-surface ${className}`}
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
          {/* Temporarily hidden - Terminal Page
          <button
            onClick={() => onNavigate?.('terminal')}
            className={`w-full flex items-center ${collapsed ? 'justify-center px-1.5' : 'gap-2 px-2.5'} py-2 rounded-md text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('terminal') ? 'sidebar-selected text-white shadow-md' : 'hover:bg-white/10 text-white/90 hover:text-white hover:shadow-sm'}`}
            title={collapsed ? 'Terminals' : undefined}
          >
            <Terminal size={14} />
            {!collapsed && 'Terminals'}
          </button>
          */}
          {/*
          <button
            onClick={() => onNavigate?.('virtual-machine')}
            className={`w-full flex items-center ${collapsed ? 'justify-center px-1.5' : 'gap-2 px-2.5'} py-2 rounded-md text-sm font-medium transition-all duration-300 transform hover:scale-105 ${isActiveView('virtual-machine') ? 'sidebar-selected text-white shadow-md' : 'hover:bg-white/10 text-white/90 hover:text-white hover:shadow-sm'}`}
            title={collapsed ? 'Virtual Machines' : undefined}
          >
            <Building size={14} />
            {!collapsed && 'Virtual Machines'}
          </button>
          */}
        </nav>

        {/*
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
        */}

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
                  <div className="text-xs font-medium text-white truncate">
                    {user ? `${user.firstName} ${user.lastName}` : 'Guest'}
                  </div>
                  <div className="text-xs text-white/60 truncate">
                    {subscription.plan === 'Free' ? 'Free plan' :
                     subscription.plan === 'Pro' ? 'Pro plan' :
                     subscription.plan === 'Business' ? 'Business plan' :
                     subscription.plan === 'Enterprise' ? 'Enterprise plan' : 'Free plan'}
                  </div>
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
              className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-[500px] max-w-[90vw] max-h-[90vh] overflow-hidden"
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
                  <div className="w-12 h-12 rounded-full overflow-hidden bg-primary-500 flex items-center justify-center text-white font-medium text-lg">
                    {user?.profilePicture ? (
                      <img
                        src={user.profilePicture}
                        alt={`${user.firstName} ${user.lastName}`}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      user ? `${user.firstName?.charAt(0)}${user.lastName?.charAt(0)}` : 'G'
                    )}
                  </div>
                  <div>
                    <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                      {user ? `${user.firstName} ${user.lastName}` : 'Guest Settings'}
                    </h2>
                    <p className="text-sm text-neutral-500 dark:text-neutral-400">
                      {user ? `${subscription.plan === 'Free' ? 'Free' :
                                subscription.plan === 'Pro' ? 'Pro' :
                                subscription.plan === 'Business' ? 'Business' :
                                subscription.plan === 'Enterprise' ? 'Enterprise' : 'Free'} Plan • ${user.email}` : 'Not signed in'}
                    </p>
                  </div>
                </div>
              </div>


              <div className="p-6 max-h-[60vh] overflow-y-auto space-y-6">

                {/* Notifications Section */}
                <section>
                  <div className="flex items-center gap-2 mb-3">
                    <Bell size={16} className="text-neutral-700 dark:text-neutral-300" />
                    <h3 className="text-md font-medium text-neutral-900 dark:text-neutral-100">
                      Notifications
                    </h3>
                  </div>
                  <div className="p-3 rounded-lg border border-neutral-200 dark:border-neutral-600 bg-neutral-50 dark:bg-neutral-700 space-y-3">
                    <label className="flex items-center justify-between">
                      <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                        Desktop Notifications
                      </span>
                      <input
                        type="checkbox"
                        defaultChecked
                        className="w-4 h-4 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                      />
                    </label>
                    <label className="flex items-center justify-between">
                      <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                        Sound Notifications
                      </span>
                      <input
                        type="checkbox"
                        defaultChecked={false}
                        className="w-4 h-4 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                      />
                    </label>
                  </div>
                </section>


                {/* Updates Section */}
                {isElectron && (
                  <section>
                    <div className="flex items-center gap-2 mb-3">
                      <Download size={16} className="text-neutral-700 dark:text-neutral-300" />
                      <h3 className="text-md font-medium text-neutral-900 dark:text-neutral-100">
                        Updates
                      </h3>
                    </div>
                    <div className="p-3 rounded-lg border border-neutral-200 dark:border-neutral-600 bg-neutral-50 dark:bg-neutral-700 space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                            Aglit AI v{import.meta.env.VITE_APP_VERSION || '0.3.0'}
                          </p>
                          <p className="text-xs text-neutral-600 dark:text-neutral-400">
                            {updateStatus.updateDownloaded
                              ? 'Update ready to install'
                              : updateStatus.isChecking
                                ? 'Checking for updates...'
                                : 'Application is up to date'}
                          </p>
                        </div>
                        {updateStatus.updateDownloaded ? (
                          <CheckCircle size={16} className="text-blue-600 dark:text-blue-400" />
                        ) : (
                          <button
                            onClick={handleCheckForUpdates}
                            disabled={isCheckingUpdates || updateStatus.isChecking}
                            className="px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-md transition-colors flex items-center gap-1.5"
                          >
                            <Download
                              size={12}
                              className={
                                isCheckingUpdates || updateStatus.isChecking ? 'animate-pulse' : ''
                              }
                            />
                            {isCheckingUpdates || updateStatus.isChecking
                              ? 'Checking...'
                              : 'Check for Updates'}
                          </button>
                        )}
                      </div>

                      <div className="space-y-2">
                        <label className="flex items-center justify-between">
                          <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                            Automatic Updates
                          </span>
                          <input
                            type="checkbox"
                            defaultChecked
                            className="w-4 h-4 text-neutral-900 bg-gray-100 border-gray-300 rounded focus:ring-neutral-500 dark:focus:ring-neutral-400 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600 dark:text-neutral-100"
                          />
                        </label>
                        <p className="text-xs text-neutral-600 dark:text-neutral-400">
                          Automatically check for and download updates in the background
                        </p>
                      </div>
                    </div>
                  </section>
                )}

                {/* Subscription Section */}
                {user && (
                  <section>
                    <div className="flex items-center gap-2 mb-3">
                      <Crown size={16} className="text-neutral-700 dark:text-neutral-300" />
                      <h3 className="text-md font-medium text-neutral-900 dark:text-neutral-100">
                        Subscription
                      </h3>
                    </div>
                    <div className="p-3 rounded-lg border border-neutral-200 dark:border-neutral-600 bg-neutral-50 dark:bg-neutral-700 space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                            {subscription.plan === 'Free' ? 'Free Plan' :
                             subscription.plan === 'Pro' ? 'Pro Plan' :
                             subscription.plan === 'Business' ? 'Business Plan' :
                             subscription.plan === 'Enterprise' ? 'Enterprise Plan' : 'Current Plan'}
                          </p>
                          <p className="text-xs text-neutral-600 dark:text-neutral-400">
                            {subscription.plan === 'Free'
                              ? 'Upgrade to unlock premium features and agent publishing'
                              : 'Access to premium features and agent publishing'
                            }
                          </p>
                        </div>
                        {subscription.plan !== 'Enterprise' && (
                          <UpgradePlanDialog
                            currentTier={subscription.plan === 'Free' ? 'free' : subscription.plan === 'Pro' ? 'pro' : subscription.plan === 'Business' ? 'business' : 'enterprise'}
                            currentPlan={subscription.plan}
                            size="sm"
                            variant="primary-light"
                            className="shine-button"
                          >
                            {subscription.plan === 'Free' ? 'Upgrade' : 'Update Plan'}
                          </UpgradePlanDialog>
                        )}
                      </div>
                    </div>
                  </section>
                )}

              </div>

              {/* Footer with Sign out (only when signed in) */}
              {user && (
                <div className="px-6 py-4 border-t border-neutral-200 dark:border-neutral-600 bg-neutral-50 dark:bg-neutral-700">
                  <div className="flex justify-center">
                    <button
                      onClick={handleSignOut}
                      className="px-4 py-2 text-sm font-medium text-neutral-700 bg-white hover:bg-neutral-50 border border-neutral-300 rounded-md transition-colors"
                    >
                      Sign out
                    </button>
                  </div>
                </div>
              )}

              {/* Footer with Sign in (only when not signed in) */}
              {!user && (
                <div className="px-6 py-4 border-t border-neutral-200 dark:border-neutral-600 bg-neutral-50 dark:bg-neutral-700">
                  <div className="flex justify-center">
                    <button
                      onClick={handleGoogleSignIn}
                      disabled={isSigningIn}
                      className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md transition-colors flex items-center gap-2"
                    >
                      {isSigningIn ? (
                        <>
                          <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                          Signing in...
                        </>
                      ) : (
                        <>
                          <svg className="w-4 h-4" viewBox="0 0 24 24">
                            <path fill="currentColor" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                            <path fill="currentColor" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                            <path fill="currentColor" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
                            <path fill="currentColor" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                          </svg>
                          Sign in with Google
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

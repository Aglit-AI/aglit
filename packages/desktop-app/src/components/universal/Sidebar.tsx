import React from 'react';

import {
  Bot,
  CheckCircle,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Crown,
  Download,
  Globe,
  Home,
  CalendarClock,
  Settings,
  Terminal,
  User,
  Wrench
} from 'lucide-react';

import { SessionConversation, User as UserType } from '@aglit-ai/types';
import api from '../../hooks/api';
import { useAutoUpdater } from '../../hooks/useAutoUpdater';
import { useUserContext } from '../../hooks/useUser';
import { useAgentStatusStore } from '../../stores/agentStatusStore';
import { useAgentStore } from '../../stores/agentStore';
import { View, useChatStateStore } from '../../stores/chatStateStore';
import { useThemeStore } from '../../stores/themeStore';
import { AgentSessionDialog } from './AgentSessionDialog';
import { ConfirmDialog, Dialog } from './Dialog';
import { RecentConversationsPanel } from './RecentConversationsPanel';
import { UpgradePlanDialog } from './UpgradePlanDialog';
import { ensureCliProviderLogin } from '../../utils/cliAuth';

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
  const { theme, setTheme } = useThemeStore();
  const [chatToDelete, setChatToDelete] = React.useState<string | null>(null);
  const [editingChatId, setEditingChatId] = React.useState<string | null>(null);
  const [editingTitle, setEditingTitle] = React.useState('');
  const [llmProvider, setLlmProvider] = React.useState<'anthropic' | 'openai' | null>(null);
  const [isSavingProvider, setIsSavingProvider] = React.useState(false);
  const [sessionDialogState, setSessionDialogState] = React.useState<{
    isOpen: boolean;
    session: SessionConversation | null;
    agentId: string | null;
    provider: 'claude' | 'codex';
  }>({
    isOpen: false,
    session: null,
    agentId: null,
    provider: 'claude'
  });
  const profilePicture =
    user && typeof (user as any).profilePicture === 'string'
      ? ((user as any).profilePicture as string)
      : undefined;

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
      const response = await api.call<{ authUrl?: string }>({
        method: 'GET',
        path: '/oauth/google/auth-url',
      });

      if (!response.authUrl) {
        throw new Error('Failed to get OAuth URL from server');
      }

      console.log('🔐 Opening OAuth URL:', response.authUrl);

      // Open OAuth URL in system browser
      if (window.electronAPI?.openExternal) {
        await window.electronAPI.openExternal(response.authUrl);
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
        const response = await api.call<{ user?: UserType }>({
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
      await api.call({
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

  // Fetch LLM provider setting on component mount
  React.useEffect(() => {
    const fetchLlmProvider = async () => {
      try {
        const response = await api.call<{
          success: boolean;
          settings: {
            llmProvider?: 'anthropic' | 'openai';
          };
        }>({
          method: 'GET',
          path: '/system/user-settings',
        });

        if (response.success && response.settings.llmProvider) {
          setLlmProvider(response.settings.llmProvider);
        }
      } catch (error) {
        console.error('Failed to fetch LLM provider:', error);
      }
    };

    fetchLlmProvider();
  }, []); // Empty dependency array - fetch once on mount

  const handleLlmProviderChange = async (provider: 'anthropic' | 'openai') => {
    setIsSavingProvider(true);
    try {
      await api.call({
        method: 'PUT',
        path: '/system/user-settings',
        body: { llmProvider: provider },
      });

      setLlmProvider(provider);
      console.log(`✅ LLM provider updated to: ${provider}`);

      try {
        const result = await ensureCliProviderLogin(provider);

        if (result.openedTerminal) {
          const providerLabel = provider === 'anthropic' ? 'Claude Code' : 'Codex';
          window.alert(
            `We opened a terminal so you can finish signing in to ${providerLabel}. ` +
            'Once you complete the login flow, the aglit CLI will manage tool usage for you.'
          );
        }
      } catch (loginError) {
        console.error('⚠️ Failed to trigger CLI login flow:', loginError);
      }
    } catch (error) {
      console.error('❌ Failed to update LLM provider:', error);
    } finally {
      setIsSavingProvider(false);
    }
  };

  const sidebarWidthClass = collapsed ? 'w-[40px]' : 'w-[180px]';

  const navButtonClass = (view: View) =>
    [
      'group relative w-full flex items-center rounded-2xl text-sm font-semibold tracking-tight transition-all duration-300',
      collapsed ? 'justify-center px-2 py-2.5' : 'gap-2 px-1.5 py-2.5',
      isActiveView(view)
        ? 'bg-slate-950/90 text-white shadow-[0_18px_55px_rgba(2,6,23,0.5)] border border-transparent'
        : 'text-slate-300 hover:text-white hover:bg-slate-900/60 border border-transparent'
    ].join(' ');

  // Check if user is already logged in on component mount
  React.useEffect(() => {
    const checkAuthStatus = async () => {
      try {
        // Check if user is authenticated via OAuth router
        const response = await api.call<{ user?: UserType }>({
          method: 'GET',
          path: '/oauth/user',
        });

        if (response.user) {
          setUser(response.user);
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
        className={`relative flex h-full flex-shrink-0 flex-col transition-all duration-300 ${sidebarWidthClass} ${className}`}
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        <div
          className={`relative flex h-full flex-col ${collapsed ? 'rounded-[12px]' : 'rounded-[18px]'} bg-slate-950/78 text-slate-100 shadow-none backdrop-blur-[24px] transition-all duration-300`}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          {onToggleCollapse && (
            <button
              onClick={onToggleCollapse}
              className={`${collapsed ? 'mx-auto mt-3 p-1.5' : 'ml-auto mr-2 mt-3 p-1.5'} rounded-[14px] border border-white/10 bg-slate-900/65 text-slate-200 transition-all duration-200 hover:bg-slate-800/80 hover:text-white`}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={16} />}
            </button>
          )}

          <nav className={`${collapsed ? 'space-y-1' : 'space-y-1'} ${collapsed ? 'px-1 pt-4' : 'px-1 pt-4'}`}>
            <button
              onClick={() => onNavigate?.('home')}
              className={`${navButtonClass('home')} hover:-translate-y-[1px]`}
              title={collapsed ? 'Home' : undefined}
            >
              <Home size={16} className="transition-transform duration-300 group-hover:scale-110" />
              {!collapsed && 'Home'}
            </button>
            <button
              onClick={() => onNavigate?.('agents')}
              className={`${navButtonClass('agents')} hover:-translate-y-[1px]`}
              title={collapsed ? 'Agents' : undefined}
            >
              <div className="relative">
                <Bot size={16} className="transition-transform duration-300 group-hover:scale-110" />
                {hasPublishedAgents && (
                  <div className="absolute -top-1 -right-1">
                    <div className="h-2 w-2 rounded-full bg-green-400"></div>
                    <div className="absolute inset-0 h-2 w-2 rounded-full bg-green-400 opacity-60 animate-ping"></div>
                  </div>
                )}
              </div>
              {!collapsed && 'Agents'}
            </button>
            <button
              onClick={() => onNavigate?.('tasks')}
              className={`${navButtonClass('tasks')} hover:-translate-y-[1px]`}
              title={collapsed ? 'Tasks' : undefined}
            >
              <CalendarClock size={16} className="transition-transform duration-300 group-hover:scale-110" />
              {!collapsed && 'Tasks'}
            </button>
            <button
              onClick={() => onNavigate?.('tools')}
              className={`${navButtonClass('tools')} hover:-translate-y-[1px]`}
              title={collapsed ? 'Tools' : undefined}
            >
              <Wrench size={16} className="transition-transform duration-300 group-hover:scale-110" />
              {!collapsed && 'Tools'}
            </button>
            <button
              onClick={() => onNavigate?.('browser')}
              className={`${navButtonClass('browser')} hover:-translate-y-[1px]`}
              title={collapsed ? 'Browsers' : undefined}
            >
              <Globe size={16} className="transition-transform duration-300 group-hover:scale-110" />
              {!collapsed && 'Browsers'}
            </button>
            <button
              onClick={() => onNavigate?.('terminal')}
              className={`${navButtonClass('terminal')} hover:-translate-y-[1px]`}
              title={collapsed ? 'Terminals' : undefined}
            >
              <Terminal size={16} className="transition-transform duration-300 group-hover:scale-110" />
              {!collapsed && 'Terminals'}
            </button>
          </nav>

          {/* Recent Conversations Panel */}
          <div className="mt-6 flex-1 overflow-hidden flex flex-col">
            {!collapsed && (
              <RecentConversationsPanel
                onConversationClick={async (summary, context) => {
                  const { isActive, isSynthetic, activeEntry } = context;
                  const agentId = summary.agentId;
                  const sessionId = summary.id;

                  const fallbackProvider = activeEntry?.provider === 'codex' ? 'codex' : 'claude';

                  const openDialog = (
                    conversation: SessionConversation | null,
                    provider: 'claude' | 'codex',
                    overrideAgentId?: string
                  ) => {
                    setSessionDialogState({
                      isOpen: true,
                      session: conversation,
                      agentId: overrideAgentId || agentId,
                      provider
                    });
                  };

                  const buildSyntheticConversation = (): SessionConversation => ({
                    id: sessionId,
                    agentId,
                    agentName: summary.agentName,
                    sessionPath: '',
                    startTime: new Date(summary.lastActivity),
                    lastActivity: new Date(summary.lastActivity),
                    title: summary.title || 'Active session',
                    messages: [],
                    toolExecutions: [],
                    metadata: {
                      provider: fallbackProvider
                    }
                  });

                  if (isActive && isSynthetic) {
                    openDialog(buildSyntheticConversation(), fallbackProvider);
                    return;
                  }

                  try {
                    const result = await api.call<{
                      success: boolean;
                      conversation: SessionConversation;
                    }>({
                      method: 'GET',
                      path: `/session-history/session/${sessionId}?agentId=${agentId}`
                    });

                    if (result.success && result.conversation) {
                      const providerLabel = result.conversation.metadata?.provider?.toLowerCase();
                      const normalizedProvider = providerLabel === 'codex' ? 'codex' : 'claude';
                      openDialog(
                        result.conversation,
                        normalizedProvider,
                        result.conversation.agentId || agentId
                      );
                      return;
                    }

                    console.warn('⚠️ Failed to load conversation from history, falling back to synthetic session.');
                    openDialog(buildSyntheticConversation(), fallbackProvider);
                  } catch (error) {
                    console.error('Failed to load conversation:', error);
                    if (isActive) {
                      openDialog(buildSyntheticConversation(), fallbackProvider);
                    }
                  }
                }}
              />
            )}
          </div>

          <div className={`${collapsed ? 'px-1 pb-4' : 'px-1 pb-4'}`}>
            <button
              onClick={() => setShowUserModal(true)}
              className={`w-full overflow-hidden rounded-2xl border border-white/20 bg-white/85 text-slate-900 transition-all duration-200 hover:bg-white/95 hover:text-slate-900 ${collapsed ? 'flex justify-center p-2' : 'flex items-center gap-2 px-1.5 py-2.5'} dark:border-white/10 dark:bg-slate-950/70 dark:text-slate-200 dark:hover:bg-slate-900/70 dark:hover:text-white`}
              title={collapsed ? 'Settings' : undefined}
            >
              <User size={collapsed ? 14 : 16} className="text-current" />
              {!collapsed && (
                <>
                <div className="min-w-0 flex-1 text-left">
                  <div className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                    {user ? `${user.firstName} ${user.lastName}` : 'Guest'}
                  </div>
                  <div className="truncate text-[11px] text-slate-500 dark:text-slate-300">
                    {subscription.plan === 'Free'
                      ? 'Free plan'
                      : subscription.plan === 'Pro'
                          ? 'Pro plan'
                          : subscription.plan === 'Business'
                            ? 'Business plan'
                            : subscription.plan === 'Enterprise'
                              ? 'Enterprise plan'
                              : 'Free plan'}
                    </div>
                  </div>
                <Settings size={12} className="text-slate-400 dark:text-slate-300" />
                </>
              )}
            </button>
          </div>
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
      <Dialog
        isOpen={showUserModal}
        onClose={() => setShowUserModal(false)}
        title="Settings"
        maxWidth="lg"
      >
        {/* User Profile Header */}
        <div className="flex items-center gap-3 mb-6 pb-6 border-b border-blue-400/20">
          <div className="w-12 h-12 rounded-full overflow-hidden bg-gradient-to-r from-blue-500 to-cyan-500 flex items-center justify-center text-white font-medium text-lg">
            {profilePicture ? (
              <img
                src={profilePicture}
                alt={`${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'User profile picture'}
                className="w-full h-full object-cover"
              />
            ) : (
              user ? `${user.firstName?.charAt(0) ?? ''}${user.lastName?.charAt(0) ?? ''}` : 'G'
            )}
          </div>
          <div>
            <h3 className="text-lg font-semibold text-blue-100">
              {user ? `${user.firstName} ${user.lastName}` : 'Guest'}
            </h3>
            <p className="text-sm text-blue-100/70">
              {user ? `${subscription.plan === 'Free' ? 'Free' :
                        subscription.plan === 'Pro' ? 'Pro' :
                        subscription.plan === 'Business' ? 'Business' :
                        subscription.plan === 'Enterprise' ? 'Enterprise' : 'Free'} Plan • ${user.email}` : 'Not signed in'}
            </p>
          </div>
        </div>

        <div className="space-y-6 max-h-[60vh] overflow-y-auto">

          {/* Subscription Section - MOVED TO TOP */}
          {user && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <Crown size={16} className="text-blue-300" />
                <h4 className="text-md font-medium text-blue-100">
                  Subscription
                </h4>
              </div>
              <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-blue-100">
                      {subscription.plan === 'Free' ? 'Free Plan' :
                       subscription.plan === 'Pro' ? 'Pro Plan' :
                       subscription.plan === 'Business' ? 'Business Plan' :
                       subscription.plan === 'Enterprise' ? 'Enterprise Plan' : 'Current Plan'}
                    </p>
                    <p className="text-xs text-blue-100/60">
                      {subscription.plan === 'Free'
                        ? 'Upgrade to unlock premium features and rights to commercialize'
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

          {/* LLM Provider Section - NEW */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <Cpu size={16} className="text-blue-300" />
              <h4 className="text-md font-medium text-blue-100">
                AI Provider
              </h4>
            </div>
            <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30">
              <div className="text-xs text-blue-100/60 mb-3 space-y-1">
                <p>Select which AI provider you have a subscription with.</p>
                <p>Aglit CLI will manage tool use on your behalf once you are signed in.</p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => handleLlmProviderChange('anthropic')}
                  disabled={isSavingProvider}
                  className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-lg border transition-all ${
                    llmProvider === 'anthropic'
                      ? 'border-cyan-400 bg-cyan-400/10'
                      : 'border-blue-400/30 bg-slate-800/50 hover:border-blue-400/50'
                  } disabled:opacity-50`}
                >
                  <img src="/anthropic.png" alt="Anthropic" className="w-4 h-4 object-contain" />
                  <span className="text-sm font-medium text-blue-100">Anthropic</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleLlmProviderChange('openai')}
                  disabled={isSavingProvider}
                  className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-lg border transition-all ${
                    llmProvider === 'openai'
                      ? 'border-cyan-400 bg-cyan-400/10'
                      : 'border-blue-400/30 bg-slate-800/50 hover:border-blue-400/50'
                  } disabled:opacity-50`}
                >
                  <img src="/chat-gpt.png" alt="OpenAI" className="w-4 h-4 object-contain" />
                  <span className="text-sm font-medium text-blue-100">OpenAI</span>
                </button>
              </div>
            </div>
          </section>

          {/* Appearance Section - COMMENTED OUT */}
          {/* <section>
            <div className="flex items-center gap-2 mb-3">
              <Settings size={16} className="text-blue-300" />
              <h4 className="text-md font-medium text-blue-100">
                Appearance
              </h4>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-blue-400/30 bg-slate-900/30 px-4 py-3">
              <div>
                <p className="text-sm font-medium text-blue-100">
                  Theme preference
                </p>
                <p className="text-xs text-blue-100/60">
                  Switch between light and dark mode for the desktop app
                </p>
              </div>
              <div className="flex items-center gap-2 rounded-full bg-slate-800/50 p-1">
                <button
                  type="button"
                  onClick={() => setTheme('light')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-full transition ${
                    theme === 'light'
                      ? 'bg-blue-500 text-white shadow-sm'
                      : 'text-blue-200 hover:text-blue-100'
                  }`}
                >
                  Light
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('dark')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-full transition ${
                    theme === 'dark'
                      ? 'bg-blue-500 text-white shadow-sm'
                      : 'text-blue-200 hover:text-blue-100'
                  }`}
                >
                  Dark
                </button>
              </div>
            </div>
          </section> */}

          {/* Notifications Section - COMMENTED OUT */}
          {/* <section>
            <div className="flex items-center gap-2 mb-3">
              <Bell size={16} className="text-blue-300" />
              <h4 className="text-md font-medium text-blue-100">
                Notifications
              </h4>
            </div>
            <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-3">
              <label className="flex items-center justify-between">
                <span className="text-sm font-medium text-blue-100">
                  Desktop Notifications
                </span>
                <input
                  type="checkbox"
                  defaultChecked
                  className="w-4 h-4 text-blue-600 bg-slate-800 border-blue-400/30 rounded focus:ring-blue-500 focus:ring-2"
                />
              </label>
              <label className="flex items-center justify-between">
                <span className="text-sm font-medium text-blue-100">
                  Sound Notifications
                </span>
                <input
                  type="checkbox"
                  defaultChecked={false}
                  className="w-4 h-4 text-blue-600 bg-slate-800 border-blue-400/30 rounded focus:ring-blue-500 focus:ring-2"
                />
              </label>
            </div>
          </section> */}

          {/* Updates Section */}
          {isElectron && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <Download size={16} className="text-blue-300" />
                <h4 className="text-md font-medium text-blue-100">
                  Updates
                </h4>
              </div>
              <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-blue-100">
                      Aglit AI v{import.meta.env.VITE_APP_VERSION || '0.3.0'}
                    </p>
                    <p className="text-xs text-blue-100/60">
                      {updateStatus.updateDownloaded
                        ? 'Update ready to install'
                        : updateStatus.isChecking
                          ? 'Checking for updates...'
                          : 'Application is up to date'}
                    </p>
                  </div>
                  {updateStatus.updateDownloaded ? (
                    <CheckCircle size={16} className="text-green-400" />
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
                    <span className="text-sm font-medium text-blue-100">
                      Automatic Updates
                    </span>
                    <input
                      type="checkbox"
                      defaultChecked
                      className="w-4 h-4 text-blue-600 bg-slate-800 border-blue-400/30 rounded focus:ring-blue-500 focus:ring-2"
                    />
                  </label>
                  <p className="text-xs text-blue-100/60">
                    Automatically check for and download updates in the background
                  </p>
                </div>
              </div>
            </section>
          )}

          {/* Data Management Section */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <Settings size={16} className="text-blue-300" />
              <h4 className="text-md font-medium text-blue-100">
                Data Management
              </h4>
            </div>
            <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-3">
              <div>
                <p className="text-sm font-medium text-blue-100 mb-1">
                  Session History
                </p>
                <p className="text-xs text-blue-100/60 mb-3">
                  Delete all agent session data including conversation history, tool executions, and browser sessions
                </p>
                <button
                  onClick={async () => {
                    if (confirm('Are you sure you want to delete all agent session data? This action cannot be undone.')) {
                      try {
                        const result = await api.call<{ success: boolean; deletedCount: number; message: string }>({
                          method: 'DELETE',
                          path: '/session-history/all'
                        });

                        if (result.success) {
                          alert(`Successfully deleted ${result.deletedCount} session(s)`);
                          // Refresh the recent conversations list
                          window.location.reload();
                        }
                      } catch (error) {
                        console.error('Failed to delete sessions:', error);
                        alert('Failed to delete session data. Please try again.');
                      }
                    }
                  }}
                  className="px-3 py-2 text-xs font-medium text-red-100 bg-red-500/20 hover:bg-red-500/30 border border-red-400/30 rounded-md transition-colors"
                >
                  Delete All Session Data
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* Footer with Sign out (only when signed in) */}
        {user && (
          <div className="mt-6 pt-4 border-t border-blue-400/20 flex justify-center">
            <button
              onClick={handleSignOut}
              className="px-4 py-2 text-sm font-medium text-blue-100 bg-slate-800/50 hover:bg-slate-800/70 border border-blue-400/30 rounded-md transition-colors"
            >
              Sign out
            </button>
          </div>
        )}

        {/* Footer with Sign in (only when not signed in) */}
        {!user && (
          <div className="mt-6 pt-4 border-t border-blue-400/20 flex justify-center">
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
        )}
      </Dialog>

      {/* Session Viewer Dialog */}
      {sessionDialogState.agentId && (
        <AgentSessionDialog
          isOpen={sessionDialogState.isOpen}
          onClose={() =>
            setSessionDialogState({
              isOpen: false,
              session: null,
              agentId: null,
              provider: 'claude'
            })
          }
          agentId={sessionDialogState.agentId}
          provider={sessionDialogState.provider}
          initialSession={sessionDialogState.session}
        />
      )}
    </>
  );
}

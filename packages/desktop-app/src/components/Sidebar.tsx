import { getAssetPath } from '@/utils/assets';
import { normalizeSessionProvider } from '@/utils/provider';

import React from 'react';

import { ConversationSummary, SessionConversation, User as UserType } from '@aglit-ai/types';
import {
  Bot,
  CalendarClock,
  CheckCircle,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Crown,
  Download,
  Globe,
  Home,
  Lock,
  AlertCircle,
  Settings,
  Terminal,
  User,
  Wrench,
} from 'lucide-react';

import api from '../hooks/api';
import { useAutoUpdater } from '../hooks/useAutoUpdater';
import { useUserContext } from '../hooks/useUser';
import { useAgentStatusStore } from '../stores/agentStatusStore';
import { useAgentStore } from '../stores/agentStore';
import { View } from '../stores/pageStore';
import { useSessionNavigationStore } from '../stores/sessionNavigationStore';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { useThemeStore } from '../stores/themeStore';
import { ensureCliProviderLogin } from '../utils/cliAuth';
import { Dialog } from './Dialog';
import { RecentConversationsPanel, type RecentConversationContext } from './RecentConversationsPanel';
import { SessionDialog } from './session-viewer/session-dialog/SessionDialog';
import { UpgradePlanDialog } from './UpgradePlanDialog';
import { VMSettings } from './settings/VMSettings';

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
  const { agents } = useAgentStore();
  const markSessionActive = useSessionStreamingStore(state => state.markActive);
  const markSessionComplete = useSessionStreamingStore(state => state.markComplete);
  const clearLiveStream = useSessionStreamingStore(state => state.clearLiveStream);
  const { checkForUpdates, updateStatus, isElectron } = useAutoUpdater();
  const { subscription } = useUserContext();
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
  const [llmProvider, setLlmProvider] = React.useState<'anthropic' | 'openai' | null>(null);
  const [isSavingProvider, setIsSavingProvider] = React.useState(false);
  const [enableFullRemoteAccess, setEnableFullRemoteAccess] = React.useState(false);
  const [isSavingRemoteAccess, setIsSavingRemoteAccess] = React.useState(false);
  const [remoteAccessPublicUrl, setRemoteAccessPublicUrl] = React.useState<string | null>(null);
  const [cancelingSessions, setCancelingSessions] = React.useState<Set<string>>(new Set());
  const [sessionDialogState, setSessionDialogState] = React.useState<{
    isOpen: boolean;
    session: SessionConversation | null;
    agentId: string | null;
    provider: 'claude' | 'codex';
  }>({
    isOpen: false,
    session: null,
    agentId: null,
    provider: 'claude',
  });
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const openSessionDialog = React.useCallback(
    (
      conversation: SessionConversation | null,
      provider: 'claude' | 'codex',
      overrideAgentId?: string | null
    ) => {
      const resolvedAgentId = overrideAgentId || conversation?.agentId || null;
      if (!conversation && !resolvedAgentId) {
        return;
      }

      setSessionDialogState({
        isOpen: true,
        session: conversation,
        agentId: resolvedAgentId,
        provider,
      });
    },
    [setSessionDialogState]
  );
  const profilePicture =
    user && typeof (user as any).profilePicture === 'string'
      ? ((user as any).profilePicture as string)
      : undefined;

  const isActiveView = (view: View) => currentView === view && currentView !== 'chat';

  React.useEffect(() => {
    if (!pendingNavigation) {
      return;
    }

    openSessionDialog(
      pendingNavigation.session,
      pendingNavigation.provider,
      pendingNavigation.agentId
    );
    consumeNavigation();
  }, [pendingNavigation, consumeNavigation, openSessionDialog]);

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

  const handleCancelActiveSession = React.useCallback(
    async (summary: ConversationSummary, context: RecentConversationContext) => {
      const streamId = context.activeEntry?.streamId;
      if (!streamId) {
        return;
      }
      const sessionId = summary.id;
      setCancelingSessions(prev => {
        const next = new Set(prev);
        next.add(sessionId);
        return next;
      });
      try {
        await api.call({
          method: 'POST',
          path: `/provider-invocations/streams/${encodeURIComponent(streamId)}/cancel`,
        });
        markSessionActive(sessionId, { streamId: null, lastActivity: Date.now() });
        clearLiveStream(sessionId, streamId);
        markSessionComplete(sessionId);
      } catch (error) {
        console.error('❌ [Sidebar] Failed to cancel provider invocation:', error);
      } finally {
        setCancelingSessions(prev => {
          const next = new Set(prev);
          next.delete(sessionId);
          return next;
        });
      }
    },
    [clearLiveStream, markSessionActive, markSessionComplete]
  );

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

  // Fetch remote access setting on component mount
  React.useEffect(() => {
    const fetchRemoteAccessSetting = async () => {
      try {
        const response = await api.call<{
          success: boolean;
          settings: {
            enableFullRemoteAccess?: boolean;
          };
        }>({
          method: 'GET',
          path: '/system/user-settings',
        });

        if (response.success) {
          setEnableFullRemoteAccess(response.settings.enableFullRemoteAccess || false);
        }
      } catch (error) {
        console.error('Failed to fetch remote access setting:', error);
      }
    };

    fetchRemoteAccessSetting();
  }, []);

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

  const handleRemoteAccessToggle = async (enabled: boolean) => {
    // Check if user has paid plan
    const hasPaidPlan = subscription.plan && subscription.plan !== 'Free';

    // Prevent enabling if user doesn't have paid plan
    if (enabled && !hasPaidPlan) {
      window.alert('Full remote access requires a paid plan. Please upgrade to Pro, Business, or Enterprise.');
      return;
    }

    setIsSavingRemoteAccess(true);
    try {
      const response = await api.call<{
        success: boolean;
        error?: string;
        message?: string;
        settings?: {
          enableFullRemoteAccess: boolean;
          publicUrl?: string;
        };
      }>({
        method: 'PUT',
        path: '/system/user-settings',
        body: {
          enableFullRemoteAccess: enabled,
        },
      });

      if (response.success && response.settings) {
        setEnableFullRemoteAccess(response.settings.enableFullRemoteAccess);
        setRemoteAccessPublicUrl(response.settings.publicUrl || null);
        console.log(`✅ Full remote access ${enabled ? 'enabled' : 'disabled'}`);
        if (response.settings.publicUrl) {
          console.log(`✅ Public URL: ${response.settings.publicUrl}`);
        }
      } else {
        console.error('❌ Failed to update remote access setting');
        window.alert(response.message || 'Failed to update setting');
      }
    } catch (error: any) {
      console.error('❌ Failed to update remote access setting:', error);

      // Handle specific error messages from API
      if (error.message && error.message.includes('paid plan')) {
        window.alert('Full remote access requires a paid plan. Please upgrade to Pro, Business, or Enterprise.');
      } else {
        window.alert('Failed to update setting');
      }
    } finally {
      setIsSavingRemoteAccess(false);
    }
  };

  const sidebarWidthClass = collapsed ? 'w-[40px]' : 'w-[180px]';

  const navButtonClass = (view: View) =>
    [
      'group relative w-full flex items-center rounded-2xl text-sm font-semibold tracking-tight transition-all duration-300',
      collapsed ? 'justify-center px-2 py-2.5' : 'gap-2 px-1.5 py-2.5',
      isActiveView(view)
        ? 'bg-slate-950/90 text-white shadow-[0_18px_55px_rgba(2,6,23,0.5)] border border-transparent'
        : 'text-slate-300 hover:text-white hover:bg-slate-900/60 border border-transparent',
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

          <nav
            className={`${collapsed ? 'space-y-1' : 'space-y-1'} ${collapsed ? 'px-1 pt-4' : 'px-1 pt-4'}`}
          >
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
                <Bot
                  size={16}
                  className="transition-transform duration-300 group-hover:scale-110"
                />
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
              <CalendarClock
                size={16}
                className="transition-transform duration-300 group-hover:scale-110"
              />
              {!collapsed && 'Tasks'}
            </button>
            <button
              onClick={() => onNavigate?.('tools')}
              className={`${navButtonClass('tools')} hover:-translate-y-[1px]`}
              title={collapsed ? 'Tools' : undefined}
            >
              <Wrench
                size={16}
                className="transition-transform duration-300 group-hover:scale-110"
              />
              {!collapsed && 'Tools'}
            </button>
            <button
              onClick={() => onNavigate?.('browser')}
              className={`${navButtonClass('browser')} hover:-translate-y-[1px]`}
              title={collapsed ? 'Browsers' : undefined}
            >
              <Globe
                size={16}
                className="transition-transform duration-300 group-hover:scale-110"
              />
              {!collapsed && 'Browsers'}
            </button>
            <button
              onClick={() => onNavigate?.('container')}
              className={`${navButtonClass('container')} hover:-translate-y-[1px]`}
              title={collapsed ? 'Containers' : undefined}
            >
              <Terminal
                size={16}
                className="transition-transform duration-300 group-hover:scale-110"
              />
              {!collapsed && 'Containers'}
            </button>
          </nav>

          {/* Recent Conversations Panel */}
          <div className="mt-6 flex-1 overflow-hidden flex flex-col">
            {!collapsed && (
              <RecentConversationsPanel
                onCancelActiveSession={handleCancelActiveSession}
                cancellingSessionIds={Array.from(cancelingSessions)}
                onConversationClick={async (summary, context) => {
                  const { isActive, isSynthetic, activeEntry } = context;
                  const agentId = summary.agentId;
                  const sessionId = summary.id;

                  const fallbackProvider = normalizeSessionProvider(activeEntry?.provider);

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
                      provider: fallbackProvider,
                    },
                  });

                  if (isActive && isSynthetic) {
                    openSessionDialog(buildSyntheticConversation(), fallbackProvider, agentId);
                    return;
                  }

                  try {
                    const result = await api.call<{
                      success: boolean;
                      conversation: SessionConversation;
                    }>({
                      method: 'GET',
                      path: `/sessions/${sessionId}?agentId=${agentId}`,
                    });

                    if (result.success && result.conversation) {
                      const normalizedProvider = normalizeSessionProvider(
                        result.conversation.metadata?.provider
                      );
                      openSessionDialog(
                        result.conversation,
                        normalizedProvider,
                        result.conversation.agentId || agentId
                      );
                      return;
                    }

                    console.warn(
                      '⚠️ Failed to load conversation from history, falling back to synthetic session.'
                    );
                    openSessionDialog(buildSyntheticConversation(), fallbackProvider, agentId);
                  } catch (error) {
                    console.error('Failed to load conversation:', error);
                    if (isActive) {
                      openSessionDialog(buildSyntheticConversation(), fallbackProvider, agentId);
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
                alt={
                  `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() ||
                  'User profile picture'
                }
                className="w-full h-full object-cover"
              />
            ) : user ? (
              `${user.firstName?.charAt(0) ?? ''}${user.lastName?.charAt(0) ?? ''}`
            ) : (
              'G'
            )}
          </div>
          <div>
            <h3 className="text-lg font-semibold text-blue-100">
              {user ? `${user.firstName} ${user.lastName}` : 'Guest'}
            </h3>
            <p className="text-sm text-blue-100/70">
              {user
                ? `${
                    subscription.plan === 'Free'
                      ? 'Free'
                      : subscription.plan === 'Pro'
                        ? 'Pro'
                        : subscription.plan === 'Business'
                          ? 'Business'
                          : subscription.plan === 'Enterprise'
                            ? 'Enterprise'
                            : 'Free'
                  } Plan • ${user.email}`
                : 'Not signed in'}
            </p>
          </div>
        </div>

        <div className="space-y-6 max-h-[60vh] overflow-y-auto">
          {/* Subscription Section - MOVED TO TOP */}
          {user && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <Crown size={16} className="text-blue-300" />
                <h4 className="text-md font-medium text-blue-100">Subscription</h4>
              </div>
              <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-blue-100">
                      {subscription.plan === 'Free'
                        ? 'Free Plan'
                        : subscription.plan === 'Pro'
                          ? 'Pro Plan'
                          : subscription.plan === 'Business'
                            ? 'Business Plan'
                            : subscription.plan === 'Enterprise'
                              ? 'Enterprise Plan'
                              : 'Current Plan'}
                    </p>
                    <p className="text-xs text-blue-100/60">
                      {subscription.plan === 'Free'
                        ? 'Upgrade to unlock premium features and rights to commercialize'
                        : 'Access to premium features and agent publishing'}
                    </p>
                  </div>
                  {subscription.plan !== 'Enterprise' && (
                    <UpgradePlanDialog
                      currentTier={
                        subscription.plan === 'Free'
                          ? 'free'
                          : subscription.plan === 'Pro'
                            ? 'pro'
                            : subscription.plan === 'Business'
                              ? 'business'
                              : 'enterprise'
                      }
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
              <h4 className="text-md font-medium text-blue-100">AI Provider</h4>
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
                  <img
                    src={getAssetPath('anthropic.png')}
                    alt="Anthropic"
                    className="w-4 h-4 object-contain"
                  />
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
                  <img
                    src={getAssetPath('chat-gpt.png')}
                    alt="OpenAI"
                    className="w-4 h-4 object-contain"
                  />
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
                <h4 className="text-md font-medium text-blue-100">Updates</h4>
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
                    <span className="text-sm font-medium text-blue-100">Automatic Updates</span>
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

          {/* Virtual Machine Settings */}
          <section>
            <VMSettings />
          </section>

          {/* Remote Access Settings */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <Globe size={16} className="text-blue-300" />
              <h4 className="text-md font-medium text-blue-100">Remote Access</h4>
            </div>
            <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30">
              <div className="flex items-start justify-between mb-1">
                <div className="flex-1">
                  <p className="text-sm font-medium text-blue-100">Enable Full Remote Access</p>
                  <p className="text-xs text-blue-100/60 mt-1">
                    Enabling this allows you to control your agents from anywhere you're logged in to
                  </p>
                  {subscription.plan === 'Free' && (
                    <div className="mt-2 flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0 mt-0.5" />
                      <p className="text-xs text-amber-400/80">
                        Requires a paid plan (Pro, Business, or Enterprise)
                      </p>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoteAccessToggle(!enableFullRemoteAccess)}
                  disabled={isSavingRemoteAccess || (subscription.plan === 'Free' && !enableFullRemoteAccess)}
                  className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-gray-900 flex-shrink-0 ml-3 ${
                    enableFullRemoteAccess
                      ? 'bg-blue-600'
                      : subscription.plan !== 'Free'
                        ? 'bg-gray-600'
                        : 'bg-gray-700 opacity-50'
                  } ${isSavingRemoteAccess ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      enableFullRemoteAccess ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>
          </section>

          {/* Data Management Section */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <Settings size={16} className="text-blue-300" />
              <h4 className="text-md font-medium text-blue-100">Data Management</h4>
            </div>
            <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30">
              <div className="flex items-start justify-between mb-1">
                <p className="text-sm font-medium text-blue-100">Session History</p>
                <button
                  onClick={async () => {
                    if (
                      confirm(
                        'Are you sure you want to delete all agent session data? This action cannot be undone.'
                      )
                    ) {
                      try {
                        const result = await api.call<{
                          success: boolean;
                          deletedCount: number;
                          message: string;
                        }>({
                          method: 'DELETE',
                          path: '/sessions/all',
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
                  className="px-3 py-1.5 text-xs text-red-100 bg-red-500/20 hover:bg-red-500/30 border border-red-400/30 rounded-md transition-colors"
                >
                  Delete All
                </button>
              </div>
              <p className="text-xs text-blue-100/60">
                Delete all agent session data including conversation history, tool executions, and browser sessions
              </p>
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
                    <path
                      fill="currentColor"
                      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                    />
                    <path
                      fill="currentColor"
                      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                    />
                    <path
                      fill="currentColor"
                      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                    />
                    <path
                      fill="currentColor"
                      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                    />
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
        <SessionDialog
          isOpen={sessionDialogState.isOpen}
          onClose={() =>
            setSessionDialogState({
              isOpen: false,
              session: null,
              agentId: null,
              provider: 'claude',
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

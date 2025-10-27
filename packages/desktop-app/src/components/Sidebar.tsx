import { getAssetPath } from '@/utils/assets';
import {
  CanonicalProvider,
  normalizeProviderInput,
  normalizeSessionProvider,
  providerDisplayLabel,
  providerToLegacy,
} from '@/utils/provider';
import {
  type DependencySetupStatus,
  type ProviderSetupStatus,
  determineInitialSetupStep,
  fetchDependencySetupStatus,
  fetchProviderSetupStatus,
} from '@/utils/setupChecks';

import React from 'react';

import { SessionConversation, User as UserType } from '@aglit-ai/types';
import {
  AlertTriangle,
  Bot,
  CalendarClock,
  CheckCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Container as ContainerIcon,
  Cpu,
  Crown,
  Download,
  Earth,
  Home,
  Loader2,
  Monitor,
  Puzzle,
  Settings,
  Shield,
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
import { useThemeStore } from '../stores/themeStore';
import { Dialog } from './Dialog';
import { RecentConversationsPanel } from './RecentConversationsPanel';
import { UpgradePlanDialog } from './UpgradePlanDialog';
import { SessionDialog } from './session-viewer/session-dialog/SessionDialog';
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
  const [canonicalProvider, setCanonicalProvider] = React.useState<CanonicalProvider>('claude');
  const [savedModel, setSavedModel] = React.useState<string | null>(null);
  const [modelInput, setModelInput] = React.useState('');
  const [builderAccessEnabled, setBuilderAccessEnabled] = React.useState(false);
  const [isSavingBuilderAccess, setIsSavingBuilderAccess] = React.useState(false);
  const [isSavingProvider, setIsSavingProvider] = React.useState(false);
  const [providerSetupStatus, setProviderSetupStatus] = React.useState<ProviderSetupStatus | null>(
    null
  );
  const [dependencySetupStatus, setDependencySetupStatus] =
    React.useState<DependencySetupStatus | null>(null);
  const [isLoadingSetupStatus, setIsLoadingSetupStatus] = React.useState(false);
  const [sessionDialogState, setSessionDialogState] = React.useState<{
    isOpen: boolean;
    session: SessionConversation | null;
    agentId: string | null;
    provider: 'claude' | 'codex';
    model: string | null;
  }>({
    isOpen: false,
    session: null,
    agentId: null,
    provider: 'claude',
    model: null,
  });
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const openSessionDialog = React.useCallback(
    (
      conversation: SessionConversation | null,
      provider: 'claude' | 'codex',
      model: string | null,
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
        model,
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
      savedModel,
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

  const handleOpenSetup = React.useCallback(() => {
    const nextStep = determineInitialSetupStep(providerSetupStatus, dependencySetupStatus);
    if (typeof window !== 'undefined' && (window as any).openSetupStepper) {
      (window as any).openSetupStepper({ step: nextStep });
    }
  }, [providerSetupStatus, dependencySetupStatus]);

  const providerReady = React.useMemo(
    () =>
      Boolean(
        providerSetupStatus?.providerConfigured && providerSetupStatus?.providerAuthenticated
      ),
    [providerSetupStatus]
  );

  const dependencyReady = React.useMemo(
    () => Boolean(dependencySetupStatus?.summary?.allRequiredInstalled),
    [dependencySetupStatus]
  );

  const providerLabel = providerDisplayLabel(providerSetupStatus?.provider ?? canonicalProvider);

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

  const refreshSetupStatus = React.useCallback(async () => {
    setIsLoadingSetupStatus(true);
    try {
      const [providerStatus, dependencyStatus] = await Promise.all([
        fetchProviderSetupStatus(),
        fetchDependencySetupStatus(),
      ]);

      setProviderSetupStatus(providerStatus);
      setDependencySetupStatus(dependencyStatus);

      if (providerStatus?.provider) {
        setCanonicalProvider(providerStatus.provider);
      }
    } catch (error) {
      console.error('Failed to refresh setup status:', error);
    } finally {
      setIsLoadingSetupStatus(false);
    }
  }, [setCanonicalProvider]);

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

  // Fetch user settings and agent remote access states on component mount
  React.useEffect(() => {
    const fetchUserSettings = async () => {
      try {
        const response = await api.call<{
          success: boolean;
          settings: {
            provider?: string | null;
            llmProvider?: 'anthropic' | 'openai';
            model?: string | null;
            enableAnywhereAccess?: boolean;
          };
        }>({
          method: 'GET',
          path: '/system/settings',
        });

        if (response.success && response.settings) {
          const rawProvider =
            typeof response.settings.provider === 'string' &&
            response.settings.provider.trim().length > 0
              ? response.settings.provider.trim()
              : response.settings.llmProvider || 'claude';
          const normalized = normalizeProviderInput(rawProvider) ?? 'claude';

          setCanonicalProvider(normalized);

          const rawModel =
            typeof response.settings.model === 'string' ? response.settings.model.trim() : '';
          setSavedModel(rawModel.length > 0 ? rawModel : null);

          if (typeof response.settings.enableAnywhereAccess === 'boolean') {
            setBuilderAccessEnabled(response.settings.enableAnywhereAccess);
          }
        }
      } catch (error) {
        console.error('Failed to fetch user settings:', error);
      }
    };

    fetchUserSettings();
    void refreshSetupStatus();
  }, [refreshSetupStatus]); // Fetch once on mount and refresh setup status

  React.useEffect(() => {
    setModelInput(savedModel ?? '');
  }, [savedModel]);

  const persistProviderSettings = React.useCallback(
    async (nextProvider: CanonicalProvider, nextModel: string | null) => {
      if (isSavingProvider) {
        return;
      }

      setIsSavingProvider(true);
      try {
        const providerPayload = providerToLegacy(nextProvider) ?? 'anthropic';
        await api.call({
          method: 'PUT',
          path: '/system/settings',
          body: {
            provider: providerPayload,
            model: nextModel,
          },
        });
        setCanonicalProvider(nextProvider);
        setSavedModel(nextModel);
        await refreshSetupStatus();
      } catch (error) {
        console.error('Failed to update provider settings:', error);
      } finally {
        setIsSavingProvider(false);
      }
    },
    [isSavingProvider, refreshSetupStatus]
  );

  const handleProviderButtonClick = React.useCallback(
    async (choice: 'anthropic' | 'openai') => {
      const normalized = normalizeProviderInput(choice);
      if (!normalized) {
        return;
      }
      const nextModel = modelInput.trim().length > 0 ? modelInput.trim() : null;
      await persistProviderSettings(normalized, nextModel);
    },
    [modelInput, persistProviderSettings]
  );

  const handleProviderSave = React.useCallback(async () => {
    const nextModel = modelInput.trim().length > 0 ? modelInput.trim() : null;
    await persistProviderSettings(canonicalProvider, nextModel);
  }, [canonicalProvider, modelInput, persistProviderSettings]);

  const handleAnywhereAccessToggle = async (enabled: boolean) => {
    setIsSavingBuilderAccess(true);
    try {
      await api.call({
        method: 'PUT',
        path: '/system/settings/anywhere-access',
        body: { enableAnywhereAccess: enabled },
      });

      setBuilderAccessEnabled(enabled);
      console.log(`✅ ${enabled ? 'Enabled' : 'Disabled'} anywhere access for all agents`);
    } catch (error: any) {
      console.error('❌ Failed to update anywhere access:', error);
      alert(error.message || 'Failed to update anywhere access');
    } finally {
      setIsSavingBuilderAccess(false);
    }
  };

  const sidebarWidthClass = collapsed ? 'w-[40px]' : 'w-[180px]';

  const navButtonClass = (
    view: View,
    { nested = false, manualActive }: { nested?: boolean; manualActive?: boolean } = {}
  ) => {
    const isActive = manualActive ?? isActiveView(view);

    return [
      'group relative w-full flex items-center rounded-2xl font-semibold tracking-tight transition-all duration-300',
      nested ? 'text-[13px]' : 'text-sm',
      collapsed
        ? 'justify-center px-2 py-2.5'
        : nested
          ? 'gap-2 pl-7 pr-2 py-2'
          : 'gap-2 px-1.5 py-2.5',
      isActive
        ? 'bg-slate-950/90 text-white shadow-[0_18px_55px_rgba(2,6,23,0.5)] border border-transparent'
        : nested
          ? 'text-slate-300/90 hover:text-white hover:bg-slate-900/50 border border-transparent'
          : 'text-slate-300 hover:text-white hover:bg-slate-900/60 border border-transparent',
    ].join(' ');
  };

  type SidebarIcon = React.ComponentType<{ size?: number | string; className?: string }>;

  const toolsGroupViews: View[] = ['tools-browser', 'tools-shell', 'tools-app', 'tools-mcps'];

  const isToolsSectionActive = toolsGroupViews.includes(currentView);
  const [toolsExpanded, setToolsExpanded] = React.useState<boolean>(() => isToolsSectionActive);

  React.useEffect(() => {
    if (toolsGroupViews.includes(currentView)) {
      setToolsExpanded(true);
    }
  }, [currentView]);

  const toolsCategoryItems: Array<{
    view: View;
    label: string;
    Icon: SidebarIcon;
    title: string;
  }> = [
    {
      view: 'tools-browser',
      label: 'Browser',
      Icon: Earth,
      title: 'Browser automation tools',
    },
    {
      view: 'tools-shell',
      label: 'Shell',
      Icon: Terminal,
      title: 'Shell and CLI tools',
    },
    {
      view: 'tools-app',
      label: 'App',
      Icon: Cpu,
      title: 'Native app automation tools',
    },
    {
      view: 'tools-mcps',
      label: 'MCPs',
      Icon: Puzzle,
      title: 'Third-party MCP integrations',
    },
  ];

  const securityGroupViews: View[] = ['security-computer', 'browser', 'container'];
  const isSecuritySectionActive = securityGroupViews.includes(currentView);
  const [securityExpanded, setSecurityExpanded] = React.useState<boolean>(
    () => isSecuritySectionActive
  );

  React.useEffect(() => {
    if (securityGroupViews.includes(currentView)) {
      setSecurityExpanded(true);
    }
  }, [currentView]);

  const securityCategoryItems: Array<{
    view: View;
    label: string;
    Icon: SidebarIcon;
    title: string;
  }> = [
    // Temporarily hidden - Computer page
    // {
    //   view: 'security-computer',
    //   label: 'Computer',
    //   Icon: Monitor,
    //   title: 'Use this computer for agent execution',
    // },
    {
      view: 'browser',
      label: 'Browser',
      Icon: Earth,
      title: 'Browser sessions and automation',
    },
    {
      view: 'container',
      label: 'Containers',
      Icon: ContainerIcon,
      title: 'Managed terminal containers',
    },
  ];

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
            {/* Temporarily hidden - Tasks page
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
            */}
            <div>
              <button
                onClick={() => {
                  if (collapsed) {
                    onNavigate?.('tools-browser');
                    return;
                  }
                  setToolsExpanded(prev => !prev);
                  if (!toolsExpanded && !isToolsSectionActive) {
                    onNavigate?.('tools-browser');
                  }
                }}
                className={`${navButtonClass('tools-browser', { manualActive: false })} hover:-translate-y-[1px]`}
                title={collapsed ? 'Tools' : undefined}
              >
                <Wrench
                  size={16}
                  className="transition-transform duration-300 group-hover:scale-110"
                />
                {!collapsed && (
                  <>
                    <span className="flex-1 text-left">Tools</span>
                    <ChevronDown
                      size={14}
                      className={`transition-transform duration-300 ${toolsExpanded ? 'rotate-180' : ''}`}
                    />
                  </>
                )}
              </button>
              <div
                className={`grid transition-all duration-300 ease-out ${
                  collapsed
                    ? 'grid-rows-[0fr] opacity-0'
                    : toolsExpanded
                      ? 'grid-rows-[1fr] opacity-100'
                      : 'grid-rows-[0fr] opacity-0'
                } ${collapsed ? '' : 'mt-1'}`}
              >
                <div className="overflow-hidden space-y-1">
                  {toolsCategoryItems.map(item => (
                    <button
                      key={item.view}
                      onClick={() => onNavigate?.(item.view)}
                      className={`${navButtonClass(item.view, { nested: true })} hover:-translate-y-[1px]`}
                      title={collapsed ? item.title : undefined}
                    >
                      <item.Icon
                        size={14}
                        className="transition-transform duration-300 group-hover:scale-110"
                      />
                      {!collapsed && item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div>
              <button
                onClick={() => {
                  if (collapsed) {
                    onNavigate?.('security-computer');
                    return;
                  }
                  setSecurityExpanded(prev => !prev);
                  if (!securityExpanded && !isSecuritySectionActive) {
                    onNavigate?.('security-computer');
                  }
                }}
                className={`${navButtonClass('security-computer', { manualActive: false })} hover:-translate-y-[1px]`}
                title={collapsed ? 'Security' : undefined}
              >
                <Shield
                  size={16}
                  className="transition-transform duration-300 group-hover:scale-110"
                />
                {!collapsed && (
                  <>
                    <span className="flex-1 text-left">Security</span>
                    <ChevronDown
                      size={14}
                      className={`transition-transform duration-300 ${securityExpanded ? 'rotate-180' : ''}`}
                    />
                  </>
                )}
              </button>
              <div
                className={`grid transition-all duration-300 ease-out ${
                  collapsed
                    ? 'grid-rows-[0fr] opacity-0'
                    : securityExpanded
                      ? 'grid-rows-[1fr] opacity-100'
                      : 'grid-rows-[0fr] opacity-0'
                } ${collapsed ? '' : 'mt-1'}`}
              >
                <div className="overflow-hidden space-y-1">
                  {securityCategoryItems.map(item => (
                    <button
                      key={item.view}
                      onClick={() => onNavigate?.(item.view)}
                      className={`${navButtonClass(item.view, { nested: true })} hover:-translate-y-[1px]`}
                      title={collapsed ? item.title : undefined}
                    >
                      <item.Icon
                        size={14}
                        className="transition-transform duration-300 group-hover:scale-110"
                      />
                      {!collapsed && item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </nav>

          {/* Recent Conversations Panel */}
          <div
            className={`flex-1 overflow-hidden flex flex-col transition-[margin,opacity] duration-500 ease-out ${
              collapsed ? 'mt-4 opacity-95' : 'mt-6 opacity-100'
            }`}
          >
            {!collapsed && (
              <RecentConversationsPanel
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
                    openSessionDialog(
                      buildSyntheticConversation(),
                      fallbackProvider,
                      savedModel,
                      agentId
                    );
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
                        savedModel,
                        result.conversation.agentId || agentId
                      );
                      return;
                    }

                    console.warn(
                      '⚠️ Failed to load conversation from history, falling back to synthetic session.'
                    );
                    openSessionDialog(
                      buildSyntheticConversation(),
                      fallbackProvider,
                      savedModel,
                      agentId
                    );
                  } catch (error) {
                    console.error('Failed to load conversation:', error);
                    if (isActive) {
                      openSessionDialog(
                        buildSyntheticConversation(),
                        fallbackProvider,
                        savedModel,
                        agentId
                      );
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
        maxWidth="2xl"
        headerContent={null}
      >
        <div className="max-w-3xl mx-auto">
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

          <div className="space-y-6 max-h-[60vh] overflow-y-auto pr-1">
            {/* Subscription Section - MOVED TO TOP */}
            {user && (
              <section>
                <div className="flex items-center gap-2 mb-3">
                  <Crown size={16} className="text-blue-300" />
                  <h4 className="text-md font-medium text-blue-100">Subscription</h4>
                </div>
                <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-4">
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
                        : 'Access to premium features like Anywhere Access and publishing MCP servers and chats'}
                    </p>
                  </div>
                  {subscription.plan !== 'Enterprise' && (
                    <div className="flex">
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
                        className="shine-button w-full justify-center"
                      >
                        Upgrade
                      </UpgradePlanDialog>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* LLM Provider Section - NEW */}
            <section>
              <div className="flex items-center gap-2 mb-3">
                <Cpu size={16} className="text-blue-300" />
                <h4 className="text-md font-medium text-blue-100">AI Provider</h4>
              </div>
              <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-4">
                <div className="text-xs text-blue-100/60 space-y-1">
                  <p>
                    Select your go-to AI provider. Switching here updates new sessions and the CLI
                    login flow.
                  </p>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleProviderButtonClick('anthropic')}
                    disabled={isSavingProvider}
                    className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-lg border transition-all ${
                      canonicalProvider === 'claude'
                        ? 'border-cyan-400 bg-cyan-400/10 shadow-[0_0_18px_rgba(8,145,178,0.45)]'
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
                    onClick={() => handleProviderButtonClick('openai')}
                    disabled={isSavingProvider}
                    className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-lg border transition-all ${
                      canonicalProvider === 'codex'
                        ? 'border-cyan-400 bg-cyan-400/10 shadow-[0_0_18px_rgba(8,145,178,0.45)]'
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

                <div className="space-y-2 pt-2">
                  <label className="block text-xs font-medium uppercase tracking-wide text-neutral-400">
                    Default Model <span className="text-neutral-500">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={modelInput}
                    onChange={event => setModelInput(event.target.value)}
                    placeholder="e.g. claude-3.5-sonnet"
                    className="w-full rounded-xl border border-blue-400/30 bg-slate-800/50 px-3 py-2 text-sm text-blue-50 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/60"
                    disabled={isSavingProvider}
                  />
                  <p className="text-xs text-blue-100/60">
                    Leave blank to let the provider choose its standard model.
                  </p>
                </div>

                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    onClick={handleProviderSave}
                    disabled={isSavingProvider}
                    className="w-full rounded-lg border border-cyan-400/40 bg-cyan-400/10 px-4 py-2 text-xs font-semibold text-cyan-100 transition hover:border-cyan-400 hover:bg-cyan-400/20 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isSavingProvider ? 'Saving…' : 'Update Default Model'}
                  </button>
                </div>
              </div>
            </section>

            {/* Anywhere Access Section */}
            {user && (
              <section>
                <div className="flex items-center gap-2 mb-3">
                  <Earth size={16} className="text-blue-300" />
                  <h4 className="text-md font-medium text-blue-100">Enable Anywhere Access</h4>
                </div>
                <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30">
                  <div className="flex items-center justify-between">
                    <div className="flex-1">
                      <p
                        className="text-xs text-blue-100/60"
                        title="Enables agent access on Web and Mobile app for your account"
                      >
                        Access your agents from Web and Mobile app.
                      </p>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer ml-3">
                      <input
                        type="checkbox"
                        checked={builderAccessEnabled}
                        onChange={e => handleAnywhereAccessToggle(e.target.checked)}
                        disabled={isSavingBuilderAccess}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-slate-700 peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-blue-500 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600 peer-disabled:opacity-50 peer-disabled:cursor-not-allowed"></div>
                    </label>
                  </div>
                </div>
              </section>
            )}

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
                <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium text-blue-100">
                        Aglit AI v
                        {window.electronAPI?.getAppVersion?.() ||
                          import.meta.env.VITE_APP_VERSION ||
                          '0.4.0'}
                      </p>
                      <p className="text-xs text-blue-100/60">
                        {updateStatus.updateDownloaded
                          ? 'Update ready to install'
                          : updateStatus.isChecking
                            ? 'Checking for updates...'
                            : 'Application is up to date'}
                      </p>
                    </div>
                    {updateStatus.updateDownloaded && (
                      <CheckCircle size={16} className="text-green-400 flex-shrink-0" />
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

                  {!updateStatus.updateDownloaded && (
                    <div className="flex">
                      <button
                        onClick={handleCheckForUpdates}
                        disabled={isCheckingUpdates || updateStatus.isChecking}
                        className="px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-md transition-colors flex items-center gap-1.5 justify-center w-full"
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
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Temporarily hidden - Virtual Machine Settings
            <section>
              <VMSettings />
            </section>
            */}

            {/* Data Management Section */}
            <section>
              <div className="flex items-center gap-2 mb-3">
                <Settings size={16} className="text-blue-300" />
                <h4 className="text-md font-medium text-blue-100">Data Management</h4>
              </div>
              <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-3">
                <div>
                  <p className="text-sm font-medium text-blue-100">Session History</p>
                  <p className="mt-1 text-xs text-blue-100/60">
                    Delete all agent session data including conversation history, tool executions,
                    and browser sessions
                  </p>
                </div>
                <div className="flex">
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
                            // Clear browser storage to remove any cached session data
                            try {
                              localStorage.clear();
                              sessionStorage.clear();
                              console.log('✅ Cleared browser storage');
                            } catch (storageError) {
                              console.warn('⚠️ Failed to clear browser storage:', storageError);
                            }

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
                    className="px-3 py-1.5 text-xs text-red-100 bg-red-500/20 hover:bg-red-500/30 border border-red-400/30 rounded-md transition-colors w-full"
                  >
                    Delete All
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
        </div>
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
              model: null,
            })
          }
          agentId={sessionDialogState.agentId}
          provider={sessionDialogState.provider}
          defaultModel={sessionDialogState.model}
          initialSession={sessionDialogState.session}
        />
      )}
    </>
  );
}

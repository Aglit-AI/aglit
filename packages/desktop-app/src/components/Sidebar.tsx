import {
  type DependencySetupStatus,
  type ProviderSetupStatus,
  type SetupStepKey,
  determineInitialSetupStep,
  fetchDependencySetupStatus,
  fetchProviderSetupStatus,
} from '@/utils/setupChecks';

import React from 'react';

import {
  Provider,
  SessionConversation,
  User as UserType,
  normalizeProviderInput,
  normalizeSessionProvider,
} from '@aglit-ai/types';
import {
  Bot,
  CheckCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Container as ContainerIcon,
  Crown,
  Download,
  Earth,
  Home,
  Puzzle,
  Settings,
  Shield,
  Smartphone,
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
import { useSettingsStore } from '../stores/settingsStore';
import { usePerformanceMonitor } from '../utils/performanceMonitor';
import { useWhyDidYouUpdate } from '../utils/useWhyDidYouUpdate';
import { Dialog } from './Dialog';
import { RecentConversationsPanel } from './RecentConversationsPanel';
import { UpgradePlanDialog } from './UpgradePlanDialog';
import { ChatDialog } from './chat/dialog/ChatDialog';
import { SettingsCard, settingsCardButtonClass } from './settings/SettingsCard';
import { DependencySetupCard, ProviderSetupCard } from './settings/SetupStatusCard';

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
  usePerformanceMonitor('Sidebar');
  useWhyDidYouUpdate('Sidebar', {
    onNavigate,
    currentView,
    className,
    collapsed,
    onToggleCollapse,
  });

  const { agents } = useAgentStore();
  const { checkForUpdates, updateStatus, isElectron } = useAutoUpdater();
  const { subscription } = useUserContext();
  const [user, setUser] = React.useState<UserType | null>(null);
  const [isSigningIn, setIsSigningIn] = React.useState(false);
  const [isCheckingUpdates, setIsCheckingUpdates] = React.useState(false);
  const [appVersion, setAppVersion] = React.useState<string | null>(null);

  // Use store for centralized agent status management
  const hasPublishedAgents = useAgentStatusStore(state => state.hasAnyPublishedAgents());

  // Memoize agent IDs to prevent useEffect loops
  const agentIds = React.useMemo(() => agents.map(a => a.id), [agents]);

  // Refresh agent statuses when agent IDs change (not when entire agents array changes)
  React.useEffect(() => {
    if (agentIds.length > 0) {
      useAgentStatusStore.getState().refreshAllAgents(agentIds);
    }
  }, [agentIds]);
  const { isOpen: showUserModal, openSettings, closeSettings } = useSettingsStore();
  const [_canonicalProvider, setProvider] = React.useState<Provider>('claude');
  const [savedModel, setSavedModel] = React.useState<string | null>(null);
  const [builderAccessEnabled, setBuilderAccessEnabled] = React.useState(false);
  const [builderAccessTwoFactorEnabled, setBuilderAccessTwoFactorEnabled] = React.useState(true);
  const [isSavingBuilderAccess, setIsSavingBuilderAccess] = React.useState(false);
  const [providerSetupStatus, setProviderSetupStatus] = React.useState<ProviderSetupStatus | null>(
    null
  );
  const [dependencySetupStatus, setDependencySetupStatus] =
    React.useState<DependencySetupStatus | null>(null);
  const [isLoadingSetupStatus, setIsLoadingSetupStatus] = React.useState(false);
  const providerSetupStatusRef = React.useRef<ProviderSetupStatus | null>(null);
  const dependencySetupStatusRef = React.useRef<DependencySetupStatus | null>(null);
  const [chatDialogState, setChatDialogState] = React.useState<{
    isOpen: boolean;
    session: SessionConversation | null;
    agentId: string | null;
    provider: Provider;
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
  const openChatDialog = React.useCallback(
    (
      conversation: SessionConversation | null,
      provider: Provider,
      model: string | null,
      overrideAgentId?: string | null
    ) => {
      const resolvedAgentId = overrideAgentId || conversation?.agentId || null;
      if (!conversation && !resolvedAgentId) {
        return;
      }

      setChatDialogState({
        isOpen: true,
        session: conversation,
        agentId: resolvedAgentId,
        provider,
        model,
      });
    },
    [setChatDialogState]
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

    openChatDialog(
      pendingNavigation.session,
      pendingNavigation.provider,
      savedModel,
      pendingNavigation.agentId
    );
    consumeNavigation();
  }, [pendingNavigation, consumeNavigation, openChatDialog]);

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

  const handleAppleSignIn = async () => {
    if (isSigningIn) return;

    setIsSigningIn(true);
    try {
      // Get Apple OAuth URL from the backend
      const response = await api.call<{ authUrl?: string; error?: string; message?: string }>({
        method: 'GET',
        path: '/oauth/apple/auth-url',
      });

      if (response.error) {
        // Apple Sign In not configured
        console.warn('🍎 Apple Sign In not available:', response.message);
        alert(response.message || 'Apple Sign In is not available.');
        setIsSigningIn(false);
        return;
      }

      if (!response.authUrl) {
        throw new Error('Failed to get Apple OAuth URL from server');
      }

      console.log('🍎 Opening Apple OAuth URL:', response.authUrl);

      // Open OAuth URL in system browser
      // Apple Sign In flow goes through the web app which handles the callback
      if (window.electronAPI?.openExternal) {
        await window.electronAPI.openExternal(response.authUrl);
      } else {
        window.open(response.authUrl, '_blank');
      }

      // Poll for authentication completion (same as Google, checks /oauth/user)
      pollForAuthCompletion();
    } catch (error) {
      console.error('Apple sign-in failed:', error);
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
    let result: {
      providerStatus: ProviderSetupStatus | null;
      dependencyStatus: DependencySetupStatus | null;
    } | null = null;

    try {
      const [providerStatus, dependencyStatus] = await Promise.all([
        fetchProviderSetupStatus(),
        fetchDependencySetupStatus(),
      ]);

      setProviderSetupStatus(providerStatus);
      providerSetupStatusRef.current = providerStatus;
      setDependencySetupStatus(dependencyStatus);
      dependencySetupStatusRef.current = dependencyStatus;

      if (providerStatus?.provider) {
        setProvider(providerStatus.provider);
      }
      if (typeof providerStatus?.model === 'string') {
        const trimmedModel = providerStatus.model.trim();
        setSavedModel(trimmedModel.length > 0 ? trimmedModel : null);
      }

      result = { providerStatus, dependencyStatus };
    } catch (error) {
      console.error('Failed to refresh setup status:', error);
      result = {
        providerStatus: providerSetupStatusRef.current,
        dependencyStatus: dependencySetupStatusRef.current,
      };
    } finally {
      setIsLoadingSetupStatus(false);
    }

    return result;
  }, [setProvider, setDependencySetupStatus, setProviderSetupStatus, setSavedModel]);

  const openSetupStepper = React.useCallback(
    async (step?: SetupStepKey) => {
      const status = await refreshSetupStatus();
      const currentProvider = status?.providerStatus ?? providerSetupStatusRef.current;
      const currentDependencies = status?.dependencyStatus ?? dependencySetupStatusRef.current;

      const targetStep = step ?? determineInitialSetupStep(currentProvider, currentDependencies);

      if (typeof window !== 'undefined' && (window as any).openSetupStepper) {
        (window as any).openSetupStepper({ step: targetStep });
      }
    },
    [refreshSetupStatus]
  );

  React.useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleProviderSetupUpdated = (event: Event) => {
      const detail = (event as CustomEvent<ProviderSetupStatus | null>).detail;
      if (!detail) {
        return;
      }
      setProviderSetupStatus(detail);
      providerSetupStatusRef.current = detail;
      if (detail.provider) {
        setProvider(detail.provider);
      }
      if (typeof detail.model === 'string') {
        const trimmedModel = detail.model.trim();
        setSavedModel(trimmedModel.length > 0 ? trimmedModel : null);
      } else {
        setSavedModel(null);
      }
    };

    window.addEventListener('aglit-provider-setup-updated', handleProviderSetupUpdated);
    return () => {
      window.removeEventListener('aglit-provider-setup-updated', handleProviderSetupUpdated);
    };
  }, [setProviderSetupStatus, setProvider, setSavedModel]);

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
            requireTwoFactor?: boolean;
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

          setProvider(normalized);

          const rawModel =
            typeof response.settings.model === 'string' ? response.settings.model.trim() : '';
          setSavedModel(rawModel.length > 0 ? rawModel : null);

          if (typeof response.settings.enableAnywhereAccess === 'boolean') {
            setBuilderAccessEnabled(response.settings.enableAnywhereAccess);
          }

          if (typeof response.settings.requireTwoFactor === 'boolean') {
            setBuilderAccessTwoFactorEnabled(response.settings.requireTwoFactor);
          } else {
            setBuilderAccessTwoFactorEnabled(true);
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
    const handleSetupStatusUpdated = (event: Event): void => {
      const detail = (
        event as CustomEvent<{
          providerStatus?: ProviderSetupStatus | null;
          dependencyStatus?: DependencySetupStatus | null;
        }>
      ).detail;

      if (!detail) {
        return;
      }

      if (Object.prototype.hasOwnProperty.call(detail, 'providerStatus')) {
        const nextProviderStatus = detail.providerStatus ?? null;
        setProviderSetupStatus(nextProviderStatus);
        providerSetupStatusRef.current = nextProviderStatus;

        if (nextProviderStatus?.provider) {
          setProvider(nextProviderStatus.provider);
        }

        const nextModel =
          typeof nextProviderStatus?.model === 'string' ? nextProviderStatus.model.trim() : '';
        setSavedModel(nextModel.length > 0 ? nextModel : null);
      }

      if (Object.prototype.hasOwnProperty.call(detail, 'dependencyStatus')) {
        const nextDependencyStatus = detail.dependencyStatus ?? null;
        setDependencySetupStatus(nextDependencyStatus);
        dependencySetupStatusRef.current = nextDependencyStatus;
      }
    };

    if (typeof window === 'undefined') {
      return undefined;
    }

    window.addEventListener('aglit:setup-status-updated', handleSetupStatusUpdated);
    return () => {
      window.removeEventListener('aglit:setup-status-updated', handleSetupStatusUpdated);
    };
  }, [setProvider, setDependencySetupStatus, setProviderSetupStatus, setSavedModel]);

  const handleAnywhereAccessToggle = async (enabled: boolean) => {
    setIsSavingBuilderAccess(true);
    try {
      const response = await api.call<{
        success: boolean;
        enableAnywhereAccess: boolean;
        requireTwoFactor?: boolean;
      }>({
        method: 'PUT',
        path: '/system/settings/anywhere-access',
        body: {
          enableAnywhereAccess: enabled,
          requireTwoFactor: builderAccessTwoFactorEnabled,
        },
      });

      setBuilderAccessEnabled(enabled);
      if (typeof response?.requireTwoFactor === 'boolean') {
        setBuilderAccessTwoFactorEnabled(response.requireTwoFactor);
      }
      console.log(`✅ ${enabled ? 'Enabled' : 'Disabled'} anywhere access for all agents`);
    } catch (error: any) {
      console.error('❌ Failed to update anywhere access:', error);
      alert(error.message || 'Failed to update anywhere access');
    } finally {
      setIsSavingBuilderAccess(false);
    }
  };

  const handleAnywhereTwoFactorToggle = async (enabled: boolean) => {
    if (!builderAccessEnabled) {
      setBuilderAccessTwoFactorEnabled(enabled);
      return;
    }

    setIsSavingBuilderAccess(true);
    try {
      const response = await api.call<{
        success: boolean;
        requireTwoFactor?: boolean;
      }>({
        method: 'PUT',
        path: '/system/settings/anywhere-access',
        body: {
          enableAnywhereAccess: builderAccessEnabled,
          requireTwoFactor: enabled,
        },
      });

      if (typeof response?.requireTwoFactor === 'boolean') {
        setBuilderAccessTwoFactorEnabled(response.requireTwoFactor);
      } else {
        setBuilderAccessTwoFactorEnabled(enabled);
      }
      console.log(`✅ Updated anywhere access 2FA: ${enabled ? 'enabled' : 'disabled'}`);
    } catch (error: any) {
      console.error('❌ Failed to update anywhere access 2FA:', error);
      alert(error.message || 'Failed to update two-factor requirement');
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
        ? 'bg-slate-800/90 text-white shadow-[0_4px_12px_rgba(2,6,23,0.4)] border border-slate-700/50'
        : nested
          ? 'text-slate-300/90 hover:text-white hover:bg-slate-900/50 border border-transparent'
          : 'text-slate-300 hover:text-white hover:bg-slate-900/60 border border-transparent',
    ].join(' ');
  };

  type SidebarIcon = React.ComponentType<{ size?: number | string; className?: string }>;

  const toolsGroupViews: View[] = ['tools-builtin', 'tools-custom', 'tools-mcp'];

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
      view: 'tools-builtin',
      label: 'Built In',
      Icon: Wrench,
      title: 'Pre-built browser, app, and terminal tools',
    },
    {
      view: 'tools-custom',
      label: 'Custom',
      Icon: Terminal,
      title: 'Script-based tools you create',
    },
    {
      view: 'tools-mcp',
      label: 'MCP',
      Icon: Puzzle,
      title: 'Third-party MCP integrations',
    },
  ];

  const securityGroupViews: View[] = ['security-sessions', 'browser', 'container'];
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
    {
      view: 'security-sessions',
      label: 'Sessions',
      Icon: Smartphone,
      title: 'Active remote sessions and 2FA approvals',
    },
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

  // Fetch app version on mount
  React.useEffect(() => {
    const fetchAppVersion = async () => {
      if (window.electronAPI?.getAppVersion) {
        try {
          const version = await window.electronAPI.getAppVersion();
          setAppVersion(version);
        } catch (error) {
          console.error('Failed to get app version:', error);
          setAppVersion(import.meta.env.VITE_APP_VERSION || '0.4.0');
        }
      } else {
        setAppVersion(import.meta.env.VITE_APP_VERSION || '0.4.0');
      }
    };

    fetchAppVersion();
  }, []);

  return (
    <>
      <aside
        className={`relative flex h-full flex-shrink-0 flex-col transition-all duration-300 ${sidebarWidthClass} ${className}`}
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        <div
          className={`relative flex h-full flex-col ${collapsed ? 'rounded-[12px]' : 'rounded-[18px]'} bg-slate-950/85 text-slate-100 shadow-none backdrop-blur-[24px] transition-all duration-300`}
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
                    onNavigate?.('tools-builtin');
                    return;
                  }
                  setToolsExpanded(prev => !prev);
                  if (!toolsExpanded && !isToolsSectionActive) {
                    onNavigate?.('tools-builtin');
                  }
                }}
                className={`${navButtonClass('tools-builtin', { manualActive: false })} hover:-translate-y-[1px]`}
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
                    // onNavigate?.('security-sessions');
                    return;
                  }
                  setSecurityExpanded(prev => !prev);
                  if (!securityExpanded && !isSecuritySectionActive) {
                    // onNavigate?.('security-sessions');
                  }
                }}
                className={`${navButtonClass('security-sessions', { manualActive: false })} hover:-translate-y-[1px]`}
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
                    sessionContext: {
                      provider: fallbackProvider,
                    },
                  });

                  if (isActive && isSynthetic) {
                    openChatDialog(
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
                      openChatDialog(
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
                    openChatDialog(
                      buildSyntheticConversation(),
                      fallbackProvider,
                      savedModel,
                      agentId
                    );
                  } catch (error) {
                    console.error('Failed to load conversation:', error);
                    if (isActive) {
                      openChatDialog(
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
              onClick={openSettings}
              className={`w-full overflow-hidden rounded-2xl border border-white/20 bg-white/85 text-slate-900 transition-all duration-200 hover:bg-white/95 hover:text-slate-900 ${collapsed ? 'flex justify-center p-2' : 'flex items-center gap-2 px-1.5 py-2.5'} dark:border-white/10 dark:bg-slate-950/70 dark:text-slate-200 dark:hover:bg-slate-900/70 dark:hover:text-white`}
              title={collapsed ? 'Settings' : undefined}
            >
              <span className="relative inline-flex">
                <User size={collapsed ? 14 : 16} className="text-current" />
                {builderAccessEnabled && (
                  <span className="pointer-events-none absolute -right-1 -top-1 flex h-3 w-3 items-center justify-center">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(16,185,129,0.8)]" />
                  </span>
                )}
              </span>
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
        onClose={closeSettings}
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

          <div className="max-h-[60vh] overflow-y-auto pr-1 space-y-4">
            {/* Updates Section - Moved to top */}
            {isElectron ? (
              <section className="h-full">
                <div className="rounded-lg border border-blue-400/30 bg-slate-900/30 p-4 flex flex-col h-full">
                  <div className="flex items-center gap-2 mb-2">
                    <Download size={16} className="text-blue-300" />
                    <h4 className="text-md font-medium text-blue-100">Updates</h4>
                  </div>
                  <div className="flex items-start justify-between gap-3 text-sm text-blue-100">
                    <div>
                      <p>Aglit AI v{appVersion || '0.4.0'}</p>
                      <p className="text-xs text-blue-100/60">
                        {updateStatus.updateDownloaded
                          ? 'Update ready to install'
                          : updateStatus.isDownloading
                            ? 'Downloading update...'
                            : updateStatus.isChecking
                              ? 'Checking for updates...'
                              : updateStatus.version
                                ? `Update available: v${updateStatus.version}`
                                : 'Application is up to date'}
                      </p>
                    </div>
                    {updateStatus.updateDownloaded && (
                      <CheckCircle size={16} className="text-green-400 flex-shrink-0" />
                    )}
                  </div>
                  <br />
                  {!updateStatus.updateDownloaded && (
                    <button
                      onClick={
                        updateStatus.version
                          ? () => {
                              // Download update if version is available
                              window.electronAPI?.updater?.downloadUpdate?.();
                            }
                          : handleCheckForUpdates
                      }
                      disabled={
                        isCheckingUpdates || updateStatus.isChecking || updateStatus.isDownloading
                      }
                      className={`mt-auto pt-3 px-3 py-1.5 text-xs text-white rounded-md transition-all flex items-center gap-1.5 justify-center ${
                        updateStatus.version
                          ? 'bg-gradient-to-r from-blue-600 via-purple-600 to-pink-600 hover:from-blue-700 hover:via-purple-700 hover:to-pink-700 shadow-lg'
                          : 'bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400'
                      }`}
                    >
                      <Download
                        size={12}
                        className={
                          isCheckingUpdates || updateStatus.isChecking || updateStatus.isDownloading
                            ? 'animate-pulse'
                            : ''
                        }
                      />
                      {isCheckingUpdates || updateStatus.isChecking
                        ? 'Checking...'
                        : updateStatus.isDownloading
                          ? 'Downloading...'
                          : updateStatus.version
                            ? 'Update'
                            : 'Check for Updates'}
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <section className="h-full">
                <div className="rounded-lg border border-blue-400/30 bg-slate-900/30 p-4 flex items-center justify-center text-xs text-blue-100/60 h-full">
                  Desktop app required to manage updates.
                </div>
              </section>
            )}

            {/* Subscription and Anywhere Access - Same Row */}
            <div className="grid grid-cols-2 gap-4">
              <SettingsCard
                className="h-full"
                icon={<Crown size={16} className="text-blue-300" />}
                title="Subscription"
                bodyClassName="space-y-2"
                footer={
                  !user ? (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleGoogleSignIn}
                        disabled={isSigningIn}
                        className={`${settingsCardButtonClass} border-blue-400/40 bg-blue-500/20 text-blue-100 hover:bg-blue-500/30 flex-1`}
                        title="Sign in with Google"
                      >
                        <svg className="w-3.5 h-3.5 inline-block mr-1" viewBox="0 0 24 24">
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
                        {isSigningIn ? '…' : 'Google'}
                      </button>
                      <button
                        type="button"
                        onClick={handleAppleSignIn}
                        disabled={isSigningIn}
                        className={`${settingsCardButtonClass} border-slate-400/40 bg-slate-800/60 text-white hover:bg-slate-700/60 flex-1`}
                        title="Sign in with Apple"
                      >
                        <svg className="w-3.5 h-3.5 inline-block mr-1" viewBox="0 0 24 24">
                          <path
                            fill="currentColor"
                            d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
                          />
                        </svg>
                        {isSigningIn ? '…' : 'Apple'}
                      </button>
                    </div>
                  ) : subscription.plan !== 'Enterprise' ? (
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
                      className={`${settingsCardButtonClass} shine-button`}
                    >
                      Upgrade
                    </UpgradePlanDialog>
                  ) : undefined
                }
              >
                {user ? (
                  <>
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
                        ? 'Upgrade to unlock premium features and rights to commercialize.'
                        : 'Includes MCP publishing, enhanced sharing, and pro support.'}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-blue-100/60">
                    Sign in to manage your subscription and unlock premium features.
                  </p>
                )}
              </SettingsCard>

              <SettingsCard
                className="h-full"
                icon={<Earth size={16} className="text-blue-300" />}
                title="Anywhere Access"
                bodyClassName="space-y-2 text-xs text-blue-100/70"
                footer={
                  user ? (
                    <button
                      type="button"
                      onClick={() => handleAnywhereAccessToggle(!builderAccessEnabled)}
                      disabled={isSavingBuilderAccess}
                      className={`${settingsCardButtonClass} border-blue-400/40 bg-blue-500/10 text-blue-100 hover:bg-blue-500/20`}
                    >
                      {builderAccessEnabled ? 'Disable Anywhere Access' : 'Enable Anywhere Access'}
                    </button>
                  ) : (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleGoogleSignIn}
                        disabled={isSigningIn}
                        className={`${settingsCardButtonClass} border-blue-400/40 bg-blue-500/20 text-blue-100 hover:bg-blue-500/30 flex-1`}
                        title="Sign in with Google"
                      >
                        <svg className="w-3.5 h-3.5 inline-block mr-1" viewBox="0 0 24 24">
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
                        {isSigningIn ? '…' : 'Google'}
                      </button>
                      <button
                        type="button"
                        onClick={handleAppleSignIn}
                        disabled={isSigningIn}
                        className={`${settingsCardButtonClass} border-slate-400/40 bg-slate-800/60 text-white hover:bg-slate-700/60 flex-1`}
                        title="Sign in with Apple"
                      >
                        <svg className="w-3.5 h-3.5 inline-block mr-1" viewBox="0 0 24 24">
                          <path
                            fill="currentColor"
                            d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
                          />
                        </svg>
                        {isSigningIn ? '…' : 'Apple'}
                      </button>
                    </div>
                  )
                }
              >
                <p>Allow agents to run from the web and mobile apps using secure remote access.</p>
                <p className="text-sm text-blue-100">
                  Status:{' '}
                  <span className="font-semibold">
                    {builderAccessEnabled ? 'Enabled' : 'Disabled'}
                  </span>
                </p>
                {builderAccessEnabled ? (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-blue-500/30 bg-blue-500/10 px-3 py-3">
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-blue-100">
                        Two-factor security {builderAccessTwoFactorEnabled ? 'enabled' : 'disabled'}
                      </p>
                      <p className="text-[11px] text-blue-100/70">
                        {builderAccessTwoFactorEnabled
                          ? 'New mobile and web sessions must verify with a one-time code.'
                          : 'Remote clients connect without entering a 2FA code.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAnywhereTwoFactorToggle(!builderAccessTwoFactorEnabled)}
                      disabled={isSavingBuilderAccess}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition
                        ${builderAccessTwoFactorEnabled ? 'bg-emerald-500/80' : 'bg-slate-500/50'} disabled:cursor-not-allowed disabled:opacity-60`}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                          builderAccessTwoFactorEnabled ? 'translate-x-5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                ) : (
                  <p className="text-[11px] text-blue-100/60">
                    Enable Anywhere Access to configure two-factor verification for remote clients.
                  </p>
                )}
                {!user ? (
                  <p className="text-xs text-blue-100/60">
                    Sign in to enable Anywhere Access for your agents.
                  </p>
                ) : null}
              </SettingsCard>
            </div>

            {/* AI Provider and System Dependencies - Same Row */}
            <div className="grid grid-cols-2 gap-4">
              <ProviderSetupCard
                providerStatus={providerSetupStatus}
                savedModel={savedModel}
                isLoading={isLoadingSetupStatus}
                onOpenStep={openSetupStepper}
                className="h-full"
              />

              <DependencySetupCard
                dependencyStatus={dependencySetupStatus}
                isLoading={isLoadingSetupStatus}
                onOpenStep={openSetupStepper}
                className="h-full"
              />
            </div>

            <section className="h-full">
              <div className="rounded-lg border border-blue-400/30 bg-slate-900/30 p-3 flex flex-col">
                <div className="flex items-center gap-2">
                  <Settings size={16} className="text-blue-300" />
                  <h4 className="text-md font-medium text-blue-100">Data Management</h4>
                </div>
                <div className="mt-2 space-y-3">
                  <div>
                    <p className="text-sm font-medium text-blue-100">Session History</p>
                    <p className="mt-1 text-xs text-blue-100/60">
                      Delete all agent session data, including conversations, tool executions, and
                      browser captures.
                    </p>
                  </div>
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
                            try {
                              localStorage.clear();
                              sessionStorage.clear();
                            } catch (storageError) {
                              console.warn('⚠️ Failed to clear browser storage:', storageError);
                            }

                            alert(`Successfully deleted ${result.deletedCount} session(s)`);
                            window.location.reload();
                          }
                        } catch (error) {
                          console.error('Failed to delete sessions:', error);
                          alert('Failed to delete session data. Please try again.');
                        }
                      }
                    }}
                    className="w-full px-3 py-1.5 text-xs text-red-100 bg-red-500/20 hover:bg-red-500/30 border border-red-400/30 rounded-md transition-colors"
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
            <div className="mt-6 pt-4 border-t border-blue-400/20 flex justify-center gap-3">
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
              <button
                onClick={handleAppleSignIn}
                disabled={isSigningIn}
                className="px-4 py-2 text-sm font-medium text-white bg-slate-800 hover:bg-slate-700 border border-slate-600 disabled:opacity-50 rounded-md transition-colors flex items-center gap-2"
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
                        d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
                      />
                    </svg>
                    Sign in with Apple
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </Dialog>

      {/* Session Viewer Dialog */}
      {chatDialogState.agentId && (
        <ChatDialog
          isOpen={chatDialogState.isOpen}
          onClose={() =>
            setChatDialogState({
              isOpen: false,
              session: null,
              agentId: null,
              provider: 'claude',
              model: null,
            })
          }
          agentId={chatDialogState.agentId}
          provider={chatDialogState.provider}
          defaultModel={chatDialogState.model}
          initialSession={chatDialogState.session}
        />
      )}
    </>
  );
}

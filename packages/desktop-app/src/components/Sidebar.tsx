import {
  LANGUAGE_METADATA,
  type LanguagePreference,
  type PrimaryLanguageCode,
  SYSTEM_LANGUAGE,
  getLanguageOptions,
  getLanguagePreference,
  getSystemLanguage,
  setLanguagePreference,
  useTranslation,
} from '@/i18n';
import {
  type DependencySetupStatus,
  type ProviderSetupStatus,
  type SetupStepKey,
  determineInitialSetupStep,
  fetchDependencySetupStatus,
  fetchProviderSetupStatus,
} from '@/utils/setupChecks';

import React, { memo } from 'react';

import {
  AggregatedBugReport,
  Provider,
  SessionConversation,
  User as UserType,
  getProviderLogoFile,
  normalizeProviderInput,
  normalizeSessionProvider,
  providerDisplayLabel,
} from '@aglit-ai/types';
import {
  AlertOctagon,
  Bot,
  Brain,
  CalendarClock,
  Check,
  CheckCircle,
  ChevronDown,
  // ChevronLeft,
  // ChevronRight,
  Container as ContainerIcon,
  Download,
  Earth,
  Globe,
  Home,
  Mic,
  Puzzle,
  Settings,
  Shield,
  Smartphone,
  Speaker,
  Terminal,
  User,
  Wrench,
} from 'lucide-react';

import { typedApi } from '../api/desktop-api';
import { getApiUrl } from '../config/api';
import { systemTools } from '../generated/tool-client';
import { useAutoUpdater } from '../hooks/useAutoUpdater';
import { useUserContext } from '../hooks/useUser';
import { useAgentStatusStore } from '../stores/agentStatusStore';
import { useAgentStore } from '../stores/agentStore';
import { View } from '../stores/pageStore';
import { useSessionNavigationStore } from '../stores/sessionNavigationStore';
import { useSettingsStore } from '../stores/settingsStore';
import { getAssetPath } from '../utils/assets';
import { usePerformanceMonitor } from '../utils/performanceMonitor';
import { useWhyDidYouUpdate } from '../utils/useWhyDidYouUpdate';
import { Dialog } from './Dialog';
import { RecentConversationsPanel } from './RecentConversationsPanel';
import { UpgradePlanDialog } from './UpgradePlanDialog';
import { stripPastedTags } from './chat/PastedContentInput';
import { ChatDialog } from './chat/dialog/ChatDialog';
import { VoiceProviderSetupDialog } from './setup/VoiceProviderSetupDialog';
import { SidebarCollapsibleSection } from './sidebar/SidebarCollapsibleSection';
import { type SidebarIcon, SidebarNavButton } from './sidebar/SidebarNavButton';

type SystemBugReportRow = AggregatedBugReport;

interface SidebarProps {
  onNavigate?: (view: View) => void;
  currentView?: View;
  className?: string;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

export const Sidebar = memo(function Sidebar({
  onNavigate,
  currentView = 'home',
  className = '',
  collapsed = false,
  onToggleCollapse,
}: SidebarProps) {
  const { t } = useTranslation();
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
  const [systemBugReports, setSystemBugReports] = React.useState<SystemBugReportRow[]>([]);
  const [systemBugLoading, setSystemBugLoading] = React.useState(false);
  const [systemBugError, setSystemBugError] = React.useState<string | null>(null);
  const [isBugDialogOpen, setIsBugDialogOpen] = React.useState(false);
  const [apiHint, setApiHint] = React.useState<string | null>(null);

  // Use store for centralized agent status management
  // Use a proper selector that returns a primitive boolean based on statuses
  const hasPublishedAgents = useAgentStatusStore(state => {
    const statusList = Object.values(state.statuses);
    return statusList.some(
      status => status.remoteMcpEnabled === true || status.remotePublicChatEnabled === true
    );
  });

  // Memoize agent IDs as a stable string to prevent useEffect loops
  const agentIdsKey = React.useMemo(
    () =>
      agents
        .map(a => a.id)
        .sort()
        .join(','),
    [agents]
  );
  const agentIds = React.useMemo(() => agentIdsKey.split(',').filter(Boolean), [agentIdsKey]);

  // Track if we've already refreshed for this set of agents
  const lastRefreshedAgentsRef = React.useRef<string>('');

  // Refresh agent statuses when agent IDs change (not when entire agents array changes)
  React.useEffect(() => {
    if (agentIds.length > 0 && agentIdsKey !== lastRefreshedAgentsRef.current) {
      lastRefreshedAgentsRef.current = agentIdsKey;
      useAgentStatusStore.getState().refreshAllAgents(agentIds);
    }
  }, [agentIds, agentIdsKey]);
  const { isOpen: showUserModal, openSettings, closeSettings, defaultTab } = useSettingsStore();
  const [settingsTab, setSettingsTab] = React.useState<'account' | 'ai' | 'system'>(
    defaultTab === 'system' ? 'ai' : defaultTab
  );
  const [showVoiceSettings, setShowVoiceSettings] = React.useState(false);

  // Sync settings tab when modal opens with a specific tab
  React.useEffect(() => {
    if (showUserModal) {
      // Map 'system' to 'ai' for backwards compatibility
      setSettingsTab(defaultTab === 'system' ? 'ai' : defaultTab);
    }
  }, [showUserModal, defaultTab]);
  const refreshSystemBugReports = React.useCallback(async () => {
    setSystemBugLoading(true);
    setSystemBugError(null);
    try {
      // TODO: Bug reports listing not yet available via p1_chat tool.
      // The /chats/bug-reports endpoint has been removed from the OpenAPI spec.
      // Bug reports are stored per-session in the 'bugs' field of conversations.
      // For now, show empty list until a proper bug aggregation tool action is added.
      setSystemBugReports([]);
    } catch (error: any) {
      const message =
        typeof error?.message === 'string' ? error.message : 'Failed to load bug reports';
      setSystemBugError(message);
    } finally {
      setSystemBugLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (isBugDialogOpen) {
      void refreshSystemBugReports();
    } else {
      setApiHint(null);
    }
  }, [isBugDialogOpen, refreshSystemBugReports]);

  React.useEffect(() => {
    if (!showUserModal) {
      setIsBugDialogOpen(false);
    }
  }, [showUserModal]);

  React.useEffect(() => {
    if (!apiHint) {
      return;
    }
    const timer = window.setTimeout(() => setApiHint(null), 4000);
    return () => window.clearTimeout(timer);
  }, [apiHint]);
  const [_canonicalProvider, setProvider] = React.useState<Provider>('claude');
  const [savedModel, setSavedModel] = React.useState<string | null>(null);
  const [builderAccessEnabled, setBuilderAccessEnabled] = React.useState(false);
  const [builderAccessTwoFactorEnabled, setBuilderAccessTwoFactorEnabled] = React.useState(true);
  const [actionableNotificationsEnabled, setActionableNotificationsEnabled] = React.useState(false);
  const [isSavingBuilderAccess, setIsSavingBuilderAccess] = React.useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = React.useState(false);

  // Language preference state
  const [languagePreference, setLanguagePref] = React.useState<LanguagePreference>(SYSTEM_LANGUAGE);
  const [showLanguageDropdown, setShowLanguageDropdown] = React.useState(false);
  const languageOptions = React.useMemo(() => getLanguageOptions(), []);
  const systemLanguage = React.useMemo(() => getSystemLanguage(), []);

  // Load language preference on mount
  React.useEffect(() => {
    setLanguagePref(getLanguagePreference());
  }, []);

  const handleLanguageChange = React.useCallback((preference: LanguagePreference) => {
    setLanguagePref(preference);
    setLanguagePreference(preference);
    setShowLanguageDropdown(false);
  }, []);

  const currentLanguageLabel = React.useMemo(() => {
    if (languagePreference === SYSTEM_LANGUAGE) {
      const systemMeta = LANGUAGE_METADATA[systemLanguage];
      return `${t('settings.languageSystem')} (${systemMeta?.nativeName || systemLanguage})`;
    }
    const meta = LANGUAGE_METADATA[languagePreference as PrimaryLanguageCode];
    return meta?.nativeName || languagePreference;
  }, [languagePreference, systemLanguage, t]);

  const formatBugTimestamp = (value?: string | null): string => {
    if (!value) {
      return 'Unknown';
    }
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      return value;
    }
    return new Date(parsed).toLocaleString();
  };
  const canAccessGetBugsApi = React.useMemo(() => {
    if (!user?.email) {
      return false;
    }
    return user.email.toLowerCase().endsWith('@aglit.ai');
  }, [user?.email]);
  const handleCopySubmitApiSnippet = React.useCallback(async () => {
    const endpoint = getApiUrl('/bug-reports');
    const displayName =
      user && (user.firstName || user.lastName)
        ? [user.firstName, user.lastName].filter(Boolean).join(' ')
        : undefined;
    const payload = {
      reporterEmail: user?.email || 'you@example.com',
      ...(displayName ? { reporterName: displayName } : {}),
      bugs: [
        {
          name: 'Desktop app crash',
          description: 'Summarize what happened and how to reproduce it.',
          stacktrace: 'Paste the stacktrace or log snippet here.',
          date: new Date().toISOString(),
        },
      ],
    };
    const snippet = `curl -X POST ${endpoint} \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify(payload, null, 2)}'`;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(snippet);
      setApiHint('Submit Bugs API curl copied to clipboard.');
    } catch (error) {
      console.warn('Failed to copy Submit Bugs API snippet:', error);
      setApiHint('Copy failed. Update the payload manually.');
    }
  }, [user]);
  const handleOpenGetApi = React.useCallback(async () => {
    const endpoint = getApiUrl('/bug-reports?limit=50');
    try {
      await typedApi.post('/system/open-external', { url: endpoint });
      setApiHint('Opened Get Bugs API in your browser.');
    } catch (error) {
      console.warn('Failed to open Get Bugs API endpoint:', error);
      setApiHint('Failed to open Get Bugs API endpoint.');
    }
  }, []);
  const [providerSetupStatus, setProviderSetupStatus] = React.useState<ProviderSetupStatus | null>(
    null
  );
  const [_dependencySetupStatus, setDependencySetupStatus] =
    React.useState<DependencySetupStatus | null>(null);
  const [isLoadingSetupStatus, setIsLoadingSetupStatus] = React.useState(false);
  const providerSetupStatusRef = React.useRef<ProviderSetupStatus | null>(null);
  const dependencySetupStatusRef = React.useRef<DependencySetupStatus | null>(null);
  const chatProvider = providerSetupStatus?.providerSettings?.chatProvider;
  const visionProvider = providerSetupStatus?.providerSettings?.visionProvider;
  const visionModel = providerSetupStatus?.providerSettings?.visionModel;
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
      const response = await typedApi.get('/oauth/google/auth-url');

      if (!response.authUrl) {
        throw new Error('Failed to get OAuth URL from server');
      }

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
      const response = await typedApi.get('/oauth/apple/auth-url');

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
        setIsSigningIn(false);
        return;
      }

      try {
        // Check if user is authenticated via OAuth router
        const response = await typedApi.get('/oauth/user');

        if (response.user) {
          // Cast to UserType since API types have the same structure
          setUser(response.user as UserType);
          setIsSigningIn(false);
          return;
        }
      } catch {
        // No user cookie found yet, continuing to poll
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

      const chatProvider = providerStatus?.providerSettings?.chatProvider;
      const chatModel = providerStatus?.providerSettings?.chatModel;
      if (chatProvider) {
        setProvider(chatProvider);
      }
      if (typeof chatModel === 'string') {
        const trimmedModel = chatModel.trim();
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
      const chatProvider = detail.providerSettings?.chatProvider;
      const chatModel = detail.providerSettings?.chatModel;
      if (chatProvider) {
        setProvider(chatProvider);
      }
      if (typeof chatModel === 'string') {
        const trimmedModel = chatModel.trim();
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
      await typedApi.post('/oauth/logout', {});

      setUser(null);
    } catch (error) {
      console.error('Sign out failed:', error);
      // Clear local state anyway
      setUser(null);
    }
  };

  const handleDeleteAccount = async () => {
    if (isDeletingAccount) {
      return;
    }

    const confirmed =
      typeof window === 'undefined'
        ? true
        : window.confirm(
            'Deleting your Aglit account will remove every published agent config and cancel your subscription at the end of the current billing month. This action cannot be undone. Continue?'
          );

    if (!confirmed) {
      return;
    }

    setIsDeletingAccount(true);
    try {
      const response = await typedApi.post('/oauth/delete-account', {
        source: 'desktop-app',
      });

      const message =
        typeof response?.message === 'string' && response.message.trim().length > 0
          ? response.message
          : 'Your account and published agents have been scheduled for deletion. Any active subscription will remain active until the end of the current billing period.';
      alert(message);
      setUser(null);
      closeSettings();
    } catch (error) {
      console.error('Account deletion failed:', error);
      alert('Failed to delete your account. Please try again or contact support.');
    } finally {
      setIsDeletingAccount(false);
    }
  };

  // Fetch user settings and agent remote access states on component mount
  React.useEffect(() => {
    const fetchUserSettings = async () => {
      try {
        const response = await typedApi.get('/system/settings');

        if (response.success && response.settings) {
          const rawProvider =
            typeof response.settings.chatProvider === 'string' &&
            response.settings.chatProvider.trim().length > 0
              ? response.settings.chatProvider.trim()
              : 'claude';
          const normalized = normalizeProviderInput(rawProvider) ?? 'claude';

          setProvider(normalized);

          const rawModel =
            typeof response.settings.chatModel === 'string'
              ? response.settings.chatModel.trim()
              : '';
          setSavedModel(rawModel.length > 0 ? rawModel : null);

          if (typeof response.settings.enableAnywhereAccess === 'boolean') {
            setBuilderAccessEnabled(response.settings.enableAnywhereAccess);
          }

          if (typeof response.settings.requireTwoFactor === 'boolean') {
            setBuilderAccessTwoFactorEnabled(response.settings.requireTwoFactor);
          } else {
            setBuilderAccessTwoFactorEnabled(true);
          }

          if (typeof response.settings.enableActionableNotifications === 'boolean') {
            setActionableNotificationsEnabled(response.settings.enableActionableNotifications);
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

        const nextChatProvider = nextProviderStatus?.providerSettings?.chatProvider;
        if (nextChatProvider) {
          setProvider(nextChatProvider);
        }

        const nextModel =
          typeof nextProviderStatus?.providerSettings?.chatModel === 'string'
            ? nextProviderStatus.providerSettings.chatModel.trim()
            : '';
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
      const response = await typedApi.put('/system/settings/anywhere-access', {
        enableAnywhereAccess: enabled,
        requireTwoFactor: builderAccessTwoFactorEnabled,
      });

      setBuilderAccessEnabled(enabled);
      if (typeof response?.requireTwoFactor === 'boolean') {
        setBuilderAccessTwoFactorEnabled(response.requireTwoFactor);
      }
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
      const response = await typedApi.put('/system/settings/anywhere-access', {
        enableAnywhereAccess: builderAccessEnabled,
        requireTwoFactor: enabled,
      });

      if (typeof response?.requireTwoFactor === 'boolean') {
        setBuilderAccessTwoFactorEnabled(response.requireTwoFactor);
      } else {
        setBuilderAccessTwoFactorEnabled(enabled);
      }
    } catch (error: any) {
      console.error('❌ Failed to update anywhere access 2FA:', error);
      alert(error.message || 'Failed to update two-factor requirement');
    } finally {
      setIsSavingBuilderAccess(false);
    }
  };

  const handleActionableNotificationsToggle = async (enabled: boolean) => {
    if (!builderAccessEnabled) {
      setActionableNotificationsEnabled(enabled);
      return;
    }

    setIsSavingBuilderAccess(true);
    try {
      const response = await typedApi.put('/system/settings/anywhere-access', {
        enableAnywhereAccess: builderAccessEnabled,
        requireTwoFactor: builderAccessTwoFactorEnabled,
        enableActionableNotifications: enabled,
      });

      if (typeof response?.enableActionableNotifications === 'boolean') {
        setActionableNotificationsEnabled(response.enableActionableNotifications);
      } else {
        setActionableNotificationsEnabled(enabled);
      }
    } catch (error: any) {
      console.error('❌ Failed to update actionable notifications:', error);
      alert(error.message || 'Failed to update actionable notifications');
    } finally {
      setIsSavingBuilderAccess(false);
    }
  };

  const sidebarWidthClass = collapsed ? 'w-[40px]' : 'w-[180px]';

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
      view: 'apps',
      label: 'Apps',
      Icon: Puzzle,
      title: 'Desktop app access and permissions',
    },
    {
      view: 'browser',
      label: 'Browsers',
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
        const response = await typedApi.get('/oauth/user');

        if (response.user) {
          // Cast to UserType since API types have the same structure
          setUser(response.user as UserType);
        }
      } catch {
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
          {/*
          {onToggleCollapse && (
            <button
              onClick={onToggleCollapse}
              className={`${collapsed ? 'mx-auto mt-3 p-1.5' : 'ml-auto mr-2 mt-3 p-1.5'} rounded-[14px] border border-white/10 bg-slate-900/65 text-slate-200 transition-all duration-200 hover:bg-slate-800/80 hover:text-white`}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={16} />}
            </button>
          )}
          */}

          <nav className="space-y-1 px-1 pt-8">
            <SidebarNavButton
              collapsed={collapsed}
              icon={Home}
              label={t('common.nav.home')}
              title={collapsed ? t('common.nav.home') : undefined}
              active={isActiveView('home')}
              onClick={() => onNavigate?.('home')}
              className="hover:-translate-y-[1px]"
            />
            <SidebarNavButton
              collapsed={collapsed}
              icon={Bot}
              label={t('common.nav.agents')}
              title={collapsed ? t('common.nav.agents') : undefined}
              active={isActiveView('agents')}
              onClick={() => onNavigate?.('agents')}
              className="hover:-translate-y-[1px]"
              badge={
                hasPublishedAgents ? (
                  <span className="absolute -top-1 -right-1 flex h-2 w-2 items-center justify-center">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-60" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-green-400" />
                  </span>
                ) : undefined
              }
            />
            <SidebarCollapsibleSection
              collapsed={collapsed}
              label={t('common.nav.tools')}
              icon={Wrench}
              expanded={toolsExpanded}
              onToggle={() => {
                if (collapsed) {
                  onNavigate?.('tools-builtin');
                  return;
                }
                setToolsExpanded(prev => {
                  if (!prev && !isToolsSectionActive) {
                    onNavigate?.('tools-builtin');
                  }
                  return !prev;
                });
              }}
              items={toolsCategoryItems.map(item => ({
                key: item.view,
                label: item.label,
                icon: item.Icon,
                title: item.title,
                active: isActiveView(item.view),
                onClick: () => onNavigate?.(item.view),
              }))}
            />
            <SidebarNavButton
              collapsed={collapsed}
              icon={CalendarClock}
              label={t('common.nav.tasks')}
              title={collapsed ? t('common.nav.tasks') : undefined}
              active={isActiveView('tasks')}
              onClick={() => onNavigate?.('tasks')}
              className="hover:-translate-y-[1px]"
            />
            <SidebarCollapsibleSection
              collapsed={collapsed}
              label={t('common.nav.security')}
              icon={Shield}
              expanded={securityExpanded}
              onToggle={() => {
                if (collapsed) {
                  return;
                }
                setSecurityExpanded(prev => !prev);
              }}
              items={securityCategoryItems.map(item => ({
                key: item.view,
                label: item.label,
                icon: item.Icon,
                title: item.title,
                active: isActiveView(item.view),
                onClick: () => onNavigate?.(item.view),
              }))}
            />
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
                  const sanitizedTitle =
                    stripPastedTags(summary.title || 'Active session').trim() || 'Active session';

                  const buildSyntheticConversation = (): SessionConversation => ({
                    id: sessionId,
                    agentId,
                    agentName: summary.agentName,
                    sessionPath: '',
                    startTime: new Date(summary.lastActivity),
                    lastActivity: new Date(summary.lastActivity),
                    title: sanitizedTitle,
                    messages: [],
                    toolExecutions: [],
                    sessionContext: {
                      providerSettings: {
                        chatProvider: fallbackProvider,
                        chatModel: null,
                        visionProvider: fallbackProvider,
                        visionModel: null,
                      },
                    } as any,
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
                    const result = await systemTools.chat(
                      { action: 'get', sessionId, agentId },
                      'UI: Load conversation from history'
                    );

                    if (result.success && result.data && 'conversation' in result.data) {
                      const conversation = result.data
                        .conversation as unknown as SessionConversation;
                      const normalizedProvider = normalizeSessionProvider(
                        conversation.sessionContext?.providerSettings?.chatProvider
                      );
                      openChatDialog(
                        conversation,
                        normalizedProvider,
                        savedModel,
                        conversation.agentId || agentId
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
              onClick={() => openSettings()}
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
                      {user ? `${user.firstName} ${user.lastName}` : t('common.auth.guest')}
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
        title={t('settings.title')}
        maxWidth="2xl"
        headerContent={null}
      >
        <div className="max-w-3xl mx-auto">
          {/* User Profile Header */}
          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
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
                  {user ? `${user.firstName} ${user.lastName}` : t('common.auth.guest')}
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
                    : t('common.auth.notSignedIn')}
                </p>
              </div>
            </div>
            {/* Sign in buttons - shown when not logged in */}
            {!user ? (
              <div className="flex flex-row items-center gap-2">
                <button
                  onClick={handleGoogleSignIn}
                  disabled={isSigningIn}
                  className="px-3 py-2 text-xs font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-sm"
                  title="Sign in with Google"
                >
                  {isSigningIn ? (
                    <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <>
                      <svg className="w-4 h-4" viewBox="0 0 24 24">
                        <path
                          fill="#4285F4"
                          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                        />
                      </svg>
                      Google
                    </>
                  )}
                </button>
                <button
                  onClick={handleAppleSignIn}
                  disabled={isSigningIn}
                  className="px-3 py-2 text-xs font-medium text-white bg-black hover:bg-gray-900 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-sm"
                  title="Sign in with Apple"
                >
                  {isSigningIn ? (
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <>
                      <svg className="w-4 h-4" viewBox="0 0 24 24">
                        <path
                          fill="white"
                          d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
                        />
                      </svg>
                      Apple
                    </>
                  )}
                </button>
              </div>
            ) : (
              <button
                onClick={handleSignOut}
                className="px-3 py-2 text-xs font-medium text-blue-100 bg-slate-800/50 hover:bg-slate-800/70 border border-blue-400/30 rounded-lg transition-colors"
              >
                {t('common.auth.signOut')}
              </button>
            )}
          </div>

          {/* Settings Tabs */}
          <div className="flex border-b border-blue-400/30 overflow-x-auto">
            {[
              { id: 'account' as const, label: t('common.nav.profile') },
              { id: 'ai' as const, label: 'AI Providers' },
              { id: 'system' as const, label: t('settings.general') },
            ].map(tab => (
              <button
                key={tab.id}
                onClick={() => setSettingsTab(tab.id)}
                className={`px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap border-b-2 -mb-[1px] ${
                  settingsTab === tab.id
                    ? 'text-blue-100 border-blue-400'
                    : 'text-blue-100/50 border-transparent hover:text-blue-100/80 hover:border-blue-400/30'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="max-h-[50vh] overflow-y-auto pr-1 pt-4">
            {/* Account Tab */}
            {settingsTab === 'account' && (
              <div className="space-y-3">
                {/* Row 1: Anywhere Access + Subscription */}
                <div className="grid grid-cols-2 gap-3">
                  {/* Anywhere Access Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-slate-700/50 flex items-center justify-center">
                        <Earth size={16} className="text-slate-300" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Anywhere Access</p>
                        <p className="text-[11px] text-slate-400 ">
                          Web & mobile access to control and manage your agents with 2FA support and
                          end to end encryption.
                        </p>
                      </div>
                    </div>
                    {user ? (
                      <div className="space-y-2">
                        <div
                          className="flex items-center justify-between"
                          title="Require two-factor authentication (2FA) for each new remote session. A 6-digit code will be shown on your desktop that must be entered on the mobile/web app."
                        >
                          <span className="text-xs text-slate-400 cursor-help">2FA Required</span>
                          <button
                            type="button"
                            onClick={() =>
                              handleAnywhereTwoFactorToggle(!builderAccessTwoFactorEnabled)
                            }
                            disabled={isSavingBuilderAccess}
                            className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition
                              ${builderAccessTwoFactorEnabled ? 'bg-sky-500' : 'bg-slate-600/50'} disabled:cursor-not-allowed disabled:opacity-60`}
                          >
                            <span
                              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                                builderAccessTwoFactorEnabled ? 'translate-x-4' : 'translate-x-0.5'
                              }`}
                            />
                          </button>
                        </div>
                        <div
                          className="flex items-center justify-between"
                          title="⚠️ PRIVACY WARNING: When enabled, notifications include full details (tool names, reasons, session content) and action buttons. This content passes through Apple (APNs) or Google (FCM) servers UNENCRYPTED - meaning Apple/Google CAN READ your notification content. Disable for maximum privacy (notifications will only say 'An agent needs your attention')."
                        >
                          <span className="text-xs text-slate-400 cursor-help">
                            Actionable Notifications
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              handleActionableNotificationsToggle(!actionableNotificationsEnabled)
                            }
                            disabled={isSavingBuilderAccess}
                            className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition
                              ${actionableNotificationsEnabled ? 'bg-sky-500' : 'bg-slate-600/50'} disabled:cursor-not-allowed disabled:opacity-60`}
                          >
                            <span
                              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                                actionableNotificationsEnabled ? 'translate-x-4' : 'translate-x-0.5'
                              }`}
                            />
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAnywhereAccessToggle(!builderAccessEnabled)}
                          disabled={isSavingBuilderAccess}
                          title="Enable remote access to your desktop app from web and mobile devices. All communication is encrypted end-to-end."
                          className={`w-full px-3 py-1.5 text-xs font-medium rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-60
                            ${
                              builderAccessEnabled
                                ? 'text-red-400 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30'
                                : 'text-slate-100 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40'
                            }`}
                        >
                          {builderAccessEnabled ? 'Disable' : 'Enable'}
                        </button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500">Sign in required</p>
                    )}
                  </div>

                  {/* Subscription Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-slate-700/50 flex items-center justify-center">
                        <svg
                          className="w-4 h-4 text-slate-300"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"
                          />
                        </svg>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Subscription</p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {user ? `${subscription.plan} Plan` : 'Sign in'}
                        </p>
                      </div>
                    </div>
                    {user && subscription.plan !== 'Enterprise' ? (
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
                        className="w-full px-3 py-1.5 text-xs font-medium text-slate-100 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                      >
                        Upgrade Plan
                      </UpgradePlanDialog>
                    ) : (
                      <p className="text-[11px] text-slate-500">
                        {user ? 'Enterprise plan' : 'Sign in to manage'}
                      </p>
                    )}
                  </div>
                </div>

                {/* Row 2: Clear Sessions + Delete Account */}
                <div className="grid grid-cols-2 gap-3">
                  {/* Clear Session Data Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-slate-700/50 flex items-center justify-center">
                        <svg
                          className="w-4 h-4 text-slate-300"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                          />
                        </svg>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Session Data</p>
                        <p className="text-[11px] text-slate-400 truncate">Clear local history</p>
                      </div>
                    </div>
                    <button
                      onClick={async () => {
                        if (
                          confirm(
                            'Are you sure you want to delete all agent session data? This action cannot be undone.'
                          )
                        ) {
                          try {
                            const result = await systemTools.chat(
                              { action: 'delete_all' },
                              'UI: Delete all chat sessions'
                            );

                            if (result.success && result.data && 'deletedCount' in result.data) {
                              try {
                                localStorage.clear();
                                sessionStorage.clear();
                              } catch (storageError) {
                                console.warn('⚠️ Failed to clear browser storage:', storageError);
                              }

                              alert(`Successfully deleted ${result.data.deletedCount} session(s)`);
                              window.location.reload();
                            }
                          } catch (error) {
                            console.error('Failed to delete sessions:', error);
                            alert('Failed to delete session data. Please try again.');
                          }
                        }
                      }}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                    >
                      Clear All Sessions
                    </button>
                  </div>

                  {/* Delete Account Card */}
                  <div className="rounded-xl border border-red-500/20 bg-red-500/5 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-red-500/10 flex items-center justify-center">
                        <svg
                          className="w-4 h-4 text-red-400"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                          />
                        </svg>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Delete Account</p>
                        <p className="text-[11px] text-slate-400 truncate">Permanently remove</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleDeleteAccount}
                      disabled={isDeletingAccount}
                      className="w-full px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isDeletingAccount ? 'Deleting…' : 'Delete Account'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* AI Providers Tab */}
            {settingsTab === 'ai' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  {/* Chat AI Provider Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-white/90 p-1 flex items-center justify-center">
                        {chatProvider ? (
                          <img
                            src={getAssetPath(getProviderLogoFile(chatProvider as Provider))}
                            alt={chatProvider}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Brain size={16} className="text-slate-500" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Chat AI</p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {chatProvider
                            ? `${providerDisplayLabel(chatProvider as Provider)}: ${savedModel || 'default'}`
                            : 'Not configured'}
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => openSetupStepper('provider')}
                      disabled={isLoadingSetupStatus}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors disabled:opacity-50"
                    >
                      {chatProvider ? 'Configure' : 'Setup'}
                    </button>
                  </div>

                  {/* Vision AI Provider Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-white/90 p-1 flex items-center justify-center">
                        {providerSetupStatus?.visionProviderConfigured && visionProvider ? (
                          <img
                            src={getAssetPath(getProviderLogoFile(visionProvider as Provider))}
                            alt={visionProvider}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Bot size={16} className="text-slate-500" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Vision AI</p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {providerSetupStatus?.visionProviderConfigured && visionProvider
                            ? `${providerDisplayLabel(visionProvider as Provider)}: ${visionModel || 'default'}`
                            : 'Not configured'}
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => openSetupStepper('vision-provider')}
                      disabled={isLoadingSetupStatus}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors disabled:opacity-50"
                    >
                      {visionProvider ? 'Configure' : 'Setup'}
                    </button>
                  </div>
                </div>

                {/* Voice & Speech Row */}
                <div className="grid grid-cols-2 gap-3">
                  {/* TTS Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-purple-500/10 flex items-center justify-center">
                        <Speaker size={16} className="text-purple-400" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Text-to-Speech</p>
                        <p className="text-[11px] text-slate-400 truncate">
                          Voice synthesis for agents
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => setShowVoiceSettings(true)}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                    >
                      Configure TTS
                    </button>
                  </div>

                  {/* STT Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-cyan-500/10 flex items-center justify-center">
                        <Mic size={16} className="text-cyan-400" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Speech Recognition</p>
                        <p className="text-[11px] text-slate-400 truncate">
                          Voice input transcription
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => setShowVoiceSettings(true)}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                    >
                      Configure STT
                    </button>
                  </div>
                </div>

                {/* Custom Endpoints Info */}
                <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 p-4">
                  <div className="flex items-start gap-3">
                    <div className="w-8 h-8 rounded-lg bg-blue-500/10 flex items-center justify-center flex-shrink-0">
                      <Globe size={16} className="text-blue-400" />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-slate-100">Custom Endpoints</p>
                      <p className="text-[11px] text-slate-400 mt-1">
                        Connect to custom OpenAI-compatible or Model SPI endpoints for chat, vision,
                        TTS, and STT. Configure custom headers for authentication.
                      </p>
                      <p className="text-[11px] text-blue-400 mt-2">
                        Click "Configure" on any provider above to add a custom endpoint.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* System Tab (Language, Updates, and Bug telemetry) */}
            {settingsTab === 'system' && (
              <div className="space-y-4">
                {/* Language Card */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-slate-700/50 flex items-center justify-center">
                      <Globe size={16} className="text-slate-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">{t('settings.language')}</p>
                      <p className="text-[11px] text-slate-400">
                        {t('settings.languageDescription')}
                      </p>
                    </div>
                  </div>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowLanguageDropdown(!showLanguageDropdown)}
                      className="flex w-full items-center justify-between rounded-lg border border-slate-600/40 bg-slate-700/50 px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-700/70"
                    >
                      <span>{currentLanguageLabel}</span>
                      <ChevronDown
                        size={14}
                        className={`text-slate-400 transition ${showLanguageDropdown ? 'rotate-180' : ''}`}
                      />
                    </button>
                    {showLanguageDropdown && (
                      <div className="absolute left-0 right-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-lg border border-slate-600/40 bg-slate-800 py-1 shadow-lg">
                        {/* System Default Option */}
                        <button
                          type="button"
                          onClick={() => handleLanguageChange(SYSTEM_LANGUAGE)}
                          className="flex w-full items-center justify-between px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                        >
                          <span className="flex flex-col items-start">
                            <span>{t('settings.languageSystem')}</span>
                            <span className="text-[11px] text-slate-400">
                              {t('settings.languageSystemDescription')}
                            </span>
                          </span>
                          {languagePreference === SYSTEM_LANGUAGE && (
                            <Check size={14} className="text-sky-400" />
                          )}
                        </button>
                        <div className="my-1 border-t border-slate-700/60" />
                        {/* Language Options */}
                        {languageOptions.map(option => (
                          <button
                            key={option.code}
                            type="button"
                            onClick={() => handleLanguageChange(option.code)}
                            className="flex w-full items-center justify-between px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                          >
                            <span className="flex flex-col items-start">
                              <span>{option.nativeName}</span>
                              <span className="text-[11px] text-slate-400">
                                {option.englishName}
                              </span>
                            </span>
                            {languagePreference === option.code && (
                              <Check size={14} className="text-sky-400" />
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Updates Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-slate-700/50 flex items-center justify-center">
                        <Download size={16} className="text-slate-300" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">
                          {isElectron ? `v${appVersion || '0.4.0'}` : 'Updates'}
                        </p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {isElectron
                            ? updateStatus.updateDownloaded
                              ? 'Ready to install'
                              : updateStatus.isDownloading
                                ? 'Downloading...'
                                : updateStatus.isChecking
                                  ? 'Checking...'
                                  : updateStatus.version
                                    ? `v${updateStatus.version} available`
                                    : 'Up to date'
                            : 'Desktop app required'}
                        </p>
                      </div>
                    </div>
                    {isElectron ? (
                      updateStatus.updateDownloaded ? (
                        <div className="flex items-center justify-center gap-1.5 text-xs text-green-400">
                          <CheckCircle size={14} />
                          <span>Ready to install</span>
                        </div>
                      ) : (
                        <button
                          onClick={
                            updateStatus.version
                              ? async () => {
                                  // Use the tool flow for downloading updates
                                  // Progress tracking still works via electron events in useAutoUpdater
                                  await systemTools.system(
                                    { action: 'update', updateAction: 'download' },
                                    'User clicked download update button'
                                  );
                                }
                              : handleCheckForUpdates
                          }
                          disabled={
                            isCheckingUpdates ||
                            updateStatus.isChecking ||
                            updateStatus.isDownloading
                          }
                          className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors disabled:opacity-50"
                        >
                          {isCheckingUpdates || updateStatus.isChecking
                            ? 'Checking...'
                            : updateStatus.isDownloading
                              ? 'Downloading...'
                              : updateStatus.version
                                ? 'Download Update'
                                : 'Check for Updates'}
                        </button>
                      )
                    ) : (
                      <p className="text-[11px] text-slate-500 text-center">Desktop app required</p>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <div className="w-8 h-8 rounded-lg bg-rose-500/10 flex items-center justify-center">
                        <AlertOctagon size={16} className="text-rose-300" />
                      </div>
                      <div>
                        <p className="text-sm font-medium text-slate-100">Bug reports</p>
                        <p className="text-[11px] text-slate-400">
                          All reported issues that the agents ran into.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsBugDialogOpen(true)}
                      className="w-full px-3 py-1.5 text-xs font-semibold rounded-lg bg-rose-500/20 text-rose-100 hover:bg-rose-500/30 transition-colors"
                    >
                      View Bugs
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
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
          initialSession={chatDialogState.session}
        />
      )}

      {/* Bug Reports Dialog */}
      <Dialog
        isOpen={isBugDialogOpen}
        onClose={() => setIsBugDialogOpen(false)}
        title="Bug Reports"
        maxWidth="4xl"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-slate-100">
                Finalize_message + API bug submissions
              </p>
              <p className="text-xs text-slate-400">
                Stacktraces sourced from ~/Library/Logs/@aglit-ai/desktop-app/main.log and
                mcp-stdio.log.
              </p>
              {apiHint && <p className="mt-2 text-xs text-emerald-300">{apiHint}</p>}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopySubmitApiSnippet}
                className="inline-flex items-center gap-2 rounded-md border border-rose-400/40 px-3 py-1.5 text-xs font-semibold text-rose-100 hover:bg-rose-500/20"
              >
                Submit Bugs API
              </button>
              {canAccessGetBugsApi && (
                <button
                  type="button"
                  onClick={handleOpenGetApi}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-600/40 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:bg-slate-800/70"
                >
                  Get Bugs API
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsBugDialogOpen(false)}
                className="inline-flex items-center gap-2 rounded-md border border-slate-600/40 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:bg-slate-800/70"
              >
                Close
              </button>
            </div>
          </div>

          {systemBugLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-slate-500 border-t-transparent" />
              Loading bug reports…
            </div>
          ) : systemBugError ? (
            <div className="px-4 py-10 text-center text-sm text-rose-300 space-y-3">
              <p>{systemBugError}</p>
              <button
                type="button"
                onClick={() => refreshSystemBugReports()}
                className="inline-flex items-center justify-center rounded-md border border-rose-400/40 px-3 py-1 text-xs font-semibold text-rose-100 hover:bg-rose-500/10"
              >
                Try again
              </button>
            </div>
          ) : systemBugReports.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-slate-400">
              No bugs recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-700/40 bg-slate-900/40">
              <table className="min-w-full divide-y divide-slate-800 text-sm">
                <thead className="bg-slate-900/60 text-xs uppercase tracking-wide text-slate-400">
                  <tr>
                    <th className="px-4 py-3 text-left font-semibold">Bug</th>
                    <th className="px-4 py-3 text-left font-semibold">Agent</th>
                    <th className="px-4 py-3 text-left font-semibold">Session</th>
                    <th className="px-4 py-3 text-left font-semibold">Date</th>
                    <th className="px-4 py-3 text-left font-semibold">Stacktrace</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {systemBugReports.map((report, index) => (
                    <tr
                      key={report.id || `${report.sessionId ?? 'external'}-${index}`}
                      className="align-top"
                    >
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="font-semibold text-slate-100">{report.bug.name}</div>
                          <span
                            className={`text-[10px] uppercase tracking-wide px-2 py-0.5 rounded-full ${
                              report.source === 'user-submitted'
                                ? 'bg-emerald-500/15 text-emerald-200'
                                : 'bg-sky-500/15 text-sky-200'
                            }`}
                          >
                            {report.source === 'user-submitted'
                              ? 'User submitted'
                              : 'Agent finalize'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 whitespace-pre-wrap">
                          {report.bug.description}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-slate-300">
                        {report.source === 'agent-finalize' ? (
                          <>
                            <div className="text-sm text-slate-100">
                              {report.agentName || report.agentId || 'Agent'}
                            </div>
                            {report.agentId && (
                              <p className="text-[11px] text-slate-500">{report.agentId}</p>
                            )}
                            {report.provider && (
                              <p className="text-[11px] text-slate-500">
                                {providerDisplayLabel(
                                  normalizeProviderInput(report.provider as Provider)
                                )}
                                {report.model ? ` • ${report.model}` : ''}
                              </p>
                            )}
                          </>
                        ) : (
                          <>
                            <div className="text-sm text-slate-100">
                              {report.reporterName || 'External submission'}
                            </div>
                            <p className="text-[11px] text-slate-500">
                              {report.reporterEmail || 'anonymous'}
                            </p>
                          </>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-300">
                        {report.source === 'agent-finalize' ? (
                          <>
                            <div className="text-sm text-slate-100">
                              {report.sessionTitle || 'Session'}
                            </div>
                            <p className="text-[11px] text-slate-500 truncate">
                              {report.sessionId}
                            </p>
                          </>
                        ) : (
                          <div className="text-sm text-slate-500">—</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-400 whitespace-nowrap">
                        {formatBugTimestamp(report.recordedAt || report.bug.date)}
                      </td>
                      <td className="px-4 py-3">
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-slate-800/60 bg-slate-950/60 p-3 text-xs text-slate-300">
                          {report.bug.stacktrace}
                        </pre>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Dialog>

      {/* Voice Provider Setup Dialog */}
      <VoiceProviderSetupDialog
        isOpen={showVoiceSettings}
        onClose={() => setShowVoiceSettings(false)}
      />
    </>
  );
});

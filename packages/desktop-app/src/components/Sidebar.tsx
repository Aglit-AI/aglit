import { useTypedTranslation } from '@/i18n';
import {
  type DependencySetupStatus,
  type ProviderSetupStatus,
  fetchDependencySetupStatus,
  fetchProviderSetupStatus,
} from '@/utils/setupChecks';

import React, { memo } from 'react';

import {
  P1ChatConversationSummary,
  Provider,
  SessionConversation,
  buildRemoteBrowserRoutePath,
  normalizeProviderInput,
  normalizeSessionProvider,
} from '@aglit-ai/types';
import {
  Accessibility,
  BookOpen,
  Bot,
  Boxes,
  BrainCircuit,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Container as ContainerIcon,
  Earth,
  Home,
  LogOut,
  Monitor,
  Plus,
  Puzzle,
  Settings,
  Shield,
  Terminal,
  Tv,
  User,
  Wrench,
} from 'lucide-react';

import { typedApi } from '../api/desktop-api';
import {
  buildCanonicalRemoteDevicePath,
  buildCanonicalRemoteDeviceViewPath,
  buildRemoteAccessViewPath,
  buildRemoteChatPath,
} from '../config/api';
import { matchRemoteRoute } from '../config/remote-route-paths';
import { p1_chatTools } from '../generated/tool-client';
import { useAuth } from '../hooks/useAuth';
import { useAgentStatusStore } from '../stores/agentStatusStore';
import { useAgentStore } from '../stores/agentStore';
import { View } from '../stores/pageStore';
import { useProviderSettingsStore } from '../stores/providerSettingsStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useSessionConversationStore } from '../stores/sessionConversationStore';
import { useSessionNavigationStore } from '../stores/sessionNavigationStore';
import { useSettingsStore } from '../stores/settingsStore';
import { findManagedAgentByIdentity } from '../utils/aglitWorkspace';
import { openExternalUrl } from '../utils/externalLinks';
import { usePerformanceMonitor } from '../utils/performanceMonitor';
import { navigateToRemoteScopedChatSession } from '../utils/remoteScopedNavigation';
import { useWhyDidYouUpdate } from '../utils/useWhyDidYouUpdate';
import {
  AnchoredLauncherMenu,
  LauncherMenuDivider,
  LauncherMenuItem,
} from './AnchoredLauncherMenu';
import { RecentConversationContext, RecentConversationsPanel } from './RecentConversationsPanel';
import { stripPastedTags } from './chat/PastedContentInput';
import { SettingsDialog } from './settings/SettingsDialog';
import { SettingsLoginDialog } from './settings/SettingsLoginDialog';
import { type SidebarIcon, SidebarNavButton } from './sidebar/SidebarNavButton';

interface SidebarProps {
  onNavigate?: (view: View) => void;
  currentView?: View;
  className?: string;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  remoteScoped?: boolean;
  remoteAccountLabel?: string | null;
  remoteAccountSecondaryLabel?: string | null;
  onRemoteAccountLogout?: (() => void | Promise<void>) | null;
  canAccessWorkspacePage?: boolean;
  canAccessRemoteSessionsPage?: boolean;
}

const buildLocalSidebarHref = (view: View): string | undefined => {
  switch (view) {
    case 'new-chat':
      return '/home';
    case 'home':
      return '/home';
    case 'aglits':
      return '/aglits';
    case 'agents':
      return '/agents';
    case 'tasks':
      return '/tasks';
    case 'tools-builtin':
      return '/tools/browser';
    case 'tools-custom':
      return '/tools/shell';
    case 'tools-mcp':
      return '/tools/mcps';
    case 'skills':
      return '/skills';
    case 'security-sessions':
      return '/security/sessions';
    case 'devices':
      return '/security/devices';
    case 'devices-tv':
      return '/security/devices/tv';
    case 'devices-printers':
      return '/security/devices/printers';
    case 'devices-smart-home':
      return '/security/devices/smart-home';
    case 'apps':
      return '/apps';
    case 'browser':
      return '/browser';
    case 'container':
      return '/containers';
    case 'computer':
      return '/computer';
    case 'terminal':
      return '/terminal';
    case 'chat':
      return '/chat';
    case 'settings':
      return '/settings';
    default:
      return undefined;
  }
};

export const Sidebar = memo(function Sidebar({
  onNavigate,
  currentView = 'new-chat',
  className = '',
  collapsed = false,
  onToggleCollapse,
  remoteScoped = false,
  remoteAccountLabel = null,
  remoteAccountSecondaryLabel = null,
  onRemoteAccountLogout = null,
  canAccessWorkspacePage = false,
  canAccessRemoteSessionsPage = false,
}: SidebarProps) {
  const { t } = useTypedTranslation();
  usePerformanceMonitor('Sidebar');
  useWhyDidYouUpdate('Sidebar', {
    onNavigate,
    currentView,
    className,
    collapsed,
    onToggleCollapse,
  });

  const { agents } = useAgentStore();
  const remoteResolvedAgentId = useRemoteScopeStore(
    state => state.activeContext?.resolvedAgentId ?? null
  );
  const remoteRouteDeviceId = useRemoteRouteStore(state => state.deviceId);
  const remoteRouteWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const remoteRouteAgentId = useRemoteRouteStore(state => state.agentId);
  const remoteHeaderSelectedDeviceId = useRemoteBootstrapStore(
    state => state.remoteHeaderSelectedDeviceId
  );
  const remoteSidebarDeviceId = remoteHeaderSelectedDeviceId || remoteRouteDeviceId;
  const sidebarRecentAgentId = remoteScoped
    ? remoteResolvedAgentId || remoteRouteAgentId || null
    : null;
  const {
    user,
    isSigningIn,
    signIn,
    signInWithX,
    signInWithFacebook,
    signInWithApple,
    signInWithMicrosoft,
    signOut,
    checkAuth,
  } = useAuth();
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
  const normalizedRemoteAccountLabel =
    typeof remoteAccountLabel === 'string' ? remoteAccountLabel.trim() : '';
  const hasRemoteSidebarAccount =
    remoteScoped &&
    normalizedRemoteAccountLabel.length > 0 &&
    typeof onRemoteAccountLogout === 'function';
  const [shouldMountRecentConversations, setShouldMountRecentConversations] = React.useState(
    () => !remoteScoped
  );

  React.useEffect(() => {
    if (shouldMountRecentConversations) {
      return;
    }

    let timeoutId: number | null = null;
    let idleId: number | null = null;
    const mountPanel = () => {
      setShouldMountRecentConversations(true);
    };

    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(
        () => {
          mountPanel();
        },
        { timeout: 1200 }
      ) as unknown as number;
    } else {
      timeoutId = window.setTimeout(mountPanel, 350);
    }

    return () => {
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [shouldMountRecentConversations]);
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
    if (remoteScoped) {
      return;
    }
    if (agentIds.length > 0 && agentIdsKey !== lastRefreshedAgentsRef.current) {
      lastRefreshedAgentsRef.current = agentIdsKey;
      useAgentStatusStore.getState().refreshAllAgents(agentIds);
    }
  }, [agentIds, agentIdsKey, remoteScoped]);
  const {
    isOpen: showUserModal,
    defaultTab: settingsEntry,
    openSettings,
    closeSettings,
  } = useSettingsStore();
  const [showSettingsLoginDialog, setShowSettingsLoginDialog] = React.useState(false);
  const [_canonicalProvider, setProvider] = React.useState<Provider>('claude');
  const [savedModel, setSavedModel] = React.useState<string | null>(null);
  const [builderAccessEnabled, setBuilderAccessEnabled] = React.useState(false);
  const settingsButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const settingsIconRef = React.useRef<HTMLSpanElement | null>(null);
  const [_providerSetupStatus, setProviderSetupStatus] = React.useState<ProviderSetupStatus | null>(
    null
  );
  const [_dependencySetupStatus, setDependencySetupStatus] =
    React.useState<DependencySetupStatus | null>(null);
  const providerSetupStatusRef = React.useRef<ProviderSetupStatus | null>(null);
  const dependencySetupStatusRef = React.useRef<DependencySetupStatus | null>(null);
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const openChatDialog = React.useCallback(
    async (
      conversation: SessionConversation | null,
      _provider: Provider,
      _model: string | null,
      overrideAgentId?: string | null,
      options?: {
        agentName?: string | null;
        agentConfig?: (typeof agents)[number] | null;
      }
    ) => {
      const resolvedAgentId = overrideAgentId || conversation?.agentId || null;
      const resolvedAgentName =
        options?.agentName?.trim() || conversation?.agentName?.trim() || undefined;
      console.log('[Sidebar] openChatDialog called:', {
        conversationId: conversation?.id,
        conversationTitle: conversation?.title,
        messageCount: conversation?.messages?.length,
        overrideAgentId,
        resolvedAgentId,
        resolvedAgentName,
      });
      if (!resolvedAgentId) {
        console.error('[Sidebar] openChatDialog: No resolved agent ID, cannot open dialog');
        return;
      }

      // Treat any conversation with an ID as an existing session, even if messages aren't loaded yet.
      // This avoids creating a brand-new session when the history fetch is still pending or failed.
      const sessionId = conversation?.id ?? null;
      const isExistingSession = Boolean(sessionId);

      // Determine mode from session context - default to text for existing sessions, voice for new
      const sessionVoiceMode = conversation?.sessionContext?.voiceMode;
      const mode: 'text' | 'voice' = isExistingSession
        ? sessionVoiceMode === true
          ? 'voice'
          : 'text'
        : 'voice'; // New sessions default to voice

      if (remoteScoped && sessionId) {
        navigateToRemoteScopedChatSession(sessionId, {
          mode,
          agentId: resolvedAgentId,
        });
        onNavigate?.('chat');
        return;
      }

      // Open directly in windowed overlay only (no in-app dialog fallback)
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                agentId: string,
                sessionId: string | null,
                mode: 'text' | 'voice',
                options?: {
                  skipMinimize?: boolean;
                  agentName?: string;
                  agentConfig?: (typeof agents)[number];
                }
              ) => Promise<{ success: boolean; error?: string }>;
            };
          };
        }
      ).electronAPI;

      if (electronAPI?.avatarMode?.enable) {
        try {
          console.log('[Sidebar] Calling avatarMode.enable:', {
            agentId: resolvedAgentId,
            sessionId,
            mode,
            isExistingSession,
          });
          const result = await electronAPI.avatarMode.enable(resolvedAgentId, sessionId, mode, {
            // Don't minimize when opening existing sessions
            skipMinimize: isExistingSession,
            agentName: resolvedAgentName,
            agentConfig: options?.agentConfig ?? undefined,
          });
          console.log('[Sidebar] avatarMode.enable result:', result);

          if (result?.success) {
            return;
          }

          console.warn('[Sidebar] Avatar overlay failed to open:', result?.error);
        } catch (error) {
          console.error('[Sidebar] Failed to open avatar overlay:', error);
        }
      } else {
        console.warn('[Sidebar] electronAPI.avatarMode.enable is not available:', {
          hasElectronAPI: !!electronAPI,
          hasAvatarMode: !!electronAPI?.avatarMode,
          hasEnable: !!electronAPI?.avatarMode?.enable,
        });
      }

      console.warn('[Sidebar] Avatar overlay API unavailable; session was not opened.');
    },
    [agents, onNavigate, remoteScoped]
  );
  const isActiveView = (view: View) => currentView === view && currentView !== 'chat';
  const remoteNavEnabled = remoteScoped;
  const openRemoteComputer = React.useCallback(async () => {
    if (remoteNavEnabled) {
      onNavigate?.('computer');
      return;
    }

    onNavigate?.('new-chat');
  }, [onNavigate, remoteNavEnabled]);
  const handleOpenWorkspacePage = React.useCallback(() => {
    onNavigate?.('aglits');
  }, [onNavigate]);
  const buildRemoteSidebarHref = React.useCallback(
    (view: View, sessionId?: string | null): string | undefined => {
      if (!remoteScoped || !remoteSidebarDeviceId) {
        return undefined;
      }

      if (remoteRouteWorkspaceId) {
        if (view === 'chat' && sessionId?.trim()) {
          return buildRemoteAccessViewPath(remoteSidebarDeviceId, remoteRouteWorkspaceId, {
            page: 'chat',
            sessionId: sessionId.trim(),
          });
        }
        if (view === 'home') {
          return buildRemoteAccessViewPath(remoteSidebarDeviceId, remoteRouteWorkspaceId, {
            page: 'home',
          });
        }
        if (view === 'computer') {
          return buildRemoteAccessViewPath(remoteSidebarDeviceId, remoteRouteWorkspaceId, {
            page: 'computer',
          });
        }
        if (view === 'terminal' || view === 'container') {
          return buildRemoteAccessViewPath(remoteSidebarDeviceId, remoteRouteWorkspaceId, {
            page: 'terminal',
          });
        }
        if (view === 'new-chat') {
          return buildRemoteAccessViewPath(remoteSidebarDeviceId, remoteRouteWorkspaceId, {
            page: 'new-chat',
          });
        }
        return undefined;
      }

      if (view === 'home') {
        return buildCanonicalRemoteDevicePath(remoteSidebarDeviceId);
      }
      if (view === 'computer') {
        return buildCanonicalRemoteDeviceViewPath(remoteSidebarDeviceId, 'computer');
      }
      if (view === 'terminal' || view === 'container') {
        return buildCanonicalRemoteDeviceViewPath(remoteSidebarDeviceId, 'terminal');
      }
      if (view === 'chat' && sessionId?.trim()) {
        return buildRemoteBrowserRoutePath('deviceChatSession', {
          deviceId: remoteSidebarDeviceId,
          sessionId: sessionId.trim(),
        });
      }
      if (view === 'new-chat' || view === 'chat') {
        return buildRemoteChatPath(remoteSidebarDeviceId);
      }
      return undefined;
    },
    [remoteRouteWorkspaceId, remoteScoped, remoteSidebarDeviceId]
  );
  const buildPrimaryItemHref = React.useCallback(
    (item: { key: string; view: View }): string | undefined => {
      return buildRemoteSidebarHref(item.view) ?? buildLocalSidebarHref(item.view);
    },
    [buildRemoteSidebarHref]
  );
  const handlePrimaryItemActivate = React.useCallback(
    (item: { view: View; onClick?: () => void }) => {
      if (item.onClick) {
        item.onClick();
        return;
      }
      onNavigate?.(item.view);
    },
    [onNavigate]
  );
  const getRecentConversationHref = React.useCallback(
    (summary: P1ChatConversationSummary) =>
      buildRemoteSidebarHref('chat', summary.id?.trim() || null),
    [buildRemoteSidebarHref]
  );
  const handleRecentConversationClick = React.useCallback(
    async (summary: P1ChatConversationSummary, context: RecentConversationContext) => {
      console.log('[Sidebar] onConversationClick:', summary.id, summary.title);
      const { activeEntry } = context;
      const agentId = summary.agentId || 'root-agent';
      const sessionId = summary.id;
      const resolvedAgent =
        agents.find(entry => entry.id === agentId) ?? findManagedAgentByIdentity(agents, agentId);
      const resolvedAgentName = resolvedAgent?.name?.trim() || summary.agentName?.trim() || agentId;
      const openFallbackConversation = async () => {
        const sanitizedTitle =
          stripPastedTags(summary.title || t('common.sidebar.activeSession')).trim() ||
          t('common.sidebar.activeSession');
        const resolveSummaryDate = (value: unknown, fallback: Date): Date => {
          const parsed = new Date(value as string | number | Date);
          return Number.isNaN(parsed.getTime()) ? fallback : parsed;
        };
        const lastActivity = resolveSummaryDate(summary.lastActivity, new Date());
        const summaryContext =
          summary.sessionContext && typeof summary.sessionContext === 'object'
            ? { ...(summary.sessionContext as Record<string, unknown>) }
            : {};
        const startTime = resolveSummaryDate(
          (summary as { startTime?: unknown }).startTime ?? summaryContext.startTime,
          lastActivity
        );
        const providerSettings =
          summaryContext.providerSettings && typeof summaryContext.providerSettings === 'object'
            ? (summaryContext.providerSettings as Record<string, unknown>)
            : {};
        await openChatDialog(
          {
            id: sessionId,
            agentId,
            agentName: resolvedAgentName,
            sessionPath: '',
            startTime,
            lastActivity,
            title: sanitizedTitle,
            messages: [],
            toolExecutions: [],
            sessionContext: {
              ...summaryContext,
              providerSettings: {
                ...providerSettings,
                chatProvider: providerSettings.chatProvider ?? fallbackProvider,
                chatModel: providerSettings.chatModel ?? null,
                visionProvider: providerSettings.visionProvider ?? fallbackProvider,
                visionModel: providerSettings.visionModel ?? null,
              },
            } as any,
          },
          fallbackProvider,
          savedModel,
          agentId,
          {
            agentName: resolvedAgentName,
            agentConfig: resolvedAgent,
          }
        );
      };

      if (remoteScoped) {
        navigateToRemoteScopedChatSession(sessionId, {
          mode: 'text',
          agentId,
        });
        onNavigate?.('chat');
        return;
      }

      const fallbackProvider = normalizeSessionProvider(activeEntry?.provider);

      try {
        console.log('[RecentChatDebug][Sidebar] Loading conversation', {
          sessionId,
          targetAgentId: agentId,
          executionAgentId: 'root-agent',
        });
        const result = await p1_chatTools.chat(
          { action: 'get', sessionId, agentId },
          'UI: Load conversation from history',
          {
            agentId: 'root-agent',
            sessionId,
          }
        );
        console.log('[RecentChatDebug][Sidebar] Load conversation result', {
          sessionId,
          targetAgentId: agentId,
          success: result.success,
          hasData: !!result.data,
          hasConversation: result.data && 'conversation' in result.data,
          error: result.error,
        });

        if (result.success && result.data && 'conversation' in result.data) {
          const conversation = result.data.conversation as unknown as SessionConversation;
          console.log('[RecentChatDebug][Sidebar] Loaded conversation payload', {
            id: conversation.id,
            title: conversation.title,
            messageCount: conversation.messages?.length,
            toolExecutionCount: conversation.toolExecutions?.length,
            agentId: conversation.agentId,
          });
          const canonicalAgentId = conversation.agentId || agentId;
          const canonicalAgent =
            agents.find(entry => entry.id === canonicalAgentId) ??
            findManagedAgentByIdentity(agents, canonicalAgentId);
          const normalizedProvider = normalizeSessionProvider(
            conversation.sessionContext?.providerSettings?.chatProvider
          );
          useSessionConversationStore.getState().updateConversation(sessionId, conversation);
          await openChatDialog(conversation, fallbackProvider, savedModel, canonicalAgentId, {
            agentName:
              canonicalAgent?.name?.trim() || conversation.agentName?.trim() || canonicalAgentId,
            agentConfig: canonicalAgent ?? undefined,
          });
          if (normalizedProvider !== fallbackProvider) {
            console.log('[RecentChatDebug][Sidebar] Conversation hydrated with provider override', {
              sessionId,
              previousProvider: fallbackProvider,
              normalizedProvider,
            });
          }
          return;
        }

        console.warn('[RecentChatDebug][Sidebar] Falling back to synthetic session', {
          sessionId,
          targetAgentId: agentId,
          result,
        });
        await openFallbackConversation();
      } catch (error) {
        console.error('[RecentChatDebug][Sidebar] Failed to load conversation', {
          sessionId,
          targetAgentId: agentId,
          error,
        });
        await openFallbackConversation();
      }
    },
    [agents, onNavigate, openChatDialog, remoteScoped, savedModel, t]
  );

  React.useEffect(() => {
    if (!pendingNavigation) {
      return;
    }

    const shouldUseRemoteRoute =
      remoteScoped ||
      (typeof window !== 'undefined' && matchRemoteRoute(window.location.pathname).matched);

    if (pendingNavigation.session?.id && pendingNavigation.agentId && shouldUseRemoteRoute) {
      navigateToRemoteScopedChatSession(pendingNavigation.session.id, {
        agentId: pendingNavigation.agentId,
      });
      onNavigate?.('chat');
      consumeNavigation();
      return;
    }

    if (
      pendingNavigation.source === 'manual' &&
      !remoteScoped &&
      pendingNavigation.session?.id &&
      pendingNavigation.agentId
    ) {
      try {
        const nextUrl = new URL(
          `/chats/${encodeURIComponent(pendingNavigation.session.id)}`,
          window.location.origin
        );
        nextUrl.searchParams.set('mode', 'chat');
        window.history.replaceState({}, '', nextUrl);
        window.dispatchEvent(
          new CustomEvent('aglit:remote-url-changed', {
            detail: {
              href: window.location.href,
              replace: true,
            },
          })
        );
        console.log('[Sidebar] Opening manual pending navigation in app chat view', {
          sessionId: pendingNavigation.session.id,
          agentId: pendingNavigation.agentId,
        });
      } catch (error) {
        console.warn('[Sidebar] Failed to update URL for manual pending navigation:', error);
      }
      onNavigate?.('chat');
      consumeNavigation();
      return;
    }

    openChatDialog(
      pendingNavigation.session,
      pendingNavigation.provider,
      savedModel,
      pendingNavigation.agentId
    ).catch(error => {
      console.error('Failed to open pending navigation session:', error);
    });
    consumeNavigation();
  }, [consumeNavigation, onNavigate, openChatDialog, pendingNavigation, remoteScoped, savedModel]);

  const refreshSetupStatus = React.useCallback(async () => {
    if (remoteScoped) {
      return;
    }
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
    } catch (error) {
      console.error('Failed to refresh setup status:', error);
    }
  }, [remoteScoped, setDependencySetupStatus, setProvider, setProviderSetupStatus, setSavedModel]);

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

  // Fetch user settings and agent remote access states on component mount
  React.useEffect(() => {
    if (remoteScoped) {
      return;
    }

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
        }
      } catch (error) {
        console.error('Failed to fetch user settings:', error);
      }
    };

    fetchUserSettings();
    void refreshSetupStatus();
  }, [refreshSetupStatus, remoteScoped]); // Fetch once on mount and refresh setup status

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

  const sidebarWidthClass = collapsed ? 'w-[48px]' : 'w-[288px]';
  const showSettingsLauncher = showUserModal && settingsEntry === 'menu';
  const showSettingsDialog = showUserModal && settingsEntry !== 'menu';
  const settingsAccountItem = React.useMemo(
    () => ({
      key: 'account',
      label: 'Account',
      tab: 'account' as const,
      Icon: User,
    }),
    []
  );
  const settingsPreferenceItems = React.useMemo(
    () => [
      {
        key: 'anywhere-access',
        label: 'Anywhere Access',
        tab: 'anywhere-access' as const,
        Icon: Earth,
      },
      {
        key: 'preferences',
        label: 'Preferences',
        tab: 'preferences' as const,
        Icon: Settings,
      },
      {
        key: 'ai',
        label: 'AI Models',
        tab: 'ai' as const,
        Icon: BrainCircuit,
      },
      {
        key: 'accessibility',
        label: 'Accessibility',
        tab: 'accessibility' as const,
        Icon: Accessibility,
      },
    ],
    []
  );
  const settingsSystemItems = React.useMemo(
    () => [
      {
        key: 'system',
        label: 'System',
        tab: 'system' as const,
        Icon: Earth,
      },
    ],
    []
  );
  const openSettingsDetail = React.useCallback(
    (
      tab:
        | 'account'
        | 'accessibility'
        | 'ai'
        | 'anywhere-access'
        | 'preferences'
        | 'system'
        | 'developer'
    ) => {
      openSettings(tab);
    },
    [openSettings]
  );
  const handleSettingsLauncherLogout = React.useCallback(async () => {
    closeSettings();
    if (hasRemoteSidebarAccount && onRemoteAccountLogout) {
      await onRemoteAccountLogout();
      return;
    }
    try {
      await signOut();
    } catch (error) {
      console.error('Sign-out failed:', error);
    }
  }, [closeSettings, hasRemoteSidebarAccount, onRemoteAccountLogout, signOut]);
  const openSettingsExternalLink = React.useCallback(
    (url: string) => {
      closeSettings();
      openExternalUrl(url);
    },
    [closeSettings]
  );
  const handleGoogleSignIn = React.useCallback(async () => {
    if (isSigningIn) {
      return;
    }
    try {
      await signIn();
    } catch (error) {
      console.error('Google sign-in failed:', error);
    }
  }, [isSigningIn, signIn]);
  const handleAppleSignIn = React.useCallback(async () => {
    if (isSigningIn) {
      return;
    }
    try {
      await signInWithApple();
    } catch (error) {
      console.error('Apple sign-in failed:', error);
    }
  }, [isSigningIn, signInWithApple]);
  const handleXSignIn = React.useCallback(async () => {
    if (isSigningIn) {
      return;
    }
    try {
      await signInWithX();
    } catch (error) {
      console.error('X sign-in failed:', error);
    }
  }, [isSigningIn, signInWithX]);
  const handleFacebookSignIn = React.useCallback(async () => {
    if (isSigningIn) {
      return;
    }
    try {
      await signInWithFacebook();
    } catch (error) {
      console.error('Facebook sign-in failed:', error);
    }
  }, [isSigningIn, signInWithFacebook]);
  const handleMicrosoftSignIn = React.useCallback(async () => {
    if (isSigningIn) {
      return;
    }
    try {
      await signInWithMicrosoft();
    } catch (error) {
      console.error('Microsoft sign-in failed:', error);
    }
  }, [isSigningIn, signInWithMicrosoft]);

  React.useEffect(() => {
    if (user && showSettingsLoginDialog) {
      setShowSettingsLoginDialog(false);
    }
  }, [showSettingsLoginDialog, user]);

  React.useEffect(() => {
    if (!showSettingsLoginDialog) {
      return;
    }
    void checkAuth();
  }, [checkAuth, showSettingsLoginDialog]);

  const handleSettingsButtonClick = React.useCallback(() => {
    if (hasRemoteSidebarAccount) {
      openSettings('account');
      return;
    }
    openSettings();
  }, [hasRemoteSidebarAccount, openSettings]);

  const toolsCategoryItems: Array<{
    view: View;
    label: string;
    Icon: SidebarIcon;
    title: string;
  }> = [
    {
      view: 'tools-builtin',
      label: t('common.sidebar.tools.items.builtin.label'),
      Icon: Wrench,
      title: t('common.sidebar.tools.items.builtin.description'),
    },
    {
      view: 'tools-custom',
      label: t('common.sidebar.tools.items.custom.label'),
      Icon: Terminal,
      title: t('common.sidebar.tools.items.custom.description'),
    },
    {
      view: 'tools-mcp',
      label: t('common.sidebar.tools.items.mcp.label'),
      Icon: Puzzle,
      title: t('common.sidebar.tools.items.mcp.description'),
    },
    {
      view: 'skills',
      label: t('common.nav.skills'),
      Icon: BookOpen,
      title: t('common.nav.skills'),
    },
  ];
  const toolsGroupViews: View[] = ['tools-builtin', 'tools-custom', 'tools-mcp', 'skills'];
  const isToolsSectionActive = toolsGroupViews.includes(currentView);
  const toolsAndSkillsLabel = `${t('common.nav.tools')} & ${t('common.nav.skills')}`;

  const securityGroupViews: View[] = [
    'apps',
    'browser',
    'container',
    'devices',
    'devices-tv',
    'devices-smart-home',
    'devices-printers',
  ];
  const isSecuritySectionActive = securityGroupViews.includes(currentView);
  const isRemoteSessionsActive = isActiveView('security-sessions');
  const isWorkspacesSectionActive = isActiveView('aglits');
  const primaryNavButtonClass = (active: boolean): string =>
    `group flex w-full items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs font-semibold no-underline transition-colors ${
      active
        ? 'border-sky-400/45 bg-slate-800/90 text-sky-100'
        : 'border-transparent bg-transparent text-slate-300 hover:bg-slate-900/45 hover:text-white'
    }`;
  const subgroupPillClass = (active: boolean): string =>
    `group inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] font-semibold no-underline transition-colors ${
      active
        ? 'border-sky-400/45 bg-slate-800/90 text-sky-100'
        : 'border-transparent bg-transparent text-slate-300 hover:bg-slate-900/45 hover:text-white'
    }`;

  const securityCategoryItems: Array<{
    view: View;
    label: string;
    Icon: SidebarIcon;
    title: string;
  }> = [
    {
      view: 'apps',
      label: t('common.sidebar.security.items.apps.label'),
      Icon: Puzzle,
      title: t('common.sidebar.security.items.apps.description'),
    },
    {
      view: 'devices',
      label: 'Devices',
      Icon: Tv,
      title: 'TVs, printers, and smart home devices',
    },
    {
      view: 'browser',
      label: t('common.sidebar.security.items.browsers.label'),
      Icon: Earth,
      title: t('common.sidebar.security.items.browsers.description'),
    },
    {
      view: 'container',
      label: t('common.sidebar.security.items.containers.label'),
      Icon: ContainerIcon,
      title: t('common.sidebar.security.items.containers.description'),
    },
  ];
  const publishedAgentsBadge = hasPublishedAgents ? (
    <span className="pointer-events-none absolute -right-1 -top-1 flex h-2.5 w-2.5 items-center justify-center">
      <span className="absolute inline-flex h-full w-full scale-150 rounded-full bg-green-400/25" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-green-400" />
    </span>
  ) : null;

  const primaryPillItems: Array<{
    key: string;
    view: View;
    label: string;
    Icon: SidebarIcon;
    active: boolean;
    title: string;
    onClick?: () => void;
    badge?: React.ReactNode;
  }> = [
    {
      key: 'new-chat',
      view: 'new-chat',
      label: 'Chat',
      Icon: Plus,
      active: isActiveView('new-chat'),
      title: 'Chat',
    },
    {
      key: 'home',
      view: 'home',
      label: 'Dashboard',
      Icon: Home,
      active: isActiveView('home'),
      title: 'Dashboard',
    },
    {
      key: 'computer',
      view: 'computer',
      label: 'Desktop',
      Icon: Monitor,
      active: isActiveView('computer'),
      title: 'Desktop',
      onClick: remoteNavEnabled ? openRemoteComputer : undefined,
    },
    {
      key: 'terminal',
      view: 'terminal',
      label: 'Terminal',
      Icon: Terminal,
      active: isActiveView('terminal'),
      title: 'Terminal',
    },
    {
      key: 'agents',
      view: 'agents',
      label: t('common.nav.agents'),
      Icon: Bot,
      active: isActiveView('agents'),
      title: t('common.nav.agents'),
      badge: publishedAgentsBadge,
    },
    {
      key: 'tasks',
      view: 'tasks',
      label: t('common.nav.tasks'),
      Icon: CalendarClock,
      active: isActiveView('tasks'),
      title: t('common.nav.tasks'),
    },
    {
      key: 'security',
      view: 'security-sessions',
      label: t('common.nav.sessions'),
      Icon: Shield,
      active: isRemoteSessionsActive,
      title: t('common.nav.sessions'),
    },
    {
      key: 'aglits',
      view: 'aglits',
      label: t('common.nav.aglits'),
      Icon: Boxes,
      active: isWorkspacesSectionActive,
      title: t('common.sidebar.aglitsDescription'),
      onClick: handleOpenWorkspacePage,
    },
    {
      key: 'tools',
      view: 'tools-builtin',
      label: toolsAndSkillsLabel,
      Icon: Wrench,
      active: isToolsSectionActive,
      title: toolsAndSkillsLabel,
    },
  ];
  const visiblePrimaryPillItems = primaryPillItems.filter(item => {
    if (item.key === 'new-chat' || item.key === 'home') {
      return true;
    }
    if (item.key === 'computer' || item.key === 'terminal') {
      return remoteNavEnabled;
    }
    if (item.key === 'aglits') {
      return canAccessWorkspacePage;
    }
    if (item.key === 'security') {
      return canAccessRemoteSessionsPage;
    }
    return developerModeEnabled;
  });

  return (
    <>
      <aside
        className={`relative flex h-full flex-shrink-0 flex-col transition-all duration-300 ${sidebarWidthClass} ${className}`}
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        <div
          className={`relative flex h-full flex-col ${collapsed ? 'rounded-[12px]' : 'rounded-[18px]'} bg-transparent text-slate-100 shadow-none backdrop-blur-[24px] transition-all duration-300`}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          {onToggleCollapse && (
            <button
              onClick={onToggleCollapse}
              className={`${collapsed ? 'mx-auto mt-3 p-1.5' : 'ml-auto mr-2 mt-3 p-1.5'} rounded-[14px] border border-white/10 bg-slate-900/65 text-slate-200 transition-all duration-200 hover:bg-slate-800/80 hover:text-white`}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={16} />}
            </button>
          )}

          <nav className="space-y-1 px-2 pb-2 pt-5">
            {collapsed ? (
              visiblePrimaryPillItems.length > 0 ? (
                <div className="space-y-0.5">
                  {visiblePrimaryPillItems.map(item => (
                    <React.Fragment key={item.key}>
                      <SidebarNavButton
                        collapsed={collapsed}
                        icon={item.Icon}
                        label={item.label}
                        title={item.title}
                        href={buildPrimaryItemHref(item)}
                        active={item.active}
                        onClick={() => handlePrimaryItemActivate(item)}
                        className="hover:-translate-y-[1px]"
                        badge={item.badge}
                      />
                      {!remoteNavEnabled && item.key === 'home' ? (
                        <div className="mx-2 my-2 h-px bg-white/10" />
                      ) : null}
                    </React.Fragment>
                  ))}
                </div>
              ) : null
            ) : (
              <>
                <div className="space-y-0.5">
                  {visiblePrimaryPillItems.map(item => {
                    const itemHref = buildPrimaryItemHref(item);
                    const content = (
                      <>
                        <span className="relative inline-flex">
                          <item.Icon
                            size={14}
                            className="transition-transform group-hover:scale-105"
                          />
                          {item.badge}
                        </span>
                        <span className="min-w-0 truncate text-left">{item.label}</span>
                      </>
                    );

                    return (
                      <React.Fragment key={item.key}>
                        {itemHref ? (
                          <a
                            href={itemHref}
                            onClick={event => {
                              if (
                                event.metaKey ||
                                event.altKey ||
                                event.ctrlKey ||
                                event.shiftKey ||
                                event.button !== 0
                              ) {
                                return;
                              }
                              event.preventDefault();
                              handlePrimaryItemActivate(item);
                            }}
                            title={item.title}
                            className={primaryNavButtonClass(item.active)}
                          >
                            {content}
                          </a>
                        ) : (
                          <button
                            onClick={() => handlePrimaryItemActivate(item)}
                            title={item.title}
                            className={primaryNavButtonClass(item.active)}
                          >
                            {content}
                          </button>
                        )}
                        {!remoteNavEnabled && item.key === 'home' ? (
                          <div className="mx-1 my-2.5 h-px bg-white/10" />
                        ) : null}
                      </React.Fragment>
                    );
                  })}
                </div>

                {developerModeEnabled && isToolsSectionActive && (
                  <div className="pt-0.5">
                    <div className="px-1 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500/90">
                      {t('common.sidebar.tools.title')}
                    </div>
                    <div className="flex items-center gap-1 overflow-x-auto pb-0.5 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
                      {toolsCategoryItems.map(item => {
                        const itemHref =
                          buildRemoteSidebarHref(item.view) ?? buildLocalSidebarHref(item.view);
                        const content = (
                          <>
                            <item.Icon
                              size={14}
                              className="transition-transform group-hover:scale-105"
                            />
                            <span className="truncate">{item.label}</span>
                          </>
                        );

                        return itemHref ? (
                          <a
                            key={item.view}
                            href={itemHref}
                            onClick={event => {
                              if (
                                event.metaKey ||
                                event.altKey ||
                                event.ctrlKey ||
                                event.shiftKey ||
                                event.button !== 0
                              ) {
                                return;
                              }
                              event.preventDefault();
                              onNavigate?.(item.view);
                            }}
                            title={item.title}
                            className={subgroupPillClass(isActiveView(item.view))}
                          >
                            {content}
                          </a>
                        ) : (
                          <button
                            key={item.view}
                            onClick={() => onNavigate?.(item.view)}
                            title={item.title}
                            className={subgroupPillClass(isActiveView(item.view))}
                          >
                            {content}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {developerModeEnabled && isSecuritySectionActive && (
                  <div className="pt-0.5">
                    <div className="px-1 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500/90">
                      {t('common.nav.security')}
                    </div>
                    <div className="flex items-center gap-1 overflow-x-auto pb-0.5 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
                      {securityCategoryItems.map(item => {
                        const itemHref =
                          buildRemoteSidebarHref(item.view) ?? buildLocalSidebarHref(item.view);
                        const content = (
                          <>
                            <item.Icon
                              size={14}
                              className="transition-transform group-hover:scale-105"
                            />
                            <span className="truncate">{item.label}</span>
                          </>
                        );

                        return itemHref ? (
                          <a
                            key={item.view}
                            href={itemHref}
                            onClick={event => {
                              if (
                                event.metaKey ||
                                event.altKey ||
                                event.ctrlKey ||
                                event.shiftKey ||
                                event.button !== 0
                              ) {
                                return;
                              }
                              event.preventDefault();
                              onNavigate?.(item.view);
                            }}
                            title={item.title}
                            className={subgroupPillClass(isActiveView(item.view))}
                          >
                            {content}
                          </a>
                        ) : (
                          <button
                            key={item.view}
                            onClick={() => onNavigate?.(item.view)}
                            title={item.title}
                            className={subgroupPillClass(isActiveView(item.view))}
                          >
                            {content}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}
          </nav>

          {/* Recent Conversations Panel */}
          <div
            className={`flex min-h-0 flex-1 overflow-hidden flex-col transition-[margin,opacity] duration-500 ease-out ${
              collapsed ? 'mt-3 opacity-95' : 'mt-3.5 opacity-100'
            }`}
          >
            {shouldMountRecentConversations ? (
              <RecentConversationsPanel
                agentId={sidebarRecentAgentId}
                compact={collapsed}
                hideHeader={collapsed || !developerModeEnabled}
                getConversationHref={getRecentConversationHref}
                onConversationClick={handleRecentConversationClick}
              />
            ) : null}
          </div>

          {!remoteScoped || hasRemoteSidebarAccount ? (
            <div className={`${collapsed ? 'px-1 pb-4' : 'px-1 pb-4'} relative z-20`}>
              <button
                ref={settingsButtonRef}
                onClick={handleSettingsButtonClick}
                className={`w-full overflow-hidden rounded-2xl border border-white/20 bg-white/85 text-slate-900 transition-all duration-200 hover:bg-white/95 hover:text-slate-900 ${collapsed ? 'flex justify-center p-2' : 'flex items-center gap-2 px-1.5 py-2.5'} dark:border-white/10 dark:bg-slate-950/70 dark:text-slate-200 dark:hover:bg-slate-900/70 dark:hover:text-white`}
                title={collapsed ? 'Settings' : undefined}
              >
                <span ref={settingsIconRef} className="relative inline-flex">
                  <User size={collapsed ? 14 : 16} className="text-current" />
                  {builderAccessEnabled && (
                    <span className="pointer-events-none absolute -right-1 -top-1 flex h-3 w-3 items-center justify-center">
                      <span className="absolute inline-flex h-full w-full scale-150 rounded-full bg-emerald-400/25" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(16,185,129,0.8)]" />
                    </span>
                  )}
                </span>
                {!collapsed && (
                  <>
                    <div className="min-w-0 flex-1 text-left">
                      <div className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                        {hasRemoteSidebarAccount
                          ? normalizedRemoteAccountLabel
                          : user
                            ? `${user.firstName} ${user.lastName}`.trim() || user.email
                            : t('common.auth.signIn')}
                      </div>
                      {hasRemoteSidebarAccount ? (
                        remoteAccountSecondaryLabel ? (
                          <div className="truncate text-[11px] text-slate-500 dark:text-slate-300">
                            {remoteAccountSecondaryLabel}
                          </div>
                        ) : null
                      ) : null}
                    </div>
                    {hasRemoteSidebarAccount || user ? (
                      <Settings size={12} className="text-slate-400 dark:text-slate-300" />
                    ) : null}
                  </>
                )}
              </button>
            </div>
          ) : null}
        </div>
      </aside>

      <AnchoredLauncherMenu
        isOpen={showSettingsLauncher}
        onClose={closeSettings}
        anchorRef={settingsIconRef}
        side="top"
        align="start"
      >
        <div className="pb-1">
          <div className="px-1">
            <LauncherMenuItem
              icon={<settingsAccountItem.Icon className="h-[11px] w-[11px]" />}
              label={settingsAccountItem.label}
              subtitle={
                hasRemoteSidebarAccount
                  ? (remoteAccountSecondaryLabel ?? undefined)
                  : (user?.email ?? undefined)
              }
              onClick={
                hasRemoteSidebarAccount
                  ? closeSettings
                  : () => openSettingsDetail(settingsAccountItem.tab)
              }
            />
          </div>

          {hasRemoteSidebarAccount ? (
            <>
              <LauncherMenuDivider />
              <div className="px-1">
                <LauncherMenuItem
                  icon={<LogOut className="h-[11px] w-[11px]" />}
                  label={t('common.auth.signOut')}
                  onClick={() => void handleSettingsLauncherLogout()}
                />
              </div>
            </>
          ) : (
            <>
              <LauncherMenuDivider />

              <div className="px-1">
                {settingsPreferenceItems.map(item => (
                  <LauncherMenuItem
                    key={item.key}
                    icon={<item.Icon className="h-[11px] w-[11px]" />}
                    label={item.label}
                    onClick={() => openSettingsDetail(item.tab)}
                  />
                ))}
              </div>

              <LauncherMenuDivider />

              <div className="px-1">
                {settingsSystemItems.map(item => (
                  <LauncherMenuItem
                    key={item.key}
                    icon={<item.Icon className="h-[11px] w-[11px]" />}
                    label={item.label}
                    onClick={() => openSettingsDetail(item.tab)}
                  />
                ))}
                <LauncherMenuItem
                  icon={<Wrench className="h-[11px] w-[11px]" />}
                  label="Developer"
                  onClick={() => openSettingsDetail('developer')}
                />
                <LauncherMenuItem
                  icon={<LogOut className="h-[11px] w-[11px]" />}
                  label={t('common.auth.signOut')}
                  onClick={() => void handleSettingsLauncherLogout()}
                />
              </div>

              <div className="mt-1 border-t border-slate-700/70 px-3 pt-1.5">
                <div className="flex items-center gap-1 text-[9px] font-medium text-slate-400">
                  <button
                    type="button"
                    onClick={() => openSettingsExternalLink('https://aglit.ai/privacy')}
                    className="bg-transparent px-0 py-1 transition hover:text-slate-100"
                  >
                    Privacy Policy
                  </button>
                  <span className="text-slate-500">•</span>
                  <button
                    type="button"
                    onClick={() => openSettingsExternalLink('https://aglit.ai/terms')}
                    className="bg-transparent px-0 py-1 transition hover:text-slate-100"
                  >
                    Terms of Service
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </AnchoredLauncherMenu>

      <SettingsLoginDialog
        isOpen={showSettingsLoginDialog}
        onClose={() => setShowSettingsLoginDialog(false)}
        isSigningIn={isSigningIn}
        onGoogleSignIn={handleGoogleSignIn}
        onXSignIn={handleXSignIn}
        onFacebookSignIn={handleFacebookSignIn}
        onAppleSignIn={handleAppleSignIn}
        onMicrosoftSignIn={handleMicrosoftSignIn}
      />
      <SettingsDialog isOpen={showSettingsDialog} onClose={closeSettings} />
    </>
  );
});

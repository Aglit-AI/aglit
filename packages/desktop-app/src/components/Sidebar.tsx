import { useTypedTranslation } from '@/i18n';
import {
  type DependencySetupStatus,
  type ProviderSetupStatus,
  fetchDependencySetupStatus,
  fetchProviderSetupStatus,
} from '@/utils/setupChecks';

import React, { memo } from 'react';

import {
  Provider,
  SessionConversation,
  normalizeProviderInput,
  normalizeSessionProvider,
} from '@aglit-ai/types';
import {
  BookOpen,
  Bot,
  Boxes,
  CalendarClock,
  Container as ContainerIcon,
  Earth,
  Home,
  Monitor,
  Printer,
  Puzzle,
  Settings,
  Shield,
  Smartphone,
  Terminal,
  Tv,
  User,
  Wrench,
} from 'lucide-react';

import { typedApi } from '../api/desktop-api';
import { p1_chatTools } from '../generated/tool-client';
import { useAuth } from '../hooks/useAuth';
import { useUserContext } from '../hooks/useUser';
import { useAgentStatusStore } from '../stores/agentStatusStore';
import { useAgentStore } from '../stores/agentStore';
import { View } from '../stores/pageStore';
import { useSessionConversationStore } from '../stores/sessionConversationStore';
import { useSessionNavigationStore } from '../stores/sessionNavigationStore';
import { useSettingsStore } from '../stores/settingsStore';
import { usePerformanceMonitor } from '../utils/performanceMonitor';
import { useWhyDidYouUpdate } from '../utils/useWhyDidYouUpdate';
import { RecentConversationsPanel } from './RecentConversationsPanel';
import { stripPastedTags } from './chat/PastedContentInput';
import { SettingsDialog } from './settings/SettingsDialog';
import { type SidebarIcon, SidebarNavButton } from './sidebar/SidebarNavButton';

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
  const { subscription } = useUserContext();
  const { user } = useAuth();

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
  const { isOpen: showUserModal, openSettings, closeSettings } = useSettingsStore();
  const [_canonicalProvider, setProvider] = React.useState<Provider>('claude');
  const [savedModel, setSavedModel] = React.useState<string | null>(null);
  const [builderAccessEnabled, setBuilderAccessEnabled] = React.useState(false);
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
      overrideAgentId?: string | null
    ) => {
      const resolvedAgentId = overrideAgentId || conversation?.agentId || null;
      console.log('[Sidebar] openChatDialog called:', {
        conversationId: conversation?.id,
        conversationTitle: conversation?.title,
        messageCount: conversation?.messages?.length,
        overrideAgentId,
        resolvedAgentId,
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

      // Open directly in windowed overlay only (no in-app dialog fallback)
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                agentId: string,
                sessionId: string | null,
                mode: 'text' | 'voice',
                options?: { skipMinimize?: boolean }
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
    []
  );
  const isActiveView = (view: View) => currentView === view && currentView !== 'chat';
  const handleOpenAglitsPage = React.useCallback(() => {
    onNavigate?.('aglits');
  }, [onNavigate]);

  React.useEffect(() => {
    if (!pendingNavigation) {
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
  }, [pendingNavigation, consumeNavigation, openChatDialog, savedModel]);

  const refreshSetupStatus = React.useCallback(async () => {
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
  }, [setProvider, setDependencySetupStatus, setProviderSetupStatus, setSavedModel]);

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

  const sidebarWidthClass = collapsed ? 'w-[40px]' : 'w-[320px]';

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
  ];
  const toolsGroupViews: View[] = ['tools-builtin', 'tools-custom', 'tools-mcp'];
  const isToolsSectionActive = toolsGroupViews.includes(currentView);

  const devicesCategoryItems: Array<{
    view: View;
    label: string;
    Icon: SidebarIcon;
    title: string;
  }> = [
    {
      view: 'devices',
      label: t('common.sidebar.devices.items.tvs.label'),
      Icon: Tv,
      title: t('common.sidebar.devices.items.tvs.description'),
    },
    {
      view: 'devices-smart-home',
      label: t('common.sidebar.devices.items.smartHome.label'),
      Icon: Home,
      title: t('common.sidebar.devices.items.smartHome.description'),
    },
    {
      view: 'devices-printers',
      label: t('common.sidebar.devices.items.printers.label'),
      Icon: Printer,
      title: t('common.sidebar.devices.items.printers.description'),
    },
  ];
  const devicesGroupViews: View[] = ['devices', 'devices-smart-home', 'devices-printers'];
  const isDevicesSectionActive = devicesGroupViews.includes(currentView);

  const securityGroupViews: View[] = ['security-sessions', 'browser', 'container'];
  const isSecuritySectionActive = securityGroupViews.includes(currentView);
  const isAglitsSectionActive = isActiveView('aglits');

  const securityCategoryItems: Array<{
    view: View;
    label: string;
    Icon: SidebarIcon;
    title: string;
  }> = [
    {
      view: 'security-sessions',
      label: t('common.sidebar.security.items.sessions.label'),
      Icon: Smartphone,
      title: t('common.sidebar.security.items.sessions.description'),
    },
    {
      view: 'apps',
      label: t('common.sidebar.security.items.apps.label'),
      Icon: Puzzle,
      title: t('common.sidebar.security.items.apps.description'),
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
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-60" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-green-400" />
    </span>
  ) : null;

  const arcNavRows: Array<
    Array<{
      key: string;
      view: View;
      label: string;
      Icon: SidebarIcon;
      active: boolean;
      title: string;
      badge?: React.ReactNode;
    }>
  > = [
    [
      {
        key: 'home',
        view: 'home',
        label: t('common.nav.home'),
        Icon: Home,
        active: isActiveView('home'),
        title: t('common.nav.home'),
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
    ],
    [
      {
        key: 'tools',
        view: 'tools-builtin',
        label: t('common.nav.tools'),
        Icon: Wrench,
        active: isToolsSectionActive,
        title: t('common.nav.tools'),
      },
      {
        key: 'skills',
        view: 'skills',
        label: t('common.nav.skills'),
        Icon: BookOpen,
        active: isActiveView('skills'),
        title: t('common.nav.skills'),
      },
      {
        key: 'devices',
        view: 'devices',
        label: t('common.nav.devices'),
        Icon: Monitor,
        active: isDevicesSectionActive,
        title: t('common.nav.devices'),
      },
    ],
  ];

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

          <nav className="space-y-2 px-2 pt-8">
            {collapsed ? (
              <div className="space-y-1">
                <SidebarNavButton
                  collapsed={collapsed}
                  icon={Home}
                  label={t('common.nav.home')}
                  title={t('common.nav.home')}
                  active={isActiveView('home')}
                  onClick={() => onNavigate?.('home')}
                  className="hover:-translate-y-[1px]"
                />
                <SidebarNavButton
                  collapsed={collapsed}
                  icon={Bot}
                  label={t('common.nav.agents')}
                  title={t('common.nav.agents')}
                  active={isActiveView('agents')}
                  onClick={() => onNavigate?.('agents')}
                  className="hover:-translate-y-[1px]"
                  badge={publishedAgentsBadge ?? undefined}
                />
                <SidebarNavButton
                  collapsed={collapsed}
                  icon={Boxes}
                  label={t('common.nav.aglits')}
                  title={t('common.sidebar.aglitsDescription')}
                  active={isAglitsSectionActive}
                  onClick={handleOpenAglitsPage}
                  className="hover:-translate-y-[1px]"
                />
                <SidebarNavButton
                  collapsed={collapsed}
                  icon={CalendarClock}
                  label={t('common.nav.tasks')}
                  title={t('common.nav.tasks')}
                  active={isActiveView('tasks')}
                  onClick={() => onNavigate?.('tasks')}
                  className="hover:-translate-y-[1px]"
                />
                <SidebarNavButton
                  collapsed={collapsed}
                  icon={Wrench}
                  label={t('common.nav.tools')}
                  title={t('common.nav.tools')}
                  active={isToolsSectionActive}
                  onClick={() => onNavigate?.('tools-builtin')}
                  className="hover:-translate-y-[1px]"
                />
                <SidebarNavButton
                  collapsed={collapsed}
                  icon={BookOpen}
                  label={t('common.nav.skills')}
                  title={t('common.nav.skills')}
                  active={isActiveView('skills')}
                  onClick={() => onNavigate?.('skills')}
                  className="hover:-translate-y-[1px]"
                />
                <SidebarNavButton
                  collapsed={collapsed}
                  icon={Monitor}
                  label={t('common.nav.devices')}
                  title={t('common.nav.devices')}
                  active={isDevicesSectionActive}
                  onClick={() => onNavigate?.('devices')}
                  className="hover:-translate-y-[1px]"
                />
                <SidebarNavButton
                  collapsed={collapsed}
                  icon={Shield}
                  label={t('common.nav.security')}
                  title={t('common.nav.security')}
                  active={isSecuritySectionActive}
                  onClick={() => onNavigate?.('security-sessions')}
                  className="hover:-translate-y-[1px]"
                />
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  {arcNavRows.map((row, rowIndex) => (
                    <div key={`arc-row-${rowIndex}`} className="grid grid-cols-3 gap-2">
                      {row.map(item => (
                        <button
                          key={item.key}
                          onClick={() => onNavigate?.(item.view)}
                          title={item.title}
                          className={`group relative h-[66px] rounded-2xl border p-2.5 text-left transition-all duration-200 ${
                            item.active
                              ? 'border-sky-400/45 bg-slate-800/95 text-white shadow-[0_8px_18px_rgba(14,116,144,0.24)]'
                              : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700 hover:bg-slate-800/70 hover:text-white'
                          }`}
                        >
                          <div className="flex h-full flex-col items-center justify-center gap-1.5">
                            <span className="relative inline-flex">
                              <item.Icon
                                size={16}
                                className="transition-transform group-hover:scale-105"
                              />
                              {item.badge}
                            </span>
                            <span className="truncate text-[11px] font-semibold leading-none">
                              {item.label}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  ))}
                </div>

                {isToolsSectionActive && (
                  <div className="rounded-2xl border border-slate-800/80 bg-slate-900/45 p-1.5">
                    <div className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
                      {t('common.sidebar.tools.title')}
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {toolsCategoryItems.map(item => (
                        <button
                          key={item.view}
                          onClick={() => onNavigate?.(item.view)}
                          title={item.title}
                          className={`flex items-center justify-center gap-1 rounded-xl border px-1 py-1.5 text-[10px] font-semibold transition-colors ${
                            isActiveView(item.view)
                              ? 'border-sky-400/45 bg-slate-800/90 text-sky-100'
                              : 'border-slate-800 bg-slate-900/55 text-slate-300 hover:border-slate-700 hover:bg-slate-800/70 hover:text-white'
                          }`}
                        >
                          <item.Icon size={12} />
                          <span className="truncate">{item.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {isDevicesSectionActive && (
                  <div className="rounded-2xl border border-slate-800/80 bg-slate-900/45 p-1.5">
                    <div className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
                      {t('common.sidebar.devices.title')}
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {devicesCategoryItems.map(item => (
                        <button
                          key={item.view}
                          onClick={() => onNavigate?.(item.view)}
                          title={item.title}
                          className={`flex items-center justify-center gap-1 rounded-xl border px-1 py-1.5 text-[10px] font-semibold transition-colors ${
                            isActiveView(item.view)
                              ? 'border-sky-400/45 bg-slate-800/90 text-sky-100'
                              : 'border-slate-800 bg-slate-900/55 text-slate-300 hover:border-slate-700 hover:bg-slate-800/70 hover:text-white'
                          }`}
                        >
                          <item.Icon size={12} />
                          <span className="truncate">{item.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                  <button
                    onClick={handleOpenAglitsPage}
                    className={`group flex w-full items-center justify-center gap-2 rounded-2xl border px-2 py-2 text-xs font-semibold transition-colors ${
                      isAglitsSectionActive
                        ? 'border-sky-400/45 bg-slate-800/90 text-sky-100'
                        : 'border-slate-800 bg-slate-900/55 text-slate-300 hover:border-slate-700 hover:bg-slate-800/70 hover:text-white'
                    }`}
                    title={t('common.sidebar.aglitsDescription')}
                  >
                    <Boxes size={14} className="transition-transform group-hover:scale-105" />
                    <span>{t('common.nav.aglits')}</span>
                  </button>
                  <button
                    onClick={() => onNavigate?.('security-sessions')}
                    className={`group flex w-full items-center justify-center gap-2 rounded-2xl border px-2 py-2 text-xs font-semibold transition-colors ${
                      isSecuritySectionActive
                        ? 'border-sky-400/45 bg-slate-800/90 text-sky-100'
                        : 'border-slate-800 bg-slate-900/55 text-slate-300 hover:border-slate-700 hover:bg-slate-800/70 hover:text-white'
                    }`}
                    title={t('common.nav.security')}
                  >
                    <Shield size={14} className="transition-transform group-hover:scale-105" />
                    <span>{t('common.nav.security')}</span>
                  </button>
                </div>

                {isSecuritySectionActive && (
                  <div className="grid grid-cols-2 gap-1.5">
                    {securityCategoryItems.map(item => (
                      <button
                        key={item.view}
                        onClick={() => onNavigate?.(item.view)}
                        title={item.title}
                        className={`flex items-center justify-center gap-1 rounded-xl border px-1 py-1.5 text-[10px] font-semibold transition-colors ${
                          isActiveView(item.view)
                            ? 'border-sky-400/45 bg-slate-800/90 text-sky-100'
                            : 'border-slate-800 bg-slate-900/55 text-slate-300 hover:border-slate-700 hover:bg-slate-800/70 hover:text-white'
                        }`}
                      >
                        <item.Icon size={12} />
                        <span className="truncate">{item.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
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
                  console.log('[Sidebar] onConversationClick:', summary.id, summary.title);
                  const { isActive, isSynthetic, activeEntry } = context;
                  // Ensure agentId always has a value - the ChatDialog won't render without it
                  const agentId = summary.agentId || 'root-agent';
                  const sessionId = summary.id;

                  const fallbackProvider = normalizeSessionProvider(activeEntry?.provider);
                  const sanitizedTitle =
                    stripPastedTags(summary.title || t('common.sidebar.activeSession')).trim() ||
                    t('common.sidebar.activeSession');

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
                    await openChatDialog(
                      buildSyntheticConversation(),
                      fallbackProvider,
                      savedModel,
                      agentId
                    );
                    return;
                  }

                  try {
                    console.log('[Sidebar] Loading conversation:', { sessionId, agentId });
                    const result = await p1_chatTools.chat(
                      { action: 'get', sessionId, agentId },
                      'UI: Load conversation from history'
                    );
                    console.log('[Sidebar] p1_chatTools.chat result:', {
                      success: result.success,
                      hasData: !!result.data,
                      hasConversation: result.data && 'conversation' in result.data,
                      error: result.error,
                    });

                    if (result.success && result.data && 'conversation' in result.data) {
                      const conversation = result.data
                        .conversation as unknown as SessionConversation;
                      console.log('[Sidebar] Loaded conversation:', {
                        id: conversation.id,
                        title: conversation.title,
                        messageCount: conversation.messages?.length,
                        agentId: conversation.agentId,
                      });
                      const normalizedProvider = normalizeSessionProvider(
                        conversation.sessionContext?.providerSettings?.chatProvider
                      );
                      // Pre-populate the cross-window conversation store so the overlay
                      // can use the already-loaded data instead of making another API call
                      useSessionConversationStore
                        .getState()
                        .updateConversation(sessionId, conversation);
                      await openChatDialog(
                        conversation,
                        normalizedProvider,
                        savedModel,
                        conversation.agentId || agentId
                      );
                      return;
                    }

                    console.warn(
                      '⚠️ [Sidebar] Failed to load conversation from history, falling back to synthetic session.',
                      { result }
                    );
                    await openChatDialog(
                      buildSyntheticConversation(),
                      fallbackProvider,
                      savedModel,
                      agentId
                    );
                  } catch (error) {
                    console.error('Failed to load conversation:', error);
                    // Always try to open the dialog, even for non-active sessions
                    // This ensures clicking on a conversation always does something
                    await openChatDialog(
                      buildSyntheticConversation(),
                      fallbackProvider,
                      savedModel,
                      agentId
                    );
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
      <SettingsDialog isOpen={showUserModal} onClose={closeSettings} />
    </>
  );
});

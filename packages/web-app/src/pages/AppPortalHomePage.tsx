import type { ComponentType, ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import {
  type AgentScenario,
  type BuilderShortcutKey,
  type CreateUserWithOAuthRequest,
  type Provider,
  type ProviderModelInfo,
  type RootAgentContextId,
  SOCIAL_LINKS,
  formatDesktopUnreachableError,
  providerDisplayLabel,
} from '@aglit-ai/types';
import type { components } from '@aglit-ai/types';

import anywhereAccessScreenshot from '../assets/anywhere-access-setup.png';
import { AnywhereAccessHint } from '../components/AnywhereAccessHint';
import { AnywhereAccessSetupDialog } from '../components/AnywhereAccessSetupDialog';
import { Footer } from '../components/Footer';
import { LogoBadge } from '../components/LogoBadge';
import { HomeWidgetsSection } from '../components/home/HomeWidgetsSection';
import {
  Apple,
  ArrowRight,
  Bot,
  CalendarClock,
  Check,
  ChevronDown,
  Container,
  Download,
  Globe,
  Loader2,
  LogIn,
  LogOut,
  MessageSquare,
  Settings,
  Sparkles,
  VoiceBars,
  Windows,
  Wrench,
  X,
} from '../components/icons';
import { API_BASE_URL, APP_CHAT_BASE_URL } from '../config';
import { useActiveSessionsStream } from '../hooks/useActiveSessionsStream';
import {
  consumeOAuthState,
  consumeXRequestTokenSecret,
  ensureHostSessionCookies,
  getAppProtocolPrefix,
  getOAuthRedirectUri,
  useAuth,
} from '../hooks/useAuth';
import { useStartupSplash } from '../hooks/useStartupSplash';
import {
  LANGUAGE_METADATA,
  type LanguagePreference,
  type PrimaryLanguageCode,
  SYSTEM_LANGUAGE,
  getBrowserLanguage,
  getLanguageOptions,
  getLanguagePreference,
  setLanguagePreference,
  useTypedTranslation,
} from '../i18n';
import { buildTrackedExternalUrl, trackEvent, trackLinkClick } from '../utils/analytics';
import { buildUserChatPath } from '../utils/chatPaths';
import {
  type DesktopPlatform,
  findReleaseAsset,
  getDesktopReleaseTargetFor,
} from '../utils/desktopRelease';
import {
  clearRemoteSession,
  fetchRemoteSessionJson,
  isRemoteSessionSetupRequiredError,
  setRemoteSessionId,
} from '../utils/remoteSessionApi';
import { clearEncryptionKey, hasEncryptionKey } from '../utils/requestEncryption';
import { importAndStoreKeyPair } from '../utils/requestSigning';
import {
  BUILDER_AGENT_IDS,
  ROOT_AGENT_CONTEXT_IDS,
  getBuilderContextForAgentId,
  resolveRootAgentContext,
} from '../utils/rootAgentContext';

const ROOT_AGENT_ID = 'root-agent';
const DEVICE_SETUP_REQUIRED = 'device_setup_required';

const detectMobileEmbed = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const bridge = (window as any).ReactNativeWebView;
  if (bridge && typeof bridge.postMessage === 'function') {
    return true;
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('embed') === 'mobile';
};

const isAppHostPage = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const { hostname, port } = window.location;
  if (hostname === 'app.aglit.ai' || hostname.startsWith('app.')) {
    return true;
  }
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return port === '6173';
  }
  return false;
};

type RemoteAgentSummary = components['schemas']['RemoteAgentSummary'] & {
  scenarios?: AgentScenario[];
};

type RemoteConversationSummary = components['schemas']['RemoteConversationSummary'] & {
  preview?: string | null;
  agentName: string;
  lastActivity: string;
  status?: 'active' | 'paused' | 'completed';
};

type TaskSummary = components['schemas']['Task'];

const builderAgentIds = new Set(BUILDER_AGENT_IDS);

const CHAT_FETCH_LIMIT = 20;
const CHAT_FETCH_STEP = 20;
const CHAT_PAGE_SIZE = 10;
const APP_PROTOCOL_PREFIX = getAppProtocolPrefix();
const PRIMARY_BUILD_SHORTCUT_KEYS: BuilderShortcutKey[] = [
  'build-agents',
  'build-tools',
  'build-tasks',
];

const USER_SESSION_SYNC_PATH = '/remote-access/user/api/session/sync';

const PROVIDER_OPTIONS: Provider[] = ['claude', 'codex', 'gemini', 'qwen', 'copilot', 'ollama'];

// Strip <x_aglit_ai_pasted> tags from text (used in chat input for pill rendering)
const stripPastedTags = (text: string): string => {
  if (!text) return text;
  return text.replace(/<x_aglit_ai_pasted>/g, '').replace(/<\/x_aglit_ai_pasted>/g, '');
};

const PROVIDER_ICONS: Record<Provider, string> = {
  aglit: '/logo.png',
  claude: '/anthropic.png',
  codex: '/chat-gpt.png',
  gemini: '/google.png',
  qwen: '/qwen.png',
  copilot: '/logo-icon.png',
  mock: '/logo.png',
  custom: '/logo.png',
  ollama: '/logo.png',
};

type IconComponent = ComponentType<{ className?: string }>;

type BuildShortcut = {
  key: BuilderShortcutKey;
  title: string;
  description: string;
  icon: IconComponent;
  onPress: () => void;
};

export function AppPortalHomePage() {
  const navigate = useNavigate();
  const { user, isLoading: authLoading, signIn, signInWithX, signInWithApple, signOut, checkAuth } =
    useAuth();
  const [showNavDrawer, setShowNavDrawer] = useState(false);
  const [showAccountDrawer, setShowAccountDrawer] = useState(false);
  const [openScenarioMenu, setOpenScenarioMenu] = useState<{
    agentId: string;
    mode: 'chat' | 'speak';
  } | null>(null);
  const [hasRemoteAccess, setHasRemoteAccess] = useState(false);
  const [showAnywhereAccessDialog, setShowAnywhereAccessDialog] = useState(false);
  const openedAnywhereAccessDialogRef = useRef(false);

  const builderContextIds = useMemo(
    () => ({
      agents: ROOT_AGENT_CONTEXT_IDS.agentBuilder,
      tasks: ROOT_AGENT_CONTEXT_IDS.taskBuilder,
      tools: ROOT_AGENT_CONTEXT_IDS.toolBuilder,
      browsers: ROOT_AGENT_CONTEXT_IDS.browserProfile,
      terminals: ROOT_AGENT_CONTEXT_IDS.terminalProfile,
    }),
    []
  );

  const [agents, setAgents] = useState<RemoteAgentSummary[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [agentsError, setAgentsError] = useState<string | null>(null);

  const [chats, setChats] = useState<RemoteConversationSummary[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [totalChatCount, setTotalChatCount] = useState(0);
  const [chatFetchLimit, setChatFetchLimit] = useState(CHAT_FETCH_LIMIT);
  const [isLoadingMoreChats, setIsLoadingMoreChats] = useState(false);
  const chatFetchInFlightRef = useRef(false);
  const [chatPage, setChatPage] = useState(0);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);

  const [authError, setAuthError] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [signingInProvider, setSigningInProvider] = useState<'google' | 'apple' | 'x' | null>(
    null
  );
  const oauthProcessingRef = useRef(false);

  // Subscribe to active sessions stream for real-time status
  const { sessions: activeSessions } = useActiveSessionsStream({
    enabled: !!user && hasRemoteAccess,
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const restoredSessionId = (window as any).__AGLIT_RESTORED_REMOTE_SESSION_ID__;
    if (typeof restoredSessionId === 'string' && restoredSessionId.trim().length > 0) {
      setRemoteSessionId(restoredSessionId);
      delete (window as any).__AGLIT_RESTORED_REMOTE_SESSION_ID__;
      console.log('[AppPortal] Restored remote session id from mobile embed');
    }

    const restoredKeys = (window as any).__AGLIT_RESTORED_SIGNING_KEYS__;
    if (!restoredKeys) {
      return;
    }

    const { privateKeyBase64, publicKeyBase64 } = restoredKeys ?? {};
    const algorithm = restoredKeys?.algorithm === 'RSA-SHA256' ? 'RSA-SHA256' : 'Ed25519';
    delete (window as any).__AGLIT_RESTORED_SIGNING_KEYS__;

    if (!privateKeyBase64 || !publicKeyBase64) {
      return;
    }

    const email =
      typeof user?.email === 'string' && user.email.trim().length > 0 ? user.email : 'remote-user';

    void importAndStoreKeyPair(email, privateKeyBase64, publicKeyBase64, algorithm).catch(error => {
      console.warn('[AppPortal] Failed to restore signing keys from mobile embed:', error);
    });
  }, [user?.email]);

  // Compute session status for indicator
  const sessionIndicatorStatus = useMemo(() => {
    if (!user || !hasRemoteAccess || activeSessions.size === 0) {
      return null;
    }

    const sessionsArray = Array.from(activeSessions.values());
    const hasActiveSessions = sessionsArray.length > 0;
    const hasPendingApproval = sessionsArray.some(s => s.hasPendingApproval);
    const hasErrors = sessionsArray.some(s => s.hasErrors);

    if (hasErrors) {
      return 'error';
    }
    if (hasPendingApproval) {
      return 'needs-attention';
    }
    if (hasActiveSessions) {
      return 'active';
    }
    return null;
  }, [user, hasRemoteAccess, activeSessions]);

  // Provider API settings state (chat and vision)
  const [selectedProvider, setSelectedProvider] = useState<Provider | null>(null);
  const [modelName, setModelName] = useState<string>('');
  const [showProviderDropdown, setShowProviderDropdown] = useState(false);
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [visionProvider, setVisionProvider] = useState<Provider | null>(null);
  const [visionModelName, setVisionModelName] = useState<string>('');
  const [showVisionProviderDropdown, setShowVisionProviderDropdown] = useState(false);
  const [showVisionModelDropdown, setShowVisionModelDropdown] = useState(false);
  const [providerModels, setProviderModels] = useState<Record<Provider, ProviderModelInfo[]>>(
    {} as Record<Provider, ProviderModelInfo[]>
  );
  const [providerSettingsLoading, setProviderSettingsLoading] = useState(false);
  const [providerSettingsError, setProviderSettingsError] = useState<string | null>(null);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);

  // Language preference state
  const { t } = useTypedTranslation();
  const [languagePreference, setLanguagePref] = useState<LanguagePreference>(SYSTEM_LANGUAGE);
  const [showLanguageDropdown, setShowLanguageDropdown] = useState(false);
  const languageOptions = useMemo(() => getLanguageOptions(), []);
  const browserLanguage = useMemo(() => getBrowserLanguage(), []);

  // Load language preference on mount
  useEffect(() => {
    setLanguagePref(getLanguagePreference());
  }, []);

  const handleLanguageChange = useCallback((preference: LanguagePreference) => {
    setLanguagePref(preference);
    setLanguagePreference(preference);
    setShowLanguageDropdown(false);
    trackEvent('language_change', {
      preference,
      surface: 'account_drawer',
    });
  }, []);

  const currentLanguageLabel = useMemo(() => {
    if (languagePreference === SYSTEM_LANGUAGE) {
      const browserMeta = LANGUAGE_METADATA[browserLanguage];
      return `${t('settings.languageSystem')} (${browserMeta?.nativeName || browserLanguage})`;
    }
    const meta = LANGUAGE_METADATA[languagePreference as PrimaryLanguageCode];
    return meta?.nativeName || languagePreference;
  }, [languagePreference, browserLanguage, t]);

  const rootAgentFallback = useMemo<RemoteAgentSummary>(
    () => ({
      id: ROOT_AGENT_ID,
      name: t('webApp.appPortal.rootAgentName'),
      shortDescription: t('webApp.appPortal.rootAgentDescription'),
      description: '',
    }),
    [t]
  );

  const formatRelativeTime = useCallback(
    (isoString: string) => {
      const target = new Date(isoString).getTime();
      if (Number.isNaN(target)) {
        return '';
      }

      const diffMs = Date.now() - target;
      const diffMinutes = Math.round(diffMs / 60_000);

      if (Math.abs(diffMinutes) < 60) {
        const value = Math.max(0, Math.abs(diffMinutes));
        return t('common.time.minutesAgo', { count: value });
      }

      const diffHours = Math.round(diffMinutes / 60);
      if (Math.abs(diffHours) < 24) {
        const value = Math.max(0, Math.abs(diffHours));
        return t('common.time.hoursAgo', { count: value });
      }

      const diffDays = Math.round(diffHours / 24);
      const value = Math.max(0, Math.abs(diffDays));
      return t('common.time.daysAgo', { count: value });
    },
    [t]
  );

  // Only wait for auth to complete before showing the page
  // Agents and chats sections have their own loading indicators
  useStartupSplash(!authLoading);

  const isMobileEmbed = useMemo(() => detectMobileEmbed(), []);

  const userInitials =
    user?.email && user.email.length > 0
      ? user.email.split('@')[0].slice(0, 2).toUpperCase()
      : 'AA';

  const openBuilderChat = useCallback((contextId: RootAgentContextId) => {
    if (typeof window === 'undefined') {
      return;
    }

    const contextPayload = resolveRootAgentContext(contextId);
    const path = buildUserChatPath(ROOT_AGENT_ID, {
      context: contextPayload.sessionContext,
      examplePhraseFilter: contextPayload.examplePhraseTagFilter ?? null,
      mode: 'text',
    });
    const url = new URL(path, window.location.origin);
    trackEvent('build_shortcut_click', {
      context_id: contextId,
      surface: 'home_build_section',
    });
    trackLinkClick('build_shortcut_navigate', url.toString(), {
      context_id: contextId,
      surface: 'home_build_section',
    });
    window.location.assign(url.toString());
  }, []);

  const buildShortcuts: BuildShortcut[] = useMemo(
    () => [
      {
        key: 'build-agents',
        title: t('builder.agents.title'),
        description: t('builder.agents.description'),
        icon: Bot,
        onPress: () => openBuilderChat(builderContextIds.agents),
      },
      {
        key: 'build-tools',
        title: t('builder.tools.title'),
        description: t('builder.tools.description'),
        icon: Wrench,
        onPress: () => openBuilderChat(builderContextIds.tools),
      },
      {
        key: 'build-tasks',
        title: t('builder.tasks.title'),
        description: t('builder.tasks.description'),
        icon: CalendarClock,
        onPress: () => openBuilderChat(builderContextIds.tasks),
      },
      {
        key: 'build-browsers',
        title: t('builder.browsers.title'),
        description: t('builder.browsers.description'),
        icon: Globe,
        onPress: () => openBuilderChat(builderContextIds.browsers),
      },
      {
        key: 'build-containers',
        title: t('builder.containers.title'),
        description: t('builder.containers.description'),
        icon: Container,
        onPress: () => openBuilderChat(builderContextIds.terminals),
      },
    ],
    [builderContextIds, openBuilderChat, t]
  );

  const homeBuildShortcuts = useMemo(() => {
    const shortcutsByKey = new Map(buildShortcuts.map(item => [item.key, item]));
    return PRIMARY_BUILD_SHORTCUT_KEYS.map(key => shortcutsByKey.get(key)).filter(
      (item): item is BuildShortcut => Boolean(item)
    );
  }, [buildShortcuts]);

  const totalChatPages = Math.max(1, Math.ceil(Math.max(chats.length, 1) / CHAT_PAGE_SIZE));
  const paginatedChats = useMemo(() => {
    if (chats.length === 0) {
      return [];
    }
    const start = chatPage * CHAT_PAGE_SIZE;
    return chats.slice(start, start + CHAT_PAGE_SIZE);
  }, [chats, chatPage]);
  const displayedChatTotal = totalChatCount > 0 ? totalChatCount : chats.length;
  const chatRangeStart = paginatedChats.length === 0 ? 0 : chatPage * CHAT_PAGE_SIZE + 1;
  const chatRangeEnd =
    paginatedChats.length === 0 ? 0 : chatPage * CHAT_PAGE_SIZE + paginatedChats.length;
  const isOnFirstChatPage = chatPage === 0;
  const hasMoreChatsAvailable = useMemo(() => {
    if (totalChatCount > 0) {
      return chats.length < totalChatCount;
    }
    return chats.length >= chatFetchLimit;
  }, [chatFetchLimit, chats.length, totalChatCount]);
  const reachedLastLoadedPage = chatPage >= totalChatPages - 1 || paginatedChats.length === 0;
  const isOnLastChatPage = reachedLastLoadedPage && !hasMoreChatsAvailable;

  const handleChatPrev = useCallback(() => {
    if (chatPage <= 0) {
      return;
    }
    trackEvent('chat_history_pagination_click', {
      direction: 'prev',
      current_page: chatPage,
      surface: 'nav_drawer',
    });
    setChatPage(prev => Math.max(0, prev - 1));
  }, [chatPage]);

  const loadChats = useCallback(
    async (limit?: number, options: { incremental?: boolean; reset?: boolean } = {}) => {
      if (!user) {
        setChats([]);
        setTotalChatCount(0);
        setChatFetchLimit(CHAT_FETCH_LIMIT);
        setChatsLoading(false);
        setIsLoadingMoreChats(false);
        chatFetchInFlightRef.current = false;
        return;
      }

      const effectiveLimit = typeof limit === 'number' ? limit : chatFetchLimit;
      const incremental = options.incremental === true;
      const reset = options.reset === true;

      if (chatFetchInFlightRef.current) {
        return;
      }

      chatFetchInFlightRef.current = true;

      if (reset) {
        setChatFetchLimit(effectiveLimit);
      } else {
        setChatFetchLimit(prev => (prev === effectiveLimit ? prev : effectiveLimit));
      }

      if (incremental) {
        setIsLoadingMoreChats(true);
      } else {
        setChatsLoading(true);
        setChatsError(null);
      }

      try {
        const data = await fetchRemoteSessionJson<{
          conversations?: RemoteConversationSummary[];
          totalCount?: number;
        }>(`/remote-access/user/api/chats?limit=${effectiveLimit}`, { method: 'GET' });

        const rawList: RemoteConversationSummary[] = Array.isArray(data?.conversations)
          ? data.conversations
          : Array.isArray((data as any)?.summaries)
            ? (data as any).summaries
            : [];

        const summaries: RemoteConversationSummary[] = rawList.map(conversation => {
          const status =
            conversation.status === 'active' ||
            conversation.status === 'paused' ||
            conversation.status === 'completed'
              ? conversation.status
              : undefined;
          return {
            id: conversation.id,
            agentId: conversation.agentId,
            agentName: conversation.agentName ?? '',
            title:
              stripPastedTags(conversation.title ?? '') ||
              conversation.agentName ||
              t('webApp.sidebar.untitled'),
            preview: (conversation as any).preview ?? null,
            lastActivity: conversation.lastActivity ?? new Date().toISOString(),
            hasPendingApproval: conversation.hasPendingApproval,
            messageCount: conversation.messageCount,
            status,
            sessionContext: conversation.sessionContext,
          };
        });

        // Sort by lastActivity descending (most recent first) to match desktop behavior
        summaries.sort((a, b) => {
          const aTime = new Date(a.lastActivity).getTime();
          const bTime = new Date(b.lastActivity).getTime();
          return bTime - aTime;
        });

        const totalCount = typeof data?.totalCount === 'number' ? data.totalCount : rawList.length;

        setChats(summaries);
        setTotalChatCount(totalCount);
      } catch (error) {
        console.error('Failed to load chats', error);
        const status = (error as any)?.status;
        const requiresSetup = isRemoteSessionSetupRequiredError(error);
        const message =
          error instanceof Error
            ? error.message
            : t('webApp.appPortal.errors.unableLoadRecentChats');
        const resolvedMessage = requiresSetup
          ? DEVICE_SETUP_REQUIRED
          : status >= 500
            ? formatDesktopUnreachableError()
            : message;
        if (!incremental) {
          setChatsError(resolvedMessage);
          setChats([]);
          setTotalChatCount(0);
        } else {
          setChatsError(prev => prev ?? resolvedMessage);
        }
      } finally {
        if (incremental) {
          setIsLoadingMoreChats(false);
        } else {
          setChatsLoading(false);
        }
        chatFetchInFlightRef.current = false;
      }
    },
    [chatFetchLimit, t, user]
  );

  const handleChatNext = useCallback(() => {
    const maxLoadedPage = Math.max(0, totalChatPages - 1);
    if (!hasMoreChatsAvailable && chatPage >= maxLoadedPage) {
      return;
    }

    const nextPage = chatPage + 1;
    const itemsNeededForNextPage = (nextPage + 1) * CHAT_PAGE_SIZE;

    if (
      hasMoreChatsAvailable &&
      !chatFetchInFlightRef.current &&
      itemsNeededForNextPage > chats.length
    ) {
      const nextLimit =
        totalChatCount > 0
          ? Math.min(
              totalChatCount,
              Math.max(itemsNeededForNextPage, chatFetchLimit + CHAT_FETCH_STEP)
            )
          : Math.max(itemsNeededForNextPage, chatFetchLimit + CHAT_FETCH_STEP);
      void loadChats(nextLimit, { incremental: true });
    }

    trackEvent('chat_history_pagination_click', {
      direction: 'next',
      current_page: chatPage,
      next_page: nextPage,
      surface: 'nav_drawer',
      load_more: hasMoreChatsAvailable && itemsNeededForNextPage > chats.length,
    });
    setChatPage(nextPage);
  }, [
    chatFetchInFlightRef,
    chatFetchLimit,
    chatPage,
    chats.length,
    hasMoreChatsAvailable,
    loadChats,
    totalChatCount,
    totalChatPages,
  ]);

  const openAgentChat = useCallback(
    (
      agent: RemoteAgentSummary,
      mode: 'text' | 'voice' = 'text',
      scenarioId?: string | null,
      launchSource = 'agent_card'
    ) => {
      if (!agent.id) {
        return;
      }

      let targetUrl: string;
      const builderContext = getBuilderContextForAgentId(agent.id);
      if (builderContext) {
        const contextPayload = resolveRootAgentContext(builderContext.contextId);
        const builderPath = buildUserChatPath(ROOT_AGENT_ID, {
          context: contextPayload.sessionContext,
          examplePhraseFilter: contextPayload.examplePhraseTagFilter ?? null,
          mode,
          ...(scenarioId ? { scenarioId } : {}),
        });
        targetUrl = `${APP_CHAT_BASE_URL}${builderPath}`;
      } else {
        // For root-agent, include the 'hero' filter to show hero example phrases (same as desktop home)
        const examplePhraseFilter = agent.id === ROOT_AGENT_ID ? 'hero' : undefined;
        targetUrl = `${APP_CHAT_BASE_URL}${buildUserChatPath(agent.id, {
          examplePhraseFilter,
          mode,
          ...(scenarioId ? { scenarioId } : {}),
        })}`;
      }

      trackEvent('chat_launch_click', {
        mode,
        launch_source: launchSource,
        agent_id: agent.id,
        has_scenario: Boolean(scenarioId),
        scenario_id: scenarioId || undefined,
      });
      trackLinkClick('chat_launch_navigate', targetUrl, {
        mode,
        launch_source: launchSource,
      });
      window.location.assign(targetUrl);
    },
    []
  );

  const openConversationChat = useCallback((conversation: RemoteConversationSummary) => {
    const builderContext = getBuilderContextForAgentId(conversation.agentId);
    if (builderContext) {
      const contextPayload = resolveRootAgentContext(builderContext.contextId);
      const builderPath = buildUserChatPath(ROOT_AGENT_ID, {
        sessionId: conversation.id,
        context: contextPayload.sessionContext,
        examplePhraseFilter: contextPayload.examplePhraseTagFilter ?? null,
        mode: 'text',
      });
      const targetUrl = `${APP_CHAT_BASE_URL}${builderPath}`;
      trackEvent('chat_open_existing_click', {
        source: 'conversation_list',
        agent_id: conversation.agentId,
      });
      trackLinkClick('chat_open_existing_navigate', targetUrl, {
        source: 'conversation_list',
      });
      window.location.assign(targetUrl);
      return;
    }

    const targetUrl = `${APP_CHAT_BASE_URL}${buildUserChatPath(conversation.agentId, {
      sessionId: conversation.id,
      mode: 'text',
    })}`;

    trackEvent('chat_open_existing_click', {
      source: 'conversation_list',
      agent_id: conversation.agentId,
    });
    trackLinkClick('chat_open_existing_navigate', targetUrl, {
      source: 'conversation_list',
    });
    window.location.assign(targetUrl);
  }, []);

  const handleScenarioSelect = useCallback(
    (agent: RemoteAgentSummary, mode: 'text' | 'voice', scenario: AgentScenario) => {
      setOpenScenarioMenu(null);
      openAgentChat(agent, mode, scenario.id, 'scenario_dropdown');
    },
    [openAgentChat]
  );

  const renderScenarioSplitButton = (
    agent: RemoteAgentSummary,
    mode: 'text' | 'voice',
    label: string,
    icon: ReactNode,
    buttonClass: string,
    caretClass: string
  ) => {
    const scenarios = agent.scenarios ?? [];
    const modeKey = mode === 'voice' ? 'speak' : 'chat';
    const isOpen = openScenarioMenu?.agentId === agent.id && openScenarioMenu?.mode === modeKey;
    if (scenarios.length === 0) {
      return (
        <button
          type="button"
          onClick={() => openAgentChat(agent, mode, null, 'agent_card_primary')}
          className={`${buttonClass} rounded-xl`}
        >
          {icon}
          {label}
        </button>
      );
    }
    return (
      <div className="relative">
        <div className="flex">
          <button
            type="button"
            onClick={() => openAgentChat(agent, mode, null, 'agent_card_primary')}
            className={`${buttonClass} rounded-l-xl`}
          >
            {icon}
            {label}
          </button>
          <button
            type="button"
            aria-label={t('webApp.appPortal.scenariosAriaLabel', { label })}
            disabled={!scenarios.length}
            onClick={() =>
              setOpenScenarioMenu(prev =>
                prev && prev.agentId === agent.id && prev.mode === modeKey
                  ? null
                  : { agentId: agent.id, mode: modeKey }
              )
            }
            className={`${caretClass} rounded-r-xl`}
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
        {isOpen && scenarios.length > 0 ? (
          <div className="absolute right-0 z-40 mt-1 w-60 overflow-hidden rounded-xl border border-slate-800 bg-slate-900 shadow-xl">
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-800">
              {scenarios.map(scenario => (
                <button
                  key={scenario.id}
                  type="button"
                  onClick={() => handleScenarioSelect(agent, mode, scenario)}
                  className="w-full px-3 py-2 text-left text-sm text-slate-100 transition hover:bg-slate-800"
                >
                  <div className="font-semibold">{scenario.name}</div>
                  <div className="text-xs text-slate-400">
                    {scenario.description || t('webApp.appPortal.scenarioFallback')}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  const parseToolExecutionResult = useCallback(
    (payload: unknown): Record<string, unknown> | null => {
      const toRecord = (value: unknown): Record<string, unknown> | null =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? (value as Record<string, unknown>)
          : null;
      const hasMeaningfulKeys = (value: Record<string, unknown> | null): boolean =>
        Boolean(value && Object.keys(value).length > 0);
      const parseTextContent = (value: unknown): Record<string, unknown> | null => {
        if (!Array.isArray(value)) {
          return null;
        }
        for (const item of value) {
          const entry = toRecord(item);
          if (!entry || entry.type !== 'text' || typeof entry.text !== 'string') {
            continue;
          }
          const rawText = entry.text.trim();
          if (!rawText) {
            continue;
          }
          const candidates = [rawText];
          if (rawText.startsWith('```')) {
            candidates.push(rawText.replace(/^```(?:json)?\s*|\s*```$/g, '').trim());
          }
          for (const candidate of candidates) {
            if (!candidate) {
              continue;
            }
            try {
              const parsed = JSON.parse(candidate);
              const parsedRecord = toRecord(parsed);
              if (parsedRecord) {
                return parsedRecord;
              }
            } catch {
              continue;
            }
          }
        }
        return null;
      };

      const topLevel = toRecord(payload);
      if (!topLevel) {
        return null;
      }

      const resultRecord = toRecord(topLevel.result);
      const metaRecord = toRecord(resultRecord?._meta);
      const metaResultRecord = toRecord(metaRecord?.result);
      if (hasMeaningfulKeys(metaResultRecord)) {
        return metaResultRecord;
      }

      if (metaRecord && typeof metaRecord.success === 'boolean') {
        return metaRecord;
      }

      const contentRecord = parseTextContent(resultRecord?.content);
      if (contentRecord) {
        return contentRecord;
      }

      const topMetaRecord = toRecord(topLevel._meta);
      const topMetaResultRecord = toRecord(topMetaRecord?.result);
      if (hasMeaningfulKeys(topMetaResultRecord)) {
        return topMetaResultRecord;
      }

      if (topMetaRecord && typeof topMetaRecord.success === 'boolean') {
        return topMetaRecord;
      }

      const topContentRecord = parseTextContent(topLevel.content);
      if (topContentRecord) {
        return topContentRecord;
      }

      return topLevel;
    },
    []
  );

  const executeTaskTool = useCallback(
    async (args: Record<string, unknown>, reason: string): Promise<Record<string, unknown>> => {
      const result = await fetchRemoteSessionJson<unknown>(
        `/remote-access/user/api/agents/${encodeURIComponent(ROOT_AGENT_ID)}/tools/execute`,
        {
          method: 'POST',
          body: {
            params: {
              name: 'p1_task',
              arguments: {
                ...args,
                x_aglit_ai_tool_reason: reason,
              },
            },
          },
        }
      );
      const parsedResult = parseToolExecutionResult(result);
      if (!parsedResult) {
        throw new Error('Invalid task tool response');
      }
      if (parsedResult.success === false) {
        const detail =
          typeof parsedResult.error === 'string'
            ? parsedResult.error
            : typeof parsedResult.message === 'string'
              ? parsedResult.message
              : null;
        throw new Error(detail || 'Task action failed');
      }
      return parsedResult;
    },
    [parseToolExecutionResult]
  );

  const loadTasks = useCallback(async () => {
    if (!user) {
      setTasks([]);
      setTasksError(null);
      return;
    }

    setTasksLoading(true);
    setTasksError(null);
    try {
      const result = await executeTaskTool({ action: 'list' }, 'UI: List web home tasks');
      const nextTasks = Array.isArray(result.tasks) ? (result.tasks as TaskSummary[]) : [];
      setTasks(nextTasks);
    } catch (error) {
      console.error('Failed to load tasks', error);
      const status = (error as any)?.status;
      const requiresSetup = isRemoteSessionSetupRequiredError(error);
      const message =
        error instanceof Error ? error.message : t('webApp.appPortal.errors.unableLoadRecentChats');
      if (requiresSetup || status === 404) {
        setTasksError(DEVICE_SETUP_REQUIRED);
      } else if (status >= 500) {
        setTasksError(formatDesktopUnreachableError());
      } else {
        setTasksError(message);
      }
      setTasks([]);
    } finally {
      setTasksLoading(false);
    }
  }, [executeTaskTool, t, user]);

  const homeTasks = useMemo(() => {
    const statusRank: Record<string, number> = { active: 0, draft: 1, paused: 2 };
    return [...tasks].sort((a, b) => {
      const aRank = statusRank[a.status ?? ''] ?? 99;
      const bRank = statusRank[b.status ?? ''] ?? 99;
      if (aRank !== bRank) {
        return aRank - bRank;
      }
      return (a.name ?? '').localeCompare(b.name ?? '');
    });
  }, [tasks]);

  const extractTaskRunSessionId = useCallback((payload: Record<string, unknown>): string | null => {
    const readString = (value: unknown): string | null => {
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };
    const readRecord = (value: unknown): Record<string, unknown> | null =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
    const isTaskSessionId = (value: string | null): value is string =>
      Boolean(value && value.startsWith('task-'));

    const top = readRecord(payload);
    if (!top) {
      return null;
    }
    const run = readRecord(top.run);
    const actionSnapshot = readRecord(top.actionSnapshot);
    const triggerSnapshot = readRecord(top.triggerSnapshot);
    const topMeta = readRecord(top._meta);

    const candidates = [
      readString(run?.sessionId),
      readString(run?.session_id),
      readString(run?.taskSessionId),
      readString(run?.task_session_id),
      readString(actionSnapshot?.sessionId),
      readString(actionSnapshot?.session_id),
      readString(triggerSnapshot?.sessionId),
      readString(triggerSnapshot?.session_id),
      readString(topMeta?.sessionId),
      readString(topMeta?.session_id),
      readString(top.sessionId),
      readString(top.session_id),
    ];

    for (const candidate of candidates) {
      if (isTaskSessionId(candidate)) {
        return candidate;
      }
    }

    return null;
  }, []);

  const runTaskFromHome = useCallback(
    async (task: TaskSummary) => {
      if (!task?.id || runningTaskId) {
        return;
      }

      const taskId = String(task.id);
      setRunningTaskId(taskId);
      try {
        const result = await executeTaskTool(
          { action: 'run', taskId, triggerSource: 'manual' },
          `UI: Run web home task ${taskId}`
        );
        const taskSessionId = extractTaskRunSessionId(result);
        if (taskSessionId && typeof window !== 'undefined') {
          const path = buildUserChatPath(ROOT_AGENT_ID, { sessionId: taskSessionId, mode: 'text' });
          window.location.assign(new URL(path, window.location.origin).toString());
          return;
        }
        void loadTasks();
      } catch (error) {
        console.error('Failed to run task from web home', error);
      } finally {
        setRunningTaskId(null);
      }
    },
    [executeTaskTool, extractTaskRunSessionId, loadTasks, runningTaskId]
  );

  const loadAgents = useCallback(async () => {
    if (!user) {
      setAgents([]);
      setHasRemoteAccess(false);
      return;
    }

    try {
      setAgentsLoading(true);
      setAgentsError(null);
      const data = await fetchRemoteSessionJson<{
        agents?: RemoteAgentSummary[];
        publishedAgents?: RemoteAgentSummary[];
        availableAgents?: RemoteAgentSummary[];
      }>('/remote-access/user/api/agents', { method: 'GET' });
      if (data && (data as any).success === false) {
        setAgentsError(DEVICE_SETUP_REQUIRED);
        setAgents([]);
        setHasRemoteAccess(false);
        return;
      }
      setHasRemoteAccess(true);
      const listCandidates =
        (Array.isArray(data?.agents) && data.agents) ||
        (Array.isArray(data?.publishedAgents) && data.publishedAgents) ||
        (Array.isArray(data?.availableAgents) && data.availableAgents) ||
        [];

      const filtered = listCandidates.filter(
        (agent: RemoteAgentSummary) =>
          agent && typeof agent.id === 'string' && !builderAgentIds.has(agent.id)
      );
      const hasRoot = filtered.some(agent => agent.id === ROOT_AGENT_ID);
      setAgents(hasRoot || filtered.length === 0 ? filtered : [rootAgentFallback, ...filtered]);
    } catch (error) {
      console.error('Failed to load agents', error);
      const status = (error as any)?.status;
      const requiresSetup = isRemoteSessionSetupRequiredError(error);
      const message =
        error instanceof Error ? error.message : t('webApp.appPortal.errors.unableLoadAgents');
      if (requiresSetup) {
        setAgentsError(DEVICE_SETUP_REQUIRED);
      } else if (status === 404) {
        setAgentsError(DEVICE_SETUP_REQUIRED);
      } else if (status >= 500) {
        setAgentsError(formatDesktopUnreachableError());
      } else {
        setAgentsError(message);
      }
      setAgents([]);
      setHasRemoteAccess(false);
    } finally {
      setAgentsLoading(false);
    }
  }, [rootAgentFallback, t, user]);

  // Initial data load when user changes - using refs to avoid dependency loops
  const loadAgentsRef = useRef(loadAgents);
  const loadChatsRef = useRef(loadChats);
  const loadTasksRef = useRef(loadTasks);
  loadAgentsRef.current = loadAgents;
  loadChatsRef.current = loadChats;
  loadTasksRef.current = loadTasks;

  useEffect(() => {
    if (!user?.email) {
      setAgents([]);
      setAgentsError(null);
      setChats([]);
      setChatsError(null);
      setTasks([]);
      setTasksError(null);
      setRunningTaskId(null);
      setTotalChatCount(0);
      setChatPage(0);
      setHasRemoteAccess(false);
      return;
    }

    void loadAgentsRef.current();
    void loadChatsRef.current(CHAT_FETCH_LIMIT, { reset: true });
    void loadTasksRef.current();
  }, [user?.email]);

  useEffect(() => {
    if (showNavDrawer && user) {
      void loadChatsRef.current(chatFetchLimit);
    }
  }, [chatFetchLimit, showNavDrawer, user]);

  useEffect(() => {
    if (chatFetchInFlightRef.current) {
      return;
    }
    const maxPageIndex = Math.max(0, totalChatPages - 1);
    setChatPage(prev => (prev > maxPageIndex ? maxPageIndex : prev));
  }, [totalChatPages]);

  useEffect(() => {
    if (showNavDrawer) {
      setChatPage(0);
    }
  }, [showNavDrawer]);

  useEffect(() => {
    if (!isAppHostPage()) {
      if (typeof document !== 'undefined') {
        document.body.style.overflow = '';
      }
      return;
    }

    const updateLayout = () => {
      if (typeof document === 'undefined') {
        return;
      }
      if (showNavDrawer || showAccountDrawer) {
        document.body.style.overflow = 'hidden';
      } else {
        document.body.style.overflow = '';
      }
    };

    updateLayout();
    return () => {
      if (typeof document !== 'undefined') {
        document.body.style.overflow = '';
      }
    };
  }, [showNavDrawer, showAccountDrawer]);

  useEffect(() => {
    if (
      (agentsError === DEVICE_SETUP_REQUIRED ||
        chatsError === DEVICE_SETUP_REQUIRED ||
        tasksError === DEVICE_SETUP_REQUIRED) &&
      !openedAnywhereAccessDialogRef.current
    ) {
      openedAnywhereAccessDialogRef.current = true;
      trackEvent('anywhere_access_dialog_open_click', {
        reason: 'device_setup_required',
        source: 'home_page_state',
      });
      setShowAnywhereAccessDialog(true);
    }
  }, [agentsError, chatsError, tasksError]);

  // Check for mobile WebView requesting setup dialog via query param
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('showSetupDialog') === 'true' && !openedAnywhereAccessDialogRef.current) {
      openedAnywhereAccessDialogRef.current = true;
      trackEvent('anywhere_access_dialog_open_click', {
        reason: 'query_param',
        source: 'mobile_embed',
      });
      setShowAnywhereAccessDialog(true);
    }
  }, []);

  const handleAnywhereAccessComplete = useCallback(() => {
    setShowAnywhereAccessDialog(false);
    void loadAgentsRef.current();
    void loadChatsRef.current(CHAT_FETCH_LIMIT, { reset: true });
    void loadTasksRef.current();
    // Notify mobile WebView of completion
    if (typeof window !== 'undefined' && (window as any).ReactNativeWebView?.postMessage) {
      (window as any).ReactNativeWebView.postMessage(
        JSON.stringify({ type: 'anywhereAccessComplete' })
      );
    }
  }, []);

  // Handle encryption key mismatch - clear keys and trigger re-auth
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleRemoteSessionAuthRequired = (event: Event) => {
      const detail = (event as CustomEvent)?.detail || {};
      const reason = detail.reason as string | undefined;

      // For encryption key errors, check if the key actually exists in IndexedDB
      // This avoids false positives from transient errors and properly detects missing keys
      if (reason === 'no_encryption_key') {
        void hasEncryptionKey().then(keyExists => {
          if (keyExists) {
            // Key exists in IndexedDB - this was a transient error, ignore
            console.log(
              '[AppPortalHomePage] Encryption key exists in IndexedDB, ignoring transient error'
            );
            return;
          }

          // Key is actually missing - need to re-authenticate
          console.warn('[AppPortalHomePage] Encryption key missing from IndexedDB, showing setup');
          trackEvent('anywhere_access_dialog_open_click', {
            reason: 'missing_encryption_key',
            source: 'remote_session_auth_required',
          });
          clearRemoteSession();
          setShowAnywhereAccessDialog(true);
        });
        return;
      }

      // For explicit auth-related reasons (not encryption key issues), clear keys and show setup
      // Known auth reasons that require re-authentication
      const authReasons = new Set([
        'challenge_required',
        'signing_key_missing',
        'signature_required',
        'invalid_session',
        'missing_session',
        'encryption_required',
      ]);

      if (reason && authReasons.has(reason)) {
        console.log(
          '[AppPortalHomePage] Remote session auth required - clearing keys and showing setup:',
          reason
        );
        clearRemoteSession();
        void clearEncryptionKey().catch(err => {
          console.warn('[AppPortalHomePage] Failed to clear encryption key:', err);
        });
        trackEvent('anywhere_access_dialog_open_click', {
          reason,
          source: 'remote_session_auth_required',
        });
        setShowAnywhereAccessDialog(true);
      } else {
        // Unknown or missing reason - log but don't clear to be safe
        console.warn(
          '[AppPortalHomePage] remoteSessionAuthRequired event with unknown reason, ignoring:',
          reason
        );
      }
    };

    window.addEventListener('remoteSessionAuthRequired', handleRemoteSessionAuthRequired);
    return () => {
      window.removeEventListener('remoteSessionAuthRequired', handleRemoteSessionAuthRequired);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleOAuthCallback = async () => {
      // Prevent concurrent processing (e.g., React StrictMode double-invoke)
      if (oauthProcessingRef.current) {
        return;
      }

      const params = new URLSearchParams(window.location.search);

      // Check for Apple OAuth callback first
      const appleIdToken = params.get('apple_id_token');
      const appleCode = params.get('apple_code');
      const appleFirstName = params.get('apple_first_name');
      const appleLastName = params.get('apple_last_name');
      const appleError = params.get('apple_error');

      // Google OAuth params
      const code = params.get('code');
      const state = params.get('state');
      const googleError = params.get('error');

      // Handle Apple error
      if (appleError) {
        console.error('🍎 [OAuth] Apple Sign In error:', appleError);
        setAuthError(t('webApp.appPortal.errors.appleSignInFailed'));
        navigate('/', { replace: true });
        return;
      }

      // Handle Apple OAuth callback
      if (appleIdToken) {
        oauthProcessingRef.current = true;
        try {
          const appleState = params.get('state');
          const isNativeFlow = typeof appleState === 'string' && appleState.includes('::native::');
          const savedState = consumeOAuthState();

          if (!isNativeFlow && savedState && savedState !== appleState) {
            console.error('🍎 [OAuth] Invalid Apple OAuth state');
            setAuthError(t('webApp.appPortal.errors.invalidOauthState'));
            oauthProcessingRef.current = false;
            navigate('/', { replace: true });
            return;
          }

          const response = await fetch(`${API_BASE_URL}/users/create-with-oauth`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              provider: 'apple',
              identityToken: appleIdToken,
              authorizationCode: appleCode || undefined,
              redirectUri: 'https://app.aglit.ai/auth/apple/callback',
              firstName: appleFirstName || undefined,
              lastName: appleLastName || undefined,
            }),
          });

          if (!response.ok) {
            const message = await response.text();
            setAuthError(message || t('webApp.appPortal.errors.appleSignInFailed'));
            oauthProcessingRef.current = false;
            return;
          }

          const data = await response.json();

          if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
            alert(data.seatWarning);
          }

          if (data.sessionId && typeof window !== 'undefined') {
            ensureHostSessionCookies({
              sessionId: data.sessionId,
              csrfToken: data.csrfToken,
              accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
              refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
              accessTokenExpiresAt:
                typeof data.accessTokenExpiresAt === 'string' ? data.accessTokenExpiresAt : null,
            });
          }

          // Clear URL params now that OAuth is complete - this prevents re-processing
          // IMPORTANT: Must be done AFTER fetch completes, not before, to avoid race condition
          window.history.replaceState({}, '', '/');

          await checkAuth();
          oauthProcessingRef.current = false;
          return;
        } catch (error) {
          console.error('🍎 [OAuth] Apple callback error:', error);
          setAuthError(t('webApp.appPortal.errors.appleSignInFailed'));
          oauthProcessingRef.current = false;
          return;
        }
      }

      // Handle Google OAuth callback
      if (googleError && typeof state === 'string' && state.includes('::native::')) {
        const deepLinkParams = new URLSearchParams({
          error: googleError,
          state,
        });
        window.location.replace(
          `${APP_PROTOCOL_PREFIX}oauth/google/callback?${deepLinkParams.toString()}`
        );
        return;
      }

      const xOauthToken = params.get('oauth_token')?.trim();
      const xOauthVerifier = params.get('oauth_verifier')?.trim();
      const xDenied = params.get('denied');
      if (xDenied || (xOauthToken && xOauthVerifier)) {
        oauthProcessingRef.current = true;

        try {
          if (xDenied) {
            setAuthError(t('webApp.appPortal.errors.signInGeneric'));
            oauthProcessingRef.current = false;
            return;
          }

          if (!xOauthToken || !xOauthVerifier) {
            setAuthError(t('webApp.appPortal.errors.signInGeneric'));
            oauthProcessingRef.current = false;
            return;
          }

          const oauthTokenSecret = consumeXRequestTokenSecret(xOauthToken);
          if (!oauthTokenSecret) {
            setAuthError(t('webApp.appPortal.errors.signInGeneric'));
            oauthProcessingRef.current = false;
            return;
          }

          const oauthRequest: CreateUserWithOAuthRequest = {
            provider: 'x',
            oauthToken: xOauthToken,
            oauthVerifier: xOauthVerifier,
            oauthTokenSecret,
          };

          const response = await fetch(`${API_BASE_URL}/users/create-with-oauth`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify(oauthRequest),
          });

          if (!response.ok) {
            const message = await response.text();
            setAuthError(message || t('webApp.appPortal.errors.signInGeneric'));
            oauthProcessingRef.current = false;
            return;
          }

          const data = await response.json();

          if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
            alert(data.seatWarning);
          }

          if (data.sessionId && typeof window !== 'undefined') {
            const isAppHost = window.location.hostname === 'app.aglit.ai';
            try {
              const syncPayload = {
                sessionId: data.sessionId,
                csrfToken: data.csrfToken,
                accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
                refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
                accessTokenExpiresAt:
                  typeof data.accessTokenExpiresAt === 'string' ? data.accessTokenExpiresAt : null,
              };

              if (isAppHost) {
                ensureHostSessionCookies(syncPayload);
              }

              await fetch(
                isAppHost ? USER_SESSION_SYNC_PATH : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'include',
                  body: JSON.stringify(syncPayload),
                }
              );
            } catch (syncError) {
              console.warn('Failed to sync session cookie:', syncError);
            }
          }

          window.history.replaceState({}, '', '/');
          setAuthError(null);
          await checkAuth();
          oauthProcessingRef.current = false;
          return;
        } catch (error) {
          console.error('X OAuth callback error:', error);
          setAuthError(t('webApp.appPortal.errors.signInGeneric'));
          oauthProcessingRef.current = false;
          return;
        }
      }

      if (!code || !state) {
        return;
      }

      oauthProcessingRef.current = true;

      try {

        const isNativeFlow = typeof state === 'string' && state.includes('::native::');
        const savedState = consumeOAuthState();

        if (!isNativeFlow && savedState && savedState !== state) {
          setAuthError(t('webApp.appPortal.errors.invalidOauthState'));
          oauthProcessingRef.current = false;
          return;
        }

        if (isNativeFlow) {
          const deepLinkParams = new URLSearchParams({
            code,
            state,
          });
          window.location.replace(
            `${APP_PROTOCOL_PREFIX}oauth/google/callback?${deepLinkParams.toString()}`
          );
          oauthProcessingRef.current = false;
          return;
        }

        const redirectUri = getOAuthRedirectUri();

        const oauthRequest: CreateUserWithOAuthRequest = {
          provider: 'google',
          authorizationCode: code,
          redirectUri,
        };

        const response = await fetch(`${API_BASE_URL}/users/create-with-oauth`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(oauthRequest),
        });

        if (!response.ok) {
          const message = await response.text();
          setAuthError(message || t('webApp.appPortal.errors.googleSignInFailed'));
          oauthProcessingRef.current = false;
          return;
        }

        const data = await response.json();

        if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
          alert(data.seatWarning);
        }

        // Cookies are already set by the backend via Set-Cookie headers with credentials: 'include'
        // No need to manually set them here - HttpOnly cookies cannot be set via document.cookie anyway

        if (data.sessionId && typeof window !== 'undefined') {
          const isAppHost = window.location.hostname === 'app.aglit.ai';
          try {
            const syncPayload = {
              sessionId: data.sessionId,
              csrfToken: data.csrfToken,
              accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
              refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
              accessTokenExpiresAt:
                typeof data.accessTokenExpiresAt === 'string' ? data.accessTokenExpiresAt : null,
            };

            if (isAppHost) {
              ensureHostSessionCookies(syncPayload);
            }

            // Sync session to chat subdomain if needed
            await fetch(
              isAppHost ? USER_SESSION_SYNC_PATH : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify(syncPayload),
              }
            );
          } catch (syncError) {
            console.warn('Failed to sync session cookie:', syncError);
          }
        }

        // Clear URL params now that OAuth is complete - this prevents re-processing
        // IMPORTANT: Must be done AFTER fetch completes, not before, to avoid race condition
        // where useAuth's checkAuth() runs and gets 401 before cookies are set
        window.history.replaceState({}, '', '/');

        setAuthError(null);
        await checkAuth();
        oauthProcessingRef.current = false;
      } catch (error) {
        console.error('OAuth callback error:', error);
        setAuthError(t('webApp.appPortal.errors.signInGeneric'));
        oauthProcessingRef.current = false;
      }
    };

    void handleOAuthCallback();
  }, [checkAuth, navigate, t]);

  useEffect(() => {
    if (!user) {
      setHasRemoteAccess(false);
      return;
    }

    const verifyRemoteAccess = async () => {
      try {
        await fetchRemoteSessionJson('/remote-access/user/api/agents', { method: 'GET' });
        setHasRemoteAccess(true);
      } catch (error) {
        console.warn('Remote access check failed:', error);
        setHasRemoteAccess(Boolean(user));
      }
    };

    void verifyRemoteAccess();
  }, [user]);

  const shouldHideContent = !authLoading && !user;

  const handleGoogleSignIn = useCallback(() => {
    setIsSigningIn(true);
    setSigningInProvider('google');
    trackEvent('login_click', {
      provider: 'google',
      surface: 'app_portal_account_drawer',
    });
    signIn();
  }, [signIn]);

  const handleXSignIn = useCallback(() => {
    setIsSigningIn(true);
    setSigningInProvider('x');
    trackEvent('login_click', {
      provider: 'x',
      surface: 'app_portal_account_drawer',
    });
    void signInWithX().catch(error => {
      console.error('X sign-in failed:', error);
      setIsSigningIn(false);
      setSigningInProvider(null);
    });
  }, [signInWithX]);

  const handleAppleSignIn = useCallback(() => {
    setIsSigningIn(true);
    setSigningInProvider('apple');
    trackEvent('login_click', {
      provider: 'apple',
      surface: 'app_portal_account_drawer',
    });
    signInWithApple();
  }, [signInWithApple]);

  const handleSignOut = useCallback(async () => {
    trackEvent('sign_out_click', {
      surface: 'account_drawer',
    });
    await signOut();
    setShowAccountDrawer(false);
    setShowNavDrawer(false);
  }, [signOut]);

  const handleDeleteAccount = useCallback(async () => {
    if (!user) {
      alert(t('settings.signInRequiredToDelete'));
      return;
    }
    if (isDeletingAccount) {
      return;
    }

    trackEvent('delete_account_click', {
      surface: 'account_drawer',
    });
    const confirmed = window.confirm(t('webApp.appPortal.deleteAccountConfirm'));

    if (!confirmed) {
      trackEvent('delete_account_cancelled', {
        surface: 'account_drawer',
      });
      return;
    }

    setIsDeletingAccount(true);
    try {
      const response = await fetch(`${API_BASE_URL}/users/me/delete-account`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ reason: 'web-app-request' }),
      });

      const contentType = response.headers.get('content-type') || '';
      let message = t('webApp.appPortal.deleteAccountSuccess');

      if (contentType.includes('application/json')) {
        const data = await response.json();
        if (typeof data?.message === 'string' && data.message.trim().length > 0) {
          message = data.message;
        }
        if (!response.ok) {
          throw new Error(data?.error || message);
        }
      } else {
        const text = await response.text();
        if (text) {
          message = text;
        }
        if (!response.ok) {
          throw new Error(message || `HTTP ${response.status}`);
        }
      }

      alert(message);
      trackEvent('delete_account_success', {
        surface: 'account_drawer',
      });
      await signOut();
      setShowAccountDrawer(false);
      setShowNavDrawer(false);
    } catch (error) {
      console.error('Failed to delete account:', error);
      trackEvent('delete_account_failed', {
        surface: 'account_drawer',
      });
      alert(
        error instanceof Error
          ? `${t('webApp.appPortal.deleteAccountFailedPrefix')}: ${error.message}`
          : t('webApp.appPortal.deleteAccountFailed')
      );
    } finally {
      setIsDeletingAccount(false);
    }
  }, [user, isDeletingAccount, signOut, t]);

  // Load provider settings and models from desktop API
  const loadProviderSettings = useCallback(async () => {
    if (!user) {
      setSelectedProvider(null);
      setModelName('');
      setVisionProvider(null);
      setVisionModelName('');
      return;
    }

    setProviderSettingsLoading(true);
    setProviderSettingsError(null);

    try {
      const fetchOptions = {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include' as RequestCredentials,
      };

      // Fetch settings and models in parallel
      const [settingsResponse, modelsResponse] = await Promise.all([
        fetch(`${API_BASE_URL}/users/me/provider-settings`, fetchOptions),
        fetch(`${API_BASE_URL}/users/me/provider-models`, fetchOptions),
      ]);

      if (!settingsResponse.ok) {
        if (settingsResponse.status === 404 || settingsResponse.status >= 500) {
          // Desktop unreachable - show message but don't block
          setProviderSettingsError(t('webApp.appPortal.errors.desktopNotReachableSettings'));
          return;
        }
        throw new Error(`HTTP ${settingsResponse.status}`);
      }

      const settingsData = await settingsResponse.json();
      if (settingsData.success && settingsData.providerSettings) {
        const ps = settingsData.providerSettings;
        setSelectedProvider(ps.chatProvider || null);
        setModelName(ps.chatModel || '');
        setVisionProvider(ps.visionProvider || null);
        setVisionModelName(ps.visionModel || '');
      }

      // Load models if available
      if (modelsResponse.ok) {
        const modelsData = await modelsResponse.json();
        if (modelsData.success && modelsData.models) {
          setProviderModels(modelsData.models);
        }
      }
    } catch (error) {
      console.warn('Failed to load provider settings:', error);
      setProviderSettingsError(t('webApp.appPortal.errors.unableLoadSettings'));
    } finally {
      setProviderSettingsLoading(false);
    }
  }, [t, user]);

  // Save provider settings to desktop API
  const saveProviderSettings = useCallback(
    async (settings: {
      chatProvider?: Provider | null;
      chatModel?: string;
      visionProvider?: Provider | null;
      visionModel?: string;
    }) => {
      try {
        // Build providerSettings with current state merged with updates
        const providerSettings = {
          chatProvider:
            settings.chatProvider !== undefined ? settings.chatProvider : selectedProvider,
          chatModel: settings.chatModel !== undefined ? settings.chatModel : modelName,
          visionProvider:
            settings.visionProvider !== undefined ? settings.visionProvider : visionProvider,
          visionModel: settings.visionModel !== undefined ? settings.visionModel : visionModelName,
        };

        const response = await fetch(`${API_BASE_URL}/users/me/provider-settings`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ providerSettings }),
        });

        if (!response.ok) {
          console.warn('Failed to save provider settings:', response.status);
          return false;
        }

        const data = await response.json();
        return data.success === true;
      } catch (error) {
        console.warn('Failed to save provider settings:', error);
        return false;
      }
    },
    [selectedProvider, modelName, visionProvider, visionModelName]
  );

  // Chat provider handlers
  const handleProviderSelect = useCallback(
    async (provider: Provider) => {
      setSelectedProvider(provider);
      setShowProviderDropdown(false);
      setModelName(''); // Clear model when provider changes
      const saved = await saveProviderSettings({ chatProvider: provider, chatModel: '' });
      trackEvent('provider_setting_change', {
        setting: 'chat_provider',
        value: provider,
        saved,
      });
    },
    [saveProviderSettings]
  );

  const handleModelSelect = useCallback(
    async (modelId: string) => {
      setModelName(modelId);
      setShowModelDropdown(false);
      const saved = await saveProviderSettings({ chatModel: modelId });
      trackEvent('provider_setting_change', {
        setting: 'chat_model',
        value: modelId,
        saved,
      });
    },
    [saveProviderSettings]
  );

  // Vision provider handlers
  const handleVisionProviderSelect = useCallback(
    async (provider: Provider) => {
      setVisionProvider(provider);
      setShowVisionProviderDropdown(false);
      setVisionModelName(''); // Clear model when provider changes
      const saved = await saveProviderSettings({ visionProvider: provider, visionModel: '' });
      trackEvent('provider_setting_change', {
        setting: 'vision_provider',
        value: provider,
        saved,
      });
    },
    [saveProviderSettings]
  );

  const handleVisionModelSelect = useCallback(
    async (modelId: string) => {
      setVisionModelName(modelId);
      setShowVisionModelDropdown(false);
      const saved = await saveProviderSettings({ visionModel: modelId });
      trackEvent('provider_setting_change', {
        setting: 'vision_model',
        value: modelId,
        saved,
      });
    },
    [saveProviderSettings]
  );

  const openNavDrawer = useCallback((source: string) => {
    trackEvent('nav_drawer_open_click', { source });
    setShowNavDrawer(true);
  }, []);

  const openAccountDrawer = useCallback((source: string) => {
    trackEvent('account_drawer_open_click', { source });
    setShowAccountDrawer(true);
  }, []);

  // Get models for selected providers
  const chatModels = selectedProvider ? providerModels[selectedProvider] || [] : [];
  const visionModels = visionProvider
    ? (providerModels[visionProvider] || []).filter(m => m.supportsVision)
    : [];

  // Load provider settings when account drawer opens
  useEffect(() => {
    if (showAccountDrawer && user) {
      void loadProviderSettings();
    }
  }, [showAccountDrawer, user, loadProviderSettings]);

  const handleDesktopDownloadFor = useCallback(async (platform: DesktopPlatform) => {
    trackEvent('download_click', {
      platform,
      surface: 'app_portal_banner',
      asset_type: 'desktop_app',
    });

    const { releaseApiUrl, releasePageUrl, assetExtensions } = getDesktopReleaseTargetFor(platform);
    try {
      const response = await fetch(releaseApiUrl);
      const release = await response.json();
      const asset = findReleaseAsset(release, assetExtensions);

      if (asset?.browser_download_url) {
        const trackedUrl = buildTrackedExternalUrl(asset.browser_download_url, {
          campaign: 'desktop_download',
          content: `app_portal_${platform}`,
        });
        trackLinkClick('download_navigate', trackedUrl, {
          platform,
          source: 'github_release_asset',
        });
        window.location.href = trackedUrl;
      } else {
        const trackedUrl = buildTrackedExternalUrl(releasePageUrl, {
          campaign: 'desktop_download',
          content: `app_portal_fallback_${platform}`,
        });
        trackLinkClick('download_navigate', trackedUrl, {
          platform,
          source: 'release_page_fallback',
        });
        window.open(trackedUrl, '_blank', 'noopener');
      }
    } catch (error) {
      console.error('Desktop download lookup failed', error);
      const trackedUrl = buildTrackedExternalUrl(releasePageUrl, {
        campaign: 'desktop_download',
        content: `app_portal_error_fallback_${platform}`,
      });
      trackLinkClick('download_navigate', trackedUrl, {
        platform,
        source: 'release_page_error_fallback',
      });
      window.open(trackedUrl, '_blank', 'noopener');
    }
  }, []);

  const iosDownloadUrl = useMemo(
    () =>
      buildTrackedExternalUrl('https://apps.apple.com/us/app/aglit-ai/id6754395814', {
        campaign: 'mobile_download',
        content: 'app_portal_ios',
      }),
    []
  );

  const androidDownloadUrl = useMemo(
    () =>
      buildTrackedExternalUrl('https://play.google.com/store/apps/details?id=ai.aglit.mobile', {
        campaign: 'mobile_download',
        content: 'app_portal_android',
      }),
    []
  );

  const renderNavDrawer = () => {
    if (!showNavDrawer) {
      return null;
    }

    return (
      <>
        <div
          className="fixed inset-0 z-[70] bg-slate-950/70 backdrop-blur-sm transition-opacity"
          onClick={() => setShowNavDrawer(false)}
        />
        <div className="fixed inset-y-0 left-0 z-[75] flex w-full max-w-md flex-col overflow-hidden border-r border-slate-700/40 bg-slate-950/95 shadow-[0_0_60px_rgba(15,23,42,0.65)]">
          <div className="flex items-start justify-between border-slate-800/60 px-6 pb-6 pt-8">
            <div>
              <p className="text-sm font-semibold uppercase tracking-[0.32em] text-slate-400">
                {t('common.nav.chat')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowNavDrawer(false)}
              className="rounded-xl border border-slate-700/60 bg-slate-900/80 p-2 text-slate-400 transition hover:border-slate-600 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-6 pb-16 pt-6">
            <section className="space-y-4">
              <header className="flex items-center justify-between gap-3">
                <div>
                  {displayedChatTotal > 0 ? (
                    <p className="mt-1 text-xs text-slate-500">
                      {t('webApp.appPortal.totalCount', { count: displayedChatTotal })}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    trackEvent('chat_history_refresh_click', {
                      surface: 'nav_drawer',
                      limit: chatFetchLimit,
                    });
                    void loadChats(chatFetchLimit);
                  }}
                  disabled={chatsLoading || isLoadingMoreChats}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                    chatsLoading || isLoadingMoreChats
                      ? 'cursor-not-allowed border-slate-700/60 text-slate-600'
                      : 'border-sky-400/30 text-sky-200 hover:border-sky-400/50 hover:text-white'
                  }`}
                >
                  {t('common.action.refresh')}
                </button>
              </header>

              {chatsLoading ? (
                <div className="flex items-center gap-3 rounded-2xl border border-slate-800/60 bg-slate-900/70 px-4 py-6 text-slate-300">
                  <MessageSquare className="h-4 w-4 animate-pulse text-sky-300" />
                  <span className="text-sm">{t('webApp.loadingConversations')}</span>
                </div>
              ) : chatsError ? (
                chatsError === DEVICE_SETUP_REQUIRED ? (
                  <div className="rounded-2xl border border-amber-400/30 bg-amber-500/10 px-4 py-6">
                    <AnywhereAccessHint
                      onOpenDialog={() => {
                        trackEvent('anywhere_access_dialog_open_click', {
                          reason: 'chat_history_hint',
                          source: 'nav_drawer',
                        });
                        setShowAnywhereAccessDialog(true);
                      }}
                      className="text-amber-100"
                    >
                      {t('webApp.sidebar.finishVerification')}
                    </AnywhereAccessHint>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-6 text-sm text-red-200">
                    {chatsError}
                  </div>
                )
              ) : chats.length === 0 ? (
                <div className="rounded-2xl border border-slate-800/60 bg-slate-900/60 px-4 py-6 text-sm text-slate-400">
                  {t('webApp.appPortal.noConversationsYet')}
                </div>
              ) : (
                <>
                  <div className="space-y-3">
                    {paginatedChats.map(conversation => {
                      // Check if this conversation has an active session
                      const activeSession = activeSessions.get(conversation.id);
                      const isActive = !!activeSession;
                      const hasError = activeSession?.hasErrors;
                      const needsAttention = activeSession?.hasPendingApproval;

                      return (
                        <button
                          key={conversation.id}
                          type="button"
                          onClick={() => {
                            setShowNavDrawer(false);
                            openConversationChat(conversation);
                          }}
                          className="group flex w-full items-start gap-4 rounded-2xl border border-slate-800/60 bg-slate-900/60 px-4 py-4 text-left transition hover:border-sky-400/30 hover:bg-slate-900"
                        >
                          <div
                            className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                              hasError
                                ? 'bg-red-500/15 text-red-400'
                                : needsAttention
                                  ? 'bg-amber-500/15 text-amber-400'
                                  : isActive
                                    ? 'bg-emerald-500/15 text-emerald-400'
                                    : 'bg-sky-500/10 text-sky-300 group-hover:bg-sky-500/20'
                            }`}
                          >
                            {isActive ? (
                              <span className="flex items-center gap-0.5">
                                <span
                                  className={`h-1.5 w-1.5 animate-bounce rounded-full ${hasError ? 'bg-red-400' : needsAttention ? 'bg-amber-400' : 'bg-emerald-400'}`}
                                  style={{ animationDelay: '0ms' }}
                                />
                                <span
                                  className={`h-1.5 w-1.5 animate-bounce rounded-full ${hasError ? 'bg-red-400' : needsAttention ? 'bg-amber-400' : 'bg-emerald-400'}`}
                                  style={{ animationDelay: '150ms' }}
                                />
                                <span
                                  className={`h-1.5 w-1.5 animate-bounce rounded-full ${hasError ? 'bg-red-400' : needsAttention ? 'bg-amber-400' : 'bg-emerald-400'}`}
                                  style={{ animationDelay: '300ms' }}
                                />
                              </span>
                            ) : (
                              <MessageSquare className="h-4 w-4" />
                            )}
                          </div>
                          <div className="flex-1">
                            <p className="text-sm font-semibold text-slate-100">
                              {stripPastedTags(conversation.title ?? '') ||
                                conversation.agentName ||
                                t('webApp.sidebar.untitled')}
                            </p>
                            {conversation.preview ? (
                              <p className="mt-0.5 line-clamp-2 text-sm text-slate-400">
                                {stripPastedTags(conversation.preview)}
                              </p>
                            ) : null}
                            <p className="mt-1 text-xs text-slate-500">
                              {conversation.agentName} •{' '}
                              {formatRelativeTime(conversation.lastActivity)}
                            </p>
                          </div>
                          <ArrowRight className="mt-1 h-4 w-4 text-slate-500 transition group-hover:text-sky-300" />
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-6 flex flex-col gap-3 rounded-2xl border border-slate-800/60 bg-slate-900/60 px-4 py-3 text-xs text-slate-400 md:flex-row md:items-center md:justify-between">
                    <span className="text-slate-500">
                      {t('webApp.appPortal.showingChatsRange', {
                        start: chatRangeStart,
                        end: chatRangeEnd,
                        total: displayedChatTotal,
                      })}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleChatPrev}
                        disabled={isOnFirstChatPage}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                          isOnFirstChatPage
                            ? 'cursor-not-allowed border-slate-700/60 text-slate-600'
                            : 'border-sky-400/30 text-sky-200 hover:border-sky-400/50 hover:text-white'
                        }`}
                      >
                        {t('common.action.back')}
                      </button>
                      <button
                        type="button"
                        onClick={handleChatNext}
                        disabled={isOnLastChatPage || isLoadingMoreChats}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                          isOnLastChatPage || isLoadingMoreChats
                            ? 'cursor-not-allowed border-slate-700/60 text-slate-600'
                            : 'border-sky-400/30 text-sky-200 hover:border-sky-400/50 hover:text-white'
                        }`}
                      >
                        {t('common.action.next')}
                      </button>
                      {isLoadingMoreChats ? (
                        <span className="text-[11px] font-medium text-sky-200">
                          {t('common.status.loading')}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </>
              )}
            </section>
          </div>
        </div>
      </>
    );
  };

  const renderAccountDrawer = () => {
    if (!showAccountDrawer) {
      return null;
    }

    return (
      <>
        <div
          className="fixed inset-0 z-[70] bg-slate-950/70 backdrop-blur-sm transition-opacity"
          onClick={() => setShowAccountDrawer(false)}
        />
        <div className="fixed inset-y-0 right-0 z-[75] flex w-full max-w-md flex-col overflow-hidden border-l border-slate-700/40 bg-slate-950/95 shadow-[0_0_60px_rgba(15,23,42,0.65)]">
          <div className="flex items-start justify-between border-b border-slate-800/60 px-4 pb-4 pt-6">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs font-semibold uppercase tracking-[0.32em] text-slate-500">
                {t('common.nav.profile')}
              </p>
              <h2 className="truncate text-lg font-semibold text-slate-100">
                {user?.email ? user.email : t('common.auth.notSignedIn')}
              </h2>
              {!user && (
                <p className="text-sm text-slate-400">{t('webApp.appPortal.signInHint')}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowAccountDrawer(false)}
              className="rounded-lg border border-slate-700/60 bg-slate-900/80 p-1.5 text-slate-400 transition hover:border-slate-600 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-4 pb-12 pt-4">
            {user ? (
              <div className="space-y-4">
                <div className="rounded-2xl border border-slate-600/40 bg-slate-900/60 p-4">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-full border border-sky-400/35 bg-sky-500/20 text-xs font-semibold uppercase text-sky-100">
                      {userInitials}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
                        {t('common.auth.signIn')}
                      </p>
                      <p className="truncate text-sm font-medium text-slate-100">
                        {user.email ?? t('common.auth.signInWithGoogle')}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-600/40 bg-slate-900/60 p-4">
                  <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
                    {t('webApp.appPortal.community')}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {SOCIAL_LINKS.map(link => (
                      <a
                        key={link.key}
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded-full border border-sky-400/30 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-100 transition hover:border-sky-400/60 hover:bg-sky-500/20"
                      >
                        {link.label}
                      </a>
                    ))}
                  </div>
                </div>

                {/* Provider API Settings */}
                <div className="space-y-3 rounded-2xl border border-slate-700/60 bg-slate-900/70 p-4">
                  <div className="flex items-center gap-2">
                    <Settings className="h-4 w-4 text-sky-400" />
                    <h3 className="text-sm font-semibold text-slate-100">
                      {t('webApp.providerApi')}
                    </h3>
                    {providerSettingsLoading && (
                      <span className="text-xs text-slate-500">{t('common.status.loading')}</span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400">
                    {t('webApp.appPortal.providerDescription')}
                  </p>

                  {/* Error message when desktop is unreachable */}
                  {providerSettingsError && (
                    <p className="text-xs text-amber-400/80">{providerSettingsError}</p>
                  )}

                  {/* Chat AI Section */}
                  <p className="mt-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {t('settings.chatAi')}
                  </p>

                  {/* Chat Provider Dropdown */}
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-slate-300">
                      {t('webApp.provider')}
                    </label>
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setShowProviderDropdown(!showProviderDropdown)}
                        disabled={providerSettingsLoading}
                        className="flex w-full items-center justify-between rounded-xl border border-slate-600/60 bg-slate-800/60 px-4 py-2.5 text-sm text-slate-200 transition hover:border-slate-500/60 disabled:opacity-50"
                      >
                        <span className="flex items-center gap-2">
                          {selectedProvider && (
                            <img
                              src={PROVIDER_ICONS[selectedProvider]}
                              alt={providerDisplayLabel(selectedProvider)}
                              className="h-5 w-5 rounded"
                            />
                          )}
                          {selectedProvider
                            ? providerDisplayLabel(selectedProvider)
                            : t('webApp.appPortal.selectProvider')}
                        </span>
                        <ChevronDown
                          className={`h-4 w-4 text-slate-400 transition ${showProviderDropdown ? 'rotate-180' : ''}`}
                        />
                      </button>
                      {showProviderDropdown && (
                        <div className="absolute left-0 right-0 top-full z-10 mt-1 rounded-xl border border-slate-600/60 bg-slate-800 py-1 shadow-lg">
                          {PROVIDER_OPTIONS.map(provider => (
                            <button
                              key={provider}
                              type="button"
                              onClick={() => handleProviderSelect(provider)}
                              className="flex w-full items-center justify-between px-4 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                            >
                              <span className="flex items-center gap-2">
                                <img
                                  src={PROVIDER_ICONS[provider]}
                                  alt={providerDisplayLabel(provider)}
                                  className="h-5 w-5 rounded"
                                />
                                {providerDisplayLabel(provider)}
                              </span>
                              {selectedProvider === provider && (
                                <Check className="h-4 w-4 text-sky-400" />
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Chat Model Dropdown */}
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-slate-300">
                      {t('webApp.model')}
                    </label>
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setShowModelDropdown(!showModelDropdown)}
                        disabled={providerSettingsLoading || !selectedProvider}
                        className="flex w-full items-center justify-between rounded-xl border border-slate-600/60 bg-slate-800/60 px-4 py-2.5 text-sm text-slate-200 transition hover:border-slate-500/60 disabled:opacity-50"
                      >
                        <span>
                          {modelName
                            ? chatModels.find(m => m.id === modelName)?.name || modelName
                            : t('webApp.appPortal.selectModel')}
                        </span>
                        <ChevronDown
                          className={`h-4 w-4 text-slate-400 transition ${showModelDropdown ? 'rotate-180' : ''}`}
                        />
                      </button>
                      {showModelDropdown && chatModels.length > 0 && (
                        <div className="absolute left-0 right-0 top-full z-10 mt-1 max-h-48 overflow-y-auto rounded-xl border border-slate-600/60 bg-slate-800 py-1 shadow-lg">
                          {chatModels.map(model => (
                            <button
                              key={model.id}
                              type="button"
                              onClick={() => handleModelSelect(model.id)}
                              className="flex w-full items-center justify-between px-4 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                            >
                              <span>{model.name}</span>
                              {modelName === model.id && <Check className="h-4 w-4 text-sky-400" />}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Vision AI Section */}
                  <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {t('settings.visionAi')}
                  </p>

                  {/* Vision Provider Dropdown */}
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-slate-300">
                      {t('webApp.provider')}
                    </label>
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setShowVisionProviderDropdown(!showVisionProviderDropdown)}
                        disabled={providerSettingsLoading}
                        className="flex w-full items-center justify-between rounded-xl border border-slate-600/60 bg-slate-800/60 px-4 py-2.5 text-sm text-slate-200 transition hover:border-slate-500/60 disabled:opacity-50"
                      >
                        <span className="flex items-center gap-2">
                          {visionProvider && (
                            <img
                              src={PROVIDER_ICONS[visionProvider]}
                              alt={providerDisplayLabel(visionProvider)}
                              className="h-5 w-5 rounded"
                            />
                          )}
                          {visionProvider
                            ? providerDisplayLabel(visionProvider)
                            : t('webApp.appPortal.selectProvider')}
                        </span>
                        <ChevronDown
                          className={`h-4 w-4 text-slate-400 transition ${showVisionProviderDropdown ? 'rotate-180' : ''}`}
                        />
                      </button>
                      {showVisionProviderDropdown && (
                        <div className="absolute left-0 right-0 top-full z-10 mt-1 rounded-xl border border-slate-600/60 bg-slate-800 py-1 shadow-lg">
                          {PROVIDER_OPTIONS.map(provider => (
                            <button
                              key={provider}
                              type="button"
                              onClick={() => handleVisionProviderSelect(provider)}
                              className="flex w-full items-center justify-between px-4 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                            >
                              <span className="flex items-center gap-2">
                                <img
                                  src={PROVIDER_ICONS[provider]}
                                  alt={providerDisplayLabel(provider)}
                                  className="h-5 w-5 rounded"
                                />
                                {providerDisplayLabel(provider)}
                              </span>
                              {visionProvider === provider && (
                                <Check className="h-4 w-4 text-sky-400" />
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Vision Model Dropdown */}
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-slate-300">
                      {t('webApp.model')}
                    </label>
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setShowVisionModelDropdown(!showVisionModelDropdown)}
                        disabled={providerSettingsLoading || !visionProvider}
                        className="flex w-full items-center justify-between rounded-xl border border-slate-600/60 bg-slate-800/60 px-4 py-2.5 text-sm text-slate-200 transition hover:border-slate-500/60 disabled:opacity-50"
                      >
                        <span>
                          {visionModelName
                            ? visionModels.find(m => m.id === visionModelName)?.name ||
                              visionModelName
                            : t('webApp.appPortal.selectModel')}
                        </span>
                        <ChevronDown
                          className={`h-4 w-4 text-slate-400 transition ${showVisionModelDropdown ? 'rotate-180' : ''}`}
                        />
                      </button>
                      {showVisionModelDropdown && visionModels.length > 0 && (
                        <div className="absolute left-0 right-0 top-full z-10 mt-1 max-h-48 overflow-y-auto rounded-xl border border-slate-600/60 bg-slate-800 py-1 shadow-lg">
                          {visionModels.map(model => (
                            <button
                              key={model.id}
                              type="button"
                              onClick={() => handleVisionModelSelect(model.id)}
                              className="flex w-full items-center justify-between px-4 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                            >
                              <span>{model.name}</span>
                              {visionModelName === model.id && (
                                <Check className="h-4 w-4 text-sky-400" />
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Language Section */}
                <div className="space-y-3 rounded-2xl border border-slate-600/40 bg-slate-900/60 p-4">
                  <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-sky-400" />
                    <h3 className="text-sm font-semibold text-slate-100">
                      {t('settings.language')}
                    </h3>
                  </div>
                  <p className="text-xs text-slate-400">{t('settings.languageDescription')}</p>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowLanguageDropdown(!showLanguageDropdown)}
                      className="flex w-full items-center justify-between rounded-xl border border-slate-600/60 bg-slate-800/60 px-4 py-2.5 text-sm text-slate-200 transition hover:border-slate-500/60"
                    >
                      <span>{currentLanguageLabel}</span>
                      <ChevronDown
                        className={`h-4 w-4 text-slate-400 transition ${showLanguageDropdown ? 'rotate-180' : ''}`}
                      />
                    </button>
                    {showLanguageDropdown && (
                      <div className="absolute left-0 right-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-xl border border-slate-600/60 bg-slate-800 py-1 shadow-lg">
                        {/* System Default Option */}
                        <button
                          type="button"
                          onClick={() => handleLanguageChange(SYSTEM_LANGUAGE)}
                          className="flex w-full items-center justify-between px-4 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                        >
                          <span className="flex flex-col items-start">
                            <span>{t('settings.languageSystem')}</span>
                            <span className="text-xs text-slate-400">
                              {t('settings.languageSystemDescription')}
                            </span>
                          </span>
                          {languagePreference === SYSTEM_LANGUAGE && (
                            <Check className="h-4 w-4 text-sky-400" />
                          )}
                        </button>
                        <div className="my-1 border-t border-slate-700/60" />
                        {/* Language Options */}
                        {languageOptions.map(option => (
                          <button
                            key={option.code}
                            type="button"
                            onClick={() => handleLanguageChange(option.code)}
                            className="flex w-full items-center justify-between px-4 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                          >
                            <span className="flex flex-col items-start">
                              <span>{option.nativeName}</span>
                              <span className="text-xs text-slate-400">{option.englishName}</span>
                            </span>
                            {languagePreference === option.code && (
                              <Check className="h-4 w-4 text-sky-400" />
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Data Section */}
                <div className="space-y-3 rounded-2xl border border-slate-600/40 bg-slate-900/60 p-4">
                  <p className="text-sm font-semibold text-slate-100">{t('webApp.data')}</p>
                  <button
                    type="button"
                    onClick={handleDeleteAccount}
                    disabled={isDeletingAccount}
                    className="w-full rounded-xl border border-red-500/30 bg-red-500/20 px-4 py-2.5 text-sm font-semibold text-red-50 transition hover:bg-red-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isDeletingAccount ? t('webApp.deletingAccount') : t('settings.deleteAccount')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {/* Google Sign In Button */}
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountDrawer(false);
                    handleGoogleSignIn();
                  }}
                  disabled={isSigningIn}
                  className="flex w-full items-center justify-center gap-3 rounded-2xl border border-slate-600/40 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSigningIn && signingInProvider === 'google' ? (
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-400 border-t-transparent" />
                  ) : (
                    <svg className="h-5 w-5" viewBox="0 0 24 24">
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
                  )}
                  {isSigningIn && signingInProvider === 'google'
                    ? t('common.status.loading')
                    : t('common.auth.signInWithGoogle')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountDrawer(false);
                    handleAppleSignIn();
                  }}
                  disabled={isSigningIn}
                  className="flex w-full items-center justify-center gap-3 rounded-2xl border border-slate-600/40 bg-black px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-900 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSigningIn && signingInProvider === 'apple' ? (
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  ) : (
                    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
                    </svg>
                  )}
                  {isSigningIn && signingInProvider === 'apple'
                    ? t('common.status.loading')
                    : t('common.auth.signInWithApple')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountDrawer(false);
                    handleXSignIn();
                  }}
                  disabled={isSigningIn}
                  className="flex w-full items-center justify-center gap-3 rounded-2xl border border-zinc-700 bg-black px-5 py-3 text-sm font-semibold text-white transition hover:bg-zinc-900 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSigningIn && signingInProvider === 'x' ? (
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  ) : (
                    <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="currentColor"
                        d="M18.244 2H21l-6.56 7.497L22.157 22h-6.042l-4.73-6.18L5.98 22H3.22l7.016-8.017L2 2h6.195l4.276 5.593L18.244 2zm-2.12 18h1.527L7.37 3.895H5.73L16.124 20z"
                      />
                    </svg>
                  )}
                  {isSigningIn && signingInProvider === 'x'
                    ? t('common.status.loading')
                    : 'Sign in with X'}
                </button>
              </div>
            )}
          </div>

          {/* Fixed Footer with Sign Out */}
          {user && (
            <div className="border-t border-slate-700/40 bg-slate-950/95 px-4 py-4">
              <button
                type="button"
                onClick={handleSignOut}
                className="flex w-full items-center justify-center gap-2 rounded-2xl border border-sky-400/30 bg-sky-500/10 px-4 py-3 text-sm font-semibold text-sky-200 transition hover:border-sky-400/50 hover:bg-sky-500/20 hover:text-sky-100"
              >
                <LogOut className="h-4 w-4" />
                {t('common.action.signOut')}
              </button>
            </div>
          )}
        </div>
      </>
    );
  };

  if (shouldHideContent) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-950">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
        <div className="text-sm text-slate-400">{t('webApp.completingSignIn')}</div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-slate-950 via-slate-900/90 to-slate-950" />
      <div className="pointer-events-none absolute inset-x-0 top-[-30%] h-[480px] bg-[radial-gradient(ellipse_at_center,rgba(56,189,248,0.25),transparent_65%)] opacity-50 blur-3xl" />
      {/* Grid overlay */}
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(rgba(56,189,248,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.03)_1px,transparent_1px)] bg-[size:100px_100px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,#000_70%,transparent_110%)]" />

      <div className="relative z-10 flex h-screen min-h-screen flex-col overflow-hidden">
        <div className="flex flex-col flex-shrink-0">
          {!isMobileEmbed && (
            <div className="relative z-20 border-b border-sky-400/20 bg-sky-500/10">
              <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 text-sky-100 sm:px-6">
                <div className="flex items-center gap-3 text-sm">
                  <Sparkles className="h-4 w-4 text-sky-300" />
                  <span>{t('webApp.appPortal.installAppsBanner')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDesktopDownloadFor('mac')}
                    className="inline-flex h-8 min-w-[140px] items-center justify-center gap-2 rounded-full border border-sky-300/40 bg-sky-400/20 px-3 py-1.5 text-xs font-semibold text-sky-100 transition hover:border-sky-200/60 hover:bg-sky-400/30"
                  >
                    <Apple className="h-4 w-4" />
                    {t('webApp.appPortal.downloadMac')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDesktopDownloadFor('win')}
                    className="inline-flex h-8 min-w-[140px] items-center justify-center gap-2 rounded-full border border-sky-300/40 bg-sky-400/20 px-3 py-1.5 text-xs font-semibold text-sky-100 transition hover:border-sky-200/60 hover:bg-sky-400/30"
                  >
                    <Windows className="h-4 w-4" />
                    {t('webApp.appPortal.downloadWindows')}
                  </button>
                  <a
                    href={iosDownloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      trackEvent('download_click', {
                        platform: 'ios',
                        surface: 'app_portal_banner',
                        asset_type: 'mobile_app',
                      });
                      trackLinkClick('download_navigate', iosDownloadUrl, {
                        platform: 'ios',
                        source: 'app_store',
                      });
                    }}
                    className="inline-flex h-8 min-w-[140px] items-center justify-center gap-2 rounded-full border border-sky-300/40 bg-sky-400/20 px-3 py-1.5 text-xs font-semibold text-sky-100 transition hover:border-sky-200/60 hover:bg-sky-400/30"
                  >
                    <Download className="h-4 w-4" />
                    {t('webApp.appPortal.downloadIos')}
                  </a>
                  <a
                    href={androidDownloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      trackEvent('download_click', {
                        platform: 'android',
                        surface: 'app_portal_banner',
                        asset_type: 'mobile_app',
                      });
                      trackLinkClick('download_navigate', androidDownloadUrl, {
                        platform: 'android',
                        source: 'play_store',
                      });
                    }}
                    className="inline-flex h-8 min-w-[140px] items-center justify-center gap-2 rounded-full border border-sky-300/40 bg-sky-400/20 px-3 py-1.5 text-xs font-semibold text-sky-100 transition hover:border-sky-200/60 hover:bg-sky-400/30"
                  >
                    <Download className="h-4 w-4" />
                    {t('webApp.appPortal.downloadAndroid')}
                  </a>
                </div>
              </div>
            </div>
          )}

          {isMobileEmbed ? (
            <div
              className="fixed inset-x-0 top-0 z-30 flex items-start justify-between px-4"
              style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}
            >
              <button
                type="button"
                onClick={() => openNavDrawer('mobile_header')}
                className="relative flex h-11 w-11 items-center justify-center rounded-2xl border border-sky-400/30 bg-slate-950/80 text-sky-200 shadow-lg shadow-slate-950/40 backdrop-blur"
                aria-label={t('webApp.appPortal.openNavigationMenu')}
              >
                <MessageSquare className="h-5 w-5" />
                {sessionIndicatorStatus === 'error' && (
                  <span className="absolute -top-1 -right-1 flex h-3 w-3">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
                    <span className="relative inline-flex h-3 w-3 rounded-full bg-red-400" />
                  </span>
                )}
                {sessionIndicatorStatus === 'needs-attention' && (
                  <span className="absolute -top-1 -right-1 flex h-3 w-3">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                    <span className="relative inline-flex h-3 w-3 rounded-full bg-amber-400" />
                  </span>
                )}
                {sessionIndicatorStatus === 'active' && (
                  <span className="absolute -top-1 -right-1 flex h-3.5 items-center justify-center gap-0.5">
                    <span
                      className="h-1 w-1 animate-bounce rounded-full bg-emerald-400"
                      style={{ animationDelay: '0ms' }}
                    />
                    <span
                      className="h-1 w-1 animate-bounce rounded-full bg-emerald-400"
                      style={{ animationDelay: '150ms' }}
                    />
                    <span
                      className="h-1 w-1 animate-bounce rounded-full bg-emerald-400"
                      style={{ animationDelay: '300ms' }}
                    />
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => openAccountDrawer('mobile_header')}
                className="flex h-11 w-11 items-center justify-center rounded-2xl border border-sky-400/30 bg-slate-950/80 text-sky-100 shadow-lg shadow-slate-950/40 backdrop-blur"
                aria-label={
                  user ? t('webApp.appPortal.openAccountSettings') : t('common.action.signIn')
                }
              >
                {user ? (
                  <span className="text-xs font-semibold uppercase">{userInitials}</span>
                ) : (
                  <LogIn className="h-5 w-5" />
                )}
              </button>
            </div>
          ) : (
            <header className="relative z-20 border-b border-slate-800/60 bg-slate-950/85 backdrop-blur-lg">
              <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
                <button
                  type="button"
                  onClick={() => openNavDrawer('desktop_header')}
                  className="relative flex h-10 w-10 items-center justify-center rounded-2xl border border-sky-400/20 bg-sky-500/10 text-sky-200 transition hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-sky-100"
                  aria-label={t('webApp.appPortal.openNavigationMenu')}
                >
                  <MessageSquare className="h-5 w-5" />
                  {/* Session status indicator */}
                  {sessionIndicatorStatus === 'error' && (
                    <span className="absolute -top-1 -right-1 flex h-3 w-3">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
                      <span className="relative inline-flex h-3 w-3 rounded-full bg-red-400" />
                    </span>
                  )}
                  {sessionIndicatorStatus === 'needs-attention' && (
                    <span className="absolute -top-1 -right-1 flex h-3 w-3">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                      <span className="relative inline-flex h-3 w-3 rounded-full bg-amber-400" />
                    </span>
                  )}
                  {sessionIndicatorStatus === 'active' && (
                    <span className="absolute -top-1 -right-1 flex h-3.5 items-center justify-center gap-0.5">
                      <span
                        className="h-1 w-1 animate-bounce rounded-full bg-emerald-400"
                        style={{ animationDelay: '0ms' }}
                      />
                      <span
                        className="h-1 w-1 animate-bounce rounded-full bg-emerald-400"
                        style={{ animationDelay: '150ms' }}
                      />
                      <span
                        className="h-1 w-1 animate-bounce rounded-full bg-emerald-400"
                        style={{ animationDelay: '300ms' }}
                      />
                    </span>
                  )}
                </button>

                <LogoBadge className="hover:scale-105 transition-transform duration-500" />

                {user ? (
                  <button
                    type="button"
                    onClick={() => openAccountDrawer('desktop_header')}
                    className="hidden items-center gap-2 rounded-full border border-sky-400/20 bg-sky-500/10 px-4 py-2 text-xs font-medium text-sky-100 transition hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-white sm:flex"
                  >
                    <span className="max-w-[180px] truncate">{user.email}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => openAccountDrawer('desktop_header_signin')}
                    className="hidden items-center gap-2 rounded-full border border-sky-400/20 bg-sky-500/10 px-4 py-2 text-xs font-medium text-sky-100 transition hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-white sm:flex"
                  >
                    <LogIn className="h-4 w-4" />
                    {t('common.action.signIn')}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => openAccountDrawer('desktop_header_mobile_button')}
                  className="flex h-10 w-10 items-center justify-center rounded-2xl border border-sky-400/20 bg-sky-500/10 text-sky-100 transition hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-white sm:hidden"
                  aria-label={
                    user ? t('webApp.appPortal.openAccountSettings') : t('common.action.signIn')
                  }
                >
                  {user ? (
                    <span className="text-xs font-semibold uppercase">{userInitials}</span>
                  ) : (
                    <LogIn className="h-5 w-5" />
                  )}
                </button>
              </div>
            </header>
          )}

          {authError && (
            <div className="relative z-20 border-b border-amber-400/30 bg-amber-500/10">
              <div className="mx-auto flex w-full max-w-6xl items-center gap-2 px-4 py-3 text-sm text-amber-200 sm:px-6">
                <span className="font-semibold uppercase tracking-[0.3em] text-amber-300">
                  {t('common.status.error')}
                </span>
                <span className="text-amber-100">{authError}</span>
              </div>
            </div>
          )}
        </div>

        <main
          className={`relative z-10 flex flex-1 flex-col justify-center overflow-y-auto px-6 sm:px-10 lg:px-16 ${isMobileEmbed ? 'pt-20 pb-8' : 'py-8'}`}
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-8">
            {user && (
              <section className="space-y-6">
                <div className="space-y-4 pt-1 sm:pt-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-sky-400" />
                    <div>
                      <h2 className="text-base font-semibold text-slate-50">
                        {t('home.agentsSection.title')}
                      </h2>
                      <p className="text-xs text-slate-400">{t('home.agentsSection.subtitle')}</p>
                    </div>
                  </div>

                  {agentsLoading ? (
                    <div className="flex items-center gap-3 rounded-2xl border border-sky-400/25 bg-slate-950/70 px-5 py-6 text-slate-300">
                      <Bot className="h-4 w-4 animate-pulse text-sky-300" />
                      <span className="text-sm">{t('webApp.loadingAgents')}</span>
                    </div>
                  ) : agentsError ? (
                    agentsError === DEVICE_SETUP_REQUIRED ? (
                      <div className="rounded-2xl border border-amber-400/30 bg-amber-500/10 px-5 py-6">
                        <AnywhereAccessHint
                          onOpenDialog={() => {
                            trackEvent('anywhere_access_dialog_open_click', {
                              reason: 'agents_section_hint',
                              source: 'home_page',
                            });
                            setShowAnywhereAccessDialog(true);
                          }}
                          className="text-amber-100"
                        >
                          {t('webApp.sidebar.finishVerification')}
                        </AnywhereAccessHint>
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-5 py-6 text-sm text-red-200">
                        {agentsError}
                      </div>
                    )
                  ) : agents.length === 0 ? (
                    <div className="rounded-2xl border border-sky-400/25 bg-slate-950/70 px-5 py-6 text-sm text-slate-400">
                      <p className="font-medium text-slate-300">{t('home.emptyAgents.title')}</p>
                      <p className="mt-1">{t('home.emptyAgents.description')}</p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto pb-2 -mx-4 px-4 sm:-mx-8 sm:px-8 lg:-mx-12 lg:px-12">
                      <div className="flex gap-4" style={{ minWidth: 'min-content' }}>
                        {agents.map(agent => (
                          <div
                            key={agent.id}
                            className="flex w-64 flex-shrink-0 flex-col justify-between rounded-2xl border border-sky-400/25 bg-slate-950/70 px-5 py-6 transition hover:border-sky-400/45 hover:bg-slate-950/85"
                          >
                            <div className="space-y-3">
                              <h3 className="text-lg font-semibold text-slate-50 line-clamp-1">
                                {agent.name}
                              </h3>
                              <p className="text-sm text-slate-300 line-clamp-3">
                                {agent.shortDescription ||
                                  agent.description ||
                                  t('home.defaultAgentDescription')}
                              </p>
                            </div>
                            <div className="mt-5 grid grid-cols-2 gap-2">
                              {renderScenarioSplitButton(
                                agent,
                                'text',
                                t('toolRequest.chat'),
                                <MessageSquare className="h-4 w-4" />,
                                'inline-flex w-full items-center justify-center gap-2 border border-blue-400/40 bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 px-3 py-2 text-xs font-semibold text-white shadow-[0_10px_25px_-12px_rgba(37,99,235,0.7)] transition hover:-translate-y-[1px] hover:border-blue-300/60 hover:shadow-[0_14px_28px_-14px_rgba(37,99,235,0.8)]',
                                'inline-flex items-center justify-center border border-blue-400/40 border-l-0 bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 px-2 text-xs font-semibold text-white shadow-[0_10px_25px_-12px_rgba(37,99,235,0.7)] transition hover:-translate-y-[1px] hover:border-blue-300/60 hover:shadow-[0_14px_28px_-14px_rgba(37,99,235,0.8)]'
                              )}
                              {renderScenarioSplitButton(
                                agent,
                                'voice',
                                t('webApp.appPortal.speak'),
                                <VoiceBars className="h-4 w-4" />,
                                'inline-flex w-full items-center justify-center gap-2 border border-slate-700/70 bg-slate-900/80 px-3 py-2 text-xs font-semibold text-slate-100 shadow-[0_8px_18px_-12px_rgba(15,23,42,0.8)] transition hover:-translate-y-[1px] hover:border-slate-500/70 hover:bg-slate-900',
                                'inline-flex items-center justify-center border border-slate-700/70 border-l-0 bg-slate-900/80 px-2 text-xs font-semibold text-slate-100 shadow-[0_8px_18px_-12px_rgba(15,23,42,0.8)] transition hover:-translate-y-[1px] hover:border-slate-500/70 hover:bg-slate-900'
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-sky-400" />
                    <div>
                      <h2 className="text-base font-semibold text-slate-50">
                        {t('home.buildSection.title')}
                      </h2>
                      <p className="text-xs text-slate-400">{t('home.buildSection.subtitle')}</p>
                    </div>
                  </div>
                  <div className="grid w-full gap-3 max-w-2xl grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
                    {homeBuildShortcuts.map(item => {
                      const Icon = item.icon;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => {
                            trackEvent('build_shortcut_card_click', {
                              shortcut_key: item.key,
                              surface: 'home_build_section',
                            });
                            item.onPress();
                          }}
                          className="group flex flex-1 flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 p-3 text-left transition hover:border-sky-400/45 hover:bg-slate-950/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                        >
                          <div className="flex items-center gap-2 mb-1.5">
                            <Icon className="h-3.5 w-3.5 text-slate-50" />
                            <span className="text-xs font-semibold text-slate-50">
                              {item.title}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mb-2 line-clamp-2">
                            {item.description}
                          </p>
                          <div className="mt-auto inline-flex w-fit items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100">
                            <span>{t('common.action.build')}</span>
                            <ArrowRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <HomeWidgetsSection enabled={Boolean(user)} />

                <div className="space-y-4 pt-2 sm:pt-3">
                  <div className="flex items-center gap-2">
                    <CalendarClock className="h-4 w-4 text-sky-400" />
                    <div>
                      <h2 className="text-base font-semibold text-slate-50">
                        {t('home.tasks.title')}
                      </h2>
                      <p className="text-xs text-slate-400">{t('mobileApp.tasks.subtitle')}</p>
                    </div>
                  </div>

                  {tasksLoading ? (
                    <div className="flex items-center gap-3 rounded-2xl border border-sky-400/25 bg-slate-950/70 px-5 py-4 text-slate-300">
                      <Loader2 className="h-4 w-4 animate-spin text-sky-300" />
                      <span className="text-sm">{t('common.status.loading')}</span>
                    </div>
                  ) : tasksError ? (
                    tasksError === DEVICE_SETUP_REQUIRED ? (
                      <div className="rounded-2xl border border-amber-400/30 bg-amber-500/10 px-5 py-4">
                        <AnywhereAccessHint
                          onOpenDialog={() => {
                            trackEvent('anywhere_access_dialog_open_click', {
                              reason: 'tasks_section_hint',
                              source: 'home_page',
                            });
                            setShowAnywhereAccessDialog(true);
                          }}
                          className="text-amber-100"
                        >
                          {t('webApp.sidebar.finishVerification')}
                        </AnywhereAccessHint>
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-5 py-4 text-sm text-red-200">
                        {tasksError}
                      </div>
                    )
                  ) : homeTasks.length === 0 ? (
                    <div className="rounded-2xl border border-sky-400/25 bg-slate-950/70 px-5 py-4 text-sm text-slate-400">
                      <p className="font-medium text-slate-300">{t('home.tasks.title')}</p>
                      <p className="mt-1">{t('mobileApp.tasks.subtitle')}</p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto pb-2 -mx-6 px-6 sm:-mx-10 sm:px-10 lg:-mx-16 lg:px-16">
                      <div className="flex gap-2.5" style={{ minWidth: 'min-content' }}>
                        {homeTasks.map(task => {
                          const taskId = String(task.id ?? '');
                          const taskName = task.name?.trim() || t('home.tasks.untitledTask');
                          const isRunning = runningTaskId === taskId;
                          return (
                            <div
                              key={taskId}
                              className="flex w-[21rem] flex-shrink-0 items-center gap-3 rounded-2xl border border-sky-400/25 bg-slate-950/70 px-3.5 py-2.5"
                            >
                              <p className="min-w-0 flex-1 truncate text-sm font-medium text-slate-100">
                                {taskName}
                              </p>
                              <button
                                type="button"
                                onClick={() => void runTaskFromHome(task)}
                                disabled={Boolean(runningTaskId)}
                                aria-label={t('home.tasks.launchTask', { name: taskName })}
                                title={
                                  isRunning
                                    ? t('home.tasks.launching')
                                    : t('home.tasks.launchTask', { name: taskName })
                                }
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-sky-400/40 bg-sky-500/10 text-sky-300 transition hover:border-sky-300/60 hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {isRunning ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                  <ArrowRight className="h-4 w-4" />
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
        </main>

        <Footer />
      </div>

      <AnywhereAccessSetupDialog
        isOpen={showAnywhereAccessDialog}
        onClose={() => setShowAnywhereAccessDialog(false)}
        onComplete={handleAnywhereAccessComplete}
        userEmail={user?.email ?? null}
        screenshotSrc={anywhereAccessScreenshot}
      />

      {renderNavDrawer()}
      {renderAccountDrawer()}
    </div>
  );
}

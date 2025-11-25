import type { ComponentType } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import {
  BUILDER_SHORTCUT_COPY,
  type BuilderShortcutKey,
  DEFAULT_BUILD_SHORTCUT_ORDER,
  type RootAgentContextId,
} from '@aglit-ai/types';

import { LogoBadge } from '../components/LogoBadge';
import { ToolBuilderModal, type ToolBuilderType } from '../components/ToolBuilderModal';
import {
  ArrowRight,
  Bot,
  Container,
  Download,
  Globe,
  LogIn,
  LogOut,
  MessageSquare,
  Sparkles,
  Wrench,
  X,
} from '../components/icons';
import { API_BASE_URL, APP_CHAT_BASE_URL } from '../config';
import {
  consumeOAuthState,
  ensureHostSessionCookies,
  getOAuthRedirectUri,
  redirectToLogin,
  useAuth,
} from '../hooks/useAuth';
import { buildUserChatPath } from '../utils/chatPaths';
import {
  BUILDER_AGENT_IDS,
  ROOT_AGENT_CONTEXT_IDS,
  getBuilderContextForAgentId,
  resolveRootAgentContext,
} from '../utils/rootAgentContext';

const ROOT_AGENT_ID = 'root-agent';
const ROOT_AGENT_NAME = 'Aglit Assistant';

const AGENTS_PER_PAGE = 4;
const AGENTS_PER_ROW = 2;

type AgentSummary = {
  id: string;
  name: string;
  shortDescription?: string | null;
  description?: string | null;
};

type ConversationSummary = {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  preview?: string | null;
  lastActivity: string;
};

const builderAgentIds = new Set(BUILDER_AGENT_IDS);

const CHAT_FETCH_LIMIT = 20;
const CHAT_FETCH_STEP = 20;
const CHAT_PAGE_SIZE = 10;
const PRIMARY_BUILD_SHORTCUT_KEYS = DEFAULT_BUILD_SHORTCUT_ORDER.slice(0, 3);

const USER_SESSION_SYNC_PATH = '/remote-access/user/api/session/sync';

type IconComponent = ComponentType<{ className?: string }>;

type BuildShortcut = {
  key: BuilderShortcutKey;
  title: string;
  description: string;
  icon: IconComponent;
  onPress: () => void;
};

const formatRelativeTime = (isoString: string) => {
  const target = new Date(isoString).getTime();
  if (Number.isNaN(target)) {
    return '';
  }

  const diffMs = Date.now() - target;
  const diffMinutes = Math.round(diffMs / 60_000);

  if (Math.abs(diffMinutes) < 60) {
    const value = Math.max(0, Math.abs(diffMinutes));
    return `${value} min${value === 1 ? '' : 's'} ago`;
  }

  const diffHours = Math.round(diffMinutes / 60);
  if (Math.abs(diffHours) < 24) {
    const value = Math.max(0, Math.abs(diffHours));
    return `${value} hr${value === 1 ? '' : 's'} ago`;
  }

  const diffDays = Math.round(diffHours / 24);
  const value = Math.max(0, Math.abs(diffDays));
  return `${value} day${value === 1 ? '' : 's'} ago`;
};

export function AppPortalHomePage() {
  const navigate = useNavigate();
  const { user, isLoading: authLoading, signIn, signOut, checkAuth } = useAuth();
  const [showNavDrawer, setShowNavDrawer] = useState(false);
  const [showAccountDrawer, setShowAccountDrawer] = useState(false);
  const [hasRemoteAccess, setHasRemoteAccess] = useState(false);
  const [showToolBuilderModal, setShowToolBuilderModal] = useState(false);

  const builderContextIds = useMemo(
    () => ({
      agents: ROOT_AGENT_CONTEXT_IDS.agentBuilder,
      tasks: ROOT_AGENT_CONTEXT_IDS.taskBuilder,
      browsers: ROOT_AGENT_CONTEXT_IDS.browserProfile,
      containers: ROOT_AGENT_CONTEXT_IDS.containerProfile,
    }),
    []
  );

  const toolTypeContextMap = useMemo<Record<ToolBuilderType, RootAgentContextId>>(
    () => ({
      browser: ROOT_AGENT_CONTEXT_IDS.toolBuilderBrowser,
      shell: ROOT_AGENT_CONTEXT_IDS.toolBuilderShell,
      app: ROOT_AGENT_CONTEXT_IDS.toolBuilderApp,
      mcp: ROOT_AGENT_CONTEXT_IDS.toolBuilderMcp,
    }),
    []
  );

  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [agentsPage, setAgentsPage] = useState(0);

  const [chats, setChats] = useState<ConversationSummary[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [totalChatCount, setTotalChatCount] = useState(0);
  const [chatFetchLimit, setChatFetchLimit] = useState(CHAT_FETCH_LIMIT);
  const [isLoadingMoreChats, setIsLoadingMoreChats] = useState(false);
  const chatFetchInFlightRef = useRef(false);
  const [chatPage, setChatPage] = useState(0);

  const [authError, setAuthError] = useState<string | null>(null);
  const footerRef = useRef<HTMLElement | null>(null);
  const [assistantButtonOffset, setAssistantButtonOffset] = useState(112);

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
    });
    const url = new URL(path, window.location.origin);
    window.open(url.toString(), '_blank', 'noopener,noreferrer');
  }, []);

  const openRootAgentChat = useCallback(() => {
    const targetUrl = `${APP_CHAT_BASE_URL}${buildUserChatPath(ROOT_AGENT_ID, {
      examplePhraseFilter: 'help',
    })}`;
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  }, []);

  const handleOpenToolBuilder = useCallback(() => {
    setShowToolBuilderModal(true);
  }, [setShowToolBuilderModal]);

  const handleSelectToolBuilder = useCallback(
    (type: ToolBuilderType) => {
      const contextId = toolTypeContextMap[type];
      setShowToolBuilderModal(false);
      if (!contextId) {
        console.warn('[AppPortal] Missing tool builder context for', type);
        return;
      }
      openBuilderChat(contextId);
    },
    [openBuilderChat, toolTypeContextMap, setShowToolBuilderModal]
  );

  const buildShortcuts: BuildShortcut[] = useMemo(
    () => [
      {
        key: 'build-agents',
        title: BUILDER_SHORTCUT_COPY['build-agents'].title,
        description: BUILDER_SHORTCUT_COPY['build-agents'].description,
        icon: Bot,
        onPress: () => openBuilderChat(builderContextIds.agents),
      },
      // Temporarily hidden
      // {
      //   key: 'build-tasks',
      //   title: BUILDER_SHORTCUT_COPY['build-tasks'].title,
      //   description: BUILDER_SHORTCUT_COPY['build-tasks'].description,
      //   icon: ListTodo,
      //   onPress: () => openBuilderChat(TASK_BUILDER_ID),
      // },
      {
        key: 'build-tools',
        title: BUILDER_SHORTCUT_COPY['build-tools'].title,
        description: BUILDER_SHORTCUT_COPY['build-tools'].description,
        icon: Wrench,
        onPress: handleOpenToolBuilder,
      },
      {
        key: 'build-browsers',
        title: BUILDER_SHORTCUT_COPY['build-browsers'].title,
        description: BUILDER_SHORTCUT_COPY['build-browsers'].description,
        icon: Globe,
        onPress: () => openBuilderChat(builderContextIds.browsers),
      },
      {
        key: 'build-containers',
        title: BUILDER_SHORTCUT_COPY['build-containers'].title,
        description: BUILDER_SHORTCUT_COPY['build-containers'].description,
        icon: Container,
        onPress: () => openBuilderChat(builderContextIds.containers),
      },
    ],
    [builderContextIds, handleOpenToolBuilder, openBuilderChat]
  );

  const homeBuildShortcuts = useMemo(() => {
    const shortcutsByKey = new Map(buildShortcuts.map(item => [item.key, item]));
    return PRIMARY_BUILD_SHORTCUT_KEYS.map(key => shortcutsByKey.get(key)).filter(
      (item): item is BuildShortcut => Boolean(item)
    );
  }, [buildShortcuts]);

  const chunkedAgents = useMemo(() => {
    if (agents.length === 0) {
      return [];
    }

    const start = agentsPage * AGENTS_PER_PAGE;
    const pageAgents = agents.slice(start, start + AGENTS_PER_PAGE);
    const rows: AgentSummary[][] = [];
    for (let i = 0; i < pageAgents.length; i += AGENTS_PER_ROW) {
      rows.push(pageAgents.slice(i, i + AGENTS_PER_ROW));
    }
    return rows;
  }, [agents, agentsPage]);

  const totalAgentPages = Math.max(1, Math.ceil(Math.max(agents.length, 1) / AGENTS_PER_PAGE));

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

  const handleAgentsPrev = useCallback(() => {
    setAgentsPage(prev => Math.max(0, prev - 1));
  }, []);

  const handleAgentsNext = useCallback(() => {
    setAgentsPage(prev => Math.min(totalAgentPages - 1, prev + 1));
  }, [totalAgentPages]);

  const handleChatPrev = useCallback(() => {
    setChatPage(prev => Math.max(0, prev - 1));
  }, []);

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
        const response = await fetch(`${API_BASE_URL}/users/me/chats?limit=${effectiveLimit}`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
          },
          credentials: 'include',
        });

        if (!response.ok) {
          if (response.status === 404) {
            if (!incremental) {
              setChats([]);
              setTotalChatCount(0);
            }
            return;
          }

          if (response.status === 401) {
            if (!incremental) {
              setChats([]);
              setTotalChatCount(0);
              setChatsError('Your session expired. Redirecting to login...');
              redirectToLogin();
            }
            return;
          }

          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        const summaries: ConversationSummary[] = Array.isArray(data?.conversations)
          ? data.conversations.map((conversation: any) => ({
              id: conversation.id,
              agentId: conversation.agentId,
              agentName: conversation.agentName,
              title: conversation.title ?? conversation.agentName ?? 'Untitled chat',
              preview: conversation.preview ?? null,
              lastActivity: conversation.lastActivity ?? new Date().toISOString(),
            }))
          : [];

        const totalCount =
          typeof data?.totalCount === 'number'
            ? data.totalCount
            : Array.isArray(data?.conversations)
              ? data.conversations.length
              : 0;

        setChats(summaries);
        setTotalChatCount(totalCount);
      } catch (error) {
        console.error('Failed to load chats', error);
        const message =
          error instanceof Error
            ? error.message
            : 'Unable to load recent chats. Please try again later.';
        if (!incremental) {
          setChatsError(message);
          setChats([]);
          setTotalChatCount(0);
        } else {
          setChatsError(prev => prev ?? message);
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
    [chatFetchLimit, user]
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

  const openAgentChat = useCallback((agent: AgentSummary) => {
    if (!agent.id) {
      return;
    }

    const builderContext = getBuilderContextForAgentId(agent.id);
    if (builderContext) {
      const contextPayload = resolveRootAgentContext(builderContext.contextId);
      const builderPath = buildUserChatPath(ROOT_AGENT_ID, {
        context: contextPayload.sessionContext,
        examplePhraseFilter: contextPayload.examplePhraseTagFilter ?? null,
      });
      const targetUrl = `${APP_CHAT_BASE_URL}${builderPath}`;
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    const targetUrl = `${APP_CHAT_BASE_URL}${buildUserChatPath(agent.id)}`;
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  }, []);

  const openConversationChat = useCallback((conversation: ConversationSummary) => {
    const builderContext = getBuilderContextForAgentId(conversation.agentId);
    if (builderContext) {
      const contextPayload = resolveRootAgentContext(builderContext.contextId);
      const builderPath = buildUserChatPath(ROOT_AGENT_ID, {
        sessionId: conversation.id,
        context: contextPayload.sessionContext,
        examplePhraseFilter: contextPayload.examplePhraseTagFilter ?? null,
      });
      const targetUrl = `${APP_CHAT_BASE_URL}${builderPath}`;
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    const targetUrl = `${APP_CHAT_BASE_URL}${buildUserChatPath(
      conversation.agentId,
      conversation.id
    )}`;

    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  }, []);

  const loadAgents = useCallback(async () => {
    if (!user) {
      setAgents([]);
      setHasRemoteAccess(false);
      return;
    }

    try {
      setAgentsLoading(true);
      setAgentsError(null);
      const response = await fetch(`${API_BASE_URL}/users/me/agents`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
      });

      if (!response.ok) {
        if (response.status === 404) {
          setAgents([]);
          setHasRemoteAccess(false);
          return;
        }

        if (response.status === 401) {
          setAgents([]);
          setHasRemoteAccess(false);
          setAgentsError('Your session expired. Redirecting to login...');
          redirectToLogin();
          return;
        }

        if (response.status >= 500) {
          setAgents([]);
          setHasRemoteAccess(false);
          setAgentsError(
            'Unable to reach your desktop app. Make sure it is running and try again. Disable and then re-enable Anywhere Access if the issue persists.'
          );
          return;
        }

        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      setHasRemoteAccess(true);

      const data = await response.json();
      const listCandidates =
        (Array.isArray(data?.agents) && data.agents) ||
        (Array.isArray(data?.publishedAgents) && data.publishedAgents) ||
        (Array.isArray(data?.availableAgents) && data.availableAgents) ||
        [];

      const filtered = listCandidates.filter(
        (agent: AgentSummary) =>
          agent && typeof agent.id === 'string' && !builderAgentIds.has(agent.id)
      );

      setAgents(filtered);
      setAgentsPage(0);
    } catch (error) {
      console.error('Failed to load agents', error);
      setAgentsError(
        error instanceof Error ? error.message : 'Unable to load agents. Please try again later.'
      );
      setAgents([]);
      setHasRemoteAccess(false);
    } finally {
      setAgentsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!user) {
      setAgents([]);
      setAgentsError(null);
      setChats([]);
      setChatsError(null);
      setTotalChatCount(0);
      setChatPage(0);
      setHasRemoteAccess(false);
      return;
    }

    void loadAgents();
    void loadChats(CHAT_FETCH_LIMIT, { reset: true });
  }, [user, loadAgents, loadChats]);

  useEffect(() => {
    if (showNavDrawer && user) {
      void loadChats(chatFetchLimit);
    }
  }, [chatFetchLimit, showNavDrawer, user, loadChats]);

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
    setAgentsPage(0);
  }, [agents.length]);

  useEffect(() => {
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
    if (typeof window === 'undefined') {
      return;
    }

    const updateAssistantOffset = () => {
      const footerHeight = footerRef.current?.offsetHeight ?? 0;
      setAssistantButtonOffset(Math.max(footerHeight + 24, 96));
    };

    updateAssistantOffset();
    window.addEventListener('resize', updateAssistantOffset);
    return () => {
      window.removeEventListener('resize', updateAssistantOffset);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleOAuthCallback = async () => {
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');
      const state = params.get('state');

      console.log('🔐 [OAuth] Callback useEffect running, URL:', window.location.href);
      console.log('🔐 [OAuth] Params:', { hasCode: !!code, hasState: !!state });

      if (!code || !state) {
        console.log('🔐 [OAuth] Missing code or state, skipping OAuth flow');
        return;
      }

      console.log('🔐 [OAuth] Starting OAuth flow...');

      try {
        const isNativeFlow = typeof state === 'string' && state.includes('::native::');
        const savedState = consumeOAuthState();

        if (!isNativeFlow && savedState && savedState !== state) {
          setAuthError('Invalid OAuth state. Please try signing in again.');
          return;
        }

        const redirectUri = getOAuthRedirectUri();
        console.log('🔐 [OAuth] Starting token exchange with code:', code.substring(0, 20) + '...');
        console.log('🔐 [OAuth] Redirect URI:', redirectUri);

        const response = await fetch(`${API_BASE_URL}/users/create-with-oauth`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ authorizationCode: code, redirectUri }),
        });

        console.log('🔐 [OAuth] Response status:', response.status);
        console.log('🔐 [OAuth] Response headers Set-Cookie:', response.headers.get('Set-Cookie'));

        if (!response.ok) {
          const message = await response.text();
          console.error('🔐 [OAuth] Error response:', message);
          setAuthError(
            message || 'We could not complete Google sign-in. Please try again in a moment.'
          );
          return;
        }

        const data = await response.json();
        console.log('🔐 [OAuth] Received data:', {
          hasUser: !!data.user,
          hasSessionId: !!data.sessionId,
          hasCsrfToken: !!data.csrfToken,
          hasAccessToken: !!data.accessToken,
          hasRefreshToken: !!data.refreshToken,
        });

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

        navigate('/', { replace: true });

        setAuthError(null);
        await checkAuth();
      } catch (error) {
        console.error('OAuth callback error:', error);
        setAuthError('Something went wrong during sign-in. Please try again.');
      }
    };

    void handleOAuthCallback();
  }, [checkAuth, navigate]);

  useEffect(() => {
    if (!user) {
      setHasRemoteAccess(false);
      return;
    }

    const verifyRemoteAccess = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/users/me/agents`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
          },
          credentials: 'include',
        });

        setHasRemoteAccess(response.ok);
      } catch (error) {
        console.warn('Remote access check failed:', error);
        setHasRemoteAccess(false);
      }
    };

    void verifyRemoteAccess();
  }, [user]);

  const shouldHideContent = !authLoading && !user;

  const handleSignOut = useCallback(async () => {
    await signOut();
    setShowAccountDrawer(false);
    setShowNavDrawer(false);
  }, [signOut]);

  const handleDesktopDownload = useCallback(async () => {
    try {
      const response = await fetch(
        'https://api.github.com/repos/Aglit-AI/desktop-app-release/releases/latest'
      );
      const release = await response.json();
      const dmgAsset = Array.isArray(release.assets)
        ? release.assets.find(
            (
              asset: Record<string, unknown>
            ): asset is { name: string; browser_download_url?: string } =>
              typeof (asset as { name?: unknown }).name === 'string' &&
              (asset as { name: string }).name.endsWith('.dmg')
          )
        : null;

      if (dmgAsset?.browser_download_url) {
        window.location.href = dmgAsset.browser_download_url;
      } else {
        window.open(
          'https://github.com/Aglit-AI/desktop-app-release/releases',
          '_blank',
          'noopener'
        );
      }
    } catch (error) {
      console.error('Desktop download lookup failed', error);
      window.open('https://github.com/Aglit-AI/desktop-app-release/releases', '_blank', 'noopener');
    }
  }, []);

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
          <div className="flex items-start justify-between border-b border-slate-800/60 px-6 pb-6 pt-8">
            <div>
              <p className="text-sm font-semibold uppercase tracking-[0.32em] text-slate-400">
                Chats
              </p>
              <h2 className="mt-2 text-2xl font-semibold text-slate-100">
                Reopen conversations anywhere
              </h2>
              <p className="mt-2 max-w-sm text-sm text-slate-400">
                Browse your agent sessions, hop back in, or keep building without leaving the page.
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
                  <p className="text-xs font-semibold uppercase tracking-[0.32em] text-slate-500">
                    Conversations
                  </p>
                  {displayedChatTotal > 0 ? (
                    <p className="mt-1 text-xs text-slate-500">{displayedChatTotal} total</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => void loadChats(chatFetchLimit)}
                  disabled={chatsLoading || isLoadingMoreChats}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                    chatsLoading || isLoadingMoreChats
                      ? 'cursor-not-allowed border-slate-700/60 text-slate-600'
                      : 'border-sky-400/30 text-sky-200 hover:border-sky-400/50 hover:text-white'
                  }`}
                >
                  Refresh
                </button>
              </header>

              {chatsLoading ? (
                <div className="flex items-center gap-3 rounded-2xl border border-slate-800/60 bg-slate-900/70 px-4 py-6 text-slate-300">
                  <MessageSquare className="h-4 w-4 animate-pulse text-sky-300" />
                  <span className="text-sm">Loading conversations…</span>
                </div>
              ) : chatsError ? (
                <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-6 text-sm text-red-200">
                  {chatsError}
                </div>
              ) : chats.length === 0 ? (
                <div className="rounded-2xl border border-slate-800/60 bg-slate-900/60 px-4 py-6 text-sm text-slate-400">
                  No conversations yet. Start chatting with an agent from the Build section to see
                  them here.
                </div>
              ) : (
                <>
                  <div className="space-y-3">
                    {paginatedChats.map(conversation => (
                      <button
                        key={conversation.id}
                        type="button"
                        onClick={() => {
                          setShowNavDrawer(false);
                          openConversationChat(conversation);
                        }}
                        className="group flex w-full items-start gap-4 rounded-2xl border border-slate-800/60 bg-slate-900/60 px-4 py-4 text-left transition hover:border-sky-400/30 hover:bg-slate-900"
                      >
                        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/10 text-sky-300 group-hover:bg-sky-500/20">
                          <MessageSquare className="h-4 w-4" />
                        </div>
                        <div className="flex-1">
                          <p className="text-sm font-semibold text-slate-100">
                            {conversation.title || conversation.agentName || 'Untitled chat'}
                          </p>
                          <p className="mt-1 line-clamp-2 text-sm text-slate-400">
                            {conversation.preview || 'Continue the conversation from any device.'}
                          </p>
                          <p className="mt-2 text-xs text-slate-500">
                            {conversation.agentName} •{' '}
                            {formatRelativeTime(conversation.lastActivity)}
                          </p>
                        </div>
                        <ArrowRight className="mt-1 h-4 w-4 text-slate-500 transition group-hover:text-sky-300" />
                      </button>
                    ))}
                  </div>
                  <div className="mt-6 flex flex-col gap-3 rounded-2xl border border-slate-800/60 bg-slate-900/60 px-4 py-3 text-xs text-slate-400 md:flex-row md:items-center md:justify-between">
                    <span className="text-slate-500">
                      Showing {chatRangeStart}-{chatRangeEnd} of {displayedChatTotal} chats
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
                        Previous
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
                        Next
                      </button>
                      {isLoadingMoreChats ? (
                        <span className="text-[11px] font-medium text-sky-200">Loading…</span>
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
          <div className="flex items-start justify-between border-b border-slate-800/60 px-6 pb-6 pt-8">
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-[0.32em] text-slate-500">
                Account
              </p>
              <h2 className="text-2xl font-semibold text-slate-100">
                {user?.email ? user.email : 'Not signed in'}
              </h2>
              {user ? (
                <p className="text-sm text-slate-400">
                  Manage your session and check remote connectivity status.
                </p>
              ) : (
                <p className="text-sm text-slate-400">
                  Sign in with Google to publish agents and chat anywhere.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowAccountDrawer(false)}
              className="rounded-xl border border-slate-700/60 bg-slate-900/80 p-2 text-slate-400 transition hover:border-slate-600 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-6 pb-16 pt-6">
            {user ? (
              <div className="space-y-6">
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl border border-slate-700/60 bg-slate-900/70 px-5 py-3 text-sm font-semibold text-slate-200 transition hover:border-red-400/40 hover:bg-red-500/15 hover:text-red-100"
                >
                  <LogOut className="h-4 w-4" />
                  Sign out
                </button>
              </div>
            ) : (
              <div className="space-y-6">
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountDrawer(false);
                    signIn();
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl border border-sky-400/40 bg-sky-500/15 px-5 py-3 text-sm font-semibold text-sky-100 transition hover:border-sky-300 hover:bg-sky-500/25 hover:text-white"
                >
                  <LogIn className="h-4 w-4" />
                  Sign in with Google
                </button>
              </div>
            )}
          </div>
        </div>
      </>
    );
  };

  if (shouldHideContent) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-950">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
        <div className="text-sm text-slate-400">Completing sign-in…</div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-slate-950 via-slate-900/90 to-slate-950" />
      <div className="pointer-events-none absolute inset-x-0 top-[-30%] h-[480px] bg-[radial-gradient(ellipse_at_center,rgba(56,189,248,0.45),transparent_65%)] opacity-70 blur-3xl" />

      <div className="relative z-10 flex h-screen min-h-screen flex-col overflow-hidden">
        <div className="flex flex-col flex-shrink-0">
          <div className="relative z-20 border-b border-sky-400/20 bg-sky-500/10">
            <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 text-sky-100 sm:px-6">
              <div className="flex items-center gap-3 text-sm">
                <Sparkles className="h-4 w-4 text-sky-300" />
                <span>Install the Aglit AI Desktop app to get started with building agents</span>
              </div>
              <button
                type="button"
                onClick={handleDesktopDownload}
                className="inline-flex items-center gap-2 rounded-full border border-sky-300/40 bg-sky-400/20 px-3 py-1.5 text-xs font-semibold text-sky-100 transition hover:border-sky-200/60 hover:bg-sky-400/30"
              >
                <Download className="h-4 w-4" />
                Download desktop app
              </button>
            </div>
          </div>

          <header className="relative z-20 border-b border-slate-800/60 bg-slate-950/85 backdrop-blur-lg">
            <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
              <button
                type="button"
                onClick={() => setShowNavDrawer(true)}
                className="relative flex h-10 w-10 items-center justify-center rounded-2xl border border-sky-400/20 bg-sky-500/10 text-sky-200 transition hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-sky-100"
                aria-label="Open navigation menu"
              >
                <MessageSquare className="h-5 w-5" />
                {user && hasRemoteAccess && (
                  <span className="absolute -top-1 -right-1 flex h-3 w-3">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-3 w-3 rounded-full bg-emerald-400" />
                  </span>
                )}
              </button>

              <LogoBadge className="hover:scale-105 transition-transform duration-500" />

              {user ? (
                <button
                  type="button"
                  onClick={() => setShowAccountDrawer(true)}
                  className="hidden items-center gap-2 rounded-full border border-sky-400/20 bg-sky-500/10 px-4 py-2 text-xs font-medium text-sky-100 transition hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-white sm:flex"
                >
                  <span className="max-w-[180px] truncate">{user.email}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={signIn}
                  className="hidden items-center gap-2 rounded-full border border-sky-400/20 bg-sky-500/10 px-4 py-2 text-xs font-medium text-sky-100 transition hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-white sm:flex"
                >
                  <LogIn className="h-4 w-4" />
                  Sign in
                </button>
              )}

              <button
                type="button"
                onClick={() => (user ? setShowAccountDrawer(true) : signIn())}
                className="flex h-10 w-10 items-center justify-center rounded-2xl border border-sky-400/20 bg-sky-500/10 text-sky-100 transition hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-white sm:hidden"
                aria-label={user ? 'Open account settings' : 'Sign in'}
              >
                {user ? (
                  <span className="text-xs font-semibold uppercase">{userInitials}</span>
                ) : (
                  <LogIn className="h-5 w-5" />
                )}
              </button>
            </div>
          </header>

          {authError && (
            <div className="relative z-20 border-b border-amber-400/30 bg-amber-500/10">
              <div className="mx-auto flex w-full max-w-6xl items-center gap-2 px-4 py-3 text-sm text-amber-200 sm:px-6">
                <span className="font-semibold uppercase tracking-[0.3em] text-amber-300">
                  Alert
                </span>
                <span className="text-amber-100">{authError}</span>
              </div>
            </div>
          )}
        </div>

        <main className="relative z-10 flex-1 overflow-y-auto pb-32 pt-10 sm:pb-36 sm:pt-16">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-12 px-4 sm:px-6">
            {user && (
              <section className="space-y-12">
                <div className="space-y-6">
                  <div className="flex flex-col gap-2">
                    <p className="text-xs font-semibold uppercase tracking-[0.32em] text-slate-500">
                      Builder
                    </p>
                    <h2 className="text-3xl font-semibold text-slate-50">Build something new</h2>
                    <p className="text-sm text-slate-400">
                      Spin up agents, automations, or tools in seconds. Everything syncs instantly
                      across desktop, web, and mobile.
                    </p>
                  </div>
                  <div className="grid gap-4 md:grid-cols-3">
                    {homeBuildShortcuts.map(item => {
                      const Icon = item.icon;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => item.onPress()}
                          className="group flex h-full flex-col justify-between rounded-3xl border border-sky-400/25 bg-slate-950/70 p-6 text-left shadow-lg shadow-sky-950/40 transition hover:border-sky-400/45 hover:bg-slate-950/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                        >
                          <div className="flex flex-1 flex-col gap-4">
                            <div className="flex items-center gap-3">
                              <span className="inline-flex items-center justify-center rounded-xl border border-sky-400/30 bg-sky-500/15 p-2 text-sky-200">
                                <Icon className="h-4 w-4" />
                              </span>
                              <h3 className="text-lg font-semibold text-slate-50">{item.title}</h3>
                            </div>
                            <p className="text-sm leading-relaxed text-slate-300">
                              {item.description}
                            </p>
                          </div>
                          <div className="mt-6 inline-flex items-center gap-2 rounded-full border border-sky-400/35 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition group-hover:border-sky-300 group-hover:bg-sky-500/30">
                            Build
                            <ArrowRight className="h-4 w-4 transition group-hover:translate-x-1.5" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-6">
                  <div className="flex flex-col gap-2">
                    <h2 className="text-3xl font-semibold text-slate-50">Your Agents</h2>
                    <p className="text-sm text-slate-400">
                      Tap an agent to use it. This runs the agent on your computer.
                    </p>
                  </div>

                  {agentsLoading ? (
                    <div className="flex items-center gap-3 rounded-2xl border border-slate-800/60 bg-slate-900/70 px-5 py-6 text-slate-300">
                      <Bot className="h-4 w-4 animate-pulse text-sky-300" />
                      <span className="text-sm">Loading agents…</span>
                    </div>
                  ) : agentsError ? (
                    <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-5 py-6 text-sm text-red-200">
                      {agentsError}
                    </div>
                  ) : agents.length === 0 ? (
                    <div className="rounded-2xl border border-slate-800/60 bg-slate-900/70 px-5 py-6 text-sm text-slate-400">
                      Publish an agent from your desktop app and it will appear here automatically.
                    </div>
                  ) : (
                    <>
                      <div className="grid gap-4 md:grid-cols-2">
                        {chunkedAgents.flat().map(agent => (
                          <div
                            key={agent.id}
                            className="flex h-full flex-col justify-between rounded-2xl border border-slate-800/60 bg-slate-900/70 px-5 py-6 transition hover:border-sky-400/30 hover:bg-slate-900"
                          >
                            <div className="space-y-3">
                              <h3 className="text-lg font-semibold text-slate-50 line-clamp-1">
                                {agent.name}
                              </h3>
                              <p className="text-sm text-slate-300 line-clamp-3">
                                {agent.shortDescription ||
                                  agent.description ||
                                  'Ready to help anywhere you need it.'}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => openAgentChat(agent)}
                              className="mt-5 inline-flex items-center justify-center gap-2 rounded-2xl border border-blue-400/40 bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 px-4 py-2 text-sm font-semibold text-white shadow-[0_10px_25px_-12px_rgba(37,99,235,0.7)] transition hover:-translate-y-[1px] hover:border-blue-300/60 hover:shadow-[0_14px_28px_-14px_rgba(37,99,235,0.8)]"
                            >
                              Launch
                              <Sparkles className="h-4 w-4" />
                            </button>
                          </div>
                        ))}
                      </div>

                      {totalAgentPages > 1 && (
                        <div className="flex items-center justify-center gap-4">
                          <button
                            type="button"
                            onClick={handleAgentsPrev}
                            disabled={agentsPage === 0}
                            className="flex h-9 w-9 items-center justify-center rounded-full border border-slate-800/60 bg-slate-900/70 text-slate-300 transition enabled:hover:border-sky-300 enabled:hover:text-sky-200 disabled:opacity-40"
                            aria-label="Previous agents page"
                          >
                            <ArrowRight className="h-4 w-4 rotate-180" />
                          </button>
                          <span className="text-sm text-slate-400">
                            Page {agentsPage + 1} of {totalAgentPages}
                          </span>
                          <button
                            type="button"
                            onClick={handleAgentsNext}
                            disabled={agentsPage >= totalAgentPages - 1}
                            className="flex h-9 w-9 items-center justify-center rounded-full border border-slate-800/60 bg-slate-900/70 text-slate-300 transition enabled:hover:border-sky-300 enabled:hover:text-sky-200 disabled:opacity-40"
                            aria-label="Next agents page"
                          >
                            <ArrowRight className="h-4 w-4" />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </section>
            )}
          </div>
        </main>

        <footer
          ref={footerRef}
          className="relative z-20 flex-shrink-0 border-t border-slate-800/60 bg-slate-950/85 backdrop-blur-lg py-6"
        >
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-3 px-4 text-sm text-slate-400 sm:px-6">
            <p className="text-xs sm:text-sm">© {new Date().getFullYear()} Aglit AI</p>
            <div className="ml-auto flex items-center gap-4 text-xs sm:text-sm">
              <a
                href="https://aglit.ai/privacy"
                className="text-slate-400 transition hover:text-sky-200 hover:underline"
              >
                Privacy
              </a>
              <a
                href="https://aglit.ai/terms"
                className="text-slate-400 transition hover:text-sky-200 hover:underline"
              >
                Terms
              </a>
            </div>
          </div>
        </footer>
      </div>

      <ToolBuilderModal
        isOpen={showToolBuilderModal}
        onClose={() => setShowToolBuilderModal(false)}
        onSelect={handleSelectToolBuilder}
      />

      <div
        className="pointer-events-none fixed right-4 z-[65] sm:right-8"
        style={{ bottom: assistantButtonOffset }}
      >
        <button
          type="button"
          onClick={openRootAgentChat}
          className="pointer-events-auto group flex items-center justify-center rounded-full animate-pulse-glow"
          aria-label={`Launch ${ROOT_AGENT_NAME}`}
        >
          <span className="sr-only">Launch {ROOT_AGENT_NAME}</span>
          <span className="relative flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br from-sky-400 via-sky-500 to-blue-600 p-[2px] opacity-95 transition duration-500 group-hover:opacity-100 shadow-[0_0_18px_rgba(30,64,175,0.35)]">
            <span className="flex h-full w-full items-center justify-center rounded-full bg-slate-950/95">
              <img
                src="/logo.png"
                alt=""
                className="relative h-6 w-6 select-none rounded-full filter brightness-0 invert"
                draggable={false}
              />
            </span>
          </span>
        </button>
      </div>

      {renderNavDrawer()}
      {renderAccountDrawer()}
    </div>
  );
}

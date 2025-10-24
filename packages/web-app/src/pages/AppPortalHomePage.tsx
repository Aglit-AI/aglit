import type { ComponentType } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { LogoBadge } from '../components/LogoBadge';
import {
  ArrowRight,
  Bot,
  Download,
  Globe,
  ListTodo,
  LogIn,
  LogOut,
  Menu,
  MessageSquare,
  Sparkles,
  Terminal,
  Wrench,
  X,
} from '../components/icons';
import { API_BASE_URL, APP_CHAT_BASE_URL } from '../config';
import {
  ensureHostSessionCookies,
  getOAuthRedirectUri,
  persistAccessToken,
  persistRefreshToken,
  persistUserEmail,
  readStoredAccessToken,
  useAuth,
} from '../hooks/useAuth';

const AGENT_BUILDER_ID = 'agent-builder';
const TASK_BUILDER_ID = 'task-builder';
const TOOL_BUILDER_ID = 'tool-builder';
const BROWSER_TOOL_BUILDER_ID = 'browser-tool-builder';
const CONTAINER_BUILDER_ID = 'container-builder';

const AGENTS_PER_PAGE = 4;
const AGENTS_PER_ROW = 2;

type AgentSummary = {
  id: string;
  name: string;
  shortDescription?: string | null;
  description?: string | null;
  remoteUserChatEnabled?: boolean;
  remoteUserChatUrl?: string | null;
};

type ConversationSummary = {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  preview?: string | null;
  lastActivity: string;
  remoteUserChatUrl?: string | null;
};

const builderAgentIds = new Set([
  AGENT_BUILDER_ID,
  TASK_BUILDER_ID,
  TOOL_BUILDER_ID,
  BROWSER_TOOL_BUILDER_ID,
  CONTAINER_BUILDER_ID,
]);

type IconComponent = ComponentType<{ className?: string }>;

type BuildShortcut = {
  key: string;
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

  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [agentsPage, setAgentsPage] = useState(0);

  const [chats, setChats] = useState<ConversationSummary[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [chatsError, setChatsError] = useState<string | null>(null);

  const [authError, setAuthError] = useState<string | null>(null);

  const userInitials =
    user?.email && user.email.length > 0
      ? user.email.split('@')[0].slice(0, 2).toUpperCase()
      : 'AA';

  const openBuilderChat = useCallback((agentId: string) => {
    if (typeof window === 'undefined') {
      return;
    }

    const url = new URL('/chat', window.location.origin);
    url.searchParams.set('agentId', agentId);
    window.open(url.toString(), '_blank', 'noopener,noreferrer');
  }, []);

  const buildShortcuts: BuildShortcut[] = useMemo(
    () => [
      {
        key: 'build-agents',
        title: 'Agents',
        description: 'Craft production-ready AI agents with built-in tooling.',
        icon: Bot,
        onPress: () => openBuilderChat(AGENT_BUILDER_ID),
      },
      {
        key: 'build-tasks',
        title: 'Tasks',
        description: 'Automate workflows and approvals in seconds.',
        icon: ListTodo,
        onPress: () => openBuilderChat(TASK_BUILDER_ID),
      },
      {
        key: 'build-tools',
        title: 'Tools',
        description: 'Generate reusable tools that connect your agents anywhere.',
        icon: Wrench,
        onPress: () => openBuilderChat(TOOL_BUILDER_ID),
      },
      {
        key: 'build-browsers',
        title: 'Browser Tools',
        description: 'Automate the web with the Browser Tool Builder.',
        icon: Globe,
        onPress: () => openBuilderChat(BROWSER_TOOL_BUILDER_ID),
      },
      {
        key: 'build-containers',
        title: 'Containers',
        description: 'Spin up isolated environments with the Container Builder.',
        icon: Terminal,
        onPress: () => openBuilderChat(CONTAINER_BUILDER_ID),
      },
    ],
    [openBuilderChat]
  );

  const homeBuildShortcuts = useMemo(
    () =>
      buildShortcuts.filter(item =>
        ['build-agents', 'build-tasks', 'build-tools'].includes(item.key)
      ),
    [buildShortcuts]
  );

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

  const handleAgentsPrev = useCallback(() => {
    setAgentsPage(prev => Math.max(0, prev - 1));
  }, []);

  const handleAgentsNext = useCallback(() => {
    setAgentsPage(prev => Math.min(totalAgentPages - 1, prev + 1));
  }, [totalAgentPages]);

  const openAgentChat = useCallback((agent: AgentSummary) => {
    if (!agent.id) {
      return;
    }

    const targetUrl =
      agent.remoteUserChatUrl && agent.remoteUserChatUrl.length > 0
        ? agent.remoteUserChatUrl
        : `${APP_CHAT_BASE_URL}/chat?${new URLSearchParams({ agentId: agent.id }).toString()}`;

    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  }, []);

  const openConversationChat = useCallback((conversation: ConversationSummary) => {
    const params = new URLSearchParams({ agentId: conversation.agentId });
    if (conversation.id) {
      params.set('sessionId', conversation.id);
    }

    const targetUrl =
      conversation.remoteUserChatUrl && conversation.remoteUserChatUrl.length > 0
        ? conversation.remoteUserChatUrl
        : `${APP_CHAT_BASE_URL}/chat?${params.toString()}`;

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
      const token = readStoredAccessToken();
      const response = await fetch(`${API_BASE_URL}/users/me/agents`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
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
          setAgentsError('Your session expired. Please sign in again.');
          return;
        }

        if (response.status >= 500) {
          setAgents([]);
          setHasRemoteAccess(false);
          setAgentsError(
            'Unable to reach your desktop app. Make sure it is running and try again.'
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
          agent &&
          typeof agent.id === 'string' &&
          !builderAgentIds.has(agent.id) &&
          (agent.remoteUserChatEnabled !== false || agent.remoteUserChatUrl)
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

  const loadChats = useCallback(async () => {
    if (!user) {
      setChats([]);
      return;
    }

    try {
      setChatsLoading(true);
      setChatsError(null);
      const token = readStoredAccessToken();
      if (!token) {
        setChats([]);
        setChatsError('Sign in to view recent conversations.');
        return;
      }

      const response = await fetch(`${API_BASE_URL}/users/me/chats?limit=20`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        credentials: 'include',
      });

      if (!response.ok) {
        if (response.status === 404) {
          setChats([]);
          return;
        }

        if (response.status === 401) {
          setChats([]);
          setChatsError('Your session expired. Please sign in again.');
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
            remoteUserChatUrl: conversation.remoteUserChatUrl ?? null,
          }))
        : [];

      setChats(summaries);
    } catch (error) {
      console.error('Failed to load chats', error);
      setChatsError(
        error instanceof Error
          ? error.message
          : 'Unable to load recent chats. Please try again later.'
      );
      setChats([]);
    } finally {
      setChatsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!user) {
      setAgents([]);
      setAgentsError(null);
      setChats([]);
      setChatsError(null);
      setHasRemoteAccess(false);
      return;
    }

    void loadAgents();
    void loadChats();
  }, [user, loadAgents, loadChats]);

  useEffect(() => {
    if (showNavDrawer && user) {
      void loadChats();
    }
  }, [showNavDrawer, user, loadChats]);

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
        const savedState = localStorage.getItem('oauth_state');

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
        if (typeof data.accessToken === 'string' && data.accessToken.length > 0) {
          persistAccessToken(data.accessToken);
        }
        if (typeof data.refreshToken === 'string' && data.refreshToken.length > 0) {
          persistRefreshToken(data.refreshToken);
        }
        if (typeof data.user?.email === 'string' && data.user.email.length > 0) {
          persistUserEmail(data.user.email);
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
            await fetch(isAppHost ? '/session/sync' : `${APP_CHAT_BASE_URL}/session/sync`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'include',
              body: JSON.stringify(syncPayload),
            });
          } catch (syncError) {
            console.warn('Failed to sync session cookie:', syncError);
          }
        }

        if (savedState) {
          localStorage.removeItem('oauth_state');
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
        const token = readStoredAccessToken();
        const response = await fetch(`${API_BASE_URL}/users/me/agents`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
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
                Command Center
              </p>
              <h2 className="mt-2 text-2xl font-semibold text-slate-100">
                Build &amp; launch anywhere
              </h2>
              <p className="mt-2 max-w-sm text-sm text-slate-400">
                Jump into a builder or reopen a recent conversation from any device.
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
            <div className="space-y-10">
              <section>
                <header className="mb-4 flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-[0.32em] text-slate-500">
                    Builder
                  </p>
                </header>
                <div className="space-y-3">
                  {buildShortcuts.map(item => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => {
                          setShowNavDrawer(false);
                          item.onPress();
                        }}
                        className="group flex w-full items-center gap-4 rounded-2xl border border-sky-400/10 bg-slate-900/60 px-4 py-4 text-left transition hover:border-sky-400/30 hover:bg-slate-900"
                      >
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/10 text-sky-300 group-hover:bg-sky-500/20">
                          <Icon className="h-5 w-5" />
                        </div>
                        <div className="flex-1">
                          <p className="text-sm font-semibold text-slate-100">{item.title}</p>
                          <p className="mt-1 text-sm text-slate-400">{item.description}</p>
                        </div>
                        <ArrowRight className="h-4 w-4 text-slate-500 transition group-hover:text-sky-300" />
                      </button>
                    );
                  })}
                </div>
              </section>

              <section>
                <header className="mb-4 flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-[0.32em] text-slate-500">
                    Recents
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadChats()}
                    className="text-xs font-medium text-sky-300 transition hover:text-sky-200"
                  >
                    Refresh
                  </button>
                </header>
                {chatsLoading ? (
                  <div className="flex items-center gap-3 rounded-2xl border border-slate-800/60 bg-slate-900/70 px-4 py-6 text-slate-300">
                    <MessageSquare className="h-4 w-4 animate-pulse text-sky-300" />
                    <span className="text-sm">Loading recent conversations…</span>
                  </div>
                ) : chatsError ? (
                  <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-6 text-sm text-red-200">
                    {chatsError}
                  </div>
                ) : chats.length === 0 ? (
                  <div className="rounded-2xl border border-slate-800/60 bg-slate-900/60 px-4 py-6 text-sm text-slate-400">
                    No recent chats yet.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {chats.map(conversation => (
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
                )}
              </section>
            </div>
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
                <div className="rounded-2xl border border-slate-800/60 bg-slate-900/70 px-5 py-4">
                  <p className="text-sm font-semibold text-slate-200">Anywhere Access</p>
                  <p className="mt-1 text-sm text-slate-400">
                    {hasRemoteAccess
                      ? 'Your desktop app is reachable. Launch agents directly from the web.'
                      : 'We could not verify your desktop app. Make sure it is running to launch agents remotely.'}
                  </p>
                  <div className="mt-3 flex items-center gap-2 text-xs font-semibold uppercase">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        hasRemoteAccess ? 'bg-emerald-400' : 'bg-amber-400'
                      }`}
                    />
                    <span className="tracking-[0.3em] text-slate-400">
                      {hasRemoteAccess ? 'Connected' : 'Pending'}
                    </span>
                  </div>
                </div>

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
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-slate-950 via-slate-900/90 to-slate-950" />
      <div className="pointer-events-none absolute inset-x-0 top-[-30%] h-[480px] bg-[radial-gradient(ellipse_at_center,rgba(56,189,248,0.45),transparent_65%)] opacity-70 blur-3xl" />

      <div className="relative z-30 border-b border-sky-400/20 bg-sky-500/10">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 text-sky-100 sm:px-6">
          <div className="flex items-center gap-3 text-sm">
            <Sparkles className="h-4 w-4 text-sky-300" />
            <span>
              Install the Aglit AI Desktop app to get started with building agents with Anywhere
              Access
            </span>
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

      <header className="sticky top-0 z-30 border-b border-slate-800/60 bg-slate-950/85 backdrop-blur-lg">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <button
            type="button"
            onClick={() => setShowNavDrawer(true)}
            className="relative flex h-10 w-10 items-center justify-center rounded-2xl border border-sky-400/20 bg-sky-500/10 text-sky-200 transition hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-sky-100"
            aria-label="Open navigation menu"
          >
            <Menu className="h-5 w-5" />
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
            <span className="font-semibold uppercase tracking-[0.3em] text-amber-300">Alert</span>
            <span className="text-amber-100">{authError}</span>
          </div>
        </div>
      )}

      <main className="relative z-10 flex-1 pb-20 pt-10 sm:pb-24 sm:pt-16">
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
                  <p className="text-xs font-semibold uppercase tracking-[0.32em] text-slate-500">
                    Published Agents
                  </p>
                  <h2 className="text-3xl font-semibold text-slate-50">Launch anywhere</h2>
                  <p className="text-sm text-slate-400">
                    Agents you publish from the desktop app appear here automatically. Open them on
                    the web or share with your team instantly.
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

      <footer className="sticky bottom-0 z-30 border-t border-slate-800/60 bg-slate-950/85 backdrop-blur-lg py-6">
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

      {renderNavDrawer()}
      {renderAccountDrawer()}
    </div>
  );
}

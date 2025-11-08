import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { AgentsSidebar } from '../components/AgentsSidebar';
import { ChatsSidebar } from '../components/ChatsSidebar';
import { LogoBadge } from '../components/LogoBadge';
import { ToolBuilderModal, type ToolBuilderType } from '../components/ToolBuilderModal';
import {
  ArrowRight,
  Bot,
  Container,
  Globe,
  ListTodo,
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
  useAuth,
} from '../hooks/useAuth';
import type { RootAgentContextId } from '@aglit-ai/types';
import { AppPortalHomePage } from './AppPortalHomePage';
import { buildUserChatPath } from '../utils/chatPaths';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '../utils/rootAgentContext';

const USER_SESSION_SYNC_PATH = '/remote-access/user/api/session/sync';
const ROOT_AGENT_ID = 'root-agent';

function MarketingHomePage() {
  const { user, isLoading: authLoading, signIn, signOut, checkAuth } = useAuth();
  const navigate = useNavigate();
  const [isMobileApp, setIsMobileApp] = useState(false);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showAgentsSidebar, setShowAgentsSidebar] = useState(false);
  const [showChatsSidebar, setShowChatsSidebar] = useState(false);
  const [isCompactLayout, setIsCompactLayout] = useState(false);
  const [showCompactMenu, setShowCompactMenu] = useState(false);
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

  useEffect(() => {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
    setIsMobileApp(ua.includes('aglit-mobile'));
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const updateLayout = () => {
      setIsCompactLayout(window.innerWidth < 768);
    };

    updateLayout();
    window.addEventListener('resize', updateLayout);
    return () => window.removeEventListener('resize', updateLayout);
  }, []);

  useEffect(() => {
    if (!isCompactLayout) {
      setShowCompactMenu(false);
    }
  }, [isCompactLayout]);

  useEffect(() => {
    if (authLoading || !user) {
      return;
    }
    if (typeof window === 'undefined') {
      return;
    }
    try {
      const targetOrigin = new URL(APP_CHAT_BASE_URL).origin;
      if (window.location.origin !== targetOrigin) {
        window.location.replace(APP_CHAT_BASE_URL);
      }
    } catch {
      // ignore malformed URL
    }
  }, [authLoading, user]);

  // Handle OAuth callback
  useEffect(() => {
    const handleOAuthCallback = async () => {
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');
      const state = params.get('state');

      if (code && state) {
        try {
          // Verify state
          const isNativeFlow = typeof state === 'string' && state.includes('::native::');
          const savedState = consumeOAuthState();
          if (!isNativeFlow && savedState && savedState !== state) {
            console.error('Invalid OAuth state');
            return;
          }

          // Exchange code for tokens
          const redirectUri = getOAuthRedirectUri();
          const response = await fetch(`${API_BASE_URL}/users/create-with-oauth`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ authorizationCode: code, redirectUri }),
          });

          if (response.ok) {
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
                    typeof data.accessTokenExpiresAt === 'string'
                      ? data.accessTokenExpiresAt
                      : null,
                };

                if (isAppHost) {
                  ensureHostSessionCookies({
                    sessionId: data.sessionId,
                    csrfToken: data.csrfToken,
                    accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
                    refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
                    accessTokenExpiresAt:
                      typeof data.accessTokenExpiresAt === 'string'
                        ? data.accessTokenExpiresAt
                        : null,
                  });
                }

                await fetch(
                  isAppHost
                    ? USER_SESSION_SYNC_PATH
                    : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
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

            // Trigger auth check
            await checkAuth();
          }
        } catch (error) {
          console.error('OAuth callback error:', error);
        }
      }
    };

    handleOAuthCallback();
  }, [checkAuth, navigate]);

  // Check if user has remote access enabled
  useEffect(() => {
    if (!user || isMobileApp) {
      setHasRemoteAccess(false);
      return;
    }

    const checkRemoteAccess = async () => {
      if (!user) {
        setHasRemoteAccess(false);
        return;
      }

      try {
        const response = await fetch(`${API_BASE_URL}/users/me/agents`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
          },
          credentials: 'include',
        });

        setHasRemoteAccess(response.ok);
      } catch (err) {
        setHasRemoteAccess(false);
      }
    };

    checkRemoteAccess();
  }, [user, isMobileApp]);

  // Close user menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (showUserMenu && !target.closest('.user-menu-container')) {
        setShowUserMenu(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showUserMenu]);

  const startOAuthFlow = useCallback(() => {
    setShowCompactMenu(false);
    signIn();
  }, [setShowCompactMenu, signIn]);

  const openBuilderChat = useCallback(
    (contextId: RootAgentContextId) => {
      if (typeof window === 'undefined') {
        return;
      }

      setShowCompactMenu(false);
      const contextPayload = resolveRootAgentContext(contextId);
      const path = buildUserChatPath(ROOT_AGENT_ID, {
        context: contextPayload.sessionContext,
        examplePhraseFilter: contextPayload.examplePhraseTagFilter ?? null,
      });
      const url = new URL(path, window.location.origin);
      window.open(url.toString(), '_blank', 'noopener,noreferrer');
    },
    [setShowCompactMenu]
  );

  const handleOpenToolBuilder = useCallback(() => {
    setShowCompactMenu(false);
    setShowToolBuilderModal(true);
  }, [setShowCompactMenu, setShowToolBuilderModal]);

  const handleSelectToolBuilder = useCallback(
    (type: ToolBuilderType) => {
      const contextId = toolTypeContextMap[type];
      setShowToolBuilderModal(false);
      if (!contextId) {
        console.warn('[HomePage] Missing tool builder context for type', type);
        return;
      }
      openBuilderChat(contextId);
    },
    [openBuilderChat, toolTypeContextMap, setShowToolBuilderModal]
  );

  const handleDownload = useCallback(async () => {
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
      console.error('Error fetching desktop release:', error);
      window.open('https://github.com/Aglit-AI/desktop-app-release/releases', '_blank', 'noopener');
    }
  }, []);

  return (
    <div className="home-page safe-area-container relative flex min-h-screen flex-col bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 overflow-hidden">
      {/* Floating Auth/Navigation */}
      {!authLoading && (
        <div className="absolute top-4 left-0 right-0 z-50 px-4 sm:top-6 sm:px-6">
          <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-3 sm:gap-4">
            {isCompactLayout ? (
              <div className="flex w-full items-center justify-between">
                <button
                  type="button"
                  onClick={() => setShowCompactMenu(true)}
                  className="relative flex h-10 w-10 items-center justify-center rounded-full border border-blue-400/20 bg-blue-500/10 text-blue-200/80 transition-all duration-300 backdrop-blur-sm hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-300"
                  aria-label="Open navigation"
                >
                  <MessageSquare className="h-5 w-5" />
                  {user && hasRemoteAccess && (
                    <span className="absolute -top-1 -right-1 flex h-3 w-3">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-75"></span>
                      <span className="relative inline-flex h-3 w-3 rounded-full bg-green-500"></span>
                    </span>
                  )}
                </button>
                {user ? (
                  <button
                    type="button"
                    onClick={() => setShowCompactMenu(true)}
                    className="flex min-w-[120px] max-w-[160px] items-center justify-center gap-2 rounded-full border border-blue-400/20 bg-blue-500/10 px-3 py-2 text-xs font-medium text-blue-200/80 transition-all duration-300 backdrop-blur-sm hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-300"
                  >
                    <span className="truncate">{user.email}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={startOAuthFlow}
                    className="flex items-center gap-2 rounded-full border border-blue-400/20 bg-blue-500/10 px-3 py-2 text-xs font-medium text-blue-300/90 transition-all duration-300 backdrop-blur-sm hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-300"
                  >
                    <LogIn className="h-4 w-4" />
                    <span>Sign In</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="flex flex-1 items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowCompactMenu(true)}
                    className="relative flex h-10 w-10 items-center justify-center rounded-full border border-blue-400/20 bg-blue-500/10 text-blue-200/80 transition-all duration-300 backdrop-blur-sm hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-300"
                    aria-label="Open navigation menu"
                  >
                    <MessageSquare className="h-5 w-5" />
                    {user && hasRemoteAccess && (
                      <span className="absolute -top-1 -right-1 flex h-3 w-3">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-75"></span>
                        <span className="relative inline-flex h-3 w-3 rounded-full bg-green-500"></span>
                      </span>
                    )}
                  </button>
                </div>
                <div className="flex items-center gap-2 sm:gap-3">
                  {!user ? (
                    <button
                      onClick={startOAuthFlow}
                      className="flex items-center gap-2 rounded-full border border-blue-400/20 bg-blue-500/10 px-4 py-2 text-xs font-medium text-blue-300/90 transition-all duration-300 backdrop-blur-sm hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-300 sm:text-sm"
                    >
                      <LogIn className="h-4 w-4" />
                      <span>Sign In</span>
                    </button>
                  ) : (
                    <div className="relative user-menu-container">
                      <button
                        onClick={() => {
                          if (isMobileApp) {
                            setShowAgentsSidebar(true);
                          } else {
                            setShowUserMenu(!showUserMenu);
                          }
                        }}
                        className={`relative flex items-center gap-2 rounded-full border border-blue-400/20 bg-blue-500/10 px-3 py-2 text-xs font-medium text-blue-200/80 transition-all duration-300 backdrop-blur-sm hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-300 sm:px-3 sm:text-sm ${isMobileApp ? 'min-w-[44px] justify-center' : 'min-w-[160px] max-w-[240px] justify-center sm:justify-center'}`}
                      >
                        {isMobileApp ? (
                          <MessageSquare className="h-4 w-4" />
                        ) : (
                          <span className="truncate">{user.email}</span>
                        )}
                      </button>

                      {!isMobileApp && showUserMenu && (
                        <div className="absolute right-0 mt-2 w-48 overflow-hidden rounded-lg border border-blue-400/20 bg-gray-900/95 shadow-lg backdrop-blur-sm">
                          <button
                            onClick={() => {
                              signOut();
                              setShowUserMenu(false);
                            }}
                            className="w-full px-4 py-3 text-left text-sm text-blue-300/90 transition-colors hover:bg-blue-500/20 hover:text-cyan-300"
                          >
                            Sign Out
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {showCompactMenu && (
        <div className="fixed inset-0 z-[60] px-4">
          <div
            className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm"
            onClick={() => setShowCompactMenu(false)}
          />
          <div className="relative z-[61] mx-auto mt-16 w-full max-w-sm rounded-2xl border border-blue-400/20 bg-slate-950/95 shadow-2xl">
            <button
              type="button"
              onClick={() => setShowCompactMenu(false)}
              className="absolute -top-3 -right-3 flex h-8 w-8 items-center justify-center rounded-full border border-blue-400/30 bg-slate-900/90 text-blue-200/80 shadow-lg transition-colors duration-200 hover:border-blue-400/60 hover:text-white"
              aria-label="Close menu"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="flex max-h-[80vh] flex-col overflow-hidden rounded-2xl p-5">
              <div className="mb-4 flex items-center justify-between">
                <span className="text-sm font-semibold uppercase tracking-[0.3em] text-blue-200/80">
                  Menu
                </span>
              </div>

              <div className="flex-1 overflow-y-auto space-y-6 pr-2">
                {user ? (
                  <>
                    <div>
                      <p className="mb-2 text-xs font-semibold uppercase tracking-[0.3em] text-blue-300/60">
                        Chat
                      </p>
                      <div className="space-y-2">
                        <button
                          type="button"
                          onClick={() => {
                            setShowCompactMenu(false);
                            setShowChatsSidebar(true);
                          }}
                          className="flex w-full items-center justify-between rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3 text-left text-sm text-blue-200/90 transition-all duration-300 hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-200"
                        >
                          <span className="flex items-center gap-3">
                            <MessageSquare className="h-5 w-5" />
                            <span>Your Chats</span>
                          </span>
                          <ArrowRight className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowCompactMenu(false);
                            setShowAgentsSidebar(true);
                          }}
                          className="flex w-full items-center justify-between rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3 text-left text-sm text-blue-200/90 transition-all duration-300 hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-200"
                        >
                          <span className="flex items-center gap-3">
                            <Bot className="h-5 w-5" />
                            <span>Your Agents</span>
                          </span>
                          <ArrowRight className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div>
                      <p className="mb-2 text-xs font-semibold uppercase tracking-[0.3em] text-blue-300/60">
                        Build
                      </p>
                      <div className="space-y-2">
                        <button
                          type="button"
                          onClick={() => openBuilderChat(builderContextIds.agents)}
                          className="flex w-full items-center justify-between rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3 text-left text-sm text-blue-200/90 transition-all duration-300 hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-200"
                        >
                          <span className="flex items-center gap-3">
                            <Bot className="h-5 w-5" />
                            <span>Agents</span>
                          </span>
                          <ArrowRight className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openBuilderChat(builderContextIds.tasks)}
                          className="flex w-full items-center justify-between rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3 text-left text-sm text-blue-200/90 transition-all duration-300 hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-200"
                        >
                          <span className="flex items-center gap-3">
                            <ListTodo className="h-5 w-5" />
                            <span>Tasks</span>
                          </span>
                          <ArrowRight className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={handleOpenToolBuilder}
                          className="flex w-full items-center justify-between rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3 text-left text-sm text-blue-200/90 transition-all duration-300 hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-200"
                        >
                          <span className="flex items-center gap-3">
                            <Wrench className="h-5 w-5" />
                            <span>Tools</span>
                          </span>
                          <ArrowRight className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openBuilderChat(builderContextIds.browsers)}
                          className="flex w-full items-center justify-between rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3 text-left text-sm text-blue-200/90 transition-all duration-300 hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-200"
                        >
                          <span className="flex items-center gap-3">
                            <Globe className="h-5 w-5" />
                            <span>Browsers</span>
                          </span>
                          <ArrowRight className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openBuilderChat(builderContextIds.containers)}
                          className="flex w-full items-center justify-between rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3 text-left text-sm text-blue-200/90 transition-all duration-300 hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-200"
                        >
                          <span className="flex items-center gap-3">
                            <Container className="h-5 w-5" />
                            <span>Containers</span>
                          </span>
                          <ArrowRight className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="my-2 border-t border-blue-400/10" />

                    <button
                      type="button"
                      onClick={() => {
                        setShowCompactMenu(false);
                        signOut();
                      }}
                      className="flex w-full items-center justify-between rounded-xl border border-blue-400/20 bg-blue-500/5 px-4 py-3 text-left text-sm text-red-200 transition-all duration-300 hover:border-red-400/40 hover:bg-red-500/10 hover:text-red-100"
                    >
                      <span className="flex items-center gap-3">
                        <LogOut className="h-5 w-5" />
                        <span>Sign Out</span>
                      </span>
                      <ArrowRight className="h-4 w-4" />
                    </button>

                    {hasRemoteAccess ? (
                      <p className="rounded-lg border border-green-400/20 bg-green-500/10 px-3 py-2 text-xs text-green-200/90">
                        Remote access is active while the desktop app runs.
                      </p>
                    ) : null}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={startOAuthFlow}
                      className="flex w-full items-center justify-between rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3 text-left text-sm text-blue-200/90 transition-all duration-300 hover:border-blue-400/40 hover:bg-blue-500/20 hover:text-cyan-200"
                    >
                      <span className="flex items-center gap-3">
                        <LogIn className="h-5 w-5" />
                        <span>Sign In with Google</span>
                      </span>
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Epic animated mesh background */}
      <div className="absolute inset-0 overflow-hidden">
        {/* Large animated orbs */}
        <div className="absolute top-0 left-1/4 hidden h-[800px] w-[800px] rounded-full bg-blue-500/30 blur-[150px] animate-pulse md:block"></div>
        <div
          className="absolute bottom-0 right-1/4 hidden h-[700px] w-[700px] rounded-full bg-slate-700/30 blur-[150px] animate-pulse md:block"
          style={{ animationDelay: '1s' }}
        ></div>
        <div
          className="absolute top-1/2 left-1/2 hidden h-[900px] w-[900px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-sky-500/20 blur-[180px] animate-pulse md:block"
          style={{ animationDelay: '2s' }}
        ></div>

        {/* Additional accent orbs */}
        <div
          className="absolute top-1/4 right-1/3 hidden h-[400px] w-[400px] rounded-full bg-cyan-500/20 blur-[120px] animate-pulse md:block"
          style={{ animationDelay: '1.5s' }}
        ></div>
        <div
          className="absolute bottom-1/4 left-1/3 hidden h-[500px] w-[500px] rounded-full bg-blue-600/20 blur-[140px] animate-pulse md:block"
          style={{ animationDelay: '2.5s' }}
        ></div>
      </div>

      {/* Animated grid overlay */}
      <div
        className="absolute inset-0 hidden bg-[linear-gradient(rgba(56,189,248,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.03)_1px,transparent_1px)] bg-[size:100px_100px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,#000_70%,transparent_110%)] animate-pulse sm:block"
        style={{ animationDuration: '4s' }}
      ></div>

      {/* Floating particles with varied sizes */}
      <div className="pointer-events-none absolute inset-0 hidden overflow-hidden sm:block">
        {[...Array(20)].map((_, i) => (
          <div
            key={i}
            className="absolute rounded-full animate-float"
            style={{
              width: `${2 + Math.random() * 4}px`,
              height: `${2 + Math.random() * 4}px`,
              background:
                i % 3 === 0
                  ? 'rgba(56, 189, 248, 0.4)'
                  : i % 3 === 1
                    ? 'rgba(37, 99, 235, 0.4)'
                    : 'rgba(147, 197, 253, 0.3)',
              left: `${Math.random() * 100}%`,
              top: `${Math.random() * 100}%`,
              animationDelay: `${Math.random() * 5}s`,
              boxShadow: '0 0 10px currentColor',
              willChange: 'transform',
              backfaceVisibility: 'hidden',
            }}
          />
        ))}
      </div>

      {/* Animated light rays */}
      <div className="absolute inset-0 hidden overflow-hidden pointer-events-none opacity-30 md:block">
        {[...Array(5)].map((_, i) => (
          <div
            key={i}
            className="absolute h-[200vh] w-1 bg-gradient-to-b from-transparent via-blue-400/50 to-transparent"
            style={{
              left: `${20 + i * 20}%`,
              animation: `float ${10 + i * 2}s ease-in-out infinite`,
              animationDelay: `${i * 0.5}s`,
              transform: 'rotate(15deg)',
              filter: 'blur(2px)',
            }}
          />
        ))}
      </div>

      <main
        id="home"
        className="home-page__main relative z-10 flex flex-1 items-center justify-center px-4 pb-12 pt-24 sm:px-6 sm:py-8 sm:pt-32"
      >
        <div className="w-full max-w-7xl">
          <div className="home-page__hero animate-fade-in-up space-y-4 px-4 text-center sm:space-y-5 sm:px-0 md:space-y-6">
            <div className="flex justify-center">
              <LogoBadge variant="hero" />
            </div>

            {/* Massive Headline with 3D effect */}
            <div className="space-y-2 sm:space-y-3 md:space-y-4 perspective-1000">
              <h1 className="home-page__headline text-4xl sm:text-5xl md:text-6xl lg:text-7xl xl:text-8xl 2xl:text-9xl font-black leading-[1.1] tracking-tighter space-y-0">
                <span
                  className="block text-transparent bg-clip-text bg-gradient-to-r from-white via-blue-100 to-white animate-fade-in-up drop-shadow-[0_0_30px_rgba(255,255,255,0.5)] pb-2 overflow-visible"
                  style={{ animationDelay: '0.1s' }}
                >
                  Build agents in
                </span>
                <span
                  className="block relative animate-fade-in-up my-2"
                  style={{ animationDelay: '0.3s' }}
                >
                  {/* Triple layer glow effect */}
                  <span className="absolute inset-0 blur-[100px] bg-gradient-to-r from-blue-600 via-cyan-400 to-sky-400 opacity-90 scale-110 animate-pulse"></span>
                  <span className="absolute inset-0 blur-[60px] bg-gradient-to-r from-blue-500 via-cyan-300 to-sky-500 opacity-80"></span>
                  <span
                    className="absolute inset-0 blur-[30px] bg-gradient-to-r from-blue-400 to-sky-400 opacity-70 animate-pulse"
                    style={{ animationDelay: '0.5s' }}
                  ></span>
                  {/* Main text with animated gradient */}
                  <span className="relative text-transparent bg-clip-text bg-gradient-to-r from-blue-400 via-cyan-300 to-sky-400 animate-gradient bg-[length:200%_auto] drop-shadow-[0_0_60px_rgba(56,189,248,1)] hover:scale-105 transition-transform duration-300 inline-block pb-4 overflow-visible">
                    minutes
                  </span>
                </span>
                <span
                  className="block text-transparent bg-clip-text bg-gradient-to-r from-white via-slate-100 to-white animate-fade-in-up drop-shadow-[0_0_30px_rgba(255,255,255,0.5)] pb-2 overflow-visible"
                  style={{ animationDelay: '0.5s' }}
                >
                  not months
                </span>
              </h1>

              <p
                className="home-page__tagline text-sm sm:text-base md:text-lg text-blue-100/90 max-w-3xl mx-auto leading-relaxed font-light pt-1 animate-fade-in-up"
                style={{ animationDelay: '0.7s' }}
              >
                <span className="inline-block bg-gradient-to-r from-cyan-300 to-blue-300 bg-clip-text text-transparent font-bold pb-1 overflow-visible">
                  One click. Production-ready AI agents.
                </span>
              </p>

              {/* CTA Section */}
              <div
                className="pt-3 animate-fade-in-up px-4 sm:px-0"
                style={{ animationDelay: '0.9s' }}
              >
                {isMobileApp ? (
                  <button
                    type="button"
                    onClick={signIn}
                    className="inline-flex w-full max-w-[280px] items-center justify-center gap-2 rounded-full border border-cyan-300/40 bg-cyan-500/15 px-5 py-3 text-sm font-semibold text-cyan-100 transition-all duration-300 backdrop-blur-md hover:border-cyan-200/60 hover:bg-cyan-500/25 hover:text-white"
                  >
                    <Sparkles className="h-5 w-5" />
                    <span>Login to continue</span>
                  </button>
                ) : (
                  <>
                    <div className="flex w-full flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={handleDownload}
                        className="home-page__cta group relative inline-flex items-center justify-center gap-2 rounded-lg border-2 border-cyan-400/60 bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 text-sm font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.5),0_0_20px_rgba(59,130,246,0.3)] transition-all duration-700 hover:-translate-y-1 hover:border-cyan-300 hover:shadow-[0_0_80px_rgba(59,130,246,0.8),0_0_40px_rgba(56,189,248,0.6)] hover:scale-105 shine-button overflow-hidden sm:px-8 sm:py-4 sm:text-base"
                      >
                        <div className="absolute inset-0 bg-gradient-to-r from-cyan-400 via-blue-400 to-sky-400 opacity-0 group-hover:opacity-100 transition-opacity duration-700 animate-gradient bg-[length:200%_auto]"></div>
                        <div className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-700">
                          <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/40 to-transparent animate-pulse"></div>
                        </div>
                        <Sparkles className="relative h-4 w-4 transition-all duration-1000 group-hover:scale-125 group-hover:rotate-[360deg]" />
                        <span className="relative">Download for Mac</span>
                        <ArrowRight className="relative h-4 w-4 transition-all duration-700 group-hover:translate-x-2 group-hover:scale-125" />
                      </button>
                      <button
                        type="button"
                        disabled
                        className="inline-flex items-center justify-center gap-2 rounded-lg border-2 border-slate-700/40 bg-slate-900/70 px-6 py-3 text-sm font-semibold text-slate-500 transition-colors duration-300 opacity-70 cursor-not-allowed sm:px-8 sm:py-4 sm:text-base"
                      >
                        <span>Windows (Soon)</span>
                      </button>
                      <button
                        type="button"
                        disabled
                        className="inline-flex items-center justify-center gap-2 rounded-lg border-2 border-slate-700/40 bg-slate-900/70 px-6 py-3 text-sm font-semibold text-slate-500 transition-colors duration-300 opacity-70 cursor-not-allowed sm:px-8 sm:py-4 sm:text-base"
                      >
                        <span>Linux (Soon)</span>
                      </button>
                    </div>
                    <p className="mt-3 text-xs text-center text-blue-100/70 sm:text-sm">
                      By downloading, you agree to our{' '}
                      <a
                        href="https://aglit.ai/terms"
                        className="text-cyan-300 underline transition-colors duration-300 hover:text-cyan-200"
                      >
                        Terms of Service
                      </a>{' '}
                      and{' '}
                      <a
                        href="https://aglit.ai/privacy"
                        className="text-cyan-300 underline transition-colors duration-300 hover:text-cyan-200"
                      >
                        Privacy Policy
                      </a>
                      . An active OpenAI or Anthropic subscription is required to use Aglit AI.
                    </p>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* Anywhere Access Banner */}
      <section className="relative z-20 border-t border-blue-400/20 bg-blue-500/5 backdrop-blur-sm">
        <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6">
          <div className="flex flex-col items-center gap-2 text-center sm:flex-row sm:justify-between sm:text-left">
            <span className="text-xs font-semibold uppercase tracking-[0.3em] text-cyan-300 sm:text-sm">
              Anywhere Access
            </span>
            <p className="max-w-3xl text-xs text-blue-100/80 sm:text-sm">
              Enable Anywhere Access to control your Computer Agent from your phone or the web. Just download the mobile app or log in at{' '}
              <a
                href="https://aglit.ai"
                className="text-cyan-300 underline transition-colors duration-300 hover:text-cyan-200"
              >
                aglit.ai
              </a>
              .
            </p>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="relative z-10 flex-shrink-0 border-t border-blue-400/10 py-5 bg-gradient-to-b from-transparent via-slate-950/30 to-slate-950/50 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="home-page__footer flex flex-wrap items-center gap-3 text-blue-200/70">
            <p className="text-xs sm:text-sm text-left">© {new Date().getFullYear()} Aglit AI</p>
            <div className="ml-auto flex items-center gap-3 text-xs sm:text-sm">
              <a
                href="https://aglit.ai/privacy"
                className="text-sm font-medium text-blue-300/70 transition-colors duration-300 hover:text-cyan-300 hover:underline"
              >
                Privacy
              </a>
              <a
                href="https://aglit.ai/terms"
                className="text-sm font-medium text-blue-300/70 transition-colors duration-300 hover:text-cyan-300 hover:underline"
              >
                Terms
              </a>
            </div>
          </div>
        </div>
      </footer>

      <ToolBuilderModal
        isOpen={showToolBuilderModal}
        onClose={() => setShowToolBuilderModal(false)}
        onSelect={handleSelectToolBuilder}
      />

      {/* Sidebars */}
      <AgentsSidebar isOpen={showAgentsSidebar} onClose={() => setShowAgentsSidebar(false)} />
      <ChatsSidebar isOpen={showChatsSidebar} onClose={() => setShowChatsSidebar(false)} />
    </div>
  );
}

const computeIsAppHost = () => {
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

export function HomePage() {
  const [isAppHost, setIsAppHost] = useState<boolean>(() => computeIsAppHost());

  useEffect(() => {
    setIsAppHost(computeIsAppHost());
  }, []);

  return isAppHost ? <AppPortalHomePage /> : <MarketingHomePage />;
}

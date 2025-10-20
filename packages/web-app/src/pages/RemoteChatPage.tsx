import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { AlertCircle, Loader2, LogOut, Menu, X } from 'lucide-react';
import {
  persistAccessToken,
  persistRefreshToken,
  readStoredAccessToken,
  useAuth,
  REFRESH_TOKEN_STORAGE_KEY,
  USER_EMAIL_STORAGE_KEY,
} from '../hooks/useAuth';

const buildQueryString = (params: Record<string, string | undefined>) => {
  const searchParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value) {
      searchParams.set(key, value);
    }
  });
  return searchParams.toString();
};

const BUILDER_AGENT_NAMES: Record<string, string> = {
  'agent-builder': 'Agent Builder',
  'task-builder': 'Task Builder',
  'tool-builder': 'Tool Builder',
  'browser-tool-builder': 'Browser Builder',
  'container-builder': 'Container Builder',
};

type RemoteChatError =
  | { type: 'auth' }
  | { type: 'agent_disabled' }
  | { type: 'tunnel_unreachable' }
  | { type: 'generic'; message: string };

const RemoteChatPage = () => {
  const location = useLocation();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const agentId = searchParams.get('agentId');
  const sessionId = searchParams.get('sessionId') || undefined;
  const builderNotice = agentId && BUILDER_AGENT_NAMES[agentId]
    ? `Anywhere Access needs to be enabled for ${BUILDER_AGENT_NAMES[agentId]} on the Desktop App in order to use this agent.`
    : undefined;

  const {
    user,
    isAuthenticated,
    isLoading: authLoading,
    signOut: authSignOut,
    signIn,
  } = useAuth();

  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [error, setError] = useState<RemoteChatError | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [showMobileSettings, setShowMobileSettings] = useState(false);
  const isIOS = useMemo(
    () => typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent),
    []
  );

  useEffect(() => {
    if (!agentId) {
      setError({ type: 'generic', message: 'Agent ID is required to load the chat interface.' });
      setLoading(false);
      return;
    }

    if (authLoading) {
      return;
    }

    const controller = new AbortController();
    const query = buildQueryString({
      agentId,
      sessionId,
    });

    const fetchChat = async () => {
      try {
        setLoading(true);
        setError(null);

        const performFetch = async (accessToken: string | null): Promise<Response> => {
          const headers = new Headers({ Accept: 'text/html' });
          if (accessToken) {
            const bearerValue = `Bearer ${accessToken}`;
            headers.set('x-aglit-authorization', bearerValue);
            headers.set('Authorization', bearerValue);
          }

          if (process.env.NODE_ENV !== 'production' && accessToken) {
            console.debug('[RemoteChat] sending bearer token', accessToken.slice(0, 8));
          }

          return fetch(`/chat?${query}`, {
            method: 'GET',
            headers,
            credentials: 'include',
            signal: controller.signal,
          });
        };

        let token = readStoredAccessToken();
        if (process.env.NODE_ENV !== 'production') {
          console.debug('[RemoteChat] local access token found?', Boolean(token));
        }
        if (!token) {
          token = await tryRefreshAccessToken();
        }

        if (!token) {
          setHtmlContent(null);
          setError({ type: 'auth' });
          return;
        }

        let response = await performFetch(token);

        if (response.status === 401) {
          const newToken = await tryRefreshAccessToken();
          if (newToken) {
            token = newToken;
            response = await performFetch(newToken);
          }
        }

        if (!response.ok) {
          setHtmlContent(null);

          const contentType = response.headers.get('content-type') ?? '';
          let parsedMessage = '';
          if (contentType.includes('application/json')) {
            const payload = (await response.json().catch(() => null)) as
              | { message?: string; error?: string }
              | null;
            parsedMessage = payload?.message || payload?.error || '';
          } else {
            parsedMessage = await response.text().catch(() => '');
          }
          const normalizedMessage = parsedMessage.toLowerCase();

          if (response.status === 401) {
            setError({ type: 'auth' });
            return;
          }

          if (response.status === 403) {
            setError({ type: 'agent_disabled' });
            return;
          }

          if (response.status === 404) {
            if (normalizedMessage.includes('cannot get /chat')) {
              setError({ type: 'tunnel_unreachable' });
            } else if (
              normalizedMessage.includes('remote access tunnel') ||
              normalizedMessage.includes('remote chat domain') ||
              normalizedMessage.includes('remote access is disabled') ||
              normalizedMessage.includes('anywhere access')
            ) {
              setError({ type: 'agent_disabled' });
            } else {
              setError({
                type: 'generic',
                message:
                  parsedMessage ||
                  `Remote chat not found (404 ${response.statusText || 'Not Found'})`,
              });
            }
            return;
          }

          if (response.status === 502 || response.status === 504) {
            setError({ type: 'tunnel_unreachable' });
            return;
          }

          setError({
            type: 'generic',
            message:
              parsedMessage ||
              `Unable to load remote chat (${response.status} ${response.statusText})`,
          });
          return;
        }

        const html = await response.text();
        const remoteUrl = response.url;
        const remoteOrigin = (() => {
          try {
            return new URL(remoteUrl).origin;
          } catch {
            return null;
          }
        })();

        let processedHtml = html;

        if (remoteOrigin) {
          const encodedOrigin = `${remoteOrigin}/`;
          const headTagRegex = /<head([^>]*)>/i;
          if (headTagRegex.test(processedHtml)) {
            if (!/<base\s/i.test(processedHtml)) {
              processedHtml = processedHtml.replace(
                headTagRegex,
                `<head$1><base href="${encodedOrigin}">`
              );
            }
          } else {
            processedHtml = `<base href="${encodedOrigin}">${processedHtml}`;
          }

          const apiBaseRegex = /window\.__API_BASE_URL__\s*=\s*['"][^'"]*['"]\s*;/g;
          processedHtml = processedHtml.replace(
            apiBaseRegex,
            `window.__API_BASE_URL__ = '${remoteOrigin}';`
          );
        }

        setHtmlContent(processedHtml);
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        console.error('Failed to load remote chat:', err);
        setHtmlContent(null);
        setError({
          type: 'generic',
          message:
            err instanceof Error
              ? err.message
              : 'Unable to load remote chat. Please verify Anywhere Access is enabled.',
        });
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    void fetchChat();

    return () => {
      controller.abort();
    };
  }, [agentId, sessionId, authLoading]);

  const handleLogout = async () => {
    try {
      setIsLoggingOut(true);
      await authSignOut();
      window.location.reload();
    } finally {
      setIsLoggingOut(false);
    }
  };

  const tryRefreshAccessToken = useCallback(async (): Promise<string | null> => {
    try {
      if (typeof window === 'undefined') {
        return null;
      }

      const refreshToken = window.localStorage.getItem(REFRESH_TOKEN_STORAGE_KEY);
      if (!refreshToken) {
        return null;
      }

      const userEmail = window.localStorage.getItem(USER_EMAIL_STORAGE_KEY) ?? undefined;

      const response = await fetch('https://app.aglit.ai/api/users/refresh-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ refreshToken, userEmail }),
        credentials: 'include',
      });

      if (!response.ok) {
        if (response.status === 401) {
          persistAccessToken(null);
          persistRefreshToken(null);
        }
        return null;
      }

      const data: {
        accessToken?: string;
        refreshToken?: string;
      } = await response.json();

      if (!data.accessToken) {
        return null;
      }

      persistAccessToken(data.accessToken ?? null);
      if (data.refreshToken) {
        persistRefreshToken(data.refreshToken);
      }

      return data.accessToken;
    } catch (error) {
      console.error('Failed to refresh access token:', error);
      return null;
    }
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-gradient-to-b from-slate-950 via-slate-950/95 to-slate-950 text-blue-100">
      <header className="hidden flex-wrap items-center justify-between gap-3 border-b border-blue-500/20 bg-slate-950/85 px-4 py-4 backdrop-blur md:flex md:px-6">
        <div>
          <p className="text-[11px] uppercase tracking-[0.3em] text-blue-300/70">Anywhere Access</p>
          <h1 className="mt-1 text-xl font-semibold text-blue-100">
            {agentId ? `Chat with ${agentId}` : 'Remote Agent Chat'}
          </h1>
          {sessionId ? (
            <p className="text-[11px] text-blue-300/60">Session {sessionId}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          {isAuthenticated && user ? (
            <>
              <span className="hidden sm:block text-xs text-blue-200/70">{user.email}</span>
              <button
                onClick={handleLogout}
                disabled={isLoggingOut}
                className="inline-flex items-center gap-2 rounded-full border border-blue-500/40 px-3 py-1.5 text-xs font-medium text-blue-100/90 hover:bg-blue-500/10 transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                {isLoggingOut ? 'Signing out…' : 'Logout'}
              </button>
            </>
          ) : (
            <button
              onClick={signIn}
              className="rounded-full border border-blue-500/40 px-3 py-1.5 text-xs font-medium text-blue-100/90 hover:bg-blue-500/10 transition"
            >
              Sign in
            </button>
          )}
        </div>
      </header>

      <main className="relative flex-1">
        {isIOS ? (
          <div className="flex items-center justify-center border-b border-blue-500/10 bg-blue-500/5 px-4 py-2 text-center text-[11px] font-medium text-blue-200/80 sm:text-xs">
            {/* TODO: replace with deep link to the native iOS app once published */}
            Install the Aglit mobile app for a better Anywhere Access experience on iOS.
          </div>
        ) : null}
        {builderNotice ? (
          <div className="mx-auto max-w-3xl px-4 pt-4">
            <div className="rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3 text-xs text-blue-200/80">
              {builderNotice}
            </div>
          </div>
        ) : null}
        <div className="absolute right-4 top-4 z-20 md:hidden">
          <button
            onClick={() => setShowMobileSettings(true)}
            className="inline-flex items-center justify-center rounded-full border border-blue-400/30 bg-blue-500/10 p-2 text-blue-200/80 backdrop-blur transition-colors duration-200 hover:border-blue-400/50 hover:text-white"
            aria-label="Open settings"
          >
            <Menu className="h-4 w-4" />
          </button>
        </div>
        {loading ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-blue-200/80">
            <Loader2 className="h-10 w-10 animate-spin text-blue-300" />
            <span className="text-sm">Connecting to remote chat…</span>
          </div>
        ) : error ? (
          error.type === 'auth' ? (
            <div className="flex h-full flex-col items-center justify-center gap-4 text-center px-6">
              <AlertCircle className="h-10 w-10 text-amber-400" />
              <div>
                <p className="text-sm font-semibold text-blue-100 mb-1">Sign in required</p>
                <p className="text-xs text-blue-200/70 max-w-md">
                  Use your Google account to continue chatting with this agent.
                </p>
              </div>
              <button
                onClick={signIn}
                className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 hover:bg-blue-500/10 transition"
              >
                Sign in
              </button>
            </div>
          ) : error.type === 'agent_disabled' ? (
            <div className="flex h-full flex-col items-center justify-center gap-4 text-center px-6">
              <AlertCircle className="h-10 w-10 text-amber-400" />
              <div>
                <p className="text-sm font-semibold text-blue-100 mb-1">Anywhere Access unavailable</p>
                <p className="text-xs text-blue-200/70 max-w-md">
                  This agent is not currently available through Anywhere Access. Enable it from the
                  desktop app and try again.
                </p>
              </div>
              <button
                onClick={() => window.location.reload()}
                className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 hover:bg-blue-500/10 transition"
              >
                Refresh
              </button>
            </div>
          ) : error.type === 'tunnel_unreachable' ? (
            <div className="flex h-full flex-col items-center justify-center gap-4 text-center px-6">
              <AlertCircle className="h-10 w-10 text-amber-400" />
              <div>
                <p className="text-sm font-semibold text-blue-100 mb-1">Connecting to desktop agent…</p>
                <p className="text-xs text-blue-200/70 max-w-md">
                  We couldn’t reach the agent’s remote tunnel. Make sure the Aglit desktop app is
                  running on your Mac and wait a minute for the tunnel to reconnect.
                </p>
              </div>
              <button
                onClick={() => window.location.reload()}
                className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 hover:bg-blue-500/10 transition"
              >
                Try again
              </button>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-4 text-center px-6">
              <AlertCircle className="h-10 w-10 text-amber-400" />
              <div>
                <p className="text-sm font-semibold text-blue-100 mb-1">Unable to load remote chat</p>
                <p className="text-xs text-blue-200/70 max-w-md">{error.message}</p>
              </div>
              <button
                onClick={() => window.location.reload()}
                className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 hover:bg-blue-500/10 transition"
              >
                Retry
              </button>
            </div>
          )
        ) : htmlContent ? (
          <div className="relative h-full w-full">
            <iframe
              title="Remote Agent Chat"
              srcDoc={htmlContent}
              className="h-full w-full border-0"
              sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
            />
          </div>
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-blue-200/70">
            Chat content unavailable.
          </div>
        )}
      </main>

      {showMobileSettings ? (
        <div className="fixed inset-0 z-30 flex items-center justify-end bg-slate-950/80 px-4 pb-8 pt-16 text-blue-100 md:hidden">
          <div className="w-full max-w-xs rounded-2xl border border-blue-400/20 bg-slate-900/95 p-5 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-[0.35em] text-blue-300/70">
                Settings
              </p>
              <button
                onClick={() => setShowMobileSettings(false)}
                className="rounded-full border border-blue-400/20 p-2 text-blue-200/70 transition-colors hover:border-blue-400/40 hover:text-white"
                aria-label="Close settings"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {isAuthenticated && user ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3 text-sm text-blue-200/80">
                  {user.email}
                </div>
                <button
                  onClick={handleLogout}
                  disabled={isLoggingOut}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-red-400/40 bg-red-500/10 px-4 py-2 text-sm font-semibold text-red-200 transition hover:border-red-300/60 hover:bg-red-500/20 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <LogOut className="h-4 w-4" />
                  {isLoggingOut ? 'Signing out…' : 'Sign Out'}
                </button>
              </div>
            ) : (
              <div className="space-y-3 text-sm text-blue-200/80">
                <p>Sign in to continue chatting with this agent.</p>
                <button
                  onClick={signIn}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-blue-400/30 bg-blue-500/10 px-4 py-2 font-semibold text-blue-100 transition hover:border-blue-400/50 hover:bg-blue-500/20"
                >
                  Sign in with Google
                </button>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default RemoteChatPage;

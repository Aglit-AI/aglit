import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { AlertCircle, Loader2, LogOut } from 'lucide-react';
import { readStoredAccessToken, useAuth } from '../hooks/useAuth';

const buildQueryString = (params: Record<string, string | undefined>) => {
  const searchParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value) {
      searchParams.set(key, value);
    }
  });
  return searchParams.toString();
};

type RemoteChatError =
  | { type: 'auth' }
  | { type: 'access' }
  | { type: 'generic'; message: string };

const RemoteChatPage = () => {
  const location = useLocation();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const agentId = searchParams.get('agentId');
  const sessionId = searchParams.get('sessionId') || undefined;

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
    const token = readStoredAccessToken() || '';
    const query = buildQueryString({
      agentId,
      sessionId,
    });

    const fetchChat = async () => {
      try {
        setLoading(true);
        setError(null);

        const response = await fetch(`/chat?${query}`, {
          method: 'GET',
          headers: {
            Accept: 'text/html',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          credentials: 'include',
          signal: controller.signal,
        });

        if (!response.ok) {
          if (response.status === 401) {
            setHtmlContent(null);
            setError({ type: 'auth' });
            return;
          }
          if (response.status === 403) {
            setHtmlContent(null);
            setError({ type: 'access' });
            return;
          }

          const reason = await response.text().catch(() => '');
          throw new Error(
            reason || `Unable to load remote chat (${response.status} ${response.statusText})`
          );
        }

        const html = await response.text();
        setHtmlContent(html);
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

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-950 via-slate-950/95 to-slate-950 text-blue-100 flex flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-blue-500/20 bg-slate-950/85 backdrop-blur">
        <div>
          <p className="text-xs uppercase tracking-[0.25em] text-blue-300/70">Anywhere Access</p>
          <h1 className="mt-1 text-lg font-semibold text-blue-100">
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
          <button
            onClick={() => {
              if (window.history.length > 1) {
                window.history.back();
              } else {
                window.close();
              }
            }}
            className="rounded-full border border-blue-500/30 px-3 py-1.5 text-xs font-medium text-blue-200/80 hover:bg-blue-500/10 transition"
          >
            Close
          </button>
        </div>
      </header>

      <main className="flex-1 relative">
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
          ) : error.type === 'access' ? (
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
          <iframe
            title="Remote Agent Chat"
            srcDoc={htmlContent}
            className="h-full w-full border-0"
            sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-blue-200/70">
            Chat content unavailable.
          </div>
        )}
      </main>
    </div>
  );
};

export default RemoteChatPage;

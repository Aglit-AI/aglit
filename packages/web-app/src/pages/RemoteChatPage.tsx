import { useEffect, useMemo, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { AlertCircle, Loader2 } from '../components/icons';
import { redirectToLogin, useAuth } from '../hooks/useAuth';

const BUILDER_AGENT_NAMES: Record<string, string> = {
  'agent-builder': 'Agent Builder',
  'task-builder': 'Task Builder',
  'tool-builder': 'Tool Builder',
  'browser-tool-builder': 'Browser Builder',
  'container-builder': 'Container Builder',
};

const USER_REMOTE_BASE_PATH = '/remote-access/user';

type RemoteChatError =
  | { type: 'auth' }
  | { type: 'agent_disabled' }
  | { type: 'tunnel_unreachable' }
  | { type: 'generic'; message: string };

const RemoteChatPage = () => {
  const location = useLocation();
  const params = useParams<{ agentId?: string; sessionId?: string }>();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);

  const agentIdFromPath = params.agentId ? params.agentId.trim() : '';
  const agentIdFromQuery = searchParams.get('agentId')?.trim() ?? '';
  const agentId = agentIdFromPath || agentIdFromQuery || null;

  const sessionIdFromPath = params.sessionId ? params.sessionId.trim() : '';
  const sessionIdFromQuery = searchParams.get('sessionId')?.trim() ?? '';
  const sessionId = sessionIdFromPath || sessionIdFromQuery || undefined;

  const builderNotice = agentId && BUILDER_AGENT_NAMES[agentId]
    ? `Anywhere Access needs to be enabled for ${BUILDER_AGENT_NAMES[agentId]} on the Desktop App in order to use this agent.`
    : undefined;

  const requestPath = useMemo(() => {
    const params = new URLSearchParams(location.search);
    if (agentId) {
      params.set('agentId', agentId);
    }
    if (sessionId) {
      params.set('sessionId', sessionId);
    }

    if (params.has('agent')) {
      params.delete('agent');
    }

    const basePath =
      agentId && agentId.length > 0
        ? `/agents/${encodeURIComponent(agentId)}/chats${
            sessionId && sessionId.length > 0 ? `/${encodeURIComponent(sessionId)}` : ''
          }`
        : location.pathname || '/remote-access/user';

    const queryString = params.toString();
    return queryString ? `${basePath}?${queryString}` : basePath;
  }, [agentId, sessionId, location.pathname, location.search]);

  const { isLoading: authLoading, signIn } = useAuth();

  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [error, setError] = useState<RemoteChatError | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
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
    const fetchChat = async () => {
      try {
        setLoading(true);
        setError(null);

        const response = await fetch(requestPath, {
          method: 'GET',
          headers: {
            Accept: 'text/html',
            'Cache-Control': 'no-cache',
            'X-Requested-With': 'XMLHttpRequest',
          },
          cache: 'no-store',
          credentials: 'include',
          signal: controller.signal,
        });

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
            redirectToLogin();
            return;
          }

          if (response.status === 403) {
            setError({ type: 'agent_disabled' });
            return;
          }

          if (response.status === 404) {
            if (
              normalizedMessage.includes(`cannot get ${USER_REMOTE_BASE_PATH}`) ||
              normalizedMessage.includes('cannot get /agents/')
            ) {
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
  }, [agentId, sessionId, authLoading, requestPath]);

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-blue-100">
      {builderNotice ? (
        <div className="border-b border-blue-500/10 bg-blue-500/5 px-4 py-2 text-center text-xs text-blue-200/80">
          {builderNotice}
        </div>
      ) : null}
      {isIOS ? (
        <div className="border-b border-blue-500/10 bg-blue-500/5 px-4 py-2 text-center text-[11px] text-blue-200/80">
          Install the Aglit mobile app for a better Anywhere Access experience on iOS.
        </div>
      ) : null}
      <main className="flex flex-1 items-stretch justify-center">
        {loading ? (
          <div className="flex w-full flex-col items-center justify-center gap-3 text-blue-200/80">
            <Loader2 className="h-10 w-10 animate-spin text-blue-300" />
            <span className="text-sm">Connecting to remote chat…</span>
          </div>
        ) : error ? (
          error.type === 'auth' ? (
            <div className="flex w-full flex-col items-center justify-center gap-4 px-6 text-center">
              <AlertCircle className="h-10 w-10 text-amber-400" />
              <div>
                <p className="mb-1 text-sm font-semibold text-blue-100">Sign in required</p>
                <p className="text-xs text-blue-200/70">
                  Use your Google account to continue chatting with this agent.
                </p>
              </div>
              <button
                onClick={signIn}
                className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 transition hover:bg-blue-500/10"
              >
                Sign in
              </button>
            </div>
          ) : error.type === 'agent_disabled' ? (
            <div className="flex w-full flex-col items-center justify-center gap-4 px-6 text-center">
              <AlertCircle className="h-10 w-10 text-amber-400" />
              <div>
                <p className="mb-1 text-sm font-semibold text-blue-100">Anywhere Access unavailable</p>
                <p className="text-xs text-blue-200/70">
                  This agent is not currently available through Anywhere Access. Enable it from the
                  desktop app and try again.
                </p>
              </div>
              <button
                onClick={() => window.location.reload()}
                className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 transition hover:bg-blue-500/10"
              >
                Refresh
              </button>
            </div>
          ) : error.type === 'tunnel_unreachable' ? (
            <div className="flex w-full flex-col items-center justify-center gap-4 px-6 text-center">
              <AlertCircle className="h-10 w-10 text-amber-400" />
              <div>
                <p className="mb-1 text-sm font-semibold text-blue-100">
                  Connecting to desktop agent…
                </p>
                <p className="text-xs text-blue-200/70">
                  We couldn’t reach the agent’s remote tunnel. Make sure the Aglit desktop app is
                  running on your Mac and wait a minute for the tunnel to reconnect.
                </p>
              </div>
              <button
                onClick={() => window.location.reload()}
                className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 transition hover:bg-blue-500/10"
              >
                Try again
              </button>
            </div>
          ) : (
            <div className="flex w-full flex-col items-center justify-center gap-4 px-6 text-center">
              <AlertCircle className="h-10 w-10 text-amber-400" />
              <div>
                <p className="mb-1 text-sm font-semibold text-blue-100">
                  Unable to load remote chat
                </p>
                <p className="text-xs text-blue-200/70">{error.message}</p>
              </div>
              <button
                onClick={() => window.location.reload()}
                className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 transition hover:bg-blue-500/10"
              >
                Retry
              </button>
            </div>
          )
        ) : htmlContent ? (
          <iframe
            key={requestPath}
            title="Remote Agent Chat"
            srcDoc={htmlContent}
            className="h-full w-full flex-1 border-0"
            sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-sm text-blue-200/70">
            Chat content unavailable.
          </div>
        )}
      </main>
    </div>
  );
};

export default RemoteChatPage;

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';

import { AlertCircle, ArrowLeft, Loader2, LogOut, Menu, X } from '../components/icons';
import { AnywhereAccessHint } from '../components/AnywhereAccessHint';
import { AnywhereAccessSetupDialog } from '../components/AnywhereAccessSetupDialog';
import anywhereAccessScreenshot from '../assets/anywhere-access-setup.png';
import { APP_CHAT_BASE_URL } from '../config';
import { redirectToLogin, useAuth } from '../hooks/useAuth';
import { useStartupSplash } from '../hooks/useStartupSplash';

/**
 * Detect if we're running inside a React Native WebView.
 */
const detectMobileEmbed = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const bridge = (window as any).ReactNativeWebView;
  return typeof bridge?.postMessage === 'function';
};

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
  | { type: 'device_setup_required' }
  | { type: 'agent_disabled' }
  | { type: 'tunnel_unreachable' }
  | { type: 'generic'; message: string };

const RemoteChatPage = () => {
  const location = useLocation();
  const params = useParams<{ agentId?: string; sessionId?: string }>();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const [isMobileEmbed] = useState(detectMobileEmbed);

  const handleMobileBack = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const bridge = (window as any).ReactNativeWebView;
    if (bridge && typeof bridge.postMessage === 'function') {
      bridge.postMessage(JSON.stringify({ type: 'mobileBackTapped' }));
      return;
    }
    window.history.back();
  }, []);

  const agentIdFromPath = params.agentId ? params.agentId.trim() : '';
  const agentIdFromQuery = searchParams.get('agentId')?.trim() ?? '';
  const agentId = agentIdFromPath || agentIdFromQuery || null;

  const sessionIdFromPath = params.sessionId ? params.sessionId.trim() : '';
  const sessionIdFromQuery = searchParams.get('sessionId')?.trim() ?? '';
  const sessionId = sessionIdFromPath || sessionIdFromQuery || undefined;
  const accessTokenFromQuery = searchParams.get('accessToken')?.trim() ?? '';

  const builderNotice =
    agentId && BUILDER_AGENT_NAMES[agentId]
      ? `Anywhere Access needs to be enabled for ${BUILDER_AGENT_NAMES[agentId]} on the Desktop App in order to use this agent.`
      : undefined;

  const sanitizeChatHtml = useMemo(() => {
    const cspMetaPattern =
      /<meta\b[^>]*http-equiv\s*=\s*['"]?\s*content-security-policy\s*['"]?[^>]*>/gi;
    const normalizeLogoUrls = (html: string) =>
      html
        .replace(/https?:\/\/[^"' ]*\/agents\/root-agent\/logo\.png/gi, '/logo.png')
        .replace(/\/agents\/root-agent\/logo\.png/gi, '/logo.png');
    return (raw: string, targetPath: string): string => {
      const stripped = normalizeLogoUrls(raw.replace(cspMetaPattern, ''));
      const targetUrl = `${APP_CHAT_BASE_URL.replace(/\/$/, '')}${targetPath}`;
      const bootstrapScript = `<script>(function(){try{history.replaceState(null,'','${targetUrl.replace(/'/g, '\\u0027')}');window.__AGLIT_EMBEDDED_REMOTE_CHAT__=true;}catch(e){console.warn('remote chat history shim failed',e);}})();</script>`;
      const viewportPatch = `<style>html,body{width:100vw;max-width:100vw;height:100svh;min-height:100svh;} .remote-chat-page{width:100vw;max-width:100vw;min-height:100svh;height:100svh;max-height:100svh;}</style>`;
      if (stripped.includes('</head>')) {
        return stripped.replace('</head>', `${bootstrapScript}${viewportPatch}</head>`);
      }
      return `${bootstrapScript}${viewportPatch}${stripped}`;
    };
  }, []);

  const requestPath = useMemo(() => {
    const params = new URLSearchParams(location.search);
    if (agentId) {
      params.set('agentId', agentId);
    }
    if (sessionId) {
      params.set('sessionId', sessionId);
    } else {
      params.delete('sessionId');
    }

    if (params.has('agent')) {
      params.delete('agent');
    }

    const queryString = params.toString();
    return queryString ? `${USER_REMOTE_BASE_PATH}?${queryString}` : USER_REMOTE_BASE_PATH;
  }, [agentId, sessionId, location.search]);

  const { user, isAuthenticated, isLoading: authLoading, signOut: authSignOut, signIn } = useAuth();

  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [error, setError] = useState<RemoteChatError | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [chatReady, setChatReady] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [showMobileSettings, setShowMobileSettings] = useState(false);
  const [showAnywhereAccessDialog, setShowAnywhereAccessDialog] = useState(false);
  const isIOS = useMemo(
    () => typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent),
    []
  );

  useStartupSplash(!authLoading && chatReady);

  useEffect(() => {
    setChatReady(false);
  }, [requestPath]);

  // Allow local debugging: accept ?accessToken=... to seed remote user auth
  useEffect(() => {
    if (!accessTokenFromQuery) {
      return;
    }
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = accessTokenFromQuery;
  }, [accessTokenFromQuery]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data && typeof data === 'object' && data.type === 'REMOTE_CHAT_READY') {
        setChatReady(true);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  useEffect(() => {
    if (chatReady) {
      return;
    }
    const timer = window.setTimeout(() => {
      setChatReady(true);
    }, 15000);
    return () => window.clearTimeout(timer);
  }, [chatReady]);

  useEffect(() => {
    if (error?.type === 'agent_disabled' || error?.type === 'device_setup_required') {
      setShowAnywhereAccessDialog(true);
    }
  }, [error?.type]);

  useEffect(() => {
    if (!agentId) {
      setError({ type: 'generic', message: 'Agent ID is required to load the chat interface.' });
      setLoading(false);
      setChatReady(true);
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
          let parsedPayload: { message?: string; error?: string; reason?: string; requiresTwoFactor?: boolean } | null =
            null;
          if (contentType.includes('application/json')) {
            parsedPayload = (await response.json().catch(() => null)) as {
              message?: string;
              error?: string;
              reason?: string;
              requiresTwoFactor?: boolean;
            } | null;
            parsedMessage = parsedPayload?.message || parsedPayload?.error || '';
          } else {
            parsedMessage = await response.text().catch(() => '');
          }
          const normalizedMessage = parsedMessage.toLowerCase();
          const requiresDeviceSetup =
            parsedPayload?.requiresTwoFactor === true ||
            (typeof parsedPayload?.reason === 'string' &&
              ['challenge_required', 'signing_key_missing', 'signature_required', 'no_encryption_key', 'encryption_required', 'invalid_session'].includes(
                parsedPayload.reason
              ));

          if (response.status === 401) {
            if (requiresDeviceSetup) {
              setError({ type: 'device_setup_required' });
            } else {
              setError({ type: 'auth' });
              redirectToLogin();
            }
            setChatReady(true);
            return;
          }

          if (response.status === 403) {
            setError({ type: requiresDeviceSetup ? 'device_setup_required' : 'agent_disabled' });
            setChatReady(true);
            return;
          }

          if (response.status === 404) {
            if (
              normalizedMessage.includes(`cannot get ${USER_REMOTE_BASE_PATH}`) ||
              normalizedMessage.includes('cannot get /agents/')
            ) {
              setError({ type: 'tunnel_unreachable' });
              setChatReady(true);
            } else if (
              normalizedMessage.includes('remote access tunnel') ||
              normalizedMessage.includes('remote chat domain') ||
              normalizedMessage.includes('remote access is disabled') ||
              normalizedMessage.includes('anywhere access')
            ) {
              setError({ type: 'agent_disabled' });
              setChatReady(true);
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
            setChatReady(true);
            return;
          }

          setError({
            type: 'generic',
            message:
              parsedMessage ||
              `Unable to load remote chat (${response.status} ${response.statusText})`,
          });
          setChatReady(true);
          return;
        }

        const html = await response.text();
        setHtmlContent(sanitizeChatHtml(html, requestPath));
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
        setChatReady(true);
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

  const handleLogout = async () => {
    try {
      setIsLoggingOut(true);
      await authSignOut();
    } finally {
      setIsLoggingOut(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-blue-100">
      {builderNotice ? (
        <div className="border-b border-blue-500/10 bg-blue-500/5 px-4 py-2 text-center text-xs text-blue-200/80">
          {builderNotice}
        </div>
      ) : null}
      {isIOS ? (
        <div className="border-b border-blue-500/10 bg-blue-500/5 px-4 py-2 text-center text-[11px] text-blue-200/80">
          <a
            href="https://apps.apple.com/us/app/aglit-ai/id6754395814"
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-300 hover:text-blue-200 underline"
          >
            Download our iOS app
          </a>
          {' '}for a better Anywhere Access experience.
        </div>
      ) : null}
      <header className="hidden flex-wrap items-center justify-between gap-3 border-b border-blue-500/20 bg-slate-950/85 px-4 py-4 backdrop-blur md:flex md:px-6">
        <div>
          <p className="text-[11px] uppercase tracking-[0.3em] text-blue-300/70">Anywhere Access</p>
          <h1 className="mt-1 text-xl font-semibold text-blue-100">
            {agentId ? `Chat with ${agentId}` : 'Remote Agent Chat'}
          </h1>
          {sessionId ? <p className="text-[11px] text-blue-300/60">Session {sessionId}</p> : null}
        </div>
        <div className="flex items-center gap-3">
          {isAuthenticated && user ? (
            <>
              <span className="hidden sm:block text-xs text-blue-200/70">{user.email}</span>
              <button
                onClick={handleLogout}
                disabled={isLoggingOut}
                className="inline-flex items-center gap-2 rounded-full border border-blue-500/40 px-3 py-1.5 text-xs font-medium text-blue-100/90 transition hover:bg-blue-500/10 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                {isLoggingOut ? 'Signing out…' : 'Logout'}
              </button>
            </>
          ) : (
            <button
              onClick={signIn}
              className="rounded-full border border-blue-500/40 px-3 py-1.5 text-xs font-medium text-blue-100/90 transition hover:bg-blue-500/10"
            >
              Sign in
            </button>
          )}
        </div>
      </header>

      <main className="flex flex-1 items-stretch justify-center">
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
          ) : error.type === 'agent_disabled' || error.type === 'device_setup_required' ? (
            <div className="flex w-full flex-col items-center justify-center gap-4 px-6 text-center">
              <AlertCircle className="h-10 w-10 text-amber-400" />
              <div>
                <p className="mb-1 text-sm font-semibold text-blue-100">
                  Anywhere Access setup required
                </p>
                <p className="text-xs text-blue-200/70">
                  Enable Anywhere Access in the desktop app, then complete 2FA here.
                </p>
                <div className="mt-3">
                  <AnywhereAccessHint onOpenDialog={() => setShowAnywhereAccessDialog(true)} />
                </div>
              </div>
              <div className="flex items-center gap-3">
                {isMobileEmbed && (
                  <button
                    onClick={handleMobileBack}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-500/40 px-4 py-1.5 text-xs font-medium text-slate-200/80 transition hover:bg-slate-500/10"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back
                  </button>
                )}
                <button
                  onClick={() => window.location.reload()}
                  className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 transition hover:bg-blue-500/10"
                >
                  Refresh
                </button>
              </div>
            </div>
          ) : error.type === 'tunnel_unreachable' ? (
            <div className="flex w-full flex-col items-center justify-center gap-4 px-6 text-center">
              <AlertCircle className="h-10 w-10 text-amber-400" />
              <div>
                <p className="mb-1 text-sm font-semibold text-blue-100">
                  Connecting to desktop agent…
                </p>
                <p className="text-xs text-blue-200/70">
                  We couldn't reach the agent's remote tunnel. Make sure the Aglit desktop app is
                  running on your Mac and wait a minute for the tunnel to reconnect.
                </p>
              </div>
              <div className="flex items-center gap-3">
                {isMobileEmbed && (
                  <button
                    onClick={handleMobileBack}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-500/40 px-4 py-1.5 text-xs font-medium text-slate-200/80 transition hover:bg-slate-500/10"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back
                  </button>
                )}
                <button
                  onClick={() => window.location.reload()}
                  className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 transition hover:bg-blue-500/10"
                >
                  Try again
                </button>
              </div>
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
              <div className="flex items-center gap-3">
                {isMobileEmbed && (
                  <button
                    onClick={handleMobileBack}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-500/40 px-4 py-1.5 text-xs font-medium text-slate-200/80 transition hover:bg-slate-500/10"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back
                  </button>
                )}
                <button
                  onClick={() => window.location.reload()}
                  className="rounded-md border border-blue-500/40 px-4 py-1.5 text-xs font-medium text-blue-200/80 transition hover:bg-blue-500/10"
                >
                  Retry
                </button>
              </div>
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

      <AnywhereAccessSetupDialog
        isOpen={showAnywhereAccessDialog}
        onClose={() => setShowAnywhereAccessDialog(false)}
        onComplete={() => {
          setShowAnywhereAccessDialog(false);
          window.location.reload();
        }}
        userEmail={user?.email ?? null}
        screenshotSrc={anywhereAccessScreenshot}
      />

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

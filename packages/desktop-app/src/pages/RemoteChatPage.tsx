import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';

import { ApiKeyLoginDialog } from '../components/ApiKeyLoginDialog';
import { SessionDialog } from '../components/session-viewer/session-dialog/SessionDialog';
import { getRemoteUserAuthHeaders } from '../config/api';
import api from '../hooks/api';
import { useActiveSessionsStream } from '../hooks/useActiveSessionsStream';
import { type LiveStreamEntry, useSessionStreamingStore } from '../stores/sessionStreamingStore';
import type { StreamInteractionDefinition } from '../types/streamInteractionTypes';

interface PersistedStreamSnapshot {
  kind: 'image' | 'video' | 'text';
  src?: string | null;
  mimeType?: string | null;
  text?: string | null;
  format?: 'plain' | 'ansi' | 'markdown';
  label?: string | null;
  updatedAt?: number | null;
  streamId?: string | null;
  sessionId?: string | null;
  metadata?: Record<string, unknown> | null;
  interaction?: StreamInteractionDefinition | null;
}

type PersistedSnapshotCollection =
  | PersistedStreamSnapshot[]
  | Record<string, PersistedStreamSnapshot | null | undefined>
  | null
  | undefined;

interface RemoteChatConfigPayload {
  preferences?: {
    showBrowserStream?: boolean;
    showDesktopStream?: boolean;
    showTerminalStream?: boolean;
    hideToolUse?: boolean;
  };
  initialMessage?: string | null;
  customThemeCss?: string | null;
  browserSnapshotsBySession?: Record<string, PersistedSnapshotCollection>;
  terminalSnapshotsBySession?: Record<string, PersistedSnapshotCollection>;
  requireApiKey?: boolean;
  activeSessionId?: string | null;
}

const normalizeExamplePhrases = (input: unknown): AgentConfig['examplePhrases'] => {
  if (!Array.isArray(input)) {
    return [];
  }

  return input
    .map(entry => {
      if (!entry) return null;
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        return trimmed ? { phrase: trimmed } : null;
      }
      if (
        typeof entry === 'object' &&
        typeof (entry as { phrase?: unknown }).phrase === 'string' &&
        (entry as { phrase: string }).phrase.trim()
      ) {
        return { phrase: (entry as { phrase: string }).phrase.trim() };
      }
      return null;
    })
    .filter((item): item is { phrase: string } => Boolean(item?.phrase));
};

const normalizeAgentForRemoteChat = (agent: AgentConfig | null | undefined): AgentConfig | null => {
  if (!agent) {
    return null;
  }
  const raw = agent as AgentConfig & { example_phrases?: unknown };
  const exampleSource = Array.isArray(raw.examplePhrases)
    ? raw.examplePhrases
    : Array.isArray(raw.example_phrases)
      ? raw.example_phrases
      : [];
  return {
    ...agent,
    examplePhrases: normalizeExamplePhrases(exampleSource),
  };
};

/**
 * RemoteChatPage - A full-screen, mobile-friendly chat interface for remote agents
 * This reuses the SessionDialog component but renders it in a standalone page context
 */
export function RemoteChatPage() {
  const [agent, setAgent] = useState<AgentConfig | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [hasInjectedAgent, setHasInjectedAgent] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [streamPreferencesOverride, setStreamPreferencesOverride] = useState<{
    browser?: boolean;
    app?: boolean;
    desktop?: boolean;
    terminal?: boolean;
    hideToolUse?: boolean;
  } | null>(null);
  const [persistedSnapshotConfig, setPersistedSnapshotConfig] =
    useState<RemoteChatConfigPayload | null>(null);
  const [isMobileEmbed, setIsMobileEmbed] = useState(false);
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const sessionStatusRef = useRef<Record<string, string | undefined>>({});
  const [forkSessionId, setForkSessionId] = useState<string | null>(null);
  const [sessionIdParam, setSessionIdParam] = useState<string | null>(null);
  const [sessionContextParam, setSessionContextParam] = useState<string | null>(null);
  const [sessionExampleFilterParam, setSessionExampleFilterParam] = useState<
    string | string[] | null
  >(null);
  const allowLocalBypass = useMemo(
    () => typeof window !== 'undefined' && (window as any).__ALLOW_LOCAL_REMOTE_CHAT__ === true,
    []
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    (window as any).__PUBLIC_CHAT_MODE__ = true;
    return () => {
      delete (window as any).__PUBLIC_CHAT_MODE__;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const bridge = (window as any).ReactNativeWebView;
    setIsMobileEmbed(typeof bridge?.postMessage === 'function');
  }, []);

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

  const remoteChatBasePath = useMemo(() => {
    if (typeof window === 'undefined') {
      return '/remote-access/public';
    }
    const injected = (window as any).__REMOTE_CHAT_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return injected.replace(/\/$/, '');
    }
    return '/remote-access/public';
  }, []);

  const remoteChatApiBasePath = useMemo(() => {
    if (typeof window === 'undefined') {
      return '/remote-access/public/api';
    }
    const injected = (window as any).__REMOTE_CHAT_API_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return injected.replace(/\/$/, '');
    }
    return `${remoteChatBasePath}/api`;
  }, [remoteChatBasePath]);

  const remoteChatAuthPath = useMemo(
    () => `${remoteChatApiBasePath}/sessions/auth`,
    [remoteChatApiBasePath]
  );

  const normalizeProvider = useCallback((provider?: string | null): 'claude' | 'codex' => {
    if (!provider) {
      return 'claude';
    }
    const normalized = provider.trim().toLowerCase();
    if (normalized === 'codex' || normalized === 'openai' || normalized === 'chatgpt') {
      return 'codex';
    }
    if (normalized === 'claude' || normalized === 'anthropic') {
      return 'claude';
    }
    return 'claude';
  }, []);

  const resolvedProvider = useMemo(() => normalizeProvider(agent?.provider), [
    agent?.provider,
    normalizeProvider,
  ]);

  const resolvedModel = useMemo(() => {
    if (typeof agent?.model === 'string' && agent.model.trim().length > 0) {
      return agent.model.trim();
    }
    return null;
  }, [agent?.model]);

  useActiveSessionsStream(isAuthenticated || allowLocalBypass);

  // Check for injected config first (always available, even without auth)
  useEffect(() => {
    const injectedAgentId = (window as any).__AGENT_ID__;
    const injectedAgentConfig = (window as any).__AGENT_CONFIG__;

    if (injectedAgentId && injectedAgentConfig) {
      console.log('Using injected agent config for remote chat:', injectedAgentId);
      setAgentId(injectedAgentId);
      setAgent(normalizeAgentForRemoteChat(injectedAgentConfig as AgentConfig));
      setHasInjectedAgent(true);
    }
  }, []);

  useEffect(() => {
    const injectedConfig = (window as any).__PUBLIC_CHAT_CONFIG__ as
      | RemoteChatConfigPayload
      | undefined;
    if (injectedConfig) {
      setPersistedSnapshotConfig(injectedConfig);
    }
  }, []);

  useEffect(() => {
    const preferences = persistedSnapshotConfig?.preferences;
    if (!preferences) {
      setStreamPreferencesOverride(null);
      return;
    }

    const showBrowser =
      typeof preferences.showBrowserStream === 'boolean'
        ? preferences.showBrowserStream
        : preferences.showDesktopStream !== false;
    const showTerminal = preferences.showTerminalStream !== false;
    const hideToolUse = preferences.hideToolUse === true;

    setStreamPreferencesOverride({
      browser: showBrowser,
      terminal: showTerminal,
      hideToolUse,
    });
  }, [persistedSnapshotConfig?.preferences]);

  // Fetch chat config once on mount (config is static and doesn't change during session)
  useEffect(() => {
    if (!agentId) {
      return;
    }

    if (!allowLocalBypass && !isAuthenticated) {
      return;
    }

    const fetchChatConfig = async () => {
      try {
        const payload = await api.call<{ config?: RemoteChatConfigPayload } | null>({
          method: 'GET',
          path: '/agents/:agentId/chat-config',
          params: { agentId },
        });

        if (payload?.config) {
          setPersistedSnapshotConfig(payload.config as RemoteChatConfigPayload);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.toLowerCase().includes('404')) {
          console.warn(
            '[RemoteChat] Chat config endpoint unavailable for remote chat environment.'
          );
          return;
        }
        console.warn('[RemoteChat] Failed to load chat config:', error);
      }
    };

    void fetchChatConfig();
  }, [agentId, isAuthenticated, allowLocalBypass]);

  useEffect(() => {
    const styleId = 'public-chat-custom-theme';
    const existing = document.getElementById(styleId);
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }

    const css = persistedSnapshotConfig?.customThemeCss;
    if (!css || typeof css !== 'string' || css.trim().length === 0) {
      return;
    }

    const styleElement = document.createElement('style');
    styleElement.id = styleId;
    styleElement.textContent = css;
    document.head.appendChild(styleElement);

    return () => {
      if (styleElement.parentNode) {
        styleElement.parentNode.removeChild(styleElement);
      }
    };
  }, [persistedSnapshotConfig?.customThemeCss]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const forkParam = params.get('forkSession');
    setForkSessionId(forkParam && forkParam.trim().length > 0 ? forkParam.trim() : null);
    const sessionParam = params.get('sessionId');
    setSessionIdParam(sessionParam && sessionParam.trim().length > 0 ? sessionParam.trim() : null);
    const contextParam = params.get('context');
    setSessionContextParam(
      contextParam && contextParam.trim().length > 0 ? contextParam.trim() : null
    );
    const exampleFilters = params.getAll('examplePhraseFilter');
    if (exampleFilters.length === 0) {
      setSessionExampleFilterParam(null);
    } else if (exampleFilters.length === 1) {
      const raw = exampleFilters[0];
      const parts = raw
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
      if (parts.length === 0) {
        setSessionExampleFilterParam(null);
      } else if (parts.length === 1) {
        setSessionExampleFilterParam(parts[0]);
      } else {
        setSessionExampleFilterParam(parts);
      }
    } else {
      const normalized = exampleFilters.map(value => value.trim()).filter(Boolean);
      setSessionExampleFilterParam(normalized.length > 0 ? normalized : null);
    }
  }, []);

  useEffect(() => {
    const activeSessionId = persistedSnapshotConfig?.activeSessionId;
    if (!activeSessionId || activeSessionId.trim().length === 0) {
      return;
    }

    const trimmed = activeSessionId.trim();
    setForkSessionId(prev => (prev && prev.trim().length > 0 ? prev : trimmed));
    setSessionIdParam(prev => (prev && prev.trim().length > 0 ? prev : trimmed));
  }, [persistedSnapshotConfig?.activeSessionId]);

  useEffect(() => {
    const bridge = (window as any).ReactNativeWebView;
    if (!bridge || !activeSessions) {
      return;
    }

    const previousStatuses = sessionStatusRef.current;
    const nextStatuses: Record<string, string | undefined> = {};

    Object.entries(activeSessions).forEach(([sessionId, session]) => {
      const currentStatus = session?.status;
      const previousStatus = previousStatuses[sessionId];
      nextStatuses[sessionId] = currentStatus;

      if (currentStatus !== 'ended' || previousStatus === 'ended') {
        return;
      }

      const message = {
        type: 'publicChatSessionStatus',
        payload: {
          sessionId,
          status: currentStatus,
          agentId: session?.agentId ?? null,
          agentName: session?.agentName ?? null,
          title: session?.title ?? null,
          completedAt: new Date().toISOString(),
        },
      };

      try {
        bridge.postMessage(JSON.stringify(message));
      } catch (error) {
        console.error('Failed to post session status message to ReactNative WebView bridge', error);
      }
    });

    sessionStatusRef.current = nextStatuses;
  }, [activeSessions]);

  // Check for existing authenticated session on mount
  useEffect(() => {
    const isPublicChatMode = (window as any).__PUBLIC_CHAT_MODE__;

    if (!isPublicChatMode || allowLocalBypass) {
      setIsAuthenticated(true);
      setShowLoginDialog(false);
      setIsInitializing(false);
      return;
    }

    const validateSession = async () => {
      try {
        const response = await fetch(remoteChatAuthPath, {
          method: 'GET',
          credentials: 'include',
          headers: getRemoteUserAuthHeaders(),
        });

        let payload: any = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }

        if (response.ok && payload?.authenticated) {
          setIsAuthenticated(true);
          setShowLoginDialog(false);
        } else if (payload?.requiresApiKey === false) {
          setIsAuthenticated(true);
          setShowLoginDialog(false);
        } else {
          setIsAuthenticated(false);
          setShowLoginDialog(true);
        }
      } catch (validationError) {
        console.error('Failed to validate remote chat session:', validationError);
        setIsAuthenticated(false);
        setShowLoginDialog(true);
      } finally {
        setIsInitializing(false);
      }
    };

    void validateSession();
  }, [allowLocalBypass, remoteChatAuthPath]);

  // Load agent info from API if not injected (fallback)
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }

    if (hasInjectedAgent) {
      return; // Already hydrated from server-rendered payload
    }

    const hasAgentWithProvider =
      agent && typeof agent.provider === 'string' && agent.provider.trim().length > 0;
    if (hasAgentWithProvider) {
      return; // Already hydrated with full agent data
    }

    const loadAgent = async () => {
      try {
        setIsInitializing(true);

        const injectedId =
          typeof window !== 'undefined' && typeof (window as any).__AGENT_ID__ === 'string'
            ? ((window as any).__AGENT_ID__ as string).trim()
            : null;
        const queryId = new URLSearchParams(window.location.search).get('agent');
        const pathIdMatch = window.location.pathname.match(/\/agents\/([^/]+)\/chats/i);
        const derivedPathId = pathIdMatch && pathIdMatch[1] ? pathIdMatch[1].trim() : null;
        const fallbackId =
          typeof queryId === 'string' && queryId.trim().length > 0 ? queryId.trim() : null;
        const effectiveId = (injectedId || derivedPathId || fallbackId || '').trim();

        if (!effectiveId) {
          console.warn(
            '[RemoteChat] Unable to resolve agent ID from injected config, path, or query params.'
          );
          setIsInitializing(false);
          setError('Missing agent identifier in remote chat URL.');
          return;
        }

        setAgentId(effectiveId);

        const response = await api.call<{ success?: boolean; agent?: AgentConfig }>({
          method: 'GET',
          path: '/agents/:agentId',
          params: { agentId: effectiveId },
        });

        const resolvedAgent =
          (response && 'agent' in response ? (response.agent as AgentConfig | undefined) : null) ??
          (response as unknown as AgentConfig | null);

        if (resolvedAgent) {
          setAgent(normalizeAgentForRemoteChat(resolvedAgent));
        }
        setIsInitializing(false);
      } catch (error) {
        console.error('Failed to load agent:', error);
        setError('Failed to load chat interface. Please check the URL and try again.');
        setIsInitializing(false);
      }
    };

    loadAgent();
  }, [isAuthenticated, agent, hasInjectedAgent]);

  // Get live streams for the current session (simple pattern like SessionDialog)
  // Subscribe directly to the store for the specific session
  const [liveStreamMap, setLiveStreamMap] = useState<Record<string, LiveStreamEntry> | null>(() => {
    if (!sessionIdParam) {
      return null;
    }
    return useSessionStreamingStore.getState().liveStreams[sessionIdParam] ?? null;
  });

  useEffect(() => {
    if (!sessionIdParam) {
      setLiveStreamMap(null);
      return;
    }

    setLiveStreamMap(useSessionStreamingStore.getState().liveStreams[sessionIdParam] ?? null);

    const unsubscribe = useSessionStreamingStore.subscribe(state => {
      const next = state.liveStreams[sessionIdParam] ?? null;
      setLiveStreamMap(next);
    });

    return unsubscribe;
  }, [sessionIdParam]);

  const handleLoginSuccess = () => {
    setShowLoginDialog(false);
    setIsAuthenticated(true);
  };

  const containerClass =
    'mx-auto flex w-full max-w-6xl flex-1 min-h-0 flex-col overflow-hidden px-4 pt-3 pb-3 sm:px-6 sm:pt-4 sm:pb-4';

  // Show loading only if we're initializing AND not showing login dialog
  if (isInitializing && !showLoginDialog) {
    return (
      <div className="safe-area-container w-full flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50 dark:from-slate-900 dark:to-blue-950">
        <div className="text-center space-y-4">
          <div className="w-12 h-12 mx-auto border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          <p className="text-neutral-600 dark:text-neutral-400">Loading chat interface...</p>
        </div>
      </div>
    );
  }

  // Show error only if we have an error OR (no agent/agentId AND not showing login dialog AND not initializing)
  if (error || ((!agent || !agentId) && !showLoginDialog && !isInitializing)) {
    return (
      <div className="safe-area-container w-full flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50 dark:from-slate-900 dark:to-blue-950">
        <div className="text-center space-y-4 max-w-md mx-auto px-4">
          <div className="w-12 h-12 mx-auto bg-red-100 dark:bg-red-900/20 rounded-full flex items-center justify-center">
            <span className="text-2xl">⚠️</span>
          </div>
          <h1 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100">
            Failed to Load
          </h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {error || 'Agent not found'}
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => {
                if (isMobileEmbed) {
                  handleMobileBack();
                  return;
                }
                if (window.history.length > 1) {
                  window.history.back();
                  return;
                }
                window.location.assign('/');
              }}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300/60 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:border-slate-400 hover:bg-slate-50 dark:border-slate-600/60 dark:bg-slate-800 dark:text-slate-100 dark:hover:border-slate-500 dark:hover:bg-slate-700"
            >
              Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Render the session dialog in always-open mode, full screen
  return (
    <div
      className="safe-area-container flex h-screen min-h-screen w-full flex-col overflow-hidden overflow-x-hidden bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 pb-0"
      style={{ paddingBottom: 0 }}
    >
      <ApiKeyLoginDialog isOpen={showLoginDialog} onSuccess={handleLoginSuccess} />

      {isAuthenticated && agent && agentId ? (
        <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className={containerClass}>
            <div className="flex min-h-0 flex-1 flex-col items-stretch justify-start overflow-hidden">
              <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden rounded-[26px] bg-slate-950/85 ring-1 ring-cyan-200/25 backdrop-blur-2xl text-[0.85rem] sm:text-[0.95rem]">
                <span
                  aria-hidden
                  className="pointer-events-none absolute -inset-[10px] rounded-[36px] bg-gradient-to-r from-blue-600/20 via-cyan-500/20 to-sky-500/20 blur-3xl opacity-80"
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0 rounded-[26px] shadow-[0_0_90px_rgba(56,189,248,0.45)]"
                />
                <div className="relative z-10 flex h-full flex-col">
                  <SessionDialog
                    isOpen={true}
                    onClose={() => {
                      // In public mode, closing just reloads or navigates elsewhere
                    }}
                    agentId={agentId}
                    provider={resolvedProvider}
                    defaultModel={resolvedModel}
                    initialMessage=""
                    autoLaunch={false}
                    onAutoLaunchComplete={() => {}}
                    initialSession={null}
                    forkSessionId={forkSessionId}
                    allowSessionActions={false}
                    streamPreferencesOverride={streamPreferencesOverride ?? undefined}
                    hideToolEvents={streamPreferencesOverride?.hideToolUse === true}
                    agentConfigOverride={agent}
                    useOverlayChrome
                    layout="public"
                    showInlineLiveStreamDock={true}
                    allowAgentNavigation={false}
                    headerVariant="publicChat"
                    onBack={isMobileEmbed ? handleMobileBack : undefined}
                    sessionContext={sessionContextParam}
                    examplePhraseTagFilter={sessionExampleFilterParam}
                    sessionApiConfig={{
                      buildInitSessionPath: () => '/sessions/init',
                      buildGetSessionPath: (sessionIdParam, targetAgentId) => {
                        const normalizedSessionId =
                          typeof sessionIdParam === 'string' && sessionIdParam.trim().length > 0
                            ? sessionIdParam.trim()
                            : null;
                        if (!normalizedSessionId) {
                          return null;
                        }

                        const publicChatMode =
                          typeof window !== 'undefined' &&
                          (window as any).__PUBLIC_CHAT_MODE__ === true;
                        const resolvedAgentId = targetAgentId ?? agentId ?? null;

                        if (publicChatMode) {
                          const basePath = `/sessions/${encodeURIComponent(normalizedSessionId)}/history`;
                          if (resolvedAgentId) {
                            return `${basePath}?agentId=${encodeURIComponent(resolvedAgentId)}`;
                          }
                          return basePath;
                        }

                        if (
                          forkSessionId &&
                          normalizedSessionId === forkSessionId &&
                          resolvedAgentId
                        ) {
                          return `/sessions/${encodeURIComponent(normalizedSessionId)}?agentId=${encodeURIComponent(resolvedAgentId)}`;
                        }

                        return null;
                      },
                      buildApproveToolPath: (toolExecutionId, _agentId) =>
                        `/tools/approval/${encodeURIComponent(toolExecutionId)}/approve`,
                      buildRejectToolPath: (toolExecutionId, _agentId) =>
                        `/tools/approval/${encodeURIComponent(toolExecutionId)}/reject`,
                      buildCancelStreamPath: (streamId, _agentId) =>
                        `/provider-invocations/streams/${encodeURIComponent(streamId)}/cancel`,
                      buildCancelSessionPath: (sessionIdParam, _agentId) =>
                        `/provider-invocations/sessions/${encodeURIComponent(sessionIdParam)}/cancel`,
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        </main>
      ) : null}
    </div>
  );
}

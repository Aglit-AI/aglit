import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';

import { ApiKeyLoginDialog } from '../components/ApiKeyLoginDialog';
import type { SessionScreenCard } from '../components/ToolActivityPanel';
import {
  LiveStreamDock,
  type LiveStreamDockPlacement,
} from '../components/session-viewer/live-stream/LiveStreamDock';
import { SessionViewerLiveStreamWindow } from '../components/session-viewer/live-stream/SessionViewerLiveStreamWindow';
import { SessionDialog } from '../components/session-viewer/session-dialog/SessionDialog';
import { mapLiveStreamEntryToScreenCard } from '../components/session-viewer/session-dialog/streamUtils';
import { getRemoteUserAuthHeaders } from '../config/api';
import api from '../hooks/api';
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

interface PublicChatConfigPayload {
  preferences?: {
    showBrowserStream?: boolean;
    showDesktopStream?: boolean;
    showTerminalStream?: boolean;
    hideToolUse?: boolean;
  };
  customThemeCss?: string | null;
  lastBrowserSnapshot?: PersistedStreamSnapshot | null;
  lastTerminalSnapshot?: PersistedStreamSnapshot | null;
  requireApiKey?: boolean;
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

const normalizeAgentForPublicChat = (agent: AgentConfig | null | undefined): AgentConfig | null => {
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
 * PublicChatPage - A full-screen, mobile-friendly chat interface for public agents
 * This reuses the SessionDialog component but renders it in a standalone page context
 */
export function PublicChatPage() {
  const [agent, setAgent] = useState<AgentConfig | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [streamPreferencesOverride, setStreamPreferencesOverride] = useState<{
    browser?: boolean;
    desktop?: boolean;
    terminal?: boolean;
    hideToolUse?: boolean;
  } | null>(null);
  const [persistedSnapshotConfig, setPersistedSnapshotConfig] =
    useState<PublicChatConfigPayload | null>(null);
  const liveStreamsBySession = useSessionStreamingStore(state => state.liveStreams);
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const sessionStatusRef = useRef<Record<string, string | undefined>>({});
  const [activeStreamCard, setActiveStreamCard] = useState<SessionScreenCard | null>(null);
  const [forkSessionId, setForkSessionId] = useState<string | null>(null);

  // Check for injected config first (always available, even without auth)
  useEffect(() => {
    const injectedAgentId = (window as any).__AGENT_ID__;
    const injectedAgentConfig = (window as any).__AGENT_CONFIG__;

    if (injectedAgentId && injectedAgentConfig) {
      console.log('Using injected agent config for public chat:', injectedAgentId);
      setAgentId(injectedAgentId);
      setAgent(normalizeAgentForPublicChat(injectedAgentConfig as AgentConfig));
    }
  }, []);

  useEffect(() => {
    const injectedConfig = (window as any).__PUBLIC_CHAT_CONFIG__ as
      | PublicChatConfigPayload
      | undefined;
    if (injectedConfig) {
      setPersistedSnapshotConfig(injectedConfig);
      const showBrowser =
        typeof injectedConfig.preferences?.showBrowserStream === 'boolean'
          ? injectedConfig.preferences.showBrowserStream
          : injectedConfig.preferences?.showDesktopStream !== false;
      const showTerminal = injectedConfig.preferences?.showTerminalStream !== false;
      const hideToolUse = injectedConfig.preferences?.hideToolUse === true;
      setStreamPreferencesOverride({
        browser: showBrowser,
        terminal: showTerminal,
        hideToolUse,
      });
    } else {
      setStreamPreferencesOverride(null);
    }
  }, []);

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
  }, []);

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

      if (currentStatus !== 'completed' || previousStatus === 'completed') {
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

    if (!isPublicChatMode) {
      setIsAuthenticated(true);
      setIsInitializing(false);
      return;
    }

    const validateSession = async () => {
      try {
        const response = await fetch('/chat/session', {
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
        console.error('Failed to validate public chat session:', validationError);
        setIsAuthenticated(false);
        setShowLoginDialog(true);
      } finally {
        setIsInitializing(false);
      }
    };

    void validateSession();
  }, []);

  // Load agent info from API if not injected (fallback)
  useEffect(() => {
    if (!isAuthenticated) return;
    if (agent) return; // Already have agent from injection

    const loadAgent = async () => {
      try {
        setIsInitializing(true);

        // Fallback: Extract agent ID from URL query parameter
        const urlParams = new URLSearchParams(window.location.search);
        const id = urlParams.get('agent') || 'default';
        setAgentId(id);

        const response = await api.call<AgentConfig>({
          method: 'GET',
          path: `/agents/${id}`,
        });

        setAgent(normalizeAgentForPublicChat(response));
        setIsInitializing(false);
      } catch (error) {
        console.error('Failed to load agent:', error);
        setError('Failed to load chat interface. Please check the URL and try again.');
        setIsInitializing(false);
      }
    };

    loadAgent();
  }, [isAuthenticated, agent]);

  // When public chat loads, start fresh (no persisted live streams)
  useEffect(() => {
    const storeState = useSessionStreamingStore.getState();
    storeState.clearAll();
  }, []);

  const flattenedLiveStreams = useMemo(() => {
    const entries: LiveStreamEntry[] = [];
    const seen = new Set<string>();

    const cloneMedia = (media: LiveStreamEntry['media']) => {
      if (media.kind === 'text') {
        return { ...media };
      }
      if (media.kind === 'image') {
        return { ...media };
      }
      if (media.kind === 'video') {
        return { ...media };
      }
      return media;
    };

    Object.values(liveStreamsBySession).forEach(streamMap => {
      if (!streamMap) {
        return;
      }
      Object.values(streamMap).forEach(entry => {
        if (!entry || !entry.streamId || seen.has(entry.streamId)) {
          return;
        }
        seen.add(entry.streamId);
        entries.push({
          ...entry,
          media: cloneMedia(entry.media),
        });
      });
    });

    const snapshotToMedia = (snapshot: PersistedStreamSnapshot | null | undefined) => {
      if (!snapshot) {
        return null;
      }
      if (snapshot.kind === 'video') {
        const src = snapshot.src?.trim();
        if (!src) {
          return null;
        }
        return {
          kind: 'video' as const,
          src,
          mimeType: snapshot.mimeType ?? 'video/webm',
          label: snapshot.label ?? undefined,
          metadata: snapshot.metadata ?? null,
        };
      }
      if (snapshot.kind === 'image') {
        const src = snapshot.src?.trim();
        if (!src) {
          return null;
        }
        return {
          kind: 'image' as const,
          src,
          mimeType: snapshot.mimeType ?? 'image/png',
          label: snapshot.label ?? undefined,
          metadata: snapshot.metadata ?? null,
        };
      }
      if (snapshot.kind === 'text') {
        const text = snapshot.text ?? '';
        if (text.trim().length === 0) {
          return null;
        }
        return {
          kind: 'text' as const,
          text,
          label: snapshot.label ?? undefined,
          metadata: snapshot.metadata ?? null,
          format: snapshot.format ?? undefined,
        };
      }
      return null;
    };

    const browserSnapshot = persistedSnapshotConfig?.lastBrowserSnapshot ?? null;
    if (browserSnapshot) {
      const browserMedia = snapshotToMedia(browserSnapshot);
      if (browserMedia) {
        const browserEntry = entries.find(
          entry => entry.streamType === 'browser' || entry.streamType === 'desktop'
        );
        const isPlaceholderText =
          browserEntry &&
          browserEntry.media?.kind === 'text' &&
          typeof browserEntry.media.text === 'string' &&
          browserEntry.media.text.toLowerCase().includes('connecting to browser stream');

        if (browserEntry && (isPlaceholderText || browserMedia.kind !== 'text')) {
          browserEntry.media = browserMedia;
          browserEntry.status = 'completed';
          browserEntry.updatedAt =
            typeof browserSnapshot.updatedAt === 'number'
              ? browserSnapshot.updatedAt
              : browserEntry.updatedAt;
          browserEntry.recordingPath =
            browserMedia.kind === 'video'
              ? browserSnapshot.src ?? browserEntry.recordingPath ?? undefined
              : browserEntry.recordingPath;
          browserEntry.interaction =
            (browserSnapshot.interaction ?? null) as StreamInteractionDefinition | null;
        } else if (!browserEntry) {
          const fallbackId =
            browserSnapshot.streamId?.trim() ||
            (browserSnapshot.sessionId ? `${browserSnapshot.sessionId}:browser` : null) ||
            'persisted:browser';
          if (!seen.has(fallbackId)) {
            seen.add(fallbackId);
            entries.push({
              streamId: fallbackId,
              title: browserSnapshot.label ?? 'Browser Stream',
              media: browserMedia,
              streamType: 'browser',
              updatedAt:
                typeof browserSnapshot.updatedAt === 'number'
                  ? browserSnapshot.updatedAt
                  : Date.now(),
              status: 'completed',
              toolName: null,
              interaction:
                (browserSnapshot.interaction ?? null) as StreamInteractionDefinition | null,
              recordingPath: browserMedia.kind === 'video' ? browserSnapshot.src ?? undefined : undefined,
            });
          }
        }
      }
    }

    const terminalSnapshot = persistedSnapshotConfig?.lastTerminalSnapshot ?? null;
    if (terminalSnapshot) {
      const terminalMedia = snapshotToMedia(terminalSnapshot);
      if (terminalMedia && terminalMedia.kind === 'text') {
        const terminalEntry = entries.find(entry => entry.streamType === 'terminal');
        const hasUsableContent =
          terminalEntry &&
          terminalEntry.media?.kind === 'text' &&
          terminalEntry.media.text.trim().length > 0;
        if (terminalEntry && !hasUsableContent) {
          terminalEntry.media = terminalMedia;
          terminalEntry.status = 'completed';
          terminalEntry.updatedAt =
            typeof terminalSnapshot.updatedAt === 'number'
              ? terminalSnapshot.updatedAt
              : terminalEntry.updatedAt;
          terminalEntry.interaction =
            (terminalSnapshot.interaction ?? null) as StreamInteractionDefinition | null;
        } else if (!terminalEntry) {
          const fallbackId =
            terminalSnapshot.streamId?.trim() ||
            (terminalSnapshot.sessionId ? `${terminalSnapshot.sessionId}:terminal` : null) ||
            'persisted:terminal';
          if (!seen.has(fallbackId)) {
            seen.add(fallbackId);
            entries.push({
              streamId: fallbackId,
              title: terminalSnapshot.label ?? 'Terminal Stream',
              media: terminalMedia,
              streamType: 'terminal',
              updatedAt:
                typeof terminalSnapshot.updatedAt === 'number'
                  ? terminalSnapshot.updatedAt
                  : Date.now(),
              status: 'completed',
              toolName: null,
              interaction:
                (terminalSnapshot.interaction ?? null) as StreamInteractionDefinition | null,
              recordingPath: undefined,
            });
          }
        }
      }
    }

    return entries.sort((a, b) => {
      const aTime = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
      const bTime = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
      return bTime - aTime;
    });
  }, [liveStreamsBySession, persistedSnapshotConfig]);

  const streamCards = useMemo(
    () =>
      flattenedLiveStreams
        .slice(0, 4)
        .map(mapLiveStreamEntryToScreenCard)
        .filter((card): card is SessionScreenCard => Boolean(card)),
    [flattenedLiveStreams]
  );
  const expandedStreamId = useMemo(() => {
    if (!activeStreamCard) {
      return null;
    }
    return activeStreamCard.streamId ?? activeStreamCard.id;
  }, [activeStreamCard]);
  const visibleStreamCards = useMemo(
    () =>
      streamCards.filter(card => {
        const streamId = card.streamId || card.id;
        return !expandedStreamId || streamId !== expandedStreamId;
      }),
    [expandedStreamId, streamCards]
  );
  const hasLiveStreams = streamCards.length > 0;

  const [isCompactViewport, setIsCompactViewport] = useState(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    return window.innerWidth <= 1024;
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }

    const handleResize = () => {
      setIsCompactViewport(window.innerWidth <= 1024);
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const handleOpenStream = useCallback((card: SessionScreenCard) => {
    setActiveStreamCard(card);
  }, []);

  const handleCloseStream = useCallback(() => {
    setActiveStreamCard(null);
  }, []);

  const handleReturnToMiniStream = useCallback((streamId: string) => {
    setActiveStreamCard(prev => {
      if (!prev) {
        return prev;
      }
      const prevStreamId = prev.streamId ?? prev.id;
      return prevStreamId === streamId ? null : prev;
    });
  }, []);

  const formatRelativeStreamTime = useCallback((value: number | Date) => {
    const date = typeof value === 'number' ? new Date(value) : value;
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const diffMs = Date.now() - date.getTime();
    if (diffMs < 45_000) {
      return 'just now';
    }
    if (diffMs < 3_600_000) {
      const minutes = Math.round(diffMs / 60_000);
      return `${minutes}m ago`;
    }
    if (diffMs < 86_400_000) {
      const hours = Math.round(diffMs / 3_600_000);
      return `${hours}h ago`;
    }
    const days = Math.round(diffMs / 86_400_000);
    return `${days}d ago`;
  }, []);

  useEffect(() => {
    if (!activeStreamCard) {
      return;
    }
    const updated = streamCards.find(card => card.streamId === activeStreamCard.streamId);
    if (!updated) {
      setActiveStreamCard(null);
      return;
    }
    if (activeStreamCard.lastUpdatedAt !== updated.lastUpdatedAt) {
      setActiveStreamCard(updated);
    }
  }, [activeStreamCard, streamCards]);

  const handleLoginSuccess = () => {
    setShowLoginDialog(false);
    setIsAuthenticated(true);
  };

  const containerClass = hasLiveStreams
    ? 'flex h-full w-full flex-col gap-3 p-4 sm:p-6 pb-4'
    : 'mx-auto flex h-full w-full max-w-6xl flex-col gap-2.5 p-4 sm:p-6 pb-5';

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
        </div>
      </div>
    );
  }

  // Render the session dialog in always-open mode, full screen
  return (
    <div className="safe-area-container w-full overflow-x-hidden bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950">
      <ApiKeyLoginDialog isOpen={showLoginDialog} onSuccess={handleLoginSuccess} />

      {isAuthenticated && agent && agentId ? (
        <div className={containerClass}>
          {!hasLiveStreams && <div className="h-2" aria-hidden />}

          <div className="flex min-h-0 flex-1 min-w-0 items-stretch justify-center px-1 pt-0 sm:px-1">
            <div className="flex w-full max-w-[clamp(360px,96vw,1200px)] flex-col gap-4">
              {hasLiveStreams ? (
                <div className="px-1 pt-1 sm:px-2">
                  <LiveStreamDock
                    streams={visibleStreamCards}
                    placement="top"
                    onOpenStream={handleOpenStream}
                    onMinimizeStream={streamId => handleReturnToMiniStream(streamId)}
                    onCloseStream={streamId => handleReturnToMiniStream(streamId)}
                    className="w-full"
                  />
                </div>
              ) : null}
              <div
                className={`relative flex min-w-0 overflow-hidden rounded-[26px] bg-slate-950/85 ring-1 ring-cyan-200/25 backdrop-blur-2xl transition-all duration-500 text-[0.85rem] sm:text-[0.95rem] ${hasLiveStreams ? 'min-h-[60vh]' : 'flex-1'} flex-1`}
              >
                <span
                  aria-hidden
                  className="pointer-events-none absolute -inset-[10px] rounded-[36px] bg-gradient-to-r from-blue-600/20 via-cyan-500/20 to-sky-500/20 blur-3xl opacity-80"
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0 rounded-[26px] shadow-[0_0_90px_rgba(56,189,248,0.45)]"
                />
                <div className="relative z-10 flex-1 min-w-0">
                  <SessionDialog
                    isOpen={true}
                    onClose={() => {
                      // In public mode, closing just reloads or navigates elsewhere
                    }}
                    agentId={agentId}
                    provider="claude"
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
                    showInlineLiveStreamDock={false}
                    allowAgentNavigation={false}
                    headerVariant="publicChat"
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
                          const basePath = `/chat/conversations/${encodeURIComponent(normalizedSessionId)}`;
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
                    }}
                  />
                </div>
              </div>

            </div>
          </div>

          {activeStreamCard ? (
            <SessionViewerLiveStreamWindow
              stream={activeStreamCard}
              onDismiss={handleCloseStream}
              onMinimize={handleReturnToMiniStream}
              onClose={handleCloseStream}
              formatRelativeTime={formatRelativeStreamTime}
              mode={isCompactViewport ? 'modal' : 'floating'}
            />
          ) : null}

          <div className="h-10 sm:h-12" />
        </div>
      ) : null}
    </div>
  );
}

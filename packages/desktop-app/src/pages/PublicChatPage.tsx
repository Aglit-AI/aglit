import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';

import { ApiKeyLoginDialog } from '../components/ApiKeyLoginDialog';
import { SessionDialog } from '../components/session-viewer/session-dialog/SessionDialog';
import {
  mapLiveStreamEntryToScreenCard,
} from '../components/session-viewer/session-dialog/SessionDialogLiveStreamsPanel';
import { SessionLiveStreamPreview } from '../components/session-viewer/live-stream/SessionLiveStreamPreview';
import { SessionViewerLiveStreamModal } from '../components/session-viewer/live-stream/SessionViewerLiveStreamModal';
import type { SessionScreenCard } from '../components/ToolActivityPanel';
import api from '../hooks/api';
import { type LiveStreamEntry, useSessionStreamingStore } from '../stores/sessionStreamingStore';

interface PersistedStreamSnapshot {
  kind: 'image' | 'video' | 'text';
  src?: string | null;
  mimeType?: string | null;
  text?: string | null;
  format?: 'plain' | 'ansi' | 'markdown';
  label?: string | null;
  updatedAt?: number | null;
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
  const [activeStreamCard, setActiveStreamCard] = useState<SessionScreenCard | null>(null);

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

  useEffect(() => {
    if (!agentId || !persistedSnapshotConfig) {
      return;
    }

    const storeState = useSessionStreamingStore.getState();
    const sessionKey = `public:${agentId}`;

    const existingStreams = storeState.liveStreams[sessionKey];
    if (existingStreams && Object.keys(existingStreams).length > 0) {
      return;
    }

    storeState.clearLiveStream(sessionKey);

    const showBrowserStream = streamPreferencesOverride?.browser !== false;
    const showTerminalStream = streamPreferencesOverride?.terminal !== false;

    if (showBrowserStream) {
      const browserSnapshot = persistedSnapshotConfig.lastBrowserSnapshot;
      if (browserSnapshot && browserSnapshot.src) {
        const mediaKind = browserSnapshot.kind === 'video' ? 'video' : 'image';
        const browserEntry: LiveStreamEntry = {
          streamId: `${sessionKey}:browser`,
          title: browserSnapshot.label || 'Browser Stream',
          media: {
            kind: mediaKind as 'image' | 'video',
            src: browserSnapshot.src,
            mimeType:
              browserSnapshot.mimeType || (mediaKind === 'video' ? 'video/mp4' : 'image/png'),
            label: browserSnapshot.label ?? 'Browser Stream',
          },
          streamType: 'browser',
          updatedAt: browserSnapshot.updatedAt ?? Date.now(),
          toolName: 'browser_snapshot',
          format: browserSnapshot.format ?? undefined,
          status: 'completed',
        };
        storeState.updateLiveStream(sessionKey, browserEntry);
      }
    }

    if (showTerminalStream) {
      const terminalSnapshot = persistedSnapshotConfig.lastTerminalSnapshot;
      if (terminalSnapshot) {
        if (terminalSnapshot.kind === 'text' && terminalSnapshot.text) {
          const terminalEntry: LiveStreamEntry = {
            streamId: `${sessionKey}:terminal`,
            title: terminalSnapshot.label || 'Terminal Stream',
            media: {
              kind: 'text',
              text: terminalSnapshot.text,
              label: terminalSnapshot.label ?? 'Terminal Stream',
              format: terminalSnapshot.format ?? 'ansi',
            },
            streamType: 'terminal',
            updatedAt: terminalSnapshot.updatedAt ?? Date.now(),
            toolName: 'terminal',
            format: terminalSnapshot.format ?? 'ansi',
            status: 'completed',
          };
          storeState.updateLiveStream(sessionKey, terminalEntry);
        } else if (
          terminalSnapshot.src &&
          (terminalSnapshot.kind === 'image' || terminalSnapshot.kind === 'video')
        ) {
          const terminalEntry: LiveStreamEntry = {
            streamId: `${sessionKey}:terminal`,
            title: terminalSnapshot.label || 'Terminal Stream',
            media: {
              kind: terminalSnapshot.kind,
              src: terminalSnapshot.src,
              mimeType:
                terminalSnapshot.mimeType ||
                (terminalSnapshot.kind === 'video' ? 'video/mp4' : 'image/png'),
              label: terminalSnapshot.label ?? 'Terminal Stream',
            },
            streamType: 'terminal',
            updatedAt: terminalSnapshot.updatedAt ?? Date.now(),
            toolName: 'terminal',
            format: terminalSnapshot.format ?? undefined,
            status: 'completed',
          };
          storeState.updateLiveStream(sessionKey, terminalEntry);
        }
      }
    }
  }, [agentId, persistedSnapshotConfig, streamPreferencesOverride]);

  const flattenedLiveStreams = useMemo(() => {
    const entries: LiveStreamEntry[] = [];
    const seen = new Set<string>();

    Object.values(liveStreamsBySession).forEach(streamMap => {
      if (!streamMap) {
        return;
      }
      Object.values(streamMap).forEach(entry => {
        if (!entry || !entry.streamId || seen.has(entry.streamId)) {
          return;
        }
        seen.add(entry.streamId);
        entries.push(entry);
      });
    });

    return entries.sort((a, b) => {
      const aTime = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
      const bTime = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
      return bTime - aTime;
    });
  }, [liveStreamsBySession]);

  const displayedStreams = flattenedLiveStreams.slice(0, 4);
  const streamCards = useMemo(
    () => displayedStreams.map(mapLiveStreamEntryToScreenCard),
    [displayedStreams]
  );
  const hasLiveStreams = streamCards.length > 0;

  const handleOpenStream = useCallback((card: SessionScreenCard) => {
    setActiveStreamCard(card);
  }, []);

  const handleCloseStream = useCallback(() => {
    setActiveStreamCard(null);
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
          <div className="flex w-full justify-center pb-0 sm:pb-0">
            <a
              href="https://aglit.ai"
              target="_blank"
              rel="noopener noreferrer"
              className="group inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-blue-600/18 via-slate-800/22 to-sky-500/20 border border-blue-300/45 px-3.5 py-2 backdrop-blur-2xl shadow-[0_0_32px_rgba(56,189,248,0.35)] transition-all duration-500 hover:shadow-[0_0_70px_rgba(56,189,248,0.7)] hover:scale-105"
            >
              <img
                src="/logo.png"
                alt="Aglit AI logo"
                className="h-3.5 w-3.5 brightness-0 invert transition-transform duration-700 group-hover:scale-125 group-hover:rotate-[360deg]"
              />
              <span className="text-[0.6rem] font-bold uppercase tracking-[0.42em] bg-gradient-to-r from-white via-blue-100 to-cyan-200 bg-clip-text text-transparent whitespace-nowrap drop-shadow-[0_0_30px_rgba(148,197,255,0.65)] transition-colors duration-500 group-hover:from-white group-hover:via-cyan-100 group-hover:to-white">
                Made with Aglit AI
              </span>
            </a>
          </div>

          <div
            className={`w-full overflow-hidden px-3 transition-all duration-500 ease-out sm:px-0 lg:hidden ${
              streamCards.length > 0
                ? 'opacity-100 translate-y-0'
                : 'opacity-0 -translate-y-3 pointer-events-none select-none'
            }`}
          >
            <div className="flex gap-3 overflow-x-auto pb-2 pr-1 [-webkit-overflow-scrolling:touch] sm:justify-center">
              {streamCards.map(card => (
                <div key={card.id} className="min-w-[220px] sm:min-w-[260px]">
                  <SessionLiveStreamPreview
                    stream={card}
                    onOpen={() => handleOpenStream(card)}
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="flex min-h-0 flex-1 min-w-0 items-stretch justify-center px-1 pt-0 sm:px-1">
            <div className="flex w-full max-w-[clamp(360px,96vw,1200px)] flex-col gap-4 lg:flex-row lg:items-stretch lg:gap-6">
              <div
                className="relative flex min-w-0 flex-1 overflow-hidden rounded-[26px] bg-slate-950/85 ring-1 ring-cyan-200/25 backdrop-blur-2xl transition-all duration-500 text-[0.85rem] sm:text-[0.95rem]"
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
                    shouldPrefillInitialMessage={false}
                    initialSession={null}
                    allowSessionActions={false}
                    streamPreferencesOverride={streamPreferencesOverride ?? undefined}
                    hideToolEvents={streamPreferencesOverride?.hideToolUse === true}
                    agentConfigOverride={agent}
                    useOverlayChrome
                    renderInline
                    allowAgentNavigation={false}
                    headerVariant="publicChat"
                  sessionApiConfig={{
                    buildInitSessionPath: () => '/sessions/init',
                    buildGetSessionPath: sessionId =>
                      `/sessions/${encodeURIComponent(sessionId)}`,
                    buildApproveToolPath: (toolExecutionId, _agentId) =>
                      `/tools/approval/${encodeURIComponent(toolExecutionId)}/approve`,
                    buildRejectToolPath: (toolExecutionId, _agentId) =>
                      `/tools/approval/${encodeURIComponent(toolExecutionId)}/reject`,
                  }}
                />
                </div>
              </div>

              {streamCards.length > 0 ? (
                <aside className="hidden lg:flex w-[280px] flex-shrink-0 flex-col gap-4 pt-1">
                  <div className="text-xs font-semibold uppercase tracking-[0.32em] text-cyan-200/80">
                    Live Streams
                  </div>
                  {streamCards.map(card => (
                    <SessionLiveStreamPreview
                      key={card.id}
                      stream={card}
                      onOpen={() => handleOpenStream(card)}
                    />
                  ))}
                </aside>
              ) : null}
            </div>
          </div>

          <SessionViewerLiveStreamModal
            isOpen={Boolean(activeStreamCard)}
            modalStream={activeStreamCard}
            onClose={handleCloseStream}
            formatRelativeTime={formatRelativeStreamTime}
          />

          <div className="h-10 sm:h-12" />
        </div>
      ) : null}
    </div>
  );
}

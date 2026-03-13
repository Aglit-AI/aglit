/**
 * WindowedChatApp
 *
 * Root component for the floating windowed chat overlay.
 * Renders ChatDialog with windowed={true} mode.
 *
 * The ChatDialog handles everything:
 * - Session management
 * - Voice recording
 * - TTS playback
 * - Tool approvals
 * - Avatar mode vs Chat mode (based on mode prop)
 */
import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { P1ChatConversation } from '@aglit-ai/types';

import { executeTool } from '../../hooks/useToolsAPI';
import type { Agent } from '../../stores/agentStore';
import type { ApiAgent } from '../../types/api';
import { ChatDialog } from '../chat/dialog/ChatDialog';
import type { ChatUIMode } from '../chat/dialog/types';

type AgentConfig = Agent | ApiAgent;

// Local type for the windowed chat API (avoids global type conflicts)
interface WindowedChatAPI {
  exit: () => void;
  minimize: () => void;
  updateSession: (sessionId: string) => Promise<{ success: boolean }>;
  onInit: (
    callback: (state: {
      agentId: string;
      sessionId: string | null;
      mode?: ChatUIMode;
      agentName?: string;
      examplePhraseTagFilter?: string | string[];
      sessionContext?: string | null;
      skipIntroPhrase?: boolean;
      summonMessage?: string;
      wakeWordDetected?: boolean;
      agentConfig?: AgentConfig;
    }) => void
  ) => () => void;
  onSessionUpdate: (callback: (sessionId: string) => void) => () => void;
  getState: () => Promise<{
    isActive: boolean;
    isPreloaded?: boolean;
    agentId: string | null;
    sessionId: string | null;
    mode?: ChatUIMode;
    agentName?: string;
    examplePhraseTagFilter?: string | string[];
    sessionContext?: string | null;
    skipIntroPhrase?: boolean;
    summonMessage?: string;
    wakeWordDetected?: boolean;
    agentConfig?: AgentConfig;
  }>;
}

function getWindowedChatAPI(): WindowedChatAPI | null {
  const api = (window as { avatarOverlayAPI?: WindowedChatAPI }).avatarOverlayAPI;
  return api ?? null;
}

const logWindowedChatDebug = (message: string, payload?: Record<string, unknown>): void => {
  if (!payload) {
    console.log(`[RecentChatDebug][WindowedChat] ${message}`);
    return;
  }

  try {
    console.log(`[RecentChatDebug][WindowedChat] ${message} ${JSON.stringify(payload)}`);
  } catch (error) {
    console.log(`[RecentChatDebug][WindowedChat] ${message}`, payload, error);
  }
};

export function WindowedChatApp() {
  const { t } = useTypedTranslation();
  // Session state
  const [agentId, setAgentId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [mode, setMode] = useState<ChatUIMode>('voice');
  const [modeInitialized, setModeInitialized] = useState(false); // Track if mode came from onInit
  const modeInitializedRef = useRef(false);
  const agentIdRef = useRef<string | null>(null);
  const initReceivedRef = useRef(false);
  const [examplePhraseTagFilter, setExamplePhraseTagFilter] = useState<
    string | string[] | undefined
  >();
  const [sessionContext, setSessionContext] = useState<string | null>(null);
  const [skipIntroPhrase, setSkipIntroPhrase] = useState(false);
  const [summonMessage, setSummonMessage] = useState<string | undefined>();
  const [summonedViaWakeWord, setSummonedViaWakeWord] = useState(false);
  const [wakeWords, setWakeWords] = useState<string[] | undefined>();
  const [agentConfig, setAgentConfig] = useState<AgentConfig | null>(null);
  const [preloadedSession, setPreloadedSession] = useState<P1ChatConversation | null>(null);
  const [sessionBootstrapPending, setSessionBootstrapPending] = useState(false);
  const sessionIdRef = useRef<string | null>(null);
  const initialSessionRef = useMemo(
    () =>
      preloadedSession && preloadedSession.id === sessionId
        ? preloadedSession
        : sessionId
          ? ({ id: sessionId } as any)
          : null,
    [preloadedSession, sessionId]
  );
  const chatDialogKey = useMemo(
    () => `${agentId ?? 'no-agent'}:${sessionId ?? 'no-session'}:${mode}`,
    [agentId, mode, sessionId]
  );

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    let cancelled = false;

    if (!agentId || !sessionId) {
      setPreloadedSession(null);
      setSessionBootstrapPending(false);
      return () => {
        cancelled = true;
      };
    }

    setSessionBootstrapPending(true);
    setPreloadedSession(prev => (prev?.id === sessionId ? prev : null));

    logWindowedChatDebug('preloading conversation', {
      sessionId,
      targetAgentId: agentId,
      executionAgentId: 'root-agent',
    });
    void executeTool({
      toolName: 'p1_chat',
      agentId: 'root-agent',
      args: { action: 'get', sessionId, agentId },
      x_aglit_ai_tool_reason: 'UI: Preload windowed chat conversation',
    })
      .then(result => {
        if (cancelled) {
          return;
        }
        const conversation = (result.data as { conversation?: P1ChatConversation } | undefined)
          ?.conversation;
        const sessionContext = conversation?.sessionContext as
          | {
              loadedMessageCount?: number;
              totalMessages?: number;
              hasOlderMessages?: boolean;
            }
          | undefined;
        logWindowedChatDebug('preload result', {
          sessionId,
          targetAgentId: agentId,
          success: result.success,
          hasConversation: Boolean(conversation),
          conversationId: conversation?.id ?? null,
          messageCount: conversation?.messages?.length ?? 0,
          toolExecutionCount: conversation?.toolExecutions?.length ?? 0,
          loadedMessages: sessionContext?.loadedMessageCount ?? null,
          totalMessages: sessionContext?.totalMessages ?? null,
          hasOlderMessages: sessionContext?.hasOlderMessages ?? null,
          dataKeys:
            result.data && typeof result.data === 'object'
              ? Object.keys(result.data as unknown as Record<string, unknown>)
              : [],
          error: result.error,
        });
        if (result.success && conversation?.id === sessionId) {
          setPreloadedSession(conversation);
        }
      })
      .catch(error => {
        if (!cancelled) {
          console.warn('[WindowedChat] Failed to preload conversation:', error);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setSessionBootstrapPending(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [agentId, sessionId]);

  // Handle minimize (X button minimizes to dock instead of closing)
  const handleMinimize = useCallback(() => {
    getWindowedChatAPI()?.minimize();
  }, []);

  // Handle Escape key to minimize overlay
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleMinimize();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleMinimize]);

  // Handle session ID change from ChatDialog (when new session created)
  const handleSessionIdChange = useCallback(
    (newSessionId: string | null) => {
      if (!newSessionId) {
        if (sessionIdRef.current) {
          return;
        }
        setSessionId(null);
        return;
      }
      if (agentId && newSessionId === agentId) {
        console.warn('[WindowedChat] Ignoring invalid sessionId equal to agentId');
        return;
      }
      if (newSessionId === sessionIdRef.current) {
        return;
      }
      sessionIdRef.current = newSessionId;
      setSessionId(newSessionId);
      if (agentId && newSessionId) {
        getWindowedChatAPI()
          ?.updateSession(newSessionId)
          .catch(err => {
            console.warn('[WindowedChat] Failed to update session ID in main process:', err);
          });
      }
    },
    [agentId]
  );

  const handleModeChange = useCallback((nextMode: ChatUIMode) => {
    setMode(nextMode);
  }, []);

  useEffect(() => {
    agentIdRef.current = agentId;
  }, [agentId]);

  // Initialize and listen for events
  useEffect(() => {
    const api = getWindowedChatAPI();
    if (!api) {
      console.error('[WindowedChat] API not available');
      return;
    }

    // Listen for session ID updates (when clicking a recent chat while pending window is open)
    const unsubSessionUpdate = api.onSessionUpdate(newSessionId => {
      console.log('[WindowedChat] onSessionUpdate received:', newSessionId);
      if (agentIdRef.current && newSessionId === agentIdRef.current) {
        console.warn('[WindowedChat] Ignoring invalid sessionId from session update');
        return;
      }
      if (newSessionId === sessionIdRef.current) {
        return;
      }
      // Update session ID - ChatDialog will load the existing session without a remount
      sessionIdRef.current = newSessionId;
      setSessionId(newSessionId);
    });

    // Listen for initial state
    const unsubInit = api.onInit(state => {
      console.log('[WindowedChat] onInit received:', {
        agentId: state.agentId,
        sessionId: state.sessionId,
        mode: state.mode,
        skipIntroPhrase: state.skipIntroPhrase,
        summonMessage: state.summonMessage?.slice(0, 50),
        wakeWordDetected: state.wakeWordDetected,
      });

      // Reset all refs for fresh session (handles preloaded window reuse)
      modeInitializedRef.current = false;
      setModeInitialized(false);
      initReceivedRef.current = true;

      const nextSessionId = state.sessionId ?? null;
      setAgentId(state.agentId);

      // Always set sessionId - if null, start fresh (don't retain old session from preloaded window)
      sessionIdRef.current = nextSessionId;
      setSessionId(nextSessionId);

      if (state.mode) {
        setMode(state.mode);
      }
      // Mark mode initialized even if mode is missing to avoid stuck "Initializing..."
      setModeInitialized(true);
      modeInitializedRef.current = true;

      // Always reset these states - don't retain from previous window use
      setExamplePhraseTagFilter(state.examplePhraseTagFilter);
      setSessionContext(state.sessionContext ?? null);
      setSkipIntroPhrase(state.skipIntroPhrase ?? false);
      setSummonMessage(state.summonMessage);
      setSummonedViaWakeWord(state.wakeWordDetected ?? false);
      setAgentConfig(state.agentConfig ?? null);
      setWakeWords(state.agentConfig?.wakeWords);
    });

    // Get initial state as a fallback
    // NOTE: getState may return the FOCUSED window's state, not this window's state,
    // because preloaded windows may call getState before they're added to the window map.
    // Therefore, only use getState values if they haven't been set by onInit.
    // onInit always has the correct values for THIS window.
    api.getState().then(state => {
      if (state.isPreloaded === true) {
        return;
      }
      if (initReceivedRef.current) {
        return;
      }
      if (!state.agentId && !state.sessionId && !state.isActive) {
        return;
      }
      console.log('[WindowedChat] getState received:', {
        agentId: state.agentId,
        sessionId: state.sessionId,
        mode: state.mode,
        skipIntroPhrase: state.skipIntroPhrase,
        summonMessage: state.summonMessage?.slice(0, 50),
        wakeWordDetected: state.wakeWordDetected,
      });

      // Only set agentId if not already set by onInit (onInit takes priority)
      // getState may return wrong window's state due to race condition
      setAgentId(prev => {
        if (prev) {
          console.log('[WindowedChat] getState: agentId already set by onInit, skipping');
          return prev;
        }
        return state.agentId ?? null;
      });

      // Only set sessionId if not already set by onInit
      setSessionId(prev => {
        if (prev) {
          console.log('[WindowedChat] getState: sessionId already set by onInit, skipping');
          return prev;
        }
        sessionIdRef.current = state.sessionId ?? null;
        return state.sessionId ?? null;
      });

      // Don't set mode here - only use onInit for mode to avoid race condition
      // where getState returns focused window's mode instead of this window's mode
      if (!modeInitializedRef.current && (state.isActive || state.agentId)) {
        if (state.mode) {
          setMode(state.mode);
        }
        setModeInitialized(true);
        modeInitializedRef.current = true;
      }

      // Do not hydrate behavior flags from fallback getState().
      // If getState races and returns another window's focused state, these values
      // can incorrectly force wake-word summon mode in manual launches.
    });

    return () => {
      unsubInit();
      unsubSessionUpdate();
    };
  }, []);

  // Retry getState if init was missed or returned empty due to race conditions.
  useEffect(() => {
    const api = getWindowedChatAPI();
    if (!api) {
      return;
    }

    let attempts = 0;
    const maxAttempts = 20;
    const intervalId = window.setInterval(() => {
      if (agentId && modeInitialized) {
        clearInterval(intervalId);
        return;
      }
      if (!initReceivedRef.current && document.hidden) {
        return;
      }
      attempts += 1;
      if (attempts > maxAttempts) {
        clearInterval(intervalId);
        return;
      }

      api
        .getState()
        .then(state => {
          if (state.isPreloaded === true) {
            clearInterval(intervalId);
            return;
          }
          if (!state.agentId && !state.sessionId && !state.isActive) {
            return;
          }
          if (!agentId && state.agentId) {
            setAgentId(state.agentId);
          }
          if (!sessionId && state.sessionId) {
            sessionIdRef.current = state.sessionId;
            setSessionId(state.sessionId);
          }
          if (!modeInitializedRef.current) {
            if (state.mode) {
              setMode(state.mode);
            }
            setModeInitialized(true);
            modeInitializedRef.current = true;
          }
          // Keep retry fallback limited to identity/mode/session only.
          // Wake-word/summon flags must come from this window's init payload.
        })
        .catch(() => undefined);
    }, 250);

    return () => clearInterval(intervalId);
  }, [agentId, modeInitialized, sessionId]);

  // Loading state - wait for both agentId AND mode to be initialized from onInit
  // This prevents rendering ChatDialog with wrong mode due to race conditions
  // Uses inline styles to ensure visibility even if Tailwind CSS hasn't loaded
  if (!agentId || !modeInitialized || (sessionId && sessionBootstrapPending && !preloadedSession)) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background:
            'linear-gradient(135deg, rgba(15, 23, 42, 0.98) 0%, rgba(30, 41, 59, 0.98) 100%)',
          borderRadius: '16px',
          border: '1px solid rgba(148, 163, 184, 0.2)',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
        }}
      >
        <div style={{ color: 'rgba(148, 163, 184, 0.8)', fontSize: '14px' }}>
          {t('common.status.loading')}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-full">
      <ChatDialog
        key={chatDialogKey}
        isOpen={true}
        onClose={handleMinimize}
        agentId={agentId}
        mode={mode}
        onModeChange={handleModeChange}
        windowed={true}
        initialSession={initialSessionRef}
        allowSessionActions={true}
        hideHeader={true}
        examplePhraseTagFilter={examplePhraseTagFilter}
        sessionContext={sessionContext}
        skipIntroPhrase={skipIntroPhrase}
        summonMessage={summonMessage}
        summonedViaWakeWord={summonedViaWakeWord}
        wakeWords={wakeWords}
        agentConfigOverride={agentConfig}
        onSessionIdChange={handleSessionIdChange}
      />
    </div>
  );
}

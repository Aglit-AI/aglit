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
import { useCallback, useEffect, useRef, useState } from 'react';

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
      skipIntroPhrase?: boolean;
      summonMessage?: string;
      wakeWordDetected?: boolean;
      agentConfig?: AgentConfig;
    }) => void
  ) => () => void;
  onSessionUpdate: (callback: (sessionId: string) => void) => () => void;
  getState: () => Promise<{
    isActive: boolean;
    agentId: string | null;
    sessionId: string | null;
    mode?: ChatUIMode;
    agentName?: string;
    examplePhraseTagFilter?: string | string[];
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

export function WindowedChatApp() {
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
  const [skipIntroPhrase, setSkipIntroPhrase] = useState(false);
  const [summonMessage, setSummonMessage] = useState<string | undefined>();
  const [summonedViaWakeWord, setSummonedViaWakeWord] = useState(false);
  const [wakeWords, setWakeWords] = useState<string[] | undefined>();
  const [agentConfig, setAgentConfig] = useState<AgentConfig | null>(null);
  const sessionIdGeneratedRef = useRef(false); // Track if we've already generated a session ID
  const [initCounter, setInitCounter] = useState(0); // Counter to force ChatDialog remount on every init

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
        setSessionId(null);
        return;
      }
      if (agentId && newSessionId === agentId) {
        console.warn('[WindowedChat] Ignoring invalid sessionId equal to agentId');
        return;
      }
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
      // Update session ID - this triggers ChatDialog to load the existing session
      setSessionId(newSessionId);
      // Force remount to ensure ChatDialog reloads with new session
      setInitCounter(prev => prev + 1);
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
      sessionIdGeneratedRef.current = false;
      modeInitializedRef.current = false;
      setModeInitialized(false);
      initReceivedRef.current = true;

      // Always increment counter to force ChatDialog remount on every init
      // This ensures fresh state when window is reused from preload pool
      setInitCounter(prev => prev + 1);

      setAgentId(state.agentId);

      // If we have a summon message but no session ID, generate one immediately
      // This ensures the message can be queued and dispatched
      let effectiveSessionId = state.sessionId;
      if (!effectiveSessionId && state.summonMessage) {
        sessionIdGeneratedRef.current = true;
        effectiveSessionId = crypto.randomUUID();
        console.log(
          '[WindowedChat] Generated temporary session ID for summon (onInit):',
          effectiveSessionId
        );
        api.updateSession(effectiveSessionId).catch(console.warn);
      }

      // Always set sessionId - if null, start fresh (don't retain old session from preloaded window)
      setSessionId(effectiveSessionId);

      if (state.mode) {
        setMode(state.mode);
      }
      // Mark mode initialized even if mode is missing to avoid stuck "Initializing..."
      setModeInitialized(true);
      modeInitializedRef.current = true;

      // Always reset these states - don't retain from previous window use
      setExamplePhraseTagFilter(state.examplePhraseTagFilter);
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
      if (initReceivedRef.current) {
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

        // If we have a summon message but no session ID, generate one immediately
        // Use ref to prevent race condition between onInit and getState generating different UUIDs
        let effectiveSessionId = state.sessionId;
        if (
          !effectiveSessionId &&
          state.summonMessage &&
          state.agentId &&
          !sessionIdGeneratedRef.current
        ) {
          sessionIdGeneratedRef.current = true;
          effectiveSessionId = crypto.randomUUID();
          console.log(
            '[WindowedChat] Generated temporary session ID for summon (getState):',
            effectiveSessionId
          );
          api.updateSession(effectiveSessionId).catch(console.warn);
        }
        return effectiveSessionId ?? null;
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

      // For other values, also only set if not already set
      setExamplePhraseTagFilter(prev => prev ?? state.examplePhraseTagFilter);
      setSkipIntroPhrase(prev => prev || state.skipIntroPhrase || false);
      setSummonedViaWakeWord(prev => prev || state.wakeWordDetected || false);

      if (state.agentConfig) {
        setAgentConfig(prev => prev ?? state.agentConfig ?? null);
        setWakeWords(prev => prev ?? state.agentConfig?.wakeWords);
      }

      if (state.summonMessage) {
        setSummonMessage(prev => {
          if (prev) {
            console.log('[WindowedChat] getState: summonMessage already set by onInit, skipping');
            return prev;
          }
          sessionIdGeneratedRef.current = false;
          return state.summonMessage;
        });
      }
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
      attempts += 1;
      if (attempts > maxAttempts) {
        clearInterval(intervalId);
        return;
      }

      api
        .getState()
        .then(state => {
          if (!agentId && state.agentId) {
            setAgentId(state.agentId);
          }
          if (!sessionId && state.sessionId) {
            setSessionId(state.sessionId);
          }
          if (!modeInitializedRef.current) {
            if (state.mode) {
              setMode(state.mode);
            }
            setModeInitialized(true);
            modeInitializedRef.current = true;
          }
          if (!examplePhraseTagFilter && state.examplePhraseTagFilter) {
            setExamplePhraseTagFilter(state.examplePhraseTagFilter);
          }
          if (!skipIntroPhrase && state.skipIntroPhrase) {
            setSkipIntroPhrase(true);
          }
          if (!summonedViaWakeWord && state.wakeWordDetected) {
            setSummonedViaWakeWord(true);
          }
          if (!summonMessage && state.summonMessage) {
            setSummonMessage(state.summonMessage);
          }
          if (!agentConfig && state.agentConfig) {
            setAgentConfig(state.agentConfig);
            setWakeWords(state.agentConfig?.wakeWords);
          }
        })
        .catch(() => undefined);
    }, 250);

    return () => clearInterval(intervalId);
  }, [
    agentId,
    modeInitialized,
    sessionId,
    examplePhraseTagFilter,
    skipIntroPhrase,
    summonMessage,
    summonedViaWakeWord,
    agentConfig,
  ]);

  // Loading state - wait for both agentId AND mode to be initialized from onInit
  // This prevents rendering ChatDialog with wrong mode due to race conditions
  // Uses inline styles to ensure visibility even if Tailwind CSS hasn't loaded
  if (!agentId || !modeInitialized) {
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
        <div style={{ color: 'rgba(148, 163, 184, 0.8)', fontSize: '14px' }}>Initializing...</div>
      </div>
    );
  }

  // Render ChatDialog in windowed mode
  // ChatDialog handles everything - voice, session, tools, avatar vs chat, etc.
  // Use initCounter in key to force remount on every new init (handles preloaded window reuse)
  const chatKey = `chat-${initCounter}`;
  return (
    <div className="w-full h-full">
      <ChatDialog
        key={chatKey}
        isOpen={true}
        onClose={handleMinimize}
        agentId={agentId}
        mode={mode}
        windowed={true}
        initialSession={sessionId ? ({ id: sessionId } as any) : null}
        allowSessionActions={true}
        hideHeader={true}
        examplePhraseTagFilter={examplePhraseTagFilter}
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

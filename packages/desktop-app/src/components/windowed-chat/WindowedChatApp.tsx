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

import { useVoiceSessionStore } from '../../stores/voiceSessionStore';
import { sseSubscriptionManager } from '../../hooks/internal/sseSubscriptionManager';
import { ChatDialog } from '../chat/dialog/ChatDialog';
import type { ChatUIMode } from '../chat/dialog/types';

// Local type for the windowed chat API (avoids global type conflicts)
interface WindowedChatAPI {
  exit: () => void;
  minimize: () => void;
  updateSession: (agentId: string, sessionId: string) => Promise<{ success: boolean }>;
  onInit: (
    callback: (state: {
      agentId: string;
      sessionId: string | null;
      mode?: ChatUIMode;
      agentName?: string;
      examplePhraseTagFilter?: string | string[];
      skipIntroPhrase?: boolean;
      summonMessage?: string;
    }) => void
  ) => () => void;
  getState: () => Promise<{
    isActive: boolean;
    agentId: string | null;
    sessionId: string | null;
    mode?: ChatUIMode;
    agentName?: string;
    examplePhraseTagFilter?: string | string[];
    skipIntroPhrase?: boolean;
    summonMessage?: string;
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
  const [examplePhraseTagFilter, setExamplePhraseTagFilter] = useState<
    string | string[] | undefined
  >();
  const [skipIntroPhrase, setSkipIntroPhrase] = useState(false);
  const [summonMessage, setSummonMessage] = useState<string | undefined>();
  const summonMessageDispatchedRef = useRef(false);
  const sessionIdGeneratedRef = useRef(false); // Track if we've already generated a session ID

  // Get store action to queue wake word message
  const queueWakeWordMessage = useVoiceSessionStore(state => state.queueWakeWordMessage);

  useEffect(() => {
    // Ensure overlay connects to SSE when main window is closed or not syncing.
    const unsubscribe = sseSubscriptionManager.subscribe(() => {});
    return () => {
      unsubscribe();
    };
  }, []);

  // Set the pending wake word message in the store when we have both sessionId and summonMessage
  // This triggers the existing dispatch logic in ChatDialog
  useEffect(() => {
    if (!sessionId || !summonMessage || summonMessageDispatchedRef.current) {
      return;
    }
    summonMessageDispatchedRef.current = true;
    console.log('[WindowedChat] Queueing wake word message for session', sessionId, ':', summonMessage);
    queueWakeWordMessage(sessionId, summonMessage);
  }, [sessionId, summonMessage, queueWakeWordMessage]);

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
      console.log('[WindowedChat] Session ID changed:', newSessionId);
      setSessionId(newSessionId);
      if (agentId && newSessionId) {
        getWindowedChatAPI()
          ?.updateSession(agentId, newSessionId)
          .catch(err => {
            console.warn('[WindowedChat] Failed to update session ID in main process:', err);
          });
      }
    },
    [agentId]
  );

  // Initialize and listen for events
  useEffect(() => {
    const api = getWindowedChatAPI();
    if (!api) {
      console.error('[WindowedChat] API not available');
      return;
    }

    // Listen for initial state
    const unsubInit = api.onInit(state => {
      console.log('[WindowedChat] onInit received:', {
        agentId: state.agentId,
        sessionId: state.sessionId,
        mode: state.mode,
        skipIntroPhrase: state.skipIntroPhrase,
        summonMessage: state.summonMessage?.slice(0, 50),
      });
      setAgentId(state.agentId);

      // If we have a summon message but no session ID, generate one immediately
      // This ensures the message can be queued and dispatched
      // Use ref to prevent race condition between onInit and getState generating different UUIDs
      let effectiveSessionId = state.sessionId;
      if (!effectiveSessionId && state.summonMessage && !sessionIdGeneratedRef.current) {
        sessionIdGeneratedRef.current = true;
        effectiveSessionId = crypto.randomUUID();
        console.log(
          '[WindowedChat] Generated temporary session ID for summon (onInit):',
          effectiveSessionId
        );
        api.updateSession(state.agentId, effectiveSessionId).catch(console.warn);
      }
      if (effectiveSessionId) {
        setSessionId(effectiveSessionId);
      }

      if (state.mode) {
        setMode(state.mode);
        setModeInitialized(true);
      }
      if (state.examplePhraseTagFilter !== undefined) {
        setExamplePhraseTagFilter(state.examplePhraseTagFilter);
      }
      if (state.skipIntroPhrase) {
        setSkipIntroPhrase(true);
      }
      if (state.summonMessage) {
        // Reset dispatch ref when receiving a new summon message via onInit
        // This handles preloaded window reuse where ref might still be true from previous summon
        summonMessageDispatchedRef.current = false;
        sessionIdGeneratedRef.current = false;
        setSummonMessage(state.summonMessage);
      }
    });

    // Get initial state immediately
    // NOTE: Don't set mode from getState - it might return wrong mode from focused window
    // Mode should only come from onInit which has the correct value for THIS window
    api.getState().then(state => {
      console.log('[WindowedChat] getState received:', {
        agentId: state.agentId,
        sessionId: state.sessionId,
        mode: state.mode,
        skipIntroPhrase: state.skipIntroPhrase,
        summonMessage: state.summonMessage?.slice(0, 50),
      });
      if (state.agentId) {
        setAgentId(state.agentId);
      }
      
      // If we have a summon message but no session ID, generate one immediately
      // Use ref to prevent race condition between onInit and getState generating different UUIDs
      let effectiveSessionId = state.sessionId;
      if (!effectiveSessionId && state.summonMessage && state.agentId && !sessionIdGeneratedRef.current) {
        sessionIdGeneratedRef.current = true;
        effectiveSessionId = crypto.randomUUID();
        console.log(
          '[WindowedChat] Generated temporary session ID for summon (getState):',
          effectiveSessionId
        );
        api.updateSession(state.agentId, effectiveSessionId).catch(console.warn);
      }
      
      if (effectiveSessionId) {
        setSessionId(effectiveSessionId);
      }
      // Don't set mode here - only use onInit for mode to avoid race condition
      // where getState returns focused window's mode instead of this window's mode
      if (state.examplePhraseTagFilter !== undefined) {
        setExamplePhraseTagFilter(state.examplePhraseTagFilter);
      }
      if (state.skipIntroPhrase) {
        setSkipIntroPhrase(true);
      }
      if (state.summonMessage) {
        // Reset dispatch ref when receiving a new summon message via getState
        // This handles preloaded window reuse where ref might still be true from previous summon
        summonMessageDispatchedRef.current = false;
        sessionIdGeneratedRef.current = false;
        setSummonMessage(state.summonMessage);
      }
    });

    return () => {
      unsubInit();
    };
  }, []);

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
  // Use key based on summonMessage to force remount when summon arrives
  // This ensures the dispatch effect runs with fresh state
  const chatKey = summonMessage ? `summon-${summonMessage.slice(0, 20)}` : 'no-summon';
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
        onSessionIdChange={handleSessionIdChange}
      />
    </div>
  );
}

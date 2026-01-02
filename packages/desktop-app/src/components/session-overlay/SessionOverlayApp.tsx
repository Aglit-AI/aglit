/**
 * SessionOverlayApp
 *
 * Root component for the floating windowed overlay.
 * Simply renders ChatDialog with windowed={true} mode.
 *
 * The ChatDialog handles everything:
 * - Session management
 * - Voice recording
 * - TTS playback
 * - Tool approvals
 * - Avatar mode vs Chat mode (based on mode prop)
 */
import { useCallback, useEffect, useState } from 'react';

import { ChatDialog } from '../chat/dialog/ChatDialog';
import type { ChatDialogMode } from '../chat/dialog/types';

// Local type for the session overlay API (avoids global type conflicts)
interface SessionOverlayAPI {
  exit: () => void;
  minimize: () => void;
  onInit: (
    callback: (state: {
      agentId: string;
      sessionId: string | null;
      mode?: ChatDialogMode;
      agentName?: string;
      examplePhraseTagFilter?: string | string[];
    }) => void
  ) => () => void;
  getState: () => Promise<{
    isActive: boolean;
    agentId: string | null;
    sessionId: string | null;
    mode?: ChatDialogMode;
    agentName?: string;
    examplePhraseTagFilter?: string | string[];
  }>;
}

function getSessionOverlayAPI(): SessionOverlayAPI | null {
  const api = (window as { avatarOverlayAPI?: SessionOverlayAPI }).avatarOverlayAPI;
  return api ?? null;
}

export function SessionOverlayApp() {
  // Session state
  const [agentId, setAgentId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [mode, setMode] = useState<ChatDialogMode>('speak');
  const [examplePhraseTagFilter, setExamplePhraseTagFilter] = useState<
    string | string[] | undefined
  >();

  // Handle minimize (X button minimizes to dock instead of closing)
  const handleMinimize = useCallback(() => {
    getSessionOverlayAPI()?.minimize();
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

  // Initialize and listen for events
  useEffect(() => {
    const api = getSessionOverlayAPI();
    if (!api) {
      console.error('[SessionOverlay] API not available');
      return;
    }

    // Listen for initial state
    const unsubInit = api.onInit(state => {
      setAgentId(state.agentId);
      setSessionId(state.sessionId);
      if (state.mode) {
        setMode(state.mode);
      }
      if (state.examplePhraseTagFilter !== undefined) {
        setExamplePhraseTagFilter(state.examplePhraseTagFilter);
      }
      console.log('[SessionOverlay] Initialized:', state);
    });

    // Get initial state immediately
    api.getState().then(state => {
      if (state.agentId) {
        setAgentId(state.agentId);
      }
      if (state.sessionId) {
        setSessionId(state.sessionId);
      }
      if (state.mode) {
        setMode(state.mode);
      }
      if (state.examplePhraseTagFilter !== undefined) {
        setExamplePhraseTagFilter(state.examplePhraseTagFilter);
      }
      console.log('[SessionOverlay] Got initial state:', state);
    });

    return () => {
      unsubInit();
    };
  }, []);

  // Loading state - only show if we don't have agentId yet
  // Uses inline styles to ensure visibility even if Tailwind CSS hasn't loaded
  if (!agentId) {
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
  // Apply CSS zoom for chat mode only (smaller text) - avatar mode stays at 100%
  const zoomStyle = mode === 'chat' ? { zoom: 0.9 } : undefined;

  return (
    <div className="w-full h-full" style={zoomStyle}>
      <ChatDialog
        isOpen={true}
        onClose={handleMinimize}
        agentId={agentId}
        mode={mode}
        windowed={true}
        initialSession={sessionId ? ({ id: sessionId } as any) : null}
        allowSessionActions={false}
        hideHeader={true}
        examplePhraseTagFilter={examplePhraseTagFilter}
      />
    </div>
  );
}

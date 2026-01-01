/**
 * AvatarOverlayApp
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

// Types for the avatar overlay API
declare global {
  interface Window {
    avatarOverlayAPI?: {
      exit: () => void;
      onInit: (
        callback: (state: {
          agentId: string;
          sessionId: string | null;
          mode?: ChatDialogMode;
        }) => void
      ) => () => void;
      getState: () => Promise<{
        isActive: boolean;
        agentId: string | null;
        sessionId: string | null;
        mode?: ChatDialogMode;
      }>;
    };
  }
}

export function AvatarOverlayApp() {
  // Session state
  const [agentId, setAgentId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [mode, setMode] = useState<ChatDialogMode>('speak');

  // Handle exit
  const handleExit = useCallback(() => {
    window.avatarOverlayAPI?.exit();
  }, []);

  // Handle Escape key to exit overlay
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleExit();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleExit]);

  // Initialize and listen for events
  useEffect(() => {
    const api = window.avatarOverlayAPI;
    if (!api) {
      console.error('[AvatarOverlay] API not available');
      return;
    }

    // Listen for initial state
    const unsubInit = api.onInit(state => {
      setAgentId(state.agentId);
      setSessionId(state.sessionId);
      if (state.mode) {
        setMode(state.mode);
      }
      console.log('[AvatarOverlay] Initialized:', state);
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
      console.log('[AvatarOverlay] Got initial state:', state);
    });

    return () => {
      unsubInit();
    };
  }, []);

  // Loading state - only show if we don't have agentId yet
  if (!agentId) {
    return (
      <div
        className="w-full h-full flex flex-col items-center justify-center"
        style={{
          background:
            'linear-gradient(135deg, rgba(15, 23, 42, 0.98) 0%, rgba(30, 41, 59, 0.98) 100%)',
          borderRadius: '16px',
          border: '1px solid rgba(148, 163, 184, 0.2)',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
        }}
      >
        <div className="text-slate-400 text-sm">Initializing...</div>
      </div>
    );
  }

  // Render ChatDialog in windowed mode
  // ChatDialog handles everything - voice, session, tools, avatar vs chat, etc.
  return (
    <ChatDialog
      isOpen={true}
      onClose={handleExit}
      agentId={agentId}
      mode={mode}
      windowed={true}
      initialSession={sessionId ? ({ id: sessionId } as any) : null}
      allowSessionActions={false}
      hideHeader={true}
    />
  );
}

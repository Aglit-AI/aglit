/**
 * Preload script for Avatar Overlay Window
 *
 * Exposes IPC methods for the avatar overlay to communicate with the main process.
 * Supports multiple overlay windows with focus-based microphone routing.
 * Supports lazy session creation - sessionId may be null initially.
 */

import { contextBridge, ipcRenderer } from 'electron';

// Types for avatar overlay API
interface AvatarOverlayState {
  agentId: string;
  sessionId: string | null; // null when session not yet created
}

interface SessionEvent {
  type: string;
  payload: unknown;
}

interface OverlayStateResponse {
  isActive: boolean;
  agentId: string | null;
  sessionId: string | null;
  position: { x: number; y: number };
  isFocused: boolean;
  windowCount: number;
}

// Track this window's agent and session IDs
let currentAgentId: string | null = null;
let currentSessionId: string | null = null;

// Session update listeners
const sessionUpdateListeners: ((sessionId: string) => void)[] = [];

// Listen for session updates from main process
ipcRenderer.on('avatar-overlay:session-updated', (_event, data: { sessionId: string }) => {
  currentSessionId = data.sessionId;
  console.log('[AvatarOverlay Preload] Session updated:', data.sessionId);
  sessionUpdateListeners.forEach(listener => listener(data.sessionId));
});

// Expose avatar overlay API to renderer
contextBridge.exposeInMainWorld('avatarOverlayAPI', {
  // Exit this avatar overlay window
  exit: () => {
    ipcRenderer.send('avatar-overlay:exit');
  },

  // Send a user message (works with or without sessionId)
  sendMessage: (message: string) => {
    ipcRenderer.send('avatar-overlay:send-message', {
      sessionId: currentSessionId,
      agentId: currentAgentId,
      message,
    });
  },

  // Listen for initial state
  onInit: (callback: (state: AvatarOverlayState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AvatarOverlayState) => {
      currentAgentId = state.agentId;
      currentSessionId = state.sessionId;
      callback(state);
    };
    ipcRenderer.on('avatar-overlay:init', handler);
    return () => {
      ipcRenderer.removeListener('avatar-overlay:init', handler);
    };
  },

  // Listen for session ID updates (when session is created lazily)
  onSessionUpdate: (callback: (sessionId: string) => void) => {
    sessionUpdateListeners.push(callback);
    return () => {
      const index = sessionUpdateListeners.indexOf(callback);
      if (index > -1) {
        sessionUpdateListeners.splice(index, 1);
      }
    };
  },

  // Listen for session events
  onSessionEvent: (callback: (event: SessionEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionEvent: SessionEvent) => {
      callback(sessionEvent);
    };
    ipcRenderer.on('avatar-overlay:session-event', handler);
    return () => {
      ipcRenderer.removeListener('avatar-overlay:session-event', handler);
    };
  },

  // Get current state (for this session or general)
  getState: (): Promise<OverlayStateResponse> => {
    return ipcRenderer.invoke('avatar-mode:get-state');
  },

  // Check if this window is focused (for mic routing)
  isFocused: (): Promise<boolean> => {
    return ipcRenderer
      .invoke('avatar-overlay:is-focused')
      .then((result: { focused: boolean }) => result.focused);
  },

  // Resize this overlay window (for dialog panel expansion)
  resizeWindow: (width: number, height: number): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('avatar-overlay:resize', { width, height });
  },

  // Request to start voice input
  startVoiceInput: () => {
    ipcRenderer.send('avatar-overlay:start-voice');
  },

  // Request to stop voice input
  stopVoiceInput: () => {
    ipcRenderer.send('avatar-overlay:stop-voice');
  },

  // Minimize overlay (close and return to in-app dialog)
  toggleFullscreen: (): Promise<boolean> => {
    return ipcRenderer.invoke('avatar-overlay:toggle-fullscreen');
  },

  // Approve a pending tool
  approveTool: (toolExecutionId: string, tool: unknown, targetSessionId: string) => {
    ipcRenderer.send('avatar-overlay:approve-tool', {
      toolExecutionId,
      tool,
      targetSessionId,
    });
  },

  // Reject a pending tool
  rejectTool: (toolExecutionId: string, reason: string | undefined, targetSessionId: string) => {
    ipcRenderer.send('avatar-overlay:reject-tool', {
      toolExecutionId,
      reason,
      targetSessionId,
    });
  },

  // Get this window's session ID (may be null if pending)
  getSessionId: () => currentSessionId,

  // Get this window's agent ID
  getAgentId: () => currentAgentId,

  // Platform info
  platform: process.platform,
});

// Log when preload is ready
console.log('[AvatarOverlay Preload] Ready (multi-window support with lazy sessions)');

/**
 * Preload script for Avatar Overlay Window
 *
 * Exposes IPC methods for the avatar overlay to communicate with the main process.
 * Supports multiple overlay windows with focus-based microphone routing.
 */

import { contextBridge, ipcRenderer } from 'electron';

// Types for avatar overlay API
interface AvatarOverlayState {
  agentId: string;
  sessionId: string;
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

// Track this window's session ID
let currentSessionId: string | null = null;

// Expose avatar overlay API to renderer
contextBridge.exposeInMainWorld('avatarOverlayAPI', {
  // Exit this avatar overlay window
  exit: () => {
    ipcRenderer.send('avatar-overlay:exit', currentSessionId);
  },

  // Send a user message
  sendMessage: (message: string) => {
    if (currentSessionId) {
      ipcRenderer.send('avatar-overlay:send-message', {
        sessionId: currentSessionId,
        message,
      });
    }
  },

  // Listen for initial state
  onInit: (callback: (state: AvatarOverlayState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AvatarOverlayState) => {
      currentSessionId = state.sessionId;
      callback(state);
    };
    ipcRenderer.on('avatar-overlay:init', handler);
    return () => {
      ipcRenderer.removeListener('avatar-overlay:init', handler);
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
    return ipcRenderer.invoke('avatar-mode:get-state', currentSessionId);
  },

  // Check if this window is focused (for mic routing)
  isFocused: (): Promise<boolean> => {
    if (!currentSessionId) return Promise.resolve(false);
    return ipcRenderer
      .invoke('avatar-overlay:is-focused', currentSessionId)
      .then((result: { focused: boolean }) => result.focused);
  },

  // Resize this overlay window (for dialog panel expansion)
  resizeWindow: (width: number, height: number): Promise<{ success: boolean }> => {
    if (!currentSessionId) return Promise.resolve({ success: false });
    return ipcRenderer.invoke('avatar-overlay:resize', {
      sessionId: currentSessionId,
      width,
      height,
    });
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

  // Get this window's session ID
  getSessionId: () => currentSessionId,

  // Platform info
  platform: process.platform,
});

// Log when preload is ready
console.log('[AvatarOverlay Preload] Ready (multi-window support)');

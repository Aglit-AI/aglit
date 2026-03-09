/**
 * Preload script for Avatar Overlay Window
 *
 * Exposes IPC methods for the avatar overlay to communicate with the main process.
 * Supports multiple overlay windows with focus-based microphone routing.
 * Supports lazy session creation - sessionId may be null initially.
 */

import { contextBridge, ipcRenderer } from 'electron';
import log from 'electron-log/renderer';
import { resolveRuntimeEnvValue } from '../shared/runtime-env';

// Initialize renderer logging - forwards to main process log file
log.transports.ipc.level = 'info';
Object.assign(console, log.functions);

import type { ApiAgent } from '../src/types/api';

type AgentConfig = ApiAgent & {
  greetingPhrases?: string[];
  successCriteria?: string;
  failureCriteria?: string;
  scope?: 'local' | 'personal' | 'team' | 'organization';
  apiKeys?: Array<{ id?: string; name?: string }>;
};

const serverHost = resolveRuntimeEnvValue('SERVER_HOST', 'localhost') ?? 'localhost';
const serverPort =
  resolveRuntimeEnvValue('SERVER_PORT') ?? resolveRuntimeEnvValue('PORT') ?? '49117';
const apiBaseUrl =
  resolveRuntimeEnvValue('VITE_API_BASE_URL') ?? `http://${serverHost}:${serverPort}`;

const parseDebugFlag = (value: string | undefined): boolean => {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
};

const runtimeDebugFlags = {
  // TEMP: default to enabled while diagnosing packaged voice issues.
  voiceDebug: parseDebugFlag(resolveRuntimeEnvValue('AGLIT_VOICE_DEBUG', '1')),
  wakeWordDebug: parseDebugFlag(resolveRuntimeEnvValue('AGLIT_WAKEWORD_DEBUG', '1')),
  sessionDebugLogs: parseDebugFlag(
    resolveRuntimeEnvValue(
      'AGLIT_SESSION_DEBUG_LOGS',
      resolveRuntimeEnvValue('VITE_SESSION_DEBUG_LOGS', '1')
    )
  ),
  providerAuthDebugLogs: parseDebugFlag(
    resolveRuntimeEnvValue(
      'AGLIT_PROVIDER_AUTH_DEBUG_LOGS',
      resolveRuntimeEnvValue('VITE_PROVIDER_AUTH_DEBUG_LOGS', '1')
    )
  ),
};

const disableGoogleAnalytics = parseDebugFlag(
  resolveRuntimeEnvValue('AGLIT_DISABLE_GOOGLE_ANALYTICS', '0')
);
const disableCloudflareAnalytics = parseDebugFlag(
  resolveRuntimeEnvValue('AGLIT_DISABLE_CLOUDFLARE_ANALYTICS', '0')
);

// Ensure overlay renderers use the runtime API port (prod uses 49217 on Windows).
(window as any).__API_BASE_URL__ = apiBaseUrl;
(window as any).__AGLIT_DEBUG_FLAGS__ = runtimeDebugFlags;
(window as any).AGLIT_VOICE_DEBUG = runtimeDebugFlags.voiceDebug;
(window as any).__AGLIT_DISABLE_GOOGLE_ANALYTICS__ = disableGoogleAnalytics;
(window as any).__AGLIT_DISABLE_CLOUDFLARE_ANALYTICS__ = disableCloudflareAnalytics;

// Types for avatar overlay API
type ChatUIMode = 'text' | 'voice';
interface SessionOverlayState {
  agentId: string;
  sessionId: string | null; // null when session not yet created
  mode?: ChatUIMode; // UI mode: 'text' or 'voice'
  agentName?: string; // Display name for the agent
  introductionPhrases?: string[]; // Initial intro phrases to show
  examplePhrases?: string[]; // Example phrases for quick actions
  examplePhraseTagFilter?: string | string[]; // Filter for example phrases
  sessionContext?: string | null; // Optional session context to apply on new chats
  skipIntroPhrase?: boolean; // Skip playing intro phrase on load
  hideLiveStreams?: boolean; // Hide live stream previews in this window
  summonMessage?: string; // Wake word message to dispatch immediately
  wakeWordDetected?: boolean; // Wake word trigger flag for UI affordances
  agentConfig?: AgentConfig; // Full agent config snapshot
}

interface SessionEvent {
  type: string;
  payload: unknown;
}

interface OverlayStateResponse {
  isActive: boolean;
  agentId: string | null;
  sessionId: string | null;
  mode?: ChatUIMode;
  agentName?: string;
  examplePhraseTagFilter?: string | string[];
  sessionContext?: string | null;
  skipIntroPhrase?: boolean;
  hideLiveStreams?: boolean;
  summonMessage?: string;
  wakeWordDetected?: boolean;
  agentConfig?: AgentConfig;
  position: { x: number; y: number };
  isFocused: boolean;
  windowCount: number;
}

// Track this window's agent and session IDs
let currentAgentId: string | null = null;
let currentSessionId: string | null = null;

// Cache the last init payload so renderers that subscribe late still receive it.
let lastInitState: SessionOverlayState | null = null;

// Init listeners (renderer-side subscriptions).
const initListeners: ((state: SessionOverlayState) => void)[] = [];

// Session update listeners
const sessionUpdateListeners: ((sessionId: string) => void)[] = [];

// Cache init payloads (init can fire before renderer registers onInit).
ipcRenderer.on('session-overlay:init', (_event, state: SessionOverlayState) => {
  currentAgentId = state.agentId;
  currentSessionId = state.sessionId;
  lastInitState = state;
  console.log('[SessionOverlay Preload] Init received:', {
    agentId: state.agentId,
    sessionId: state.sessionId,
    mode: state.mode,
  });
  initListeners.forEach(listener => listener(state));
});

// Listen for session updates from main process
ipcRenderer.on('session-overlay:session-updated', (_event, data: { sessionId: string }) => {
  currentSessionId = data.sessionId;
  console.log('[SessionOverlay Preload] Session updated:', data.sessionId);
  sessionUpdateListeners.forEach(listener => listener(data.sessionId));
});

// Expose avatar overlay API to renderer
contextBridge.exposeInMainWorld('avatarOverlayAPI', {
  // Exit this avatar overlay window (close completely)
  exit: () => {
    ipcRenderer.send('session-overlay:exit');
  },

  // Minimize this overlay window (hide to dock/taskbar)
  minimize: () => {
    ipcRenderer.send('session-overlay:minimize');
  },

  // Toggle mouse event capture (for click-through behavior)
  setIgnoreMouse: (ignore: boolean) => {
    ipcRenderer.invoke('session-overlay:set-ignore-mouse', ignore);
  },

  beginWindowDrag: (screenX: number, screenY: number) => {
    return ipcRenderer.invoke('session-overlay:begin-drag', { screenX, screenY });
  },

  updateWindowDrag: (screenX: number, screenY: number) => {
    return ipcRenderer.invoke('session-overlay:update-drag', { screenX, screenY });
  },

  endWindowDrag: () => {
    return ipcRenderer.invoke('session-overlay:end-drag');
  },

  // Send a user message (works with or without sessionId)
  // Accepts explicit agentId/sessionId to handle race condition where
  // message is sent before onInit sets currentAgentId/currentSessionId
  sendMessage: (message: string, explicitAgentId?: string, explicitSessionId?: string) => {
    const agentId = explicitAgentId || currentAgentId;
    const sessionId = explicitSessionId || currentSessionId;
    console.log('[Preload:overlay] sendMessage called:', {
      message: message?.slice(0, 50),
      agentId,
      sessionId,
      usedExplicit: Boolean(explicitAgentId || explicitSessionId),
    });
    ipcRenderer.send('session-overlay:send-message', {
      sessionId,
      agentId,
      message,
    });
  },

  // Listen for initial state
  onInit: (callback: (state: SessionOverlayState) => void) => {
    initListeners.push(callback);
    if (lastInitState) {
      callback(lastInitState);
    }
    return () => {
      const index = initListeners.indexOf(callback);
      if (index > -1) {
        initListeners.splice(index, 1);
      }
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
    ipcRenderer.on('session-overlay:session-event', handler);
    return () => {
      ipcRenderer.removeListener('session-overlay:session-event', handler);
    };
  },

  // Listen for focus changes (for pausing/resuming voice when window loses/gains focus)
  onFocusChange: (callback: (focused: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { focused: boolean }) => {
      callback(data.focused);
    };
    ipcRenderer.on('session-overlay:focus', handler);
    return () => {
      ipcRenderer.removeListener('session-overlay:focus', handler);
    };
  },

  // Get current state (for this session or general)
  getState: (): Promise<OverlayStateResponse> => {
    return ipcRenderer.invoke('avatar-mode:get-state');
  },

  // Check if this window is focused (for mic routing)
  isFocused: (): Promise<boolean> => {
    // Preloaded windows poll this before being assigned; avoid noisy IPC churn.
    if (!currentAgentId && !currentSessionId) {
      return Promise.resolve(false);
    }
    return ipcRenderer
      .invoke('session-overlay:is-focused')
      .then((result: { focused: boolean }) => result.focused);
  },

  // Resize this overlay window (for dialog panel expansion)
  resizeWindow: (width: number, height: number): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('session-overlay:resize', { width, height });
  },

  // Update session ID for this overlay window (used when session is created lazily)
  updateSession: (sessionId: string): Promise<{ success: boolean }> => {
    if (!currentAgentId) {
      return Promise.resolve({ success: false });
    }
    return ipcRenderer.invoke('avatar-mode:update-session', { agentId: currentAgentId, sessionId });
  },

  // Update mode (voice/text) for this overlay window
  updateMode: (mode: 'voice' | 'text'): Promise<{ success: boolean }> => {
    if (!currentSessionId) {
      return Promise.resolve({ success: false });
    }
    return ipcRenderer.invoke('avatar-mode:update-mode', { sessionId: currentSessionId, mode });
  },

  // Request to start voice input
  startVoiceInput: () => {
    if (!currentAgentId && !currentSessionId) {
      return;
    }
    ipcRenderer.send('session-overlay:start-voice');
  },

  // Request to stop voice input
  stopVoiceInput: () => {
    if (!currentAgentId && !currentSessionId) {
      return;
    }
    ipcRenderer.send('session-overlay:stop-voice');
  },

  // Minimize overlay (close and return to in-app dialog)
  toggleFullscreen: (): Promise<boolean> => {
    return ipcRenderer.invoke('session-overlay:toggle-fullscreen');
  },

  // Approve a pending tool
  approveTool: (toolExecutionId: string, tool: unknown, targetSessionId: string) => {
    ipcRenderer.send('session-overlay:approve-tool', {
      toolExecutionId,
      tool,
      targetSessionId,
    });
  },

  // Reject a pending tool
  rejectTool: (toolExecutionId: string, reason: string | undefined, targetSessionId: string) => {
    ipcRenderer.send('session-overlay:reject-tool', {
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

  // Dialog overlay API - show dialogs in full-screen context
  showDialogOverlay: (
    dialogType: string,
    dialogProps?: Record<string, unknown>
  ): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('dialog-overlay:show', { dialogType, dialogProps });
  },

  hideDialogOverlay: (): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('dialog-overlay:hide');
  },

  // Listen for dialog overlay events
  onDialogOverlayShow: (
    callback: (data: {
      sourceWindowKey: string;
      dialogType: string;
      dialogProps?: Record<string, unknown>;
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { sourceWindowKey: string; dialogType: string; dialogProps?: Record<string, unknown> }
    ) => {
      callback(data);
    };
    ipcRenderer.on('dialog-overlay:show', handler);
    return () => ipcRenderer.removeListener('dialog-overlay:show', handler);
  },

  onDialogOverlayHide: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('dialog-overlay:hide', handler);
    return () => ipcRenderer.removeListener('dialog-overlay:hide', handler);
  },

  // Stream dock API - floating window on left of overlay for live streams
  showStreamDock: (
    streams: Array<{ streamId: string; type: string; title?: string }>,
    streamData?: Record<string, unknown>
  ): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('stream-dock:show', { streams, streamData });
  },

  hideStreamDock: (): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('stream-dock:hide');
  },

  closeStreamDock: (): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('stream-dock:close');
  },

  // Open a live stream in the main app dialog (closes overlay and expands stream)
  openStreamInMainApp: (streamId: string): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('session-overlay:open-stream-in-main', {
      sessionId: currentSessionId,
      agentId: currentAgentId,
      streamId,
    });
  },

  // Toggle click-through for stream dock (true = clicks pass through to apps below)
  setStreamDockIgnoreMouse: (ignore: boolean): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('stream-dock:set-ignore-mouse', ignore);
  },

  // Listen for stream dock updates (when parent sends new stream list)
  onStreamDockInit: (
    callback: (data: {
      sessionId: string | null;
      agentId: string;
      streams: Array<{ streamId: string; type: string; title?: string }>;
      streamData?: Record<string, unknown>;
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: {
        sessionId: string | null;
        agentId: string;
        streams: Array<{ streamId: string; type: string; title?: string }>;
        streamData?: Record<string, unknown>;
      }
    ) => {
      // Update current agent/session for this stream dock window
      currentAgentId = data.agentId;
      currentSessionId = data.sessionId;
      callback(data);
    };
    ipcRenderer.on('stream-dock:init', handler);
    return () => ipcRenderer.removeListener('stream-dock:init', handler);
  },

  onStreamDockUpdate: (
    callback: (data: {
      streams: Array<{ streamId: string; type: string; title?: string }>;
      streamData?: Record<string, unknown>;
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: {
        streams: Array<{ streamId: string; type: string; title?: string }>;
        streamData?: Record<string, unknown>;
      }
    ) => {
      callback(data);
    };
    ipcRenderer.on('stream-dock:update', handler);
    return () => ipcRenderer.removeListener('stream-dock:update', handler);
  },
});

// Expose electronAPI for streamProviderInvocation and API client compatibility
// This includes both streaming methods and the generic invoke needed by api-client.ts
contextBridge.exposeInMainWorld('electronAPI', {
  // Generic IPC invoke method for API client - required for all API calls
  invoke: (channel: string, data: unknown) => ipcRenderer.invoke(channel, data),

  agentSessions: {
    executeOneShot: (args: {
      agentId: string;
      provider: string;
      query: string;
      attachments?: Array<{
        name: string;
        mimeType: string;
        size: number;
        base64: string;
      }>;
      sessionId?: string;
      streamId: string;
      model?: string;
      autoApproveTools?: boolean;
      voiceMode?: boolean;
    }) => ipcRenderer.invoke('provider-invocations:stream', args),
    onExecuteOneShotStream: (streamId: string, callback: (data: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on(streamId, listener);
      return () => ipcRenderer.removeListener(streamId, listener);
    },
    removeExecuteOneShotListeners: (streamId: string) => {
      ipcRenderer.removeAllListeners(streamId);
    },
    cancelExecuteOneShot: (streamId: string) => {
      ipcRenderer.send('provider-invocations:stream:cancel', { streamId });
    },
    streamActiveSessions: (streamId: string) =>
      ipcRenderer.invoke('provider-invocations:active-sessions-stream', { streamId }),
    onActiveSessionsStream: (streamId: string, callback: (data: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on(streamId, listener);
      return () => ipcRenderer.removeListener(streamId, listener);
    },
    removeActiveSessionsStreamListeners: (streamId: string) => {
      ipcRenderer.removeAllListeners(streamId);
    },
    streamSessionEvents: (sessionId: string) =>
      ipcRenderer.invoke('provider-invocations:session-events-stream', { sessionId }),
    onSessionEventsStream: (sessionId: string, callback: (data: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on(sessionId, listener);
      return () => ipcRenderer.removeListener(sessionId, listener);
    },
    removeSessionEventsStreamListeners: (sessionId: string) => {
      ipcRenderer.removeAllListeners(sessionId);
    },
  },
});

// Log when preload is ready
console.log('[SessionOverlay Preload] Ready (multi-window support with lazy sessions)');

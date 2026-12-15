import type { NativeChatReadBridge } from '../shared/native/native-chat-read';
import { contextBridge, ipcRenderer } from 'electron';

import type { AgentConfig as ApiAgent } from '@aglit-ai/types';
import type { ScreenOverlayState } from '../shared/native/screen-overlay';

type AgentConfig = ApiAgent & {
  greetingPhrases?: string[];
  successCriteria?: string;
  failureCriteria?: string;
  scope?: 'local' | 'personal' | 'team' | 'organization';
  apiKeys?: Array<{ id?: string; name?: string }>;
};
import log from 'electron-log/renderer';
import { resolveRuntimeEnvValue } from '../shared/runtime/runtime-env';

// Initialize renderer logging - forwards to main process log file
log.transports.ipc.level = 'info';
Object.assign(console, log.functions);

// Using shared types from desktop app for now
interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
  employeeId?: string;
}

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
  voiceDebug: parseDebugFlag(resolveRuntimeEnvValue('AGLIT_VOICE_DEBUG', '0')),
  wakeWordDebug: parseDebugFlag(resolveRuntimeEnvValue('AGLIT_WAKEWORD_DEBUG', '0')),
  sessionDebugLogs: parseDebugFlag(
    resolveRuntimeEnvValue(
      'AGLIT_SESSION_DEBUG_LOGS',
      resolveRuntimeEnvValue('VITE_SESSION_DEBUG_LOGS', '0')
    )
  ),
  providerAuthDebugLogs: parseDebugFlag(
    resolveRuntimeEnvValue(
      'AGLIT_PROVIDER_AUTH_DEBUG_LOGS',
      resolveRuntimeEnvValue('VITE_PROVIDER_AUTH_DEBUG_LOGS', '0')
    )
  ),
};

const disableGoogleAnalytics = parseDebugFlag(
  resolveRuntimeEnvValue('AGLIT_DISABLE_GOOGLE_ANALYTICS', '0')
);
const disableCloudflareAnalytics = parseDebugFlag(
  resolveRuntimeEnvValue('AGLIT_DISABLE_CLOUDFLARE_ANALYTICS', '0')
);

// Ensure the renderer always has the correct API base regardless of build-time values
(window as any).__API_BASE_URL__ = apiBaseUrl;
(window as any).__AGLIT_DEBUG_FLAGS__ = runtimeDebugFlags;
(window as any).AGLIT_VOICE_DEBUG = runtimeDebugFlags.voiceDebug;
(window as any).__AGLIT_DISABLE_GOOGLE_ANALYTICS__ = disableGoogleAnalytics;
(window as any).__AGLIT_DISABLE_CLOUDFLARE_ANALYTICS__ = disableCloudflareAnalytics;

type DeepLinkAgentImportPayload = { employeeId: string };
type DeepLinkOpenChatPayload = {
  sessionId: string;
  employeeId: string;
  mode?: 'text' | 'voice';
  skipIntroPhrase?: boolean;
  hideLiveStreams?: boolean;
  focus?: boolean;
};
type DeepLinkNavigatePayload = {
  view: 'home' | 'aglits' | 'agents' | 'tasks' | 'chat' | 'container' | 'browser';
  sourceUrl?: string;
  searchQuery?: string;
  employeeId?: string;
  taskId?: string;
  containerProfileId?: string;
  browserProfileId?: string;
  workspaceId?: string;
  resourceType?: 'agent' | 'task' | 'custom_tool';
  resourceId?: string;
};

type DesktopCaptureStreamLookupPayload = {
  webrtcSessionId?: string;
  streamId?: string;
  streamType?: 'desktop' | 'app' | 'browser';
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  displayId?: number | null;
  captureSpeakerAudio?: boolean;
};

type DesktopCaptureSourceResult = {
  success: boolean;
  sourceId?: string;
  sourceName?: string;
  targetType?: 'screen' | 'window';
  displayBounds?: { x?: number; y?: number; width: number; height: number };
  captureWidth?: number;
  captureHeight?: number;
  scaleFactor?: number;
  error?: string;
};

const getDesktopCaptureSourceForStream = async (
  payload?: DesktopCaptureStreamLookupPayload
): Promise<DesktopCaptureSourceResult> => {
  return (await ipcRenderer.invoke(
    'desktop-capture:get-source-id-for-stream',
    payload
  )) as DesktopCaptureSourceResult;
};

const setDisplayMediaTargetForStream = async (
  payload?: DesktopCaptureStreamLookupPayload
): Promise<{
  success: boolean;
  captureConsentRequestId?: string;
  displayBounds?: { x?: number; y?: number; width: number; height: number };
  captureWidth?: number;
  captureHeight?: number;
  scaleFactor?: number;
  error?: string;
}> => {
  return (await ipcRenderer.invoke(
    'desktop-capture:set-display-media-target-for-stream',
    payload
  )) as {
    success: boolean;
    captureConsentRequestId?: string;
    displayBounds?: { x?: number; y?: number; width: number; height: number };
    captureWidth?: number;
    captureHeight?: number;
    scaleFactor?: number;
    error?: string;
  };
};
const completeDisplayMediaCapture = (payload: { requestId: string }): Promise<{ success: boolean }> =>
  ipcRenderer.invoke('desktop-capture:complete-display-media-request', payload);

const interceptRemoteDesktopWebRtcApiRequest = async (
  channel: string,
  data: unknown
): Promise<unknown | null> => {
  if (channel !== 'api' || !data || typeof data !== 'object') {
    return null;
  }

  const request = data as {
    method?: string;
    path?: string;
    body?: Record<string, unknown> | null;
  };
  const method = typeof request.method === 'string' ? request.method.toUpperCase() : '';
  const path = typeof request.path === 'string' ? request.path : '';
  if (!method || !path) {
    return null;
  }

  if (method === 'GET' && path.startsWith('/chats/remote-desktop/webrtc/sessions?')) {
    const parsed = new URL(path, 'http://localhost');
    const since = Number.parseInt(parsed.searchParams.get('since') || '0', 10);
    return await ipcRenderer.invoke('remote-desktop:webrtc-list-pending-sessions', {
      since: Number.isFinite(since) ? since : 0,
    });
  }

  const eventsMatch = path.match(
    /^\/chats\/[^/]+\/remote-desktop\/webrtc\/sessions\/([^/?]+)\/events\?(.*)$/i
  );
  if (method === 'GET' && eventsMatch?.[1] && eventsMatch[2]) {
    const parsed = new URL(`http://localhost${path}`);
    if (parsed.searchParams.get('role') === 'host') {
      const since = Number.parseInt(parsed.searchParams.get('since') || '0', 10);
      return await ipcRenderer.invoke('remote-desktop:webrtc-get-host-events', {
        sessionId: decodeURIComponent(eventsMatch[1]),
        since: Number.isFinite(since) ? since : 0,
      });
    }
  }

  const answerMatch = path.match(
    /^\/chats\/[^/]+\/remote-desktop\/webrtc\/sessions\/([^/?]+)\/answer$/i
  );
  if (
    method === 'POST' &&
    answerMatch?.[1] &&
    request.body &&
    request.body.from === 'host' &&
    typeof request.body.sdp === 'string'
  ) {
    return await ipcRenderer.invoke('remote-desktop:webrtc-set-host-answer', {
      sessionId: decodeURIComponent(answerMatch[1]),
      sdp: request.body.sdp,
    });
  }

  const iceMatch = path.match(/^\/chats\/[^/]+\/remote-desktop\/webrtc\/sessions\/([^/?]+)\/ice$/i);
  if (
    method === 'POST' &&
    iceMatch?.[1] &&
    request.body &&
    request.body.from === 'host' &&
    request.body.candidate != null
  ) {
    return await ipcRenderer.invoke('remote-desktop:webrtc-add-host-ice-candidate', {
      sessionId: decodeURIComponent(iceMatch[1]),
      candidate: request.body.candidate,
    });
  }

  return null;
};

const invokeElectronApi = async (channel: string, data: any): Promise<unknown> => {
  const intercepted = await interceptRemoteDesktopWebRtcApiRequest(channel, data);
  if (intercepted !== null) {
    return intercepted;
  }
  return await ipcRenderer.invoke(channel, data);
};

// Deep link events can arrive before React has registered listeners (App.tsx useEffect).
// Buffer the latest event in preload and deliver it to the first subscriber.
let pendingAgentImport: DeepLinkAgentImportPayload | null = null;
let pendingNavigate: DeepLinkNavigatePayload | null = null;
const agentImportListeners = new Set<(data: DeepLinkAgentImportPayload) => void>();
const openChatListeners = new Set<(data: DeepLinkOpenChatPayload) => void>();
const navigateListeners = new Set<(data: DeepLinkNavigatePayload) => void>();

ipcRenderer.on('deep-link-agent-import', (_event, data: DeepLinkAgentImportPayload) => {
  pendingAgentImport = data;
  if (agentImportListeners.size > 0) {
    for (const cb of agentImportListeners) {
      try {
        cb(data);
      } catch (error) {
        console.warn('⚠️ [Preload] deep-link-agent-import listener error:', error);
      }
    }
    pendingAgentImport = null;
  }
});

ipcRenderer.on('deep-link-open-chat', (_event, data: DeepLinkOpenChatPayload) => {
  for (const cb of openChatListeners) {
    try {
      cb(data);
    } catch (error) {
      console.warn('⚠️ [Preload] deep-link-open-chat listener error:', error);
    }
  }
});

ipcRenderer.on('deep-link-navigate', (_event, data: DeepLinkNavigatePayload) => {
  pendingNavigate = data;
  if (navigateListeners.size > 0) {
    for (const cb of navigateListeners) {
      try {
        cb(data);
      } catch (error) {
        console.warn('⚠️ [Preload] deep-link-navigate listener error:', error);
      }
    }
    pendingNavigate = null;
  }
});

ipcRenderer.on('remote-desktop:webrtc-request', (_event, payload: Record<string, unknown>) => {
  const chatSessionId =
    typeof payload?.chatSessionId === 'string' && payload.chatSessionId.trim().length > 0
      ? payload.chatSessionId.trim()
      : null;
  const detail = {
    type: 'remote_desktop_webrtc_request',
    data: payload,
    sessionId: chatSessionId,
  };

  if (chatSessionId) {
    window.dispatchEvent(
      new CustomEvent(`aglit-session-event-${chatSessionId}`, {
        detail: {
          type: 'remote_desktop_webrtc_request',
          data: payload,
        },
      })
    );
  }

  window.dispatchEvent(
    new CustomEvent('aglit-remote-desktop-webrtc-request', {
      detail,
    })
  );
});

// Expose as electronAPI to match your working implementation
contextBridge.exposeInMainWorld('electronAPI', {
  remoteSecurity: Object.freeze({
    request: (action: 'get' | 'approve' | 'copy' | 'hide' | 'cancel' | 'requests' | 'select', challengeId?: string) => ipcRenderer.invoke('remote-security-window', action, challengeId),
    onChanged: (listener: () => void) => {
      const handler = () => listener();
      ipcRenderer.on('remote-security-window:changed', handler);
      return () => { ipcRenderer.removeListener('remote-security-window:changed', handler); };
    },
  }),
  // Platform info for platform-specific UI adjustments (e.g., title bar, drag regions)
  platform: process.platform,
  ...((process.platform === 'darwin' || process.platform === 'win32') && process.isMainFrame ? {
    // Keep full native product versions and build numbers out of the renderer.
    getOsReleaseFamily: () => {
      try {
        const match = /^([1-9]\d?)\.\d+(?:\.(\d+)(?:\.\d+)?)?$/.exec(process.getSystemVersion());
        if (!match) return null;
        const major = Number(match[1]);
        if (process.platform === 'win32' && major === 10) {
          const build = Number(match[2]);
          if (Number.isSafeInteger(build) && build > 0) {
            return { major, nt10BuildFamily: build >= 22000 ? '22000_plus' : 'pre_22000' };
          }
        }
        return { major };
      } catch {
        return null;
      }
    },
    desktopVm: Object.freeze({
      available: () => ipcRenderer.invoke('desktop-vm:available') as Promise<boolean>,
      control: (request: unknown) => ipcRenderer.invoke('desktop-vm:control', request),
    }),
  } : {}),

  customerSetup: Object.freeze({
    openDevices: () => ipcRenderer.invoke('customer-first-party-setup', { action: 'open-devices' }),
    getState: () => ipcRenderer.invoke('customer-first-party-setup', { action: 'state' }),
    saveConfiguration: (input: unknown) => ipcRenderer.invoke('customer-first-party-setup', { action: 'save', input }),
    connectProvider: (input: { provider: 'codex' }) => ipcRenderer.invoke('customer-first-party-setup', { action: 'connect-provider', input }),
    createVm: () => ipcRenderer.invoke('customer-first-party-setup', { action: 'create-vm' }),
    getVmInstructions: () => ipcRenderer.invoke('customer-first-party-setup', { action: 'vm-instructions' }),
    enrollVm: (input: { sshUser: string }) => ipcRenderer.invoke('customer-first-party-setup', { action: 'enroll-vm', input }),
    activateVm: () => ipcRenderer.invoke('customer-first-party-setup', { action: 'activate-vm' }),
    stopVm: () => ipcRenderer.invoke('customer-first-party-setup', { action: 'stop-vm' }),
  }),

  accountServer: (input: import('../../host-setup-shared/src/account-server/controller').AccountServerAction) =>
    ipcRenderer.invoke('account-server:manage', input),
  devEmailSignIn: (input: { email: string; code?: string } | null) =>
    ipcRenderer.invoke('account-server:dev-email', input),

  // Generic IPC invoke method for UnifiedAPIService
  invoke: invokeElectronApi,
  onVoiceFrameRequest(callback: (request: unknown) => void) {
    const listener = (_event: unknown, request: unknown) => callback(request);
    ipcRenderer.on('remote-desktop:voice-frames', listener);
    return () => ipcRenderer.removeListener('remote-desktop:voice-frames', listener);
  },
  nativeChatRead: Object.freeze({
    scope: () => ipcRenderer.sendSync('native-chat-read:scope'),
    read: (request: { path: string }) => ipcRenderer.invoke('native-chat-read:read', request),
    onInvalidated: (listener: () => void) => {
      const handler = () => listener();
      ipcRenderer.on('native-chat-read:invalidated', handler);
      return () => { ipcRenderer.removeListener('native-chat-read:invalidated', handler); };
    },
  } satisfies NativeChatReadBridge),
  getDesktopCaptureSourceForStream,
  setDisplayMediaTargetForStream,
  completeDisplayMediaCapture,

  sendChatMessage: (args: {
    modelRequest: {
      model: string;
      messages: { role: 'user' | 'assistant' | 'system'; content: string }[];
      stream: boolean;
      options: any;
      system: string;
    };
    employeeId?: string;
    userId?: string;
    chatId?: string;
  }) => ipcRenderer.invoke('sendChatMessage', args),
  cancelChatStream: (args: { employeeId: string; chatId: string }) =>
    ipcRenderer.invoke('cancelChatStream', args),
  chat: (args: { messages: Message[]; model?: string }) => ipcRenderer.invoke('chat:send', args),
  // Chat persistence API
  getChats: (userId: string) => ipcRenderer.invoke('getChats', { userId }),
  getChat: (userId: string, chatId: string) => ipcRenderer.invoke('getChat', { userId, chatId }),
  createChat: (userId: string, title?: string, initialMessage?: string) =>
    ipcRenderer.invoke('createChat', { userId, title, initialMessage }),
  updateChat: (userId: string, chatId: string, updates: any) =>
    ipcRenderer.invoke('updateChat', { userId, chatId, ...updates }),
  addMessage: (userId: string, chatId: string, message: any) =>
    ipcRenderer.invoke('addMessage', { userId, chatId, ...message }),
  updateMessage: (userId: string, chatId: string, messageIndex: number, updates: any) =>
    ipcRenderer.invoke('updateMessage', { userId, chatId, messageIndex, ...updates }),
  deleteChat: (userId: string, chatId: string) =>
    ipcRenderer.invoke('deleteChat', { userId, chatId }),
  clearChats: (userId: string) => ipcRenderer.invoke('clearChats', { userId }),
  onChatStream: (callback: (data: { text: string; done: boolean }) => void) => {
    // Listen for both event names for compatibility
    ipcRenderer.on('chat-stream', (_event, data) => callback(data));
    ipcRenderer.on('chat:stream', (_event, data) => callback(data));
    ipcRenderer.on('llm-stream-chunk', (_event, data) => {
      // Convert llm-stream-chunk format to chat:stream format
      callback({ text: data.chunk, done: data.done });
    });
  },
  removeChatStreamListener: () => {
    ipcRenderer.removeAllListeners('chat-stream');
    ipcRenderer.removeAllListeners('chat:stream');
    ipcRenderer.removeAllListeners('llm-stream-chunk');
  },
  onSystemSuspend: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('system:suspend', handler);
    return () => {
      ipcRenderer.removeListener('system:suspend', handler);
    };
  },
  onSystemResume: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('system:resume', handler);
    return () => {
      ipcRenderer.removeListener('system:resume', handler);
    };
  },
  // Model API
  fetchModels: () => ipcRenderer.invoke('models:fetch-all'),

  // Tools API
  getUserTools: (args?: any) => ipcRenderer.invoke('getUserTools', args || {}),

  // Browser Agent API
  // Browser Agent API
  browserAgent: {
    execute: (args: {
      userRequest: string;
      conversationHistory?: Array<{ role: string; content: string }>;
    }) => ipcRenderer.invoke('browser-agent:execute', args),
    onStream: (callback: (data: any) => void) => {
      ipcRenderer.on('browser-agent:stream', (_event, data) => callback(data));
    },
    removeStreamListener: () => {
      ipcRenderer.removeAllListeners('browser-agent:stream');
    },
  },

  vmExecution: {
    getStatus: () => ipcRenderer.invoke('vm-execution:status'),
    switchMode: (args: { mode: 'local'; vmId?: string } | { mode: 'remote'; guest: { vmId: string; sshUser: string; sshIdentityFile: string; sshKnownHostsFile: string; guestApiPort?: number } }) =>
      ipcRenderer.invoke('vm-execution:switch', args ?? {}),
    onStatusChanged: (callback: (status: { mode: 'local' | 'remote'; state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error'; vmId?: string; error?: string }) => void): (() => void) => {
      const listener = (_event: unknown, status: { mode: 'local' | 'remote'; state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error'; vmId?: string; error?: string }) => callback(status);
      ipcRenderer.on('vm-execution:status-changed', listener);
      return () => ipcRenderer.removeListener('vm-execution:status-changed', listener);
    },
    onModeChanged: (
      callback: (data: { mode: 'local' | 'remote'; error?: string }) => void
    ): (() => void) => {
      const listener = (_event: any, payload: { mode: 'local' | 'remote'; error?: string }) => {
        try {
          callback(payload);
        } catch (error) {
          console.warn('[VMExecution] Mode change handler threw:', error);
        }
      };
      ipcRenderer.on('vm-execution:mode-changed', listener);
      return () => {
        ipcRenderer.removeListener('vm-execution:mode-changed', listener);
      };
    },
  },

  screenOverlay: {
    setState: (state: ScreenOverlayState) => ipcRenderer.invoke('screen-overlay:set-state', state),
    clearState: () => ipcRenderer.invoke('screen-overlay:clear-state'),
  },

  terminalControls: {
    request: (args: { method: string; path: string; body?: unknown }) =>
      ipcRenderer.invoke('terminal-controls:request', args),
  },

  runtimeStreams: {
    webRtcViewerEvents: true,
    start: (args: { streamId: string; terminalId?: string; employeeId?: string; sessionId?: string; deviceId?: string; routeKind?: 'terminal' | 'setup' | 'system_setup' | 'task_changes' | 'native_workspace' | 'webrtc_viewer_events'; nativeRequest?: unknown; webrtcSessionId?: string; since?: number }) =>
      ipcRenderer.invoke('runtime-stream:start', args),
    onData: (streamId: string, callback: (payload: unknown) => void) => {
      const channel = `runtime-stream:data:${streamId}`;
      const listener = (_event: unknown, payload: unknown) => callback(payload);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    },
    pull: (streamId: string) => ipcRenderer.invoke('runtime-stream:pull', streamId),
    cancel: (streamId: string) => ipcRenderer.invoke('runtime-stream:cancel', streamId),
  },

  agentSessions: {
    executeOneShot: (args: {
      employeeId: string;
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
      queuedMessageId?: string;
      model?: string;
      autoApproveTools?: boolean;
      voiceMode?: boolean;
      hidden?: boolean;
    }) => ipcRenderer.invoke('provider-invocations:stream', args),
    onExecuteOneShotStream: (streamId: string, callback: (data: any) => void) => {
      const listener = (_event: any, payload: any) => callback(payload);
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

    onActiveSessionsStream: (streamId: string, callback: (data: any) => void) => {
      const listener = (_event: any, payload: any) => callback(payload);
      ipcRenderer.on(streamId, listener);
      return () => ipcRenderer.removeListener(streamId, listener);
    },

    removeActiveSessionsStreamListeners: (streamId: string) => {
      ipcRenderer.removeAllListeners(streamId);
    },

    streamSessionEvents: (sessionId: string, employeeId: string, eventCursor?: string) =>
      ipcRenderer.invoke('provider-invocations:session-events-stream', { sessionId, employeeId, eventCursor }),

    cancelSessionEvents: (sessionId: string) =>
      ipcRenderer.invoke('provider-invocations:session-events-cancel', sessionId),

    onSessionEventsStream: (sessionId: string, callback: (data: any) => void) => {
      const listener = (_event: any, payload: any) => callback(payload);
      ipcRenderer.on(sessionId, listener);
      return () => ipcRenderer.removeListener(sessionId, listener);
    },

    removeSessionEventsStreamListeners: (sessionId: string) => {
      ipcRenderer.removeAllListeners(sessionId);
    },
  },

  // OAuth and external URL support
  openExternal: (url: string) => ipcRenderer.invoke('openExternal', url),

  showEditContextMenu: (options?: { readOnly?: boolean }) =>
    ipcRenderer.invoke('context-menu:show-edit', options ?? {}),

  // Node.js path access
  getNodePath: () => ipcRenderer.invoke('getNodePath'),

  // Notification support
  showNotification: (args: { title?: string; body?: string; silent?: boolean }) =>
    ipcRenderer.invoke('showNotification', args),
  focusApp: () => ipcRenderer.invoke('app:focus'),
  getRuntimeProfile: () => ipcRenderer.invoke('app:get-runtime-profile'),
  openSettings: (tab?: string) => ipcRenderer.invoke('app:open-settings', { tab }),
  getMacOSPermissionsStatus: () => ipcRenderer.invoke('app:macos-permissions-status'),
  requestMacOSPermission: (
    permission:
      | 'screen-recording'
      | 'accessibility'
      | 'photos'
      | 'camera'
      | 'microphone'
      | 'apple-events'
      | 'local-network'
      | 'bluetooth'
      | 'files-and-folders'
      | 'network-volumes'
      | 'removable-volumes'
  ) => ipcRenderer.invoke('app:macos-permissions-request', { permission }),

  // Auto-updater API
  updater: {
    checkForUpdates: () => ipcRenderer.invoke('updater:check-for-updates'),
    downloadUpdate: () => ipcRenderer.invoke('updater:download-update'),
    installUpdate: () => ipcRenderer.invoke('updater:install-update'),
    getStatus: () => ipcRenderer.invoke('updater:get-status'),
    onUpdateChecking: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('update-checking', listener);
      return () => ipcRenderer.removeListener('update-checking', listener);
    },
    onUpdateAvailable: (callback: (info: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, info: any) => callback(info);
      ipcRenderer.on('update-available', listener);
      return () => ipcRenderer.removeListener('update-available', listener);
    },
    onUpdateNotAvailable: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('update-not-available', listener);
      return () => ipcRenderer.removeListener('update-not-available', listener);
    },
    onUpdateDownloaded: (callback: (info: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, info: any) => callback(info);
      ipcRenderer.on('update-downloaded', listener);
      return () => ipcRenderer.removeListener('update-downloaded', listener);
    },
    onDownloadProgress: (callback: (progress: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, progress: any) => callback(progress);
      ipcRenderer.on('update-download-progress', listener);
      return () => ipcRenderer.removeListener('update-download-progress', listener);
    },
    onUpdateError: (callback: (error: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, error: any) => callback(error);
      ipcRenderer.on('update-error', listener);
      return () => ipcRenderer.removeListener('update-error', listener);
    },
    removeAllListeners: () => {
      ipcRenderer.removeAllListeners('update-checking');
      ipcRenderer.removeAllListeners('update-available');
      ipcRenderer.removeAllListeners('update-not-available');
      ipcRenderer.removeAllListeners('update-downloaded');
      ipcRenderer.removeAllListeners('update-download-progress');
      ipcRenderer.removeAllListeners('update-error');
    },
  },

  // OAuth event listener
  on: (channel: string, callback: (...args: any[]) => void) => {
    ipcRenderer.on(channel, (_event, ...args) => callback(...args));
  },
  removeListener: (channel: string, callback: (...args: any[]) => void) => {
    ipcRenderer.removeListener(channel, callback);
  },

  // General IPC send method for simple events
  send: (channel: string, ...args: any[]) => ipcRenderer.send(channel, ...args),

  // App quit
  quit: () => ipcRenderer.invoke('app:quit'),

  // App version
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),

  // OAuth deep link callbacks
  onOAuthComplete: (callback: (data: { provider: string }) => void): (() => void) => {
    const listener = (_event: any, data: { provider: string }) => callback(data);
    ipcRenderer.on('oauth-complete', listener);
    return () => ipcRenderer.removeListener('oauth-complete', listener);
  },
  onOpenSettings: (callback: (data: { tab?: string }) => void): (() => void) => {
    const listener = (_event: any, data: { tab?: string }) => callback(data);
    ipcRenderer.on('app:open-settings', listener);
    return () => ipcRenderer.removeListener('app:open-settings', listener);
  },
  onOAuthError: (callback: (data: { provider: string; error: string }) => void): (() => void) => {
    const listener = (_event: any, data: { provider: string; error: string }) => callback(data);
    ipcRenderer.on('oauth-error', listener);
    return () => ipcRenderer.removeListener('oauth-error', listener);
  },

  // Agent import deep link callback (aglit-ai://agents/{employeeId})
  onAgentImport: (callback: (data: { employeeId: string }) => void): (() => void) => {
    agentImportListeners.add(callback);
    if (pendingAgentImport) {
      const data = pendingAgentImport;
      pendingAgentImport = null;
      queueMicrotask(() => callback(data));
    }
    return () => agentImportListeners.delete(callback);
  },

  // Chat open deep link callback (aglit-ai://chats/{sessionId})
  onOpenChat: (
    callback: (data: {
      sessionId: string;
      employeeId: string;
      mode?: 'text' | 'voice';
      skipIntroPhrase?: boolean;
      hideLiveStreams?: boolean;
      focus?: boolean;
    }) => void
  ): (() => void) => {
    openChatListeners.add(callback);
    return () => openChatListeners.delete(callback);
  },
  onDeepLinkNavigate: (callback: (data: DeepLinkNavigatePayload) => void): (() => void) => {
    navigateListeners.add(callback);
    if (pendingNavigate) {
      const data = pendingNavigate;
      pendingNavigate = null;
      queueMicrotask(() => callback(data));
    }
    return () => navigateListeners.delete(callback);
  },
});

// Also expose as api for backward compatibility
contextBridge.exposeInMainWorld('api', {
  chat: (args: { messages: Message[]; model?: string }) => ipcRenderer.invoke('chat:send', args),
  onChatStream: (callback: (data: { text: string; done: boolean }) => void) => {
    // Listen for both event names for compatibility
    ipcRenderer.on('chat:stream', (_event, data) => callback(data));
    ipcRenderer.on('llm-stream-chunk', (_event, data) => {
      // Convert llm-stream-chunk format to chat:stream format
      callback({ text: data.chunk, done: data.done });
    });
  },
  removeChatStreamListener: () => {
    ipcRenderer.removeAllListeners('chat:stream');
    ipcRenderer.removeAllListeners('llm-stream-chunk');
  },
});

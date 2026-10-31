import type { NativeChatReadBridge } from '../../desktop-app/shared/native/native-chat-read';
// Type declarations for Electron API exposed via preload script
import type { Message as _Message } from '@aglit-ai/types';
import type { ScreenOverlayState } from '../../desktop-app/shared/native/screen-overlay';

interface ElectronAPI {
  readonly runtimeApiBaseUrl?: string;
  nativeChatRead?: NativeChatReadBridge;
  platform?: string;
  invoke?: (channel: string, ...args: any[]) => Promise<any>;
  getDesktopCaptureSourceForStream?: (args: {
    streamId?: string;
    streamType?: 'desktop' | 'app' | 'browser';
    appId?: string;
    appName?: string;
    windowId?: string;
    windowTitle?: string;
    displayId?: number | null;
    captureSpeakerAudio?: boolean;
  }) => Promise<{
    success: boolean;
    sourceId?: string;
    sourceName?: string;
    targetType?: 'screen' | 'window';
    displayBounds?: { x?: number; y?: number; width: number; height: number };
    captureWidth?: number;
    captureHeight?: number;
    scaleFactor?: number;
    error?: string;
  }>;
  setDisplayMediaTargetForStream?: (args: {
    webrtcSessionId?: string;
    streamId?: string;
    streamType?: 'desktop' | 'app' | 'browser';
    appId?: string;
    appName?: string;
    windowId?: string;
    windowTitle?: string;
    displayId?: number | null;
    captureSpeakerAudio?: boolean;
  }) => Promise<{
    success: boolean;
    captureConsentRequestId?: string;
    displayBounds?: { x?: number; y?: number; width: number; height: number };
    captureWidth?: number;
    captureHeight?: number;
    scaleFactor?: number;
    error?: string;
  }>;
  completeDisplayMediaCapture?: (args: { requestId: string }) => Promise<{ success: boolean }>;
  chat: (args: {
    provider: 'openai' | 'anthropic' | 'ollama';
    messages: { role: 'user' | 'assistant' | 'system'; content: string }[];
    model?: string;
  }) => Promise<any>;
  sendChatMessage: (args: {
    modelRequest: {
      model: string;
      messages: { role: 'user' | 'assistant' | 'system'; content: string }[];
      stream: boolean;
      options: any;
      system?: string;
    };
    agentId?: string;
    userId?: string;
    chatId?: string;
  }) => Promise<any>;
  cancelChatStream: (args: { agentId: string; chatId: string }) => Promise<any>;
  onChatStream: (callback: (data: { text: string; done: boolean }) => void) => void;
  removeChatStreamListener: () => void;
  onSystemSuspend?: (callback: () => void) => () => void;
  onSystemResume?: (callback: () => void) => () => void;

  browserAgent: {
    execute: (args: {
      userRequest: string;
      conversationHistory?: Array<{ role: string; content: string }>;
    }) => Promise<any>;
    onStream: (callback: (data: any) => void) => void;
    removeStreamListener: () => void;
  };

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
      suppressUserMessageLog?: boolean;
      voiceMode?: boolean;
    }) => Promise<{ success: boolean; streamId: string }>;
    onExecuteOneShotStream: (streamId: string, callback: (data: any) => void) => () => void;
    removeExecuteOneShotListeners: (streamId: string) => void;
    cancelExecuteOneShot: (streamId: string) => void;
  };

  checkOllamaInstallation: () => Promise<any>;
  installOllama: () => Promise<any>;
  downloadOllamaModels: (priorityModels: string[]) => Promise<any>;
  getOllamaStatus: () => Promise<any>;
  getBestOllamaModel: () => Promise<any>;
  createBrowserView: (options: {
    url: string;
    bounds: { x: number; y: number; width: number; height: number };
    userProfilePath?: string;
  }) => Promise<any>;
  destroyBrowserView: (viewId: string) => Promise<any>;
  setBrowserViewBounds: (
    viewId: string,
    bounds: { x: number; y: number; width: number; height: number }
  ) => Promise<any>;
  loadURL: (viewId: string, url: string) => Promise<any>;
  destroyAllBrowserViews: () => Promise<any>;
  startTextSelection: (viewId: string) => Promise<any>;
  stopTextSelection: (viewId: string) => Promise<any>;
  onTextSelected: (callback: (data: { viewId: string; text: string }) => void) => void;
  removeTextSelectionListener: () => void;

  vmExecution?: {
    getStatus: () => Promise<{ mode: 'local' | 'remote'; state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error'; vmId?: string; error?: string }>;
    switchMode: (args: { mode: 'local'; vmId?: string } | { mode: 'remote'; guest: { vmId: string; sshUser: string; sshIdentityFile: string; sshKnownHostsFile: string; guestApiPort?: number } }) => Promise<{
      success: boolean;
      mode: 'local' | 'remote';
      state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error';
      vmId?: string;
      error?: string;
    }>;
    onStatusChanged: (callback: (status: { mode: 'local' | 'remote'; state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error'; vmId?: string; error?: string }) => void) => () => void;
  };

  screenOverlay?: {
    setState: (state: ScreenOverlayState) => Promise<{ success: boolean }>;
    clearState: () => Promise<{ success: boolean }>;
  };

  // OAuth and external URL support
  openExternal: (url: string) => Promise<void>;

  showEditContextMenu?: (options?: { readOnly?: boolean }) => Promise<{ success: boolean }>;

  // Notification support
  showNotification: (args: {
    title?: string;
    body?: string;
    silent?: boolean;
  }) => Promise<{ success: boolean; message?: string; error?: string }>;
  focusApp: () => Promise<{ success: boolean; message?: string; error?: string }>;
  getRuntimeProfile?: () => Promise<{
    success: boolean;
    data?: {
      timestamp: string;
      cpuCoreCount: number;
      totalCpuPercentRaw: number;
      totalCpuPercentNormalized: number;
      processMetrics: Array<{
        pid: number;
        type: string;
        cpuPercentRaw: number;
        cpuPercentNormalized: number;
        workingSetMB: number;
        privateMB: number;
        creationTime?: number;
      }>;
      topProcesses: Array<{
        pid: number;
        type: string;
        cpuPercentRaw: number;
        cpuPercentNormalized: number;
        workingSetMB: number;
        privateMB: number;
        creationTime?: number;
      }>;
      windows: Array<{
        id: number;
        visible: boolean;
        focused: boolean;
        minimized: boolean;
        destroyed: boolean;
        title: string;
        bounds: { x: number; y: number; width: number; height: number };
        webContentsId: number;
        url: string;
      }>;
      mainProcess: {
        pid: number;
        memory: {
          rss: number;
          heapTotal: number;
          heapUsed: number;
          external: number;
          arrayBuffers: number;
        };
      };
      systemIdleSeconds: number | null;
    };
    error?: string;
  }>;
  openSettings?: (tab?: string) => Promise<{ success: boolean; message?: string; error?: string }>;
  getMacOSPermissionsStatus?: () => Promise<{
    supported: boolean;
    screenRecording: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    accessibility: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    photos: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    camera: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    microphone: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    appleEvents: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    localNetwork: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    bluetooth: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    filesAndFolders: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    networkVolumes: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    removableVolumes: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
  }>;
  requestMacOSPermission?: (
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
  ) => Promise<{
    supported: boolean;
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
      | 'removable-volumes';
    granted: boolean;
    openedSettings: boolean;
    status: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    error?: string;
  }>;

  // Auto-updater API
  updater: {
    checkForUpdates: () => Promise<{ success: boolean; error?: string }>;
    downloadUpdate: () => Promise<{ success: boolean; error?: string }>;
    installUpdate: () => Promise<{ success: boolean; error?: string }>;
    getStatus: () => Promise<{
      success: boolean;
      data?: { isChecking: boolean; updateDownloaded: boolean; version?: string };
      error?: string;
    }>;
    onUpdateChecking: (callback: () => void) => () => void;
    onUpdateAvailable: (
      callback: (info: {
        version: string;
        releaseNotes?: string;
        releaseName?: string;
        releaseDate?: string;
        isRequired?: boolean;
      }) => void
    ) => () => void;
    onUpdateNotAvailable: (callback: () => void) => () => void;
    onUpdateDownloaded: (
      callback: (info: { version: string; releaseNotes?: string }) => void
    ) => () => void;
    onDownloadProgress: (
      callback: (progress: {
        bytesPerSecond: number;
        percent: number;
        transferred: number;
        total: number;
      }) => void
    ) => () => void;
    onUpdateError: (callback: (error: { message: string }) => void) => () => void;
    removeAllListeners: () => void;
  };

  // Tools API
  getUserTools: (args?: any) => Promise<{ tools: any[] }>;

  // Runtime API
  getChats: (userId: string) => Promise<any>;
  getChat: (userId: string, chatId: string) => Promise<any>;

  // General IPC send method for simple events
  send: (channel: string, ...args: any[]) => void;

  // App quit
  quit: () => Promise<{ success: boolean }>;

  // App version
  getAppVersion?: () => string;

  // OAuth deep link callbacks
  onOAuthComplete?: (callback: (data: { provider: string }) => void) => () => void;
  onOAuthError?: (callback: (data: { provider: string; error: string }) => void) => () => void;
  onOpenSettings?: (callback: (data: { tab?: string }) => void) => () => void;

  // Agent import deep link callback (aglit-ai://users/{userId}/agents/{agentId})
  onAgentImport?: (callback: (data: { userId: string; agentId: string }) => void) => () => void;

  // Chat open deep link callback (aglit-ai://chats/{sessionId})
  onOpenChat?: (
    callback: (data: {
      sessionId: string;
      agentId: string;
      mode?: 'text' | 'voice';
      skipIntroPhrase?: boolean;
      hideLiveStreams?: boolean;
      focus?: boolean;
    }) => void
  ) => () => void;
  onDeepLinkNavigate?: (
    callback: (data: {
      view: 'home' | 'aglits' | 'agents' | 'tasks' | 'chat' | 'container' | 'browser';
      sourceUrl?: string;
      searchQuery?: string;
      agentId?: string;
      taskId?: string;
      containerProfileId?: string;
      browserProfileId?: string;
      workspaceId?: string;
      resourceType?: 'agent' | 'task' | 'skill' | 'custom_tool';
      resourceId?: string;
    }) => void
  ) => () => void;

  // Generic event listener
  on?: (channel: string, callback: (...args: any[]) => void) => void;
  removeListener?: (channel: string, callback: (...args: any[]) => void) => void;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
    api: Partial<ElectronAPI>; // For backward compatibility
  }
}

export {};

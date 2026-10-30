/// <reference types="react" />
/// <reference types="vite/client" />
import { ChatMessage as ImportedChatMessage, StreamData } from '@aglit-ai/types';

declare module '*?raw' {
  const content: string;
  export default content;
}

declare global {
  interface ElectronAPI {
    readonly runtimeApiBaseUrl?: string;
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
      displayBounds?: { x?: number; y?: number; width: number; height: number };
      captureWidth?: number;
      captureHeight?: number;
      scaleFactor?: number;
      error?: string;
    }>;
    sendChatMessage: (args: {
      messages: { role: 'user' | 'assistant' | 'system'; content: string }[];
      provider?: string;
      model?: string;
    }) => Promise<unknown>;
    chat: (args: {
      provider: 'openai' | 'anthropic' | 'ollama';
      messages: { role: 'user' | 'assistant' | 'system'; content: string }[];
      model?: string;
    }) => Promise<unknown>;
    onChatStream: (callback: (data: StreamData) => void) => void;
    removeChatStreamListener: () => void;
    // Chat persistence API
    getChats: (userId: string) => Promise<ImportedChatMessage[]>;
    getChat: (userId: string, chatId: string) => Promise<ImportedChatMessage | null>;
    createChat: (
      userId: string,
      title?: string,
      initialMessage?: string
    ) => Promise<{ chatId: string }>;
    updateChat: (
      userId: string,
      chatId: string,
      updates: Partial<ImportedChatMessage>
    ) => Promise<boolean>;
    addMessage: (
      userId: string,
      chatId: string,
      message: Omit<ImportedChatMessage, 'id'>
    ) => Promise<{ messageId: string }>;
    updateMessage: (
      userId: string,
      chatId: string,
      messageIndex: number,
      updates: Partial<ImportedChatMessage>
    ) => Promise<boolean>;
    deleteChat: (userId: string, chatId: string) => Promise<boolean>;
    clearChats: (userId: string) => Promise<boolean>;

    browserAgent: {
      execute: (args: {
        userRequest: string;
        conversationHistory?: Array<{ role: string; content: string }>;
      }) => Promise<unknown>;
      onStream: (callback: (data: StreamData) => void) => void;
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
        hidden?: boolean;
      }) => Promise<{ success: boolean; streamId: string }>;
      onExecuteOneShotStream: (streamId: string, callback: (data: any) => void) => () => void;
      removeExecuteOneShotListeners: (streamId: string) => void;
      cancelExecuteOneShot: (streamId: string) => void;
    };

    checkOllamaInstallation: () => Promise<{ installed: boolean; version?: string }>;
    installOllama: () => Promise<{ success: boolean; error?: string }>;
    downloadOllamaModels: (priorityModels: string[]) => Promise<{
      success: boolean;
      results: Array<{ model: string; success: boolean; error?: string }>;
    }>;
    getOllamaStatus: () => Promise<{ running: boolean; models: string[] }>;
    getBestOllamaModel: () => Promise<{ model: string | null }>;
    createBrowserView: (options: {
      url: string;
      bounds: { x: number; y: number; width: number; height: number };
    }) => Promise<{ viewId: string }>;
    destroyBrowserView: (viewId: string) => Promise<{ success: boolean }>;
    setBrowserViewBounds: (
      viewId: string,
      bounds: { x: number; y: number; width: number; height: number }
    ) => Promise<{ success: boolean }>;
    loadURL: (viewId: string, url: string) => Promise<{ success: boolean }>;
    destroyAllBrowserViews: () => Promise<{ success: boolean }>;
    startTextSelection: (viewId: string) => Promise<{ success: boolean }>;
    stopTextSelection: (viewId: string) => Promise<{ success: boolean }>;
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
      onModeChanged?: (
        callback: (payload: { mode: 'local' | 'remote'; error?: string }) => void
      ) => (() => void) | void;
    };
    openExternal: (url: string) => Promise<void>;
    showNotification: (args: {
      title?: string;
      body?: string;
      silent?: boolean;
    }) => Promise<{ success: boolean; message?: string; error?: string }>;
    focusApp: () => Promise<{ success: boolean; message?: string; error?: string }>;
    openSettings?: (
      tab?: string
    ) => Promise<{ success: boolean; message?: string; error?: string }>;
    onOpenSettings?: (callback: (data: { tab?: string }) => void) => (() => void) | void;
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
        | 'system-audio'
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
        | 'system-audio'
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
    quit: () => Promise<{ success: boolean }>;
  }

  interface Window {
    electronAPI?: ElectronAPI;
    api?: {
      chat: (args: {
        provider: 'openai' | 'anthropic' | 'ollama';
        messages: { role: 'user' | 'assistant' | 'system'; content: string }[];
        model?: string;
      }) => Promise<unknown>;
      onChatStream: (callback: (data: { text: string; done: boolean }) => void) => void;
      removeChatStreamListener: () => void;
    };
  }

  interface HTMLWebViewElement extends HTMLElement {
    src: string;
    loadURL(url: string): void;
    goBack(): void;
    goForward(): void;
    reload(): void;
    stop(): void;
    canGoBack(): boolean;
    canGoForward(): boolean;
    getURL(): string;
    getTitle(): string;
    addEventListener(type: string, listener: EventListener): void;
    removeEventListener(type: string, listener: EventListener): void;
  }

  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<
        React.WebViewHTMLAttributes<HTMLWebViewElement>,
        HTMLWebViewElement
      >;
    }
  }

  namespace React {
    interface WebViewHTMLAttributes<T> extends HTMLAttributes<T> {
      src?: string;
      webpreferences?: string;
    }
  }
}

export {};

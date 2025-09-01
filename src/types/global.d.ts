/// <reference types="react" />

declare global {
  interface ElectronAPI {
    sendChatMessage: (args: { messages: {role:'user'|'assistant'|'system', content:string}[], provider?: string, model?: string }) => Promise<any>;
    chat: (args: { provider: 'openai'|'anthropic'|'ollama', messages: {role:'user'|'assistant'|'system', content:string}[], model?: string }) => Promise<any>;
    onChatStream: (callback: (data: { text: string, done: boolean, toolCalls?: any[], confidence?: number, error?: string, message?: string }) => void) => void;
    removeChatStreamListener: () => void;
    // Chat persistence API
    getChats: (userId: string) => Promise<any>;
    getChat: (userId: string, chatId: string) => Promise<any>;
    createChat: (userId: string, title?: string, initialMessage?: string) => Promise<any>;
    updateChat: (userId: string, chatId: string, updates: any) => Promise<any>;
    addMessage: (userId: string, chatId: string, message: any) => Promise<any>;
    updateMessage: (userId: string, chatId: string, messageIndex: number, updates: any) => Promise<any>;
    deleteChat: (userId: string, chatId: string) => Promise<any>;
    clearChats: (userId: string) => Promise<any>;
  
    browserAgent: {
      execute: (args: { userRequest: string, conversationHistory?: Array<{role: string, content: string}> }) => Promise<any>;
      onStream: (callback: (data: any) => void) => void;
      removeStreamListener: () => void;
    };
  
    checkOllamaInstallation: () => Promise<any>;
    installOllama: () => Promise<any>;
    downloadOllamaModels: (priorityModels: string[]) => Promise<any>;
    getOllamaStatus: () => Promise<any>;
    getBestOllamaModel: () => Promise<any>;
    createBrowserView: (options: { url: string, bounds: { x: number, y: number, width: number, height: number } }) => Promise<any>;
    destroyBrowserView: (viewId: string) => Promise<any>;
    setBrowserViewBounds: (viewId: string, bounds: { x: number, y: number, width: number, height: number }) => Promise<any>;
    loadURL: (viewId: string, url: string) => Promise<any>;
    destroyAllBrowserViews: () => Promise<any>;
    startTextSelection: (viewId: string) => Promise<any>;
    stopTextSelection: (viewId: string) => Promise<any>;
    onTextSelected: (callback: (data: { viewId: string; text: string }) => void) => void;
    removeTextSelectionListener: () => void;
    openExternal: (url: string) => Promise<void>;
    showNotification: (args: { title?: string, body?: string, silent?: boolean }) => Promise<{ success: boolean, message?: string, error?: string }>;
  }

  interface Window {
    electronAPI?: ElectronAPI;
    api?: {
      chat: (args: { provider: 'openai'|'anthropic'|'ollama', messages: {role:'user'|'assistant'|'system', content:string}[], model?: string }) => Promise<any>;
      onChatStream: (callback: (data: { text: string, done: boolean }) => void) => void;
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
      webview: React.DetailedHTMLProps<React.WebViewHTMLAttributes<HTMLWebViewElement>, HTMLWebViewElement>;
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

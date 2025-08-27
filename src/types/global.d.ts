/// <reference types="react" />

declare global {
  interface Window {
    electronAPI: {
      isDevMode: boolean;
      chat: (args: { 
        provider: "openai" | "anthropic" | "ollama", 
        messages: {role: "user" | "assistant" | "system", content: string}[], 
        model?: string 
      }) => Promise<{ text: string }>;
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

/// <reference types="react" />

declare global {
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

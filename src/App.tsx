import React, { useEffect } from "react";
import {
  Background,
  Sidebar,
} from "./components";
import { HomePage, ToolsPage } from "./pages";
import { useChatStore } from "./stores/chatStore";
import { View } from "./stores/chatStore";

declare global {
  interface Window { 
    api: {
      chat: (_args: { provider: "openai"|"anthropic", messages: {role:"user"|"assistant"|"system", content:string}[], model?: string }) => Promise<{ text: string }>,
      onChatStream: (callback: (data: { text: string, done: boolean }) => void) => void,
      removeChatStreamListener: () => void
    },
    electronAPI: {
      isDevMode: boolean;
      chat: (_args: { provider: "openai"|"anthropic"|"ollama", messages: {role:"user"|"assistant"|"system", content:string}[], model?: string }) => Promise<{ text: string }>,
      onChatStream: (callback: (data: { text: string, done: boolean }) => void) => void,
      removeChatStreamListener: () => void,
      browserAgent: {
        execute: (args: { userRequest: string, conversationHistory?: Array<{role: string, content: string}> }) => Promise<any>,
        onStream: (callback: (data: any) => void) => void,
        removeStreamListener: () => void
      },
      browser: {
        getCurrentUrl: () => Promise<{ success: boolean, url: string | null }>,
        onContentUpdate: (callback: (data: { url: string, title: string }) => void) => void
      },
      // Ollama API
      checkOllamaInstallation: () => Promise<any>,
      installOllama: () => Promise<boolean>,
      downloadOllamaModels: (models: string[]) => Promise<void>,
      getOllamaStatus: () => Promise<any>,
      // Browser View API
      createBrowserView: (options: { url: string, bounds: { x: number, y: number, width: number, height: number } }) => Promise<string>,
      destroyBrowserView: (viewId: string) => void,
      setBrowserViewBounds: (viewId: string, bounds: { x: number, y: number, width: number, height: number }) => void,
      loadURL: (viewId: string, url: string) => Promise<void>,
      destroyAllBrowserViews: () => Promise<{ success: boolean }>
    }
  } 
}

// Enterprise Desktop mock styled with a16z pattern background + e2e chat wiring
export default function EnterpriseDesktopHome() {
  const {
    currentView,
    setCurrentView,
  } = useChatStore();

  // Clean up any lingering browser views on app start
  useEffect(() => {
    if (window.electronAPI?.destroyAllBrowserViews) {
      console.log('🧹 Cleaning up any lingering browser views...');
      window.electronAPI.destroyAllBrowserViews().catch(err => {
        console.error('Failed to destroy browser views:', err);
      });
    }
  }, []);

  // Handle sidebar navigation
  const handleSidebarClick = (view: View) => {
    console.log('Navigating to:', view);
    setCurrentView(view);
  };

  console.log('Current view:', currentView);

  return (
    <div
      className="relative flex h-screen text-zinc-100"
      style={{ 
        fontFamily: "Inter Tight, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
      }}
    >
      {/* Background */}
      <Background />

      {/* Sidebar */}
      <Sidebar onNavigate={handleSidebarClick} currentView={currentView} />

      {/* Main Content */}
      <main className="flex-1 overflow-hidden relative">
        {/* Draggable zones for window movement */}
        <div className="absolute top-0 left-0 right-0 h-8 z-10" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties} />
        <div className="absolute top-8 left-0 w-8 bottom-0 z-10" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties} />
        <div className="absolute top-8 right-0 w-8 bottom-0 z-10" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties} />
        
        {currentView === 'home' && (
          <div className="h-full">
            <HomePage />
          </div>
        )}

        {currentView === 'tools' && (
          <div className="h-full">
            <ToolsPage onNavigate={handleSidebarClick} />
          </div>
        )}
      </main>
    </div>
  );
}

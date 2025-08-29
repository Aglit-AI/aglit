import React, { useEffect } from "react";
import {
  Background,
  Sidebar,
  Provider,
  Chat
} from "./components";
import { HomePage, ChatListPage, ChatPage, ToolsPage, TasksPage, SettingsPage } from "./pages";
import { useChatStore } from "./stores/chatStore";
import { useToolsStore } from "./stores/toolsStore";
import { View } from "./stores/chatStore";

declare global {
  interface Window { 
    api: {
      chat: (_args: { provider: "openai"|"anthropic", messages: {role:"user"|"assistant"|"system", content:string}[], model?: string }) => Promise<{ text: string }>,
      onChatStream: (callback: (data: { text: string, done: boolean }) => void) => void,
      removeChatStreamListener: () => void
    },
    electronAPI: {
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
    chats,
    currentChatId,
    currentView,
    provider,
    selectedModel,
    createChat,
    sendMessage,
    setCurrentView,
    setProvider,
    setSelectedModel,
    selectChat
  } = useChatStore();

  const { initializeFromConfig } = useToolsStore();

  // Clean up any lingering browser views on app start and initialize tools config
  useEffect(() => {
    if (window.electronAPI?.destroyAllBrowserViews) {
      console.log('🧹 Cleaning up any lingering browser views...');
      window.electronAPI.destroyAllBrowserViews().catch(err => {
        console.error('Failed to destroy browser views:', err);
      });
    }

    // Initialize tools configuration from environment
    initializeFromConfig();
  }, [initializeFromConfig]);

  // Get current chat
  const currentChat = currentChatId ? chats.find(chat => chat.id === currentChatId) : null;

  // Handle sidebar navigation
  const handleSidebarClick = (view: View) => {
    console.log('Navigating to:', view);
    setCurrentView(view);
  };

  // Handle chat selection
  const handleSelectChat = (chatId: string) => {
    selectChat(chatId);
  };

  // Handle back from chat
  const handleBackFromChat = () => {
    setCurrentView('chat-list');
  };

  // Handle sending message from home page
  const handleSendMessageFromHome = (message: string) => {
    createChat(message);
  };

  console.log('Current view:', currentView);
  

  
  return (
    <div
      className="relative flex h-screen text-warm-900 bg-cream-50 dark:text-dark-bg-800 dark:bg-dark-bg-50"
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
            <HomePage
              onSendMessage={handleSendMessageFromHome}
              provider={provider}
              onProviderChange={setProvider}
              selectedModel={selectedModel}
              onModelChange={setSelectedModel}
            />
          </div>
        )}

        {currentView === 'chat-list' && (
          <div className="h-full">
            <ChatListPage
              chats={chats}
              onSelectChat={handleSelectChat}
              onCreateNewChat={createChat}
            />
          </div>
        )}

        {currentView === 'chat' && currentChat && (
          <div className="h-full">
            <ChatPage
              chat={currentChat}
              onSendMessage={sendMessage}
              onBack={handleBackFromChat}
              provider={provider}
              onProviderChange={setProvider}
              selectedModel={selectedModel}
              onModelChange={setSelectedModel}
            />
          </div>
        )}

        {currentView === 'tools' && (
          <div className="h-full">
            <ToolsPage onNavigate={handleSidebarClick} />
          </div>
        )}





        {currentView === 'tasks' && (
          <div className="h-full">
            <TasksPage onNavigate={handleSidebarClick} />
          </div>
        )}

        {currentView === 'settings' && (
          <div className="h-full">
            <SettingsPage onNavigate={handleSidebarClick} />
          </div>
        )}
      </main>
    </div>
  );
}

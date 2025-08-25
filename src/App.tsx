import React from "react";
import {
  Background,
  Sidebar,
  Provider,
  Chat
} from "./components";
import { HomePage, ChatListPage, ChatPage } from "./pages";
import { useChatStore } from "./stores/chatStore";

declare global {
  interface Window { 
    api: {
      chat: (_args: { provider: "openai"|"anthropic", messages: {role:"user"|"assistant"|"system", content:string}[], model?: string }) => Promise<{ text: string }>,
      onChatStream: (callback: (data: { text: string, done: boolean }) => void) => void,
      removeChatStreamListener: () => void
    },
    electronAPI: {
      chat: (_args: { provider: "openai"|"anthropic", messages: {role:"user"|"assistant"|"system", content:string}[], model?: string }) => Promise<{ text: string }>,
      onChatStream: (callback: (data: { text: string, done: boolean }) => void) => void,
      removeChatStreamListener: () => void
    }
  } 
}

type View = 'home' | 'chat-list' | 'chat';

// Enterprise Desktop mock styled with a16z pattern background + e2e chat wiring
export default function EnterpriseDesktopHome() {
  const {
    chats,
    currentChatId,
    currentView,
    provider,
    agent,
    createChat,
    sendMessage,
    setCurrentView,
    setProvider,
    setAgent,
    selectChat
  } = useChatStore();

  // Get current chat
  const currentChat = currentChatId ? chats.find(chat => chat.id === currentChatId) : null;

  // Handle sidebar navigation
  const handleSidebarClick = (view: View) => {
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
            <HomePage
              onSendMessage={handleSendMessageFromHome}
              provider={provider}
              onProviderChange={setProvider}
              agent={agent}
              onAgentChange={setAgent}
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
              agent={agent}
              onAgentChange={setAgent}
            />
          </div>
        )}
      </main>
    </div>
  );
}

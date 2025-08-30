import React, { useEffect } from "react";
import { Background, Sidebar } from "./components";
import { AgentsPage } from './pages/AgentsPage';
import { SettingsPage, ChatPage, AgentsDebugPage, ToolsPage } from "./pages";
import { useChatStateStore, View } from "./stores/chatStateStore";
import { useMessageStore } from "./stores/messageStore";
import { HomePage } from './pages/HomePage';
import { AIChatPage } from './pages/AIChatPage';

// Window typings are declared in src/electron.d.ts

// Enterprise Desktop mock styled with a16z pattern background + e2e chat wiring
export default function EnterpriseDesktopHome() {
  const { currentView, setCurrentView, chats, selectChat, createChat, currentChatId } = useChatStateStore();
  const { sendMessage } = useMessageStore();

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
      className="relative flex h-screen text-warm-900 dark:text-dark-bg-800"
      style={{ 
        fontFamily: "Inter Tight, Manrope, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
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
          <HomePage 
            onSendMessage={async (message) => {
              try {
                console.log('Creating chat with message:', message);
                const chatId = createChat(message);
                console.log('Created chat with ID:', chatId);
                
                selectChat(chatId);
                console.log('Selected chat');
                
                setCurrentView('chat');
                console.log('Set view to chat');
                
                // Send the message to get AI response
                console.log('Sending message to get AI response');
                await sendMessage(message, chatId);
                console.log('Message sent successfully');
              } catch (error) {
                console.error('Error in onSendMessage:', error);
                // Don't re-throw to prevent crash
              }
            }}
            provider="ollama"
            onProviderChange={(provider) => console.log('Provider changed:', provider)}
            onNavigateToAgents={() => handleSidebarClick('agents')}
          />
        )}
        {currentView === 'settings' && (
          <div className="h-full">
            <SettingsPage onNavigate={handleSidebarClick} />
          </div>
        )}
        {currentView === 'agents' && (
          <AgentsPage />
        )}
        {currentView === 'debug' && (
          <AgentsDebugPage />
        )}
        {currentView === 'tools' && (
          <ToolsPage />
        )}
        {currentView === 'chat' && (() => {
          if (!currentChatId) return <div>No chat selected</div>;
          const currentChat = chats.find(c => c.id === currentChatId);
          if (!currentChat) return <div>Loading chat...</div>;
          
          return (
            <ChatPage 
              chat={currentChat}
              onSendMessage={async (message) => {
                try {
                  await sendMessage(message, currentChat.id);
                } catch (error) {
                  console.error('Error sending message:', error);
                }
              }}
              onBack={() => setCurrentView('home')}
              provider="ollama"
              onProviderChange={(provider) => console.log('Provider changed:', provider)}
              onSettingsClick={() => setCurrentView('settings')}
            />
          );
        })()}

      </main>
    </div>
  );
}

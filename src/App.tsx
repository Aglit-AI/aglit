import React, { useCallback, useEffect, useMemo } from 'react';

import { Background, Sidebar } from './components';
import { ToolExecutionProvider } from './contexts/ToolExecutionContext';
import { AgentsPage } from './pages/AgentsPage';
import { ChatPage } from './pages/ChatPage';
import { HomePage } from './pages/HomePage';
import { ToolsPage } from './pages/ToolsPage';
import { View, useChatStateStore } from './stores/chatStateStore';

// Window typings are declared in src/electron.d.ts

// Enterprise Desktop mock styled with a16z pattern background + e2e chat wiring - HMR Test
export default function App() {
  const {
    currentView,
    setCurrentView,
    chats,
    selectChat,
    createChat,
    currentChatId,
    getCurrentChat,
    loadChatsFromBackend,
  } = useChatStateStore();

  // Load chats from backend only if no local chats exist (avoid overwriting persisted data)
  useEffect(() => {
    console.log('🔄 App starting, current chats in store:', chats.length);

    // Only load from backend if we have no local chats (first time startup)
    if (chats.length === 0) {
      console.log('🔄 No local chats found, loading from backend...');
      console.log('🔄 electronAPI available:', !!window.electronAPI);
      console.log(
        '🔄 getChats available:',
        !!(window.electronAPI && 'getChats' in window.electronAPI)
      );

      // Add a simple test to see if IPC is working at all
      if (window.electronAPI) {
        console.log('🔄 electronAPI methods:', Object.keys(window.electronAPI));
      }

      loadChatsFromBackend();
    } else {
      console.log('🔄 Using locally persisted chats, skipping backend load');
    }
  }, [loadChatsFromBackend, chats.length]);

  // Browser view cleanup removed - functionality not currently needed

  // Handle sidebar navigation
  const handleSidebarClick = useCallback(
    (view: View) => {
      setCurrentView(view);
    },
    [setCurrentView]
  );

  // Get the current chat object
  const currentChat = getCurrentChat();

  return (
    <ToolExecutionProvider>
      <div
        className="relative flex h-screen text-warm-900 dark:text-dark-bg-800"
        style={{
          fontFamily:
            'Inter Tight, Manrope, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif',
        }}
      >
        {/* Background */}
        <Background />

        {/* Sidebar */}
        <Sidebar onNavigate={handleSidebarClick} currentView={currentView} />

        {/* Main Content */}
        <main className="flex-1 overflow-hidden relative">
          {/* Draggable zones for window movement */}
          <div
            className="absolute top-0 left-0 right-0 h-8 z-10"
            style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
          />
          <div
            className="absolute top-8 left-0 w-8 bottom-0 z-10"
            style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
          />
          <div
            className="absolute top-8 right-0 w-8 bottom-0 z-10"
            style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
          />

          {currentView === 'home' && (
            <HomePage onNavigateToAgents={() => handleSidebarClick('agents')} />
          )}
          {currentView === 'agents' && <AgentsPage />}
          {currentView === 'tools' && <ToolsPage />}
          {currentView === 'chat' && currentChat && (
            <ChatPage
              chat={currentChat}
              onBack={() => setCurrentView('home')}
              provider="ollama"
              onProviderChange={provider => {
                // TODO: Implement provider change
                console.log('Changing provider to:', provider);
              }}
            />
          )}
        </main>
      </div>
    </ToolExecutionProvider>
  );
}

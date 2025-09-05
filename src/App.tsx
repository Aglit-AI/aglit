import React, { useCallback, useEffect, useMemo } from 'react';

import { Sidebar } from './components';
import { AgentsPage } from './pages/AgentsPage';
import { ChatPage } from './pages/ChatPage';
import { HomePage } from './pages/HomePage';
import { ToolsPage } from './pages/ToolsPage';
import { View, useChatStateStore } from './stores/chatStateStore';

// Window typings are declared in src/electron.d.ts

// Nanoa - AI-powered workspace with modern design and chat functionality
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
    // Only load from backend if we have no local chats (first time startup)
    if (chats.length === 0) {
      // Add a simple test to see if IPC is working at all

      loadChatsFromBackend();
    } else {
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
    <div className="relative h-screen bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100">
      {/* Arc-style background that extends from sidebar */}
      <div className="absolute inset-0 glass-light"></div>

      {/* Sidebar */}
      <div className="relative z-10 float-left h-full">
        <Sidebar onNavigate={handleSidebarClick} currentView={currentView} />
      </div>

      {/* Main Content Area with Arc-style card layout */}
      <main className="relative z-10 ml-56 p-4 pl-0 h-full">
        {/* Content card container */}
        <div className="h-full bg-white dark:bg-neutral-900 rounded-xl shadow-lg border border-primary-200/30 dark:border-primary-700/30 overflow-hidden relative">
          {/* Draggable zones for window movement */}
          <div
            className="absolute top-0 left-0 right-0 h-8 z-10"
            style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
          />

          {/* Page content with transitions */}
          <div className="h-full w-full relative">
            {currentView === 'home' && (
              <div className="absolute inset-0 animate-page-transition">
                <HomePage onNavigateToAgents={() => handleSidebarClick('agents')} />
              </div>
            )}
            {currentView === 'agents' && (
              <div className="absolute inset-0 animate-page-transition">
                <AgentsPage />
              </div>
            )}
            {currentView === 'tools' && (
              <div className="absolute inset-0 animate-page-transition">
                <ToolsPage />
              </div>
            )}
            {currentView === 'chat' && currentChat && (
              <div className="absolute inset-0 animate-page-transition">
                <ChatPage
                  chat={currentChat}
                  onBack={() => setCurrentView('home')}
                  provider="ollama"
                  onProviderChange={provider => {
                    // TODO: Implement provider change
                    console.log('Changing provider to:', provider);
                  }}
                />
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

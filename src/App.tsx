import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Sidebar } from './components';
import { AgentsPage } from './pages/AgentsPage';
import { ChatPage } from './pages/ChatPage';
import { HomePage } from './pages/HomePage';
import { SettingsPage } from './pages/SettingsPage';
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

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const trafficLightRef = useRef<HTMLDivElement>(null);

  // Handle traffic light hover
  useEffect(() => {
    const handleMouseEnter = () => {
      if (window.electronAPI?.send) {
        window.electronAPI.send('traffic-lights-hover', true);
      }
    };

    const handleMouseLeave = () => {
      if (window.electronAPI?.send) {
        window.electronAPI.send('traffic-lights-hover', false);
      }
    };

    const trafficLightElement = trafficLightRef.current;
    if (trafficLightElement) {
      trafficLightElement.addEventListener('mouseenter', handleMouseEnter);
      trafficLightElement.addEventListener('mouseleave', handleMouseLeave);

      return () => {
        trafficLightElement.removeEventListener('mouseenter', handleMouseEnter);
        trafficLightElement.removeEventListener('mouseleave', handleMouseLeave);
      };
    }
  }, []);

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
    <div
      className="relative h-screen app-background text-white"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      {/* Sidebar */}
      <div className="relative z-10 float-left h-full">
        <Sidebar
          onNavigate={handleSidebarClick}
          currentView={currentView}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed(!sidebarCollapsed)}
        />
      </div>

      {/* Main Content Area with Arc-style card layout */}
      <main
        className={`relative z-10 ${sidebarCollapsed ? 'ml-14' : 'ml-56'} p-4 pl-0 h-full transition-all duration-300`}
      >
        {/* Content card container */}
        <div className="h-full bg-neutral-50 dark:bg-neutral-900 rounded-xl shadow-lg border border-primary-200/30 dark:border-primary-700/30 overflow-hidden relative">
          {/* macOS traffic light safe area with hover zone */}
          <div ref={trafficLightRef} className="h-8 w-16 absolute top-0 left-0 z-20 group">
            <div className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-200 bg-black/5 rounded-br-lg"></div>
          </div>

          {/* Draggable zones for window movement */}
          <div
            className="absolute top-0 left-20 right-0 h-6 z-10"
            style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
          />

          {/* Page content with transitions */}
          <div
            className="h-full w-full relative"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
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
            {currentView === 'settings' && (
              <div className="absolute inset-0 animate-page-transition">
                <SettingsPage />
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

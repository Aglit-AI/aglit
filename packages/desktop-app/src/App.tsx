import React, { useCallback, useEffect, useRef, useState } from 'react';

import analyticsService from './analytics';
import { Sidebar } from './components';
import { BackgroundTaskStatusBar } from './components/background/BackgroundTaskStatusBar';
import { ErrorToastContainer } from './components/ui/ErrorToast';
import { ToastContainer } from './components/ui/ToastNotification';
import { UpdateNotificationContainer } from './components/ui/UpdateNotification';
import api from './hooks/api';
import { useAuth } from './hooks/useAuth';
import { useAutoUpdater } from './hooks/useAutoUpdater';
import { useConsoleErrorToast } from './hooks/useConsoleErrorToast';
import { useToastStore } from './hooks/useToast';
import { useSubscriptionSync } from './hooks/useUser';
import { AgentsPage } from './pages/agent/AgentsPage';
import { BrowserPage } from './pages/browser/BrowserPage';
import { ChatPage } from './pages/ChatPage';
import { HomePage } from './pages/HomePage';
import { TerminalPage } from './pages/terminal/TerminalPage';
import { ToolsPage } from './pages/tools/ToolsPage';
import { VMPage } from './pages/vm/VMPage';
import { View, useChatStateStore } from './stores/chatStateStore';

// Window typings are declared in src/electron.d.ts

// Aglit AI - AI-powered workspace with modern design and chat functionality
export default function App() {
  const {
    currentView,
    chats,
    createChat,
    currentChatId,
    getChat,
    listChats,
    startChatStream,
    stopChatStream,
    setActiveChat,
  } = useChatStateStore();

  const currentChat = currentChatId ? getChat(currentChatId) : undefined;

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const trafficLightRef = useRef<HTMLDivElement>(null);

  // Console error toast notifications
  const { errors, removeError } = useConsoleErrorToast();

  // Toast notifications
  const { toasts, removeToast } = useToastStore();

  // Auto-updater notifications
  const {
    notifications: updateNotifications,
    removeNotification: removeUpdateNotification,
    downloadUpdate,
    installUpdate,
  } = useAutoUpdater();

  // Authentication state
  const { isAuthenticated } = useAuth();

  // Subscription sync
  const { syncNow } = useSubscriptionSync();

  // Initialize analytics tracking
  useEffect(() => {
    // Track app initialization
    analyticsService.trackEvent('app_initialized', {
      view: currentView,
      timestamp: Date.now()
    });
  }, []);

  // Sync subscription status when user is authenticated
  useEffect(() => {
    if (!isAuthenticated) {
      console.log('ℹ️ [App] Subscription sync skipped (user not authenticated)');
      return;
    }

    const syncSubscriptionStatus = async () => {
      try {
        // Sync subscription status with a small delay to allow authentication to settle
        setTimeout(async () => {
          try {
            await syncNow();
            console.log('✅ [App] Subscription status synced on startup');
          } catch (error) {
            console.warn('⚠️ [App] Failed to sync subscription status:', error);
          }
        }, 2000);
      } catch (error) {
        console.warn('⚠️ [App] Failed to sync subscription status:', error);
      }
    };

    syncSubscriptionStatus();
  }, [syncNow, isAuthenticated]);

  // Track view changes with custom analytics
  useEffect(() => {
    const title = `Aglit AI - ${currentView.charAt(0).toUpperCase() + currentView.slice(1)}`;

    // Track page view as if from aglit.ai
    analyticsService.trackPageView(`/${currentView}`, title, {
      view: currentView,
      timestamp: Date.now()
    });
  }, [currentView]);

  // Global keyboard shortcuts for input fields
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // Only handle shortcuts for input and textarea elements
      const target = e.target as HTMLElement;
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        return;
      }

      // Handle Cmd+A (macOS) or Ctrl+A (Windows/Linux) for select all
      if (e.key === 'a' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        target.select();
        return;
      }
    };

    document.addEventListener('keydown', handleGlobalKeyDown);
    return () => document.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  // Handle traffic light hover
  useEffect(() => {
    const handleMouseEnter = () => {
      api.call({
        method: 'POST',
        path: '/system/traffic-light-hover',
        body: { isHovered: true }
      });
    };

    const handleMouseLeave = () => {
      api.call({
        method: 'POST',
        path: '/system/traffic-light-hover',
        body: { isHovered: false }
      });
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

  // Start streaming chats for real-time sync
  useEffect(() => {
    // Load chats on app startup and start streaming for real-time sync
    const initializeChats = async () => {
      try {
        // First try to load chats directly
        await listChats();
        // Then start streaming for real-time updates
        startChatStream();
      } catch (error) {
        console.warn('Failed to initialize chats:', error);
        // Still try streaming as fallback
        startChatStream();
      }
    };

    initializeChats();

    // Cleanup stream on unmount
    return () => {
      stopChatStream();
    };
  }, [startChatStream, stopChatStream, listChats]);

  // Handle sidebar navigation
  const handleSidebarClick = useCallback(
    (view: View) => {
      setActiveChat(null, view);
    },
    [setActiveChat]
  );

  return (
    <div
      className="relative h-screen app-background text-white"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      {/* Additional atmospheric effects */}
      <div className="fixed inset-0 pointer-events-none" style={{ zIndex: 1 }}>
        {/* Center accent orb */}
        <div
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[700px] h-[700px] rounded-full opacity-20 dark:opacity-30"
          style={{
            background: 'radial-gradient(circle, rgba(99, 102, 241, 0.3) 0%, transparent 70%)',
            filter: 'blur(100px)',
            animation: 'glow-pulse 15s ease-in-out infinite'
          }}
        />
        {/* Subtle shimmer overlay */}
        <div
          className="absolute inset-0 opacity-0 dark:opacity-[0.02]"
          style={{
            background: 'linear-gradient(90deg, transparent 0%, rgba(56, 189, 248, 0.3) 50%, transparent 100%)',
            backgroundSize: '1000px 100%',
            animation: 'shimmer 20s linear infinite'
          }}
        />
      </div>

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
        className={`relative z-10 ${sidebarCollapsed ? 'ml-14' : 'ml-48'} p-4 pl-0 h-full transition-all duration-300`}
      >
        {/* Content card container */}
        <div className="h-full flex flex-col bg-white/95 dark:bg-slate-900/95 rounded-xl shadow-[0_8px_32px_rgba(15,23,42,0.12),0_0_80px_rgba(37,99,235,0.08)] dark:shadow-[0_8px_64px_rgba(0,0,0,0.4),0_0_120px_rgba(37,99,235,0.25),inset_0_1px_0_rgba(148,163,184,0.1)] relative overflow-hidden backdrop-blur-2xl">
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
            {currentView === 'browser' && (
              <div className="absolute inset-0 animate-page-transition">
                <BrowserPage />
              </div>
            )}
            {/* Temporarily hidden - Terminal page
            {currentView === 'terminal' && (
              <div className="absolute inset-0 animate-page-transition">
                <TerminalPage />
              </div>
            )}
            */}
            {currentView === 'virtual-machine' && (
              <div className="absolute inset-0 animate-page-transition">
                <VMPage />
              </div>
            )}
            {currentView === 'chat' && currentChat && (
              <div className="absolute inset-0 animate-page-transition">
                <ChatPage
                  chat={currentChat}
                  onBack={() => setActiveChat(null, 'home')}
                  provider="ollama"
                  onProviderChange={provider => {
                    console.log('Changing provider to:', provider);
                  }}
                />
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Background Task Status Bar */}
      {currentChat && (
        <BackgroundTaskStatusBar agentId={currentChat.agentId || 'browser-explorer'} />
      )}

      {/* Error Toast Container */}
      <ErrorToastContainer errors={errors} onRemoveError={removeError} />

      {/* Toast Notification Container */}
      <ToastContainer toasts={toasts} onRemoveToast={removeToast} />

      {/* Update Notification Container */}
      <UpdateNotificationContainer
        notifications={updateNotifications}
        onRemoveNotification={removeUpdateNotification}
        onDownload={downloadUpdate}
        onInstall={installUpdate}
      />
    </div>
  );
}

import React, { useCallback, useEffect, useRef, useState } from 'react';

import { ConfirmDialog } from './components/Dialog';
import { ErrorToastContainer } from './components/ErrorToast';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastNotification';
import { UpdateNotificationContainer } from './components/UpdateNotification';
import { LLMProviderSetupDialog } from './components/settings/LLMProviderSetupDialog';
import api from './hooks/api';
import { useAutoUpdater } from './hooks/useAutoUpdater';
import { useAuth } from './hooks/useAuth';
import { useConsoleErrorToast } from './hooks/useConsoleErrorToast';
import { useToastStore } from './hooks/useToast';
import { useSubscriptionSync } from './hooks/useUser';
import { HomePage } from './pages/HomePage';
import { AgentsPage } from './pages/agent/AgentsPage';
import { BrowserPage } from './pages/browser/BrowserPage';
import { TasksPage } from './pages/task/TasksPage';
import { ContainersPage } from './pages/containers/ContainersPage';
import { ToolsPage } from './pages/tools/ToolsPage';
import { VMPage } from './pages/vm/VMPage';
import { useAgentStore } from './stores/agentStore';
import { View, usePageStore } from './stores/pageStore';
import { useUnsavedChangesStore } from './stores/unsavedChangesStore';
import { useSessionStreamingStore } from './stores/sessionStreamingStore';

// Window typings are declared in src/electron.d.ts
// Aglit AI - AI-powered workspace with modern design and chat functionality
export default function App() {
  const currentView = usePageStore(state => state.currentView);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const trafficLightRef = useRef<HTMLDivElement>(null);

  const hasUnsavedChanges = useUnsavedChangesStore(state => state.hasUnsavedChanges());
  const unsavedChangesMessage = useUnsavedChangesStore(state => state.getWarningMessage());
  const [pendingNavigationView, setPendingNavigationView] = useState<View | null>(null);

  // LLM Provider Setup Dialog
  const [showProviderSetup, setShowProviderSetup] = useState(false);
  const [checkingSetupStatus, setCheckingSetupStatus] = useState(true);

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
  const { isAuthenticated, isAuthResolved } = useAuth();
  const { agents } = useAgentStore();
  const syncActiveSessions = useSessionStreamingStore(state => state.syncActiveSessions);

  // Subscription sync
  const { syncNow } = useSubscriptionSync();

  // Check if user has completed LLM provider setup
  useEffect(() => {
    const checkSetupStatus = async () => {
      try {
        const response = await api.call<{ success: boolean; hasCompletedSetup: boolean }>({
          method: 'GET',
          path: '/system/user-settings/setup-status',
        });

        if (response.success && !response.hasCompletedSetup) {
          setShowProviderSetup(true);
        } else {
        }
      } catch (error) {
        console.error('❌ [App] Failed to check setup status:', error);
        // Show setup dialog on error to be safe
        setShowProviderSetup(true);
      } finally {
        setCheckingSetupStatus(false);
      }
    };

    checkSetupStatus();
  }, []);

  // Handle provider selection from setup dialog
  const handleProviderSelected = async (provider: 'anthropic' | 'openai') => {
    try {
      await api.call({
        method: 'PUT',
        path: '/system/user-settings',
        body: { llmProvider: provider },
      });

      setShowProviderSetup(false);
    } catch (error) {
      console.error('❌ [App] Failed to save provider selection:', error);
      throw error; // Re-throw to let dialog handle the error
    }
  };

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

  // Periodically sync active provider invocations so users can cancel streams after reloads
  useEffect(() => {
    if (!isAuthResolved) {
      return;
    }

    if (!isAuthenticated) {
      syncActiveSessions([]);
      return;
    }

    let cancelled = false;
    const agentNameMap = new Map(agents.map(agent => [agent.id, agent.name ?? agent.id]));

    const fetchActiveInvocations = async () => {
      try {
        const response = await api.call<{
          success: boolean;
          sessions: Array<{ streamId: string; agentId: string; sessionId?: string; startTime: number }>;
        }>({
          method: 'GET',
          path: '/provider-invocations/active',
        });

        if (!response.success || cancelled) {
          return;
        }

        const snapshots = response.sessions.map(session => ({
          agentId: session.agentId,
          agentName: agentNameMap.get(session.agentId),
          streamId: session.streamId,
          sessionId: session.sessionId ?? session.streamId,
          startTime: session.startTime,
          lastActivity: Date.now(),
          title: agentNameMap.get(session.agentId)
            ? `${agentNameMap.get(session.agentId)}`
            : 'Active session',
        }));

        syncActiveSessions(snapshots);
      } catch (error) {
        if (!cancelled) {
          console.warn('⚠️ [App] Failed to fetch active provider invocations:', error);
        }
      }
    };

    void fetchActiveInvocations();
    const interval = window.setInterval(() => {
      void fetchActiveInvocations();
    }, 8000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [agents, isAuthenticated, isAuthResolved, syncActiveSessions]);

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
        body: { isHovered: true },
      });
    };

    const handleMouseLeave = () => {
      api.call({
        method: 'POST',
        path: '/system/traffic-light-hover',
        body: { isHovered: false },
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

  // Handle sidebar navigation
  const handleSidebarClick = useCallback(
    (view: View) => {
      if (view === currentView) {
        return;
      }

      if (hasUnsavedChanges) {
        setPendingNavigationView(view);
        return;
      }

      setCurrentView(view);
    },
    [currentView, hasUnsavedChanges, setCurrentView]
  );

  const handleConfirmNavigation = useCallback(() => {
    if (!pendingNavigationView) {
      return;
    }

    setCurrentView(pendingNavigationView);
    setPendingNavigationView(null);
  }, [pendingNavigationView, setCurrentView]);

  const handleCancelNavigation = useCallback(() => {
    setPendingNavigationView(null);
  }, []);

  return (
    <div
      className="relative h-screen app-background text-slate-900 dark:text-slate-100 overflow-hidden"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      {/* Ambient background layers */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-36 left-1/4 h-[380px] w-[380px] rounded-full bg-sky-400/22 blur-[125px] dark:bg-cyan-500/20"></div>
        <div className="absolute bottom-[-170px] right-[14%] h-[440px] w-[440px] rounded-full bg-blue-400/20 blur-[160px] dark:bg-blue-900/26"></div>
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 h-[620px] w-[620px] rounded-full bg-sky-200/18 blur-[180px] dark:bg-slate-900/24"></div>
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(125,191,255,0.22),transparent_60%),radial-gradient(circle_at_bottom_right,rgba(118,199,255,0.22),transparent_60%)] opacity-82 dark:bg-[radial-gradient(circle_at_top_left,rgba(59,130,246,0.18),transparent_60%),radial-gradient(circle_at_bottom_right,rgba(14,165,233,0.18),transparent_60%)]"></div>
        <div className="absolute inset-0 bg-[linear-gradient(rgba(109,136,189,0.07)_1px,transparent_1px),linear-gradient(90deg,rgba(109,136,189,0.07)_1px,transparent_1px)] bg-[size:140px_140px] opacity-24 dark:bg-[linear-gradient(rgba(79,109,179,0.08)_1px,transparent_1px),linear-gradient(90deg,rgba(79,109,179,0.08)_1px,transparent_1px)]"></div>
      </div>

      <div
        className={`relative z-10 flex h-full w-full py-6 lg:py-8 ${sidebarCollapsed ? 'gap-1.5 pl-1.5 pr-2 sm:pr-3 lg:pr-4' : 'gap-4 px-2 sm:px-3 lg:px-4'}`}
      >
        <Sidebar
          onNavigate={handleSidebarClick}
          currentView={currentView}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed(!sidebarCollapsed)}
        />

        <main className="relative flex-1">
          <div className="relative flex h-full w-full">
            {/* Outer glow */}
            <div className="pointer-events-none absolute -inset-8 rounded-[44px] bg-[radial-gradient(circle_at_top,rgba(118,169,250,0.35),transparent_54%)] opacity-85 blur-[95px] dark:bg-[radial-gradient(circle_at_top,rgba(59,130,246,0.24),transparent_55%)]"></div>

            {/* Glass shell */}
            <div className="relative h-full w-full">
              <div className="absolute inset-0 rounded-[32px] bg-gradient-to-br from-sky-200/55 via-blue-100/38 to-sky-100/45 opacity-95 blur-xl dark:from-slate-950/82 dark:via-blue-900/60 dark:to-slate-950/78"></div>
              <div className="relative flex h-full w-full flex-col overflow-hidden rounded-[28px] border border-white/30 bg-white/95 text-slate-900 shadow-[0_28px_90px_rgba(15,23,42,0.28)] backdrop-blur-[26px] dark:border-white/14 dark:bg-slate-950/80 dark:text-slate-100">
                <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(147,197,253,0.24),transparent_65%)] opacity-75 dark:bg-[radial-gradient(circle_at_top_left,rgba(37,99,235,0.18),transparent_65%)]"></div>

                {/* macOS traffic light safe area with hover zone */}
                <div ref={trafficLightRef} className="absolute top-3 left-3 z-20 h-8 w-16 group">
                  <div className="absolute inset-0 rounded-br-xl bg-black/5 opacity-0 transition-opacity duration-200 group-hover:opacity-100"></div>
                </div>

                {/* Draggable zones for window movement */}
                <div
                  className="absolute top-0 left-20 right-0 z-10 h-6"
                  style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
                />

                {/* Page content with transitions */}
                <div
                  className="relative z-10 h-full w-full"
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
                  {currentView === 'tasks' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <TasksPage />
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
                  {currentView === 'container' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <ContainersPage />
                    </div>
                  )}
                  {currentView === 'virtual-machine' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <VMPage />
                    </div>
                  )}
                </div>

                {/* Toast Notification Container - positioned within main content */}
                <ToastContainer toasts={toasts} onRemoveToast={removeToast} />
              </div>
            </div>
          </div>
        </main>
      </div>

      {/* Error Toast Container */}
      <ErrorToastContainer errors={errors} onRemoveError={removeError} />

      {/* Update Notification Container */}
      <UpdateNotificationContainer
        notifications={updateNotifications}
        onRemoveNotification={removeUpdateNotification}
        onDownload={downloadUpdate}
        onInstall={installUpdate}
      />

      {/* LLM Provider Setup Dialog */}
      {!checkingSetupStatus && (
        <LLMProviderSetupDialog
          isOpen={showProviderSetup}
          onProviderSelected={handleProviderSelected}
        />
      )}

      <ConfirmDialog
        isOpen={pendingNavigationView !== null}
        onClose={handleCancelNavigation}
        onConfirm={handleConfirmNavigation}
        title="Discard Changes?"
        message={unsavedChangesMessage}
        confirmText="Leave Page"
        cancelText="Stay Here"
      />
    </div>
  );
}

import React, { useCallback, useEffect, useRef, useState } from 'react';

import './utils/debugHelpers'; // Load debug tools
import { ConfirmDialog } from './components/Dialog';
import { ErrorToastContainer } from './components/ErrorToast';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastNotification';
import { UpdateNotificationContainer } from './components/UpdateNotification';
import { SetupStepperDialog } from './components/setup/SetupStepperDialog';
import api from './hooks/api';
import { useActiveSessionsStream } from './hooks/useActiveSessionsStream';
import { useAuth } from './hooks/useAuth';
import { useAutoUpdater } from './hooks/useAutoUpdater';
import { useConsoleErrorToast } from './hooks/useConsoleErrorToast';
import { useToastStore } from './hooks/useToast';
import { useSubscriptionSync } from './hooks/useUser';
import { HomePage } from './pages/HomePage';
import { AgentsPage } from './pages/agent/AgentsPage';
import { BrowserPage } from './pages/browser/BrowserPage';
import { ContainersPage } from './pages/containers/ContainersPage';
import { SecurityComputerPage } from './pages/security/SecurityComputerPage';
import { TasksPage } from './pages/task/TasksPage';
import {
  AppToolsPage,
  BrowserToolsPage,
  McpToolsPage,
  ShellToolsPage,
} from './pages/tools/ToolsCategoryPage';
import { VMPage } from './pages/vm/VMPage';
import { useAgentStore } from './stores/agentStore';
import { View, usePageStore } from './stores/pageStore';
import { useSessionStreamingStore } from './stores/sessionStreamingStore';
import { useUnsavedChangesStore } from './stores/unsavedChangesStore';
import {
  type SetupStepKey,
  determineInitialSetupStep,
  fetchDependencySetupStatus,
  fetchProviderSetupStatus,
} from './utils/setupChecks';
import { useVmExecutionTarget } from './hooks/useVmExecutionTarget';
import { AlertTriangle } from 'lucide-react';

const resolveSkipSetupFlag = (): boolean => {
  if (
    typeof import.meta.env.VITE_SKIP_SETUP === 'string' &&
    import.meta.env.VITE_SKIP_SETUP.toLowerCase() === 'true'
  ) {
    return true;
  }

  if (
    typeof process !== 'undefined' &&
    typeof process.env?.AGLIT_SKIP_SETUP === 'string' &&
    process.env.AGLIT_SKIP_SETUP.toLowerCase() === 'true'
  ) {
    return true;
  }

  if (typeof window !== 'undefined') {
    const globalFlag = (window as any).AGLIT_SKIP_SETUP;
    if (typeof globalFlag === 'string') {
      if (globalFlag.toLowerCase() === 'true') {
        return true;
      }
    } else if (typeof globalFlag === 'boolean' && globalFlag) {
      return true;
    }

    try {
      const storageValue = window.localStorage?.getItem('AGLIT_SKIP_SETUP');
      if (typeof storageValue === 'string' && storageValue.toLowerCase() === 'true') {
        return true;
      }
    } catch {
      // Ignore storage access failures (e.g., disabled cookies)
    }
  }

  return false;
};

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

  // Guided setup stepper
  const [showSetupStepper, setShowSetupStepper] = useState(false);
  const [initialSetupChecked, setInitialSetupChecked] = useState(false);
  const [requestedSetupStep, setRequestedSetupStep] = useState<SetupStepKey>('provider');
  const [skipSetupFlag, setSkipSetupFlag] = useState(() => resolveSkipSetupFlag());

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
  const { runInVm } = useVmExecutionTarget();
  const [vmHealthStatus, setVmHealthStatus] = useState<'idle' | 'healthy' | 'unreachable'>('idle');
  const [vmHealthMessage, setVmHealthMessage] = useState<string | null>(null);

  // Stream active sessions from backend
  useActiveSessionsStream(isAuthenticated && isAuthResolved);

  // Subscription sync
  const { syncNow } = useSubscriptionSync();

  // Evaluate whether the guided setup should be shown
  useEffect(() => {
    if (skipSetupFlag) {
      setRequestedSetupStep('complete');
      setShowSetupStepper(false);
      if (!initialSetupChecked) {
        setInitialSetupChecked(true);
      }
      return;
    }

    if (initialSetupChecked) {
      return;
    }

    const runInitialSetupCheck = async () => {
      try {
        const [providerStatus, dependencyStatus] = await Promise.all([
          fetchProviderSetupStatus(),
          fetchDependencySetupStatus(),
        ]);

        const initialStep = determineInitialSetupStep(providerStatus, dependencyStatus);
        setRequestedSetupStep(initialStep);
        if (initialStep !== 'complete') {
          setShowSetupStepper(true);
        }
      } catch (error) {
        console.warn('⚠️ [App] Failed to evaluate setup status:', error);
        setRequestedSetupStep('provider');
        setShowSetupStepper(true);
      } finally {
        setInitialSetupChecked(true);
      }
    };

    runInitialSetupCheck().catch(() => {
      setInitialSetupChecked(true);
      setRequestedSetupStep('provider');
      setShowSetupStepper(true);
    });
  }, [skipSetupFlag, initialSetupChecked]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleSkipUpdate = () => {
      setSkipSetupFlag(resolveSkipSetupFlag());
    };

    window.addEventListener('storage', handleSkipUpdate);
    window.addEventListener('aglit:skip-setup', handleSkipUpdate as EventListener);

    const interval = window.setInterval(handleSkipUpdate, 3000);

    return () => {
      window.removeEventListener('storage', handleSkipUpdate);
      window.removeEventListener('aglit:skip-setup', handleSkipUpdate as EventListener);
      window.clearInterval(interval);
    };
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

  // Memoized callbacks to prevent unnecessary re-renders
  const handleToggleSidebarCollapse = useCallback(() => {
    setSidebarCollapsed(prev => !prev);
  }, []);

  const handleNavigateToAgents = useCallback(() => {
    handleSidebarClick('agents');
  }, [handleSidebarClick]);

  const handleOpenSecuritySettings = useCallback(() => {
    handleSidebarClick('security-computer');
  }, [handleSidebarClick]);

  const handleCancelNavigation = useCallback(() => {
    setPendingNavigationView(null);
  }, []);

  const handleCloseSetupStepper = useCallback(() => {
    setShowSetupStepper(false);
    setRequestedSetupStep('provider');
  }, []);

  useEffect(() => {
    (window as any).openSetupStepper = (options?: { step?: SetupStepKey }) => {
      setRequestedSetupStep(options?.step ?? 'provider');
      setShowSetupStepper(true);
    };

    return () => {
      if ((window as any).openSetupStepper) {
        delete (window as any).openSetupStepper;
      }
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !skipSetupFlag) {
      return;
    }

    (window as any).aglitSetView = (view: View) => {
      setCurrentView(view);
    };

    return () => {
      if ((window as any).aglitSetView) {
        delete (window as any).aglitSetView;
      }
    };
  }, [setCurrentView, skipSetupFlag]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      setVmHealthStatus('idle');
      setVmHealthMessage(null);
      return;
    }

    if (currentView === 'security-computer') {
      setVmHealthStatus('idle');
      setVmHealthMessage(null);
      return;
    }

    let cancelled = false;
    let timeoutId: number | undefined;

    const pollHealth = async () => {
      if (cancelled) {
        return;
      }

      try {
        const response = await api.call<{
          success: boolean;
          data?: { status?: number; localPort?: number; remotePort?: number };
          error?: string;
        }>({
          method: 'GET',
          path: '/system/vm-execution/remote-health',
        });

        if (cancelled) {
          return;
        }

        if (response?.success) {
          setVmHealthStatus('healthy');
          setVmHealthMessage(null);
        } else {
          setVmHealthStatus('unreachable');
          setVmHealthMessage(
            response?.error ||
              'Could not reach the VM desktop app. Verify the VM is running and the tunnel is active.'
          );
        }
      } catch (error: any) {
        if (cancelled) {
          return;
        }
        setVmHealthStatus('unreachable');
        setVmHealthMessage(
          error?.message ||
            'Could not reach the VM desktop app. Verify the VM is running and the tunnel is active.'
        );
      } finally {
        if (!cancelled && runInVm) {
          timeoutId = window.setTimeout(pollHealth, 15000);
        }
      }
    };

    if (!runInVm) {
      setVmHealthStatus('idle');
      setVmHealthMessage(null);
      return () => {
        cancelled = true;
        if (timeoutId) {
          window.clearTimeout(timeoutId);
        }
      };
    }

    pollHealth().catch(() => {
      /* handled in pollHealth */
    });

    return () => {
      cancelled = true;
      if (timeoutId) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [runInVm, currentView]);

  const showVmAlert =
    runInVm && vmHealthStatus === 'unreachable' && currentView !== 'security-computer';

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
          onToggleCollapse={handleToggleSidebarCollapse}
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
                  {showVmAlert && (
                    <div className="pointer-events-auto absolute left-0 right-0 top-4 z-40 px-6">
                      <div className="flex flex-col gap-2 rounded-lg border border-red-400/40 bg-red-900/70 px-4 py-3 text-sm text-red-50 shadow-lg backdrop-blur-sm dark:border-red-400/30 dark:bg-red-900/75">
                        <div className="flex items-start gap-3">
                          <AlertTriangle className="h-5 w-5 flex-shrink-0" />
                          <div className="flex-1 space-y-1">
                            <p className="font-semibold">Could not connect to VM</p>
                            <p className="leading-relaxed text-red-100/90">
                              Please ensure your VM is running, or open Security → Computer to switch back
                              to <span className="font-medium">This Computer</span>.
                            </p>
                            {vmHealthMessage && (
                              <p className="text-xs text-red-100/70">{vmHealthMessage}</p>
                            )}
                          </div>
                        </div>
                        <div>
                          <button
                            type="button"
                            onClick={handleOpenSecuritySettings}
                            className="inline-flex items-center rounded-md border border-red-300/60 bg-red-800/40 px-3 py-1.5 text-xs font-medium text-red-50 transition-colors hover:bg-red-700/60"
                          >
                            Open Security Settings
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                  {currentView === 'home' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <HomePage onNavigateToAgents={handleNavigateToAgents} />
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
                  {currentView === 'tools-browser' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <BrowserToolsPage />
                    </div>
                  )}
                  {currentView === 'tools-shell' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <ShellToolsPage />
                    </div>
                  )}
                  {currentView === 'tools-app' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <AppToolsPage />
                    </div>
                  )}
                  {currentView === 'tools-mcps' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <McpToolsPage />
                    </div>
                  )}
                  {currentView === 'security-computer' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <SecurityComputerPage />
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

      {/* Setup Stepper */}
      {initialSetupChecked && (
        <SetupStepperDialog
          isOpen={showSetupStepper}
          onClose={handleCloseSetupStepper}
          initialStepKey={requestedSetupStep}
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

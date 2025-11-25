import React, { useCallback, useEffect, useRef, useState } from 'react';

import { RemoteSessionSummary, RemoteTwoFactorChallenge } from '@aglit-ai/types';
import { AlertTriangle, Copy } from 'lucide-react';

// Load debug tools
import { ConfirmDialog, Dialog } from './components/Dialog';
import { ErrorToastContainer } from './components/ErrorToast';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastNotification';
import { UpdateNotificationContainer } from './components/UpdateNotification';
import { DependencySetupDialog } from './components/setup/DependencySetupDialog';
import { ProviderSetupDialog } from './components/setup/ProviderSetupDialog';
import { getApiBaseUrl } from './config/api';
import api from './hooks/api';
import { useActiveSessionsStream } from './hooks/useActiveSessionsStream';
import { useAuth } from './hooks/useAuth';
import { useAutoUpdater } from './hooks/useAutoUpdater';
import { useConsoleErrorToast } from './hooks/useConsoleErrorToast';
import { useToastStore } from './hooks/useToast';
import { useSubscriptionSync } from './hooks/useUser';
import { useVmExecutionTarget } from './hooks/useVmExecutionTarget';
import { HomePage } from './pages/HomePage';
import { AgentsPage } from './pages/agent/AgentsPage';
import { BrowserPage } from './pages/browser/BrowserPage';
import { ContainersPage } from './pages/containers/ContainersPage';
import { SecuritySessionsPage } from './pages/security/SecuritySessionsPage';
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
import { getAssetPath } from './utils/assets';
import './utils/debugHelpers';
import {
  type SetupStepKey,
  determineInitialSetupStep,
  fetchDependencySetupStatus,
  fetchProviderSetupStatus,
} from './utils/setupChecks';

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
  const [showProviderSetupDialog, setShowProviderSetupDialog] = useState(false);
  const [showDependencySetupDialog, setShowDependencySetupDialog] = useState(false);
  const [initialSetupChecked, setInitialSetupChecked] = useState(false);
  const [skipSetupFlag, setSkipSetupFlag] = useState(() => resolveSkipSetupFlag());

  // Loading screen transition state
  const [isLoadingScreenVisible, setIsLoadingScreenVisible] = useState(true);
  const [isLoadingScreenFadingOut, setIsLoadingScreenFadingOut] = useState(false);

  // Handle smooth transition when setup check completes
  useEffect(() => {
    if (initialSetupChecked && isLoadingScreenVisible) {
      // Start door opening animation
      setIsLoadingScreenFadingOut(true);
      // Remove loading screen after animation completes
      const timer = setTimeout(() => {
        setIsLoadingScreenVisible(false);
      }, 700); // Match the CSS door transition duration
      return () => clearTimeout(timer);
    }
  }, [initialSetupChecked, isLoadingScreenVisible]);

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
  const [challengeQueue, setChallengeQueue] = useState<RemoteTwoFactorChallenge[]>([]);
  const [activeChallenge, setActiveChallenge] = useState<RemoteTwoFactorChallenge | null>(null);
  const knownChallengeIdsRef = useRef<Set<string>>(new Set());
  const snoozedChallengeIdsRef = useRef<Set<string>>(new Set());
  const activeChallengeIdRef = useRef<string | null>(null);
  const challengeStreamRef = useRef<EventSource | null>(null);

  // Stream active sessions from backend
  useActiveSessionsStream(isAuthenticated && isAuthResolved);

  // Subscription sync
  const { syncNow } = useSubscriptionSync();

  // Evaluate whether the guided setup should be shown
  useEffect(() => {
    if (skipSetupFlag) {
      setShowProviderSetupDialog(false);
      setShowDependencySetupDialog(false);
      if (!initialSetupChecked) {
        setInitialSetupChecked(true);
      }
      return;
    }

    if (initialSetupChecked) {
      return;
    }

    const setupCheckTimer = setTimeout(() => {
      const runInitialSetupCheck = async () => {
        try {
          const [providerStatus, dependencyStatus] = await Promise.all([
            fetchProviderSetupStatus(),
            fetchDependencySetupStatus(),
          ]);

          const initialStep = determineInitialSetupStep(providerStatus, dependencyStatus);
          if (initialStep === 'provider') {
            setShowProviderSetupDialog(true);
          } else if (initialStep === 'dependencies') {
            setShowDependencySetupDialog(true);
          } else {
            setShowProviderSetupDialog(false);
            setShowDependencySetupDialog(false);
          }
        } catch (error) {
          console.warn('⚠️ [App] Failed to evaluate setup status:', error);
          setShowProviderSetupDialog(true);
        } finally {
          setInitialSetupChecked(true);
        }
      };

      runInitialSetupCheck().catch(() => {
        setInitialSetupChecked(true);
        setShowProviderSetupDialog(true);
      });
    }, 0);

    return () => {
      clearTimeout(setupCheckTimer);
    };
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

    // Defer the subscription sync to not block initial render
    // Only sync once after initial authentication
    const subscriptionSyncTimer = setTimeout(async () => {
      try {
        await syncNow();
      } catch (error) {
        console.warn('⚠️ [App] Failed to sync subscription status:', error);
      }
    }, 1000); // Run after a short delay to ensure other services are ready

    return () => {
      clearTimeout(subscriptionSyncTimer);
    };
  }, [syncNow, isAuthenticated]); // Only run once on auth state change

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

  const processChallengeSummary = useCallback(async (summary: RemoteSessionSummary) => {
    const pending = (summary?.challenges ?? []).filter(challenge => challenge.status === 'pending');
    const pendingIds = new Set(pending.map(challenge => challenge.challengeId));

    knownChallengeIdsRef.current.forEach(id => {
      if (!pendingIds.has(id)) {
        knownChallengeIdsRef.current.delete(id);
      }
    });

    snoozedChallengeIdsRef.current.forEach(id => {
      if (!pendingIds.has(id)) {
        snoozedChallengeIdsRef.current.delete(id);
      }
    });

    setChallengeQueue(prev => prev.filter(challenge => pendingIds.has(challenge.challengeId)));

    if (activeChallengeIdRef.current && !pendingIds.has(activeChallengeIdRef.current)) {
      activeChallengeIdRef.current = null;
      setActiveChallenge(null);
    }

    const newIds: string[] = [];
    for (const challenge of pending) {
      if (
        !knownChallengeIdsRef.current.has(challenge.challengeId) &&
        !snoozedChallengeIdsRef.current.has(challenge.challengeId)
      ) {
        newIds.push(challenge.challengeId);
      }
    }

    if (newIds.length === 0) {
      pendingIds.forEach(id => knownChallengeIdsRef.current.add(id));
      return;
    }

    try {
      const response = await api.call<{
        success: boolean;
        summary: RemoteSessionSummary;
      }>({
        method: 'GET',
        path: '/system/security/remote-sessions',
      });

      if (!response?.success || !response.summary?.challenges) {
        pendingIds.forEach(id => knownChallengeIdsRef.current.add(id));
        return;
      }

      const challengeMap = new Map(
        response.summary.challenges.map(challenge => [challenge.challengeId, challenge])
      );

      const newlyDetailed: RemoteTwoFactorChallenge[] = [];
      for (const id of newIds) {
        const detailed = challengeMap.get(id);
        if (
          detailed &&
          detailed.status === 'pending' &&
          typeof detailed.code === 'string' &&
          detailed.code.trim().length > 0
        ) {
          newlyDetailed.push(detailed);
        } else if (detailed) {
          knownChallengeIdsRef.current.add(detailed.challengeId);
        }
      }

      if (newlyDetailed.length > 0) {
        newlyDetailed.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

        setChallengeQueue(prev => {
          const filteredPrev = prev.filter(challenge => pendingIds.has(challenge.challengeId));
          const existingIds = new Set(filteredPrev.map(challenge => challenge.challengeId));
          const appended = newlyDetailed.filter(
            challenge => !existingIds.has(challenge.challengeId)
          );
          return [...filteredPrev, ...appended];
        });

        newlyDetailed.forEach(challenge => knownChallengeIdsRef.current.add(challenge.challengeId));
      }

      pendingIds.forEach(id => knownChallengeIdsRef.current.add(id));
    } catch (error) {
      console.error('❌ [App] Failed to load challenge details:', error);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    let closed = false;
    let retryTimer: number | undefined;

    const establishStream = () => {
      if (closed) {
        return;
      }

      try {
        const source = new EventSource(
          `${getApiBaseUrl()}/system/security/remote-sessions/stream`,
          { withCredentials: true }
        );

        challengeStreamRef.current = source;

        source.onmessage = event => {
          try {
            const payload = JSON.parse(event.data) as {
              summary?: RemoteSessionSummary;
            };
            if (payload?.summary) {
              void processChallengeSummary(payload.summary);
            }
          } catch (parseError) {
            console.error('❌ [App] Failed to parse remote session stream payload:', parseError);
          }
        };

        source.onerror = () => {
          source.close();
          challengeStreamRef.current = null;
          if (!closed) {
            retryTimer = window.setTimeout(establishStream, 5000);
          }
        };
      } catch (streamError) {
        console.error('❌ [App] Failed to open remote session stream:', streamError);
        if (!closed) {
          retryTimer = window.setTimeout(establishStream, 5000);
        }
      }
    };

    // Defer the stream initialization to not block initial render
    const streamInitTimer = setTimeout(establishStream, 2000); // Wait 2 seconds before starting stream

    return () => {
      closed = true;
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
      }
      if (streamInitTimer) {
        clearTimeout(streamInitTimer);
      }
      if (challengeStreamRef.current) {
        challengeStreamRef.current.close();
        challengeStreamRef.current = null;
      }
    };
  }, [processChallengeSummary]);

  useEffect(() => {
    if (!activeChallenge && challengeQueue.length > 0) {
      const nextChallenge = challengeQueue[0];
      setActiveChallenge(nextChallenge);
      activeChallengeIdRef.current = nextChallenge.challengeId;
    } else if (
      activeChallenge &&
      !challengeQueue.some(challenge => challenge.challengeId === activeChallenge.challengeId)
    ) {
      setActiveChallenge(null);
      activeChallengeIdRef.current = null;
    }
  }, [challengeQueue, activeChallenge]);

  const handleDismissChallenge = useCallback(() => {
    if (!activeChallenge) {
      return;
    }
    snoozedChallengeIdsRef.current.add(activeChallenge.challengeId);
    setChallengeQueue(prev =>
      prev.filter(challenge => challenge.challengeId !== activeChallenge.challengeId)
    );
    setActiveChallenge(null);
    activeChallengeIdRef.current = null;
  }, [activeChallenge]);

  const handleCancelChallenge = useCallback(async () => {
    if (!activeChallenge) {
      return;
    }
    try {
      await api.call({
        method: 'DELETE',
        path: `/system/security/remote-challenges/${encodeURIComponent(activeChallenge.challengeId)}`,
      });
    } catch (error) {
      console.error('❌ [App] Failed to cancel remote challenge:', error);
    } finally {
      snoozedChallengeIdsRef.current.delete(activeChallenge.challengeId);
      setChallengeQueue(prev =>
        prev.filter(challenge => challenge.challengeId !== activeChallenge.challengeId)
      );
      setActiveChallenge(null);
      activeChallengeIdRef.current = null;
    }
  }, [activeChallenge]);

  const handleCopyChallengeCode = useCallback(() => {
    const code = activeChallenge?.code?.trim();
    if (!code) {
      return;
    }

    try {
      void navigator.clipboard.writeText(code);
    } catch (error) {
      console.error('❌ [App] Failed to copy verification code:', error);
    }
  }, [activeChallenge]);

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
    handleSidebarClick('security-sessions');
  }, [handleSidebarClick]);

  const handleCancelNavigation = useCallback(() => {
    setPendingNavigationView(null);
  }, []);

  const handleCloseProviderSetup = useCallback(() => {
    setShowProviderSetupDialog(false);
  }, []);

  const handleCloseDependencySetup = useCallback(() => {
    setShowDependencySetupDialog(false);
  }, []);

  useEffect(() => {
    (window as any).openSetupStepper = (options?: { step?: SetupStepKey }) => {
      const target = options?.step ?? 'provider';
      if (target === 'provider') {
        setShowProviderSetupDialog(true);
      } else if (target === 'dependencies') {
        setShowDependencySetupDialog(true);
      }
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

    if (currentView === 'security-sessions') {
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
    runInVm && vmHealthStatus === 'unreachable' && currentView !== 'security-sessions';

  return (
    <>
      {/* Loading screen overlay with door opening transition */}
      {isLoadingScreenVisible && (
        <div
          className="fixed inset-0 z-[99999] pointer-events-none"
          style={{ perspective: '1500px', WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          {/* Left door panel */}
          <div
            className={`absolute inset-y-0 left-0 w-1/2 app-background text-slate-900 dark:text-slate-100 overflow-hidden transition-transform duration-700 ease-in-out ${
              isLoadingScreenFadingOut ? '' : ''
            }`}
            style={{
              transformOrigin: 'left center',
              transform: isLoadingScreenFadingOut ? 'rotateY(-95deg)' : 'rotateY(0deg)',
              backfaceVisibility: 'hidden',
            }}
          >
            {/* Ambient background layers - left half */}
            <div className="absolute inset-0 overflow-hidden pointer-events-none">
              <div className="absolute -top-36 left-1/2 h-[380px] w-[380px] rounded-full bg-sky-400/22 blur-[125px] dark:bg-cyan-500/20"></div>
              <div className="absolute bottom-[-170px] right-[-20%] h-[440px] w-[440px] rounded-full bg-blue-400/20 blur-[160px] dark:bg-blue-900/26"></div>
              <div className="absolute top-1/2 left-full -translate-y-1/2 h-[620px] w-[620px] rounded-full bg-sky-200/18 blur-[180px] dark:bg-slate-900/24"></div>
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(125,191,255,0.22),transparent_60%),radial-gradient(circle_at_bottom_right,rgba(118,199,255,0.22),transparent_60%)] opacity-82 dark:bg-[radial-gradient(circle_at_top_left,rgba(59,130,246,0.18),transparent_60%),radial-gradient(circle_at_bottom_right,rgba(14,165,233,0.18),transparent_60%)]"></div>
              <div className="absolute inset-0 bg-[linear-gradient(rgba(109,136,189,0.07)_1px,transparent_1px),linear-gradient(90deg,rgba(109,136,189,0.07)_1px,transparent_1px)] bg-[size:140px_140px] opacity-24 dark:bg-[linear-gradient(rgba(79,109,179,0.08)_1px,transparent_1px),linear-gradient(90deg,rgba(79,109,179,0.08)_1px,transparent_1px)]"></div>
            </div>
            {/* Door edge highlight */}
            <div className="absolute inset-y-0 right-0 w-[2px] bg-gradient-to-b from-white/20 via-white/40 to-white/20 dark:from-blue-400/20 dark:via-blue-400/40 dark:to-blue-400/20"></div>
          </div>

          {/* Right door panel */}
          <div
            className={`absolute inset-y-0 right-0 w-1/2 app-background text-slate-900 dark:text-slate-100 overflow-hidden transition-transform duration-700 ease-in-out`}
            style={{
              transformOrigin: 'right center',
              transform: isLoadingScreenFadingOut ? 'rotateY(95deg)' : 'rotateY(0deg)',
              backfaceVisibility: 'hidden',
            }}
          >
            {/* Ambient background layers - right half */}
            <div className="absolute inset-0 overflow-hidden pointer-events-none">
              <div className="absolute -top-36 right-1/2 h-[380px] w-[380px] rounded-full bg-sky-400/22 blur-[125px] dark:bg-cyan-500/20"></div>
              <div className="absolute bottom-[-170px] left-[-20%] h-[440px] w-[440px] rounded-full bg-blue-400/20 blur-[160px] dark:bg-blue-900/26"></div>
              <div className="absolute top-1/2 right-full -translate-y-1/2 h-[620px] w-[620px] rounded-full bg-sky-200/18 blur-[180px] dark:bg-slate-900/24"></div>
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(125,191,255,0.22),transparent_60%),radial-gradient(circle_at_bottom_left,rgba(118,199,255,0.22),transparent_60%)] opacity-82 dark:bg-[radial-gradient(circle_at_top_right,rgba(59,130,246,0.18),transparent_60%),radial-gradient(circle_at_bottom_left,rgba(14,165,233,0.18),transparent_60%)]"></div>
              <div className="absolute inset-0 bg-[linear-gradient(rgba(109,136,189,0.07)_1px,transparent_1px),linear-gradient(90deg,rgba(109,136,189,0.07)_1px,transparent_1px)] bg-[size:140px_140px] opacity-24 dark:bg-[linear-gradient(rgba(79,109,179,0.08)_1px,transparent_1px),linear-gradient(90deg,rgba(79,109,179,0.08)_1px,transparent_1px)]"></div>
            </div>
            {/* Door edge highlight */}
            <div className="absolute inset-y-0 left-0 w-[2px] bg-gradient-to-b from-white/20 via-white/40 to-white/20 dark:from-blue-400/20 dark:via-blue-400/40 dark:to-blue-400/20"></div>
          </div>

          {/* Loading content - centered, fades out as doors open */}
          <div
            className={`absolute inset-0 flex items-center justify-center transition-opacity duration-300 ease-out ${
              isLoadingScreenFadingOut ? 'opacity-0' : 'opacity-100'
            }`}
          >
            <div className="relative z-10 flex flex-col items-center gap-6">
              {/* App logo */}
              <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-blue-500 to-cyan-400 shadow-lg shadow-blue-500/30 flex items-center justify-center">
                <img
                  src={getAssetPath('logo.png')}
                  alt="Aglit AI"
                  className="h-9 w-9 brightness-0 invert"
                />
              </div>

              {/* Loading text */}
              <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
                Starting Aglit AI...
              </p>

              {/* Animated progress bar */}
              <div className="w-48 h-1 bg-slate-200/60 dark:bg-slate-700/60 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-blue-500 via-cyan-400 to-blue-500 rounded-full"
                  style={{
                    backgroundSize: '200% 100%',
                    animation:
                      'startup-progress 2.5s ease-out forwards, startup-shimmer 1.5s ease-in-out infinite',
                  }}
                />
              </div>
            </div>
          </div>

          {/* Inline keyframes for the progress animation */}
          <style>{`
            @keyframes startup-progress {
              0% { width: 0%; }
              60% { width: 65%; }
              80% { width: 85%; }
              100% { width: 95%; }
            }
            @keyframes startup-shimmer {
              0%, 100% { background-position: 200% 0; }
              50% { background-position: -200% 0; }
            }
          `}</style>
        </div>
      )}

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
                                Please ensure your VM is running. Switching back to{' '}
                                <span className="font-medium">This Computer</span> from Security
                                settings is temporarily disabled while we stabilize desktop
                                streaming.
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
                              Open Security Sessions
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
                    {currentView === 'security-sessions' && (
                      <div className="absolute inset-0 animate-page-transition">
                        <SecuritySessionsPage />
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

        {initialSetupChecked && showProviderSetupDialog && (
          <ProviderSetupDialog
            isOpen={showProviderSetupDialog}
            onClose={handleCloseProviderSetup}
          />
        )}

        {initialSetupChecked && showDependencySetupDialog && (
          <DependencySetupDialog
            isOpen={showDependencySetupDialog}
            onClose={handleCloseDependencySetup}
            onComplete={handleCloseDependencySetup}
          />
        )}

        <Dialog
          isOpen={Boolean(activeChallenge && activeChallenge.code)}
          onClose={handleDismissChallenge}
          title="Approve remote device"
          maxWidth="sm"
        >
          {activeChallenge ? (
            <div className="space-y-6">
              <p className="text-sm text-blue-100/80 leading-relaxed">
                Enter this code on{' '}
                <span className="font-semibold text-blue-50">
                  {activeChallenge.deviceLabel || 'the remote device'}
                </span>{' '}
                to approve Anywhere Access.
              </p>
              <div className="flex items-center gap-3">
                <div className="flex-1 rounded-2xl border border-blue-500/40 bg-slate-950/80 px-4 py-4 text-center text-4xl font-semibold tracking-[0.45em] text-blue-100">
                  {activeChallenge.code ?? '------'}
                </div>
                <button
                  type="button"
                  onClick={handleCopyChallengeCode}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-blue-400/40 bg-slate-900/70 text-blue-100 transition hover:border-blue-300 hover:text-white"
                  title="Copy code"
                >
                  <Copy className="h-4 w-4" />
                </button>
              </div>
              <div className="space-y-1 text-xs text-blue-200/70">
                <p>
                  User email:{' '}
                  <span className="font-medium text-blue-50">{activeChallenge.userEmail}</span>
                </p>
                <p>
                  Device:{' '}
                  <span className="font-medium text-blue-50">
                    {activeChallenge.deviceLabel || 'Unnamed device'}
                  </span>
                </p>
                {activeChallenge.userAgentSummary ? (
                  <p>
                    Client:{' '}
                    <span className="font-medium text-blue-50">
                      {activeChallenge.userAgentSummary}
                    </span>
                  </p>
                ) : null}
              </div>
              <div className="flex justify-between gap-3 pt-4 border-t border-blue-400/20">
                <button
                  type="button"
                  onClick={handleDismissChallenge}
                  className="inline-flex items-center justify-center rounded-full border border-slate-600/60 px-4 py-2 text-xs font-medium text-blue-100 transition hover:bg-slate-800/70"
                >
                  Hide
                </button>
                <button
                  type="button"
                  onClick={handleCancelChallenge}
                  className="inline-flex items-center justify-center rounded-full border border-red-500/40 bg-red-500/10 px-4 py-2 text-xs font-semibold text-red-100 transition hover:border-red-400/60 hover:bg-red-500/20"
                >
                  Cancel code
                </button>
              </div>
            </div>
          ) : null}
        </Dialog>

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
    </>
  );
}

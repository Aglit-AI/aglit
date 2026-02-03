import { useTypedTranslation } from '@/i18n';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  AVATAR_MODELS,
  P1DesktopInput,
  ROOT_AGENT_AVATAR_ID,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
} from '@aglit-ai/types';
import { Copy, Eye } from 'lucide-react';

// Load debug tools
import analyticsService from './analytics';
import { typedApi } from './api/desktop-api';
import { ConfirmDialog, Dialog } from './components/Dialog';
import { ErrorToastContainer } from './components/ErrorToast';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastNotification';
import { UpdateDialogContainer } from './components/UpdateDialog';
import { preloadVRM } from './components/chat/voice';
import { GeminiAutoSetupDialog } from './components/setup/GeminiAutoSetupDialog';
import {
  ProviderSetupDialog,
  VisionProviderSetupDialog,
} from './components/setup/ProviderSetupDialog';
import { getApiBaseUrl } from './config/api';
import { useActiveSessionsStream } from './hooks/useActiveSessionsStream';
import { useAuth } from './hooks/useAuth';
import { useAutoUpdater } from './hooks/useAutoUpdater';
import { useConsoleErrorToast } from './hooks/useConsoleErrorToast';
import { createConversationPipeline } from './hooks/useConversationPipeline';
import { useToastStore } from './hooks/useToast';
import executeTool from './hooks/useToolsAPI';
import { useSubscriptionSync } from './hooks/useUser';
import { HomePage } from './pages/HomePage';
import { AgentsPage } from './pages/agent/AgentsPage';
import { WakeWordUpsellDialog } from './pages/agent/components/shared/WakeWordUpsellDialog';
import { AppsPage } from './pages/apps/AppsPage';
import { BrowserPage } from './pages/browser/BrowserPage';
import { ContainersPage } from './pages/containers/ContainersPage';
import { DevicesPage } from './pages/devices/DevicesPage';
import { DevicesPrintersPage } from './pages/devices/DevicesPrintersPage';
import { DevicesSmartHomePage } from './pages/devices/DevicesSmartHomePage';
import { SecuritySessionsPage } from './pages/security/SecuritySessionsPage';
import { TasksPage } from './pages/task/TasksPage';
import { BuiltInToolsPage, CustomToolsPage, McpToolsPage } from './pages/tools/ToolsCategoryPage';
import { useAgentStore } from './stores/agentStore';
import { View, usePageStore } from './stores/pageStore';
import { useProviderSettingsStore as providerSettingsStore } from './stores/providerSettingsStore';
import { useSettingsStore } from './stores/settingsStore';
import { useTvStore } from './stores/tvStore';
import { useUnsavedChangesStore } from './stores/unsavedChangesStore';
import { useVoiceServiceStore } from './stores/voiceServiceStore';
import { getAssetPath } from './utils/assets';
import './utils/debugHelpers';
import {
  getDefaultModelForProvider,
  getDefaultVisionModelForProvider,
  providerSupportsVision,
} from './utils/providerSettings';
import { type SetupStepKey, fetchProviderSetupStatus } from './utils/setupChecks';
import { copyToClipboard } from './utils/urlUtils';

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

type PendingOverlayMessage = {
  text: string;
  agentId?: string;
  sessionId?: string | null;
  enqueuedAt: number;
};

const MAX_PENDING_OVERLAY_MESSAGES = 25;

const PROACTIVE_TYPING_DELAY_MS = 2500;
const PROACTIVE_CAPTURE_COOLDOWN_MS = 600;
const PROACTIVE_AGENT_PROMPT_STORAGE_KEY = 'AGLIT_PROACTIVE_AGENT_PROMPT_DISMISSED';
const CHROME_EXTENSION_USER_SCRIPTS_STORAGE_KEY =
  'AGLIT_CHROME_EXTENSION_USER_SCRIPTS_HINT_DISMISSED';
const CHROME_EXTENSION_RELOAD_STORAGE_KEY = 'AGLIT_CHROME_EXTENSION_RELOAD_HINT_VERSION';
const CHROME_EXTENSION_STORE_URL =
  'https://chromewebstore.google.com/detail/aglit-ai/bbobmchijgohbkajmidhccpdgmdfinno';
const CHROME_EXTENSION_STORE_ID = 'bbobmchijgohbkajmidhccpdgmdfinno';

const compareVersionStrings = (a?: string | null, b?: string | null): number => {
  if (!a || !b) {
    return 0;
  }
  const aParts = a.split('.').map(part => Number(part));
  const bParts = b.split('.').map(part => Number(part));
  const length = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < length; i += 1) {
    const aValue = Number.isFinite(aParts[i]) ? aParts[i] : 0;
    const bValue = Number.isFinite(bParts[i]) ? bParts[i] : 0;
    if (aValue !== bValue) {
      return aValue > bValue ? 1 : -1;
    }
  }
  return 0;
};

// Window typings are declared in src/electron.d.ts
// Aglit AI - AI-powered workspace with modern design and chat functionality
export default function App() {
  const { t } = useTypedTranslation();
  const currentView = usePageStore(state => state.currentView);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const trafficLightRef = useRef<HTMLDivElement>(null);
  const loadTvs = useTvStore(state => state.loadTvs);

  // Set platform CSS class on <html> for platform-specific styling (e.g., title bar padding)
  useEffect(() => {
    const platform = (window as any).electronAPI?.platform;
    if (platform) {
      document.documentElement.classList.add(`platform-${platform}`);
    }
  }, []);

  const hasUnsavedChanges = useUnsavedChangesStore(state => state.hasUnsavedChanges());
  const unsavedChangesMessage = useUnsavedChangesStore(state => state.getWarningMessage());
  const [pendingNavigationView, setPendingNavigationView] = useState<View | null>(null);

  const resolveViewPath = useCallback((view: View) => {
    switch (view) {
      case 'agents':
        return '/agents';
      case 'tasks':
        return '/tasks';
      case 'tools-builtin':
        return '/tools/browser';
      case 'tools-custom':
        return '/tools/shell';
      case 'tools-mcp':
        return '/tools/mcps';
      case 'security-sessions':
        return '/security/sessions';
      case 'apps':
        return '/apps';
      case 'browser':
        return '/browser';
      case 'container':
        return '/containers';
      case 'chat':
        return '/chat';
      case 'settings':
        return '/settings';
      default:
        return '/home';
    }
  }, []);

  useEffect(() => {
    const path = resolveViewPath(currentView);
    analyticsService.trackPageView(path);
  }, [currentView, resolveViewPath]);

  // Guided setup stepper
  const [showProviderSetupDialog, setShowProviderSetupDialog] = useState(false);
  const [initialSetupChecked, setInitialSetupChecked] = useState(false);
  const [skipSetupFlag, setSkipSetupFlag] = useState(() => resolveSkipSetupFlag());
  const dependencyInstallTriggeredRef = useRef(false);
  const [showVisionProviderSetupDialog, setShowVisionProviderSetupDialog] = useState(false);
  const [showGeminiAutoSetupDialog, setShowGeminiAutoSetupDialog] = useState(false);
  const geminiAutoSetupTriggeredRef = useRef(false);

  // Chrome JavaScript from Apple Events setup
  const [showChromeJsSetupDialog, setShowChromeJsSetupDialog] = useState(false);
  const [chromeJsPolling, setChromeJsPolling] = useState(false);
  const chromeJsCheckDoneRef = useRef(false);
  const chromeJsPollingRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Wake word upsell dialog
  const [showWakeWordUpsellDialog, setShowWakeWordUpsellDialog] = useState(false);
  const wakeWordCheckDoneRef = useRef(false);
  const [showProactiveAgentPrompt, setShowProactiveAgentPrompt] = useState(false);
  const proactiveAgentPromptDoneRef = useRef(false);

  // Chrome extension setup
  const [showChromeExtensionSetupDialog, setShowChromeExtensionSetupDialog] = useState(false);
  const [showChromeExtensionStoreDialog, setShowChromeExtensionStoreDialog] = useState(false);
  const [showChromeExtensionReconnectDialog, setShowChromeExtensionReconnectDialog] =
    useState(false);
  const [showChromeExtensionReloadDialog, setShowChromeExtensionReloadDialog] = useState(false);
  const [forceChromeExtensionSetup, setForceChromeExtensionSetup] = useState(false);
  const [chromeExtensionSetupStep, setChromeExtensionSetupStep] = useState(0);
  const [chromeExtensionReloadStep, setChromeExtensionReloadStep] = useState(0);
  const chromeExtensionSetupPillsRef = useRef<HTMLDivElement | null>(null);
  const chromeExtensionReloadPillsRef = useRef<HTMLDivElement | null>(null);
  const [enterpriseChromeExtensionSetupStep, setEnterpriseChromeExtensionSetupStep] = useState(0);
  const enterpriseChromeExtensionSetupPillsRef = useRef<HTMLDivElement | null>(null);
  const [chromeExtensionDownloadBusy, setChromeExtensionDownloadBusy] = useState(false);
  const [chromeExtensionStatus, setChromeExtensionStatus] = useState<any | null>(null);
  const chromeExtensionCheckDoneRef = useRef(false);
  const chromeExtensionStatusInFlightRef = useRef(false);
  const chromeExtensionBundleVersionRef = useRef<string | null>(null);
  const chromeExtensionConnectionStateRef = useRef<boolean | null>(null);
  const chromeExtensionAutoRetryAtRef = useRef<number>(0);
  const chromeExtensionDisconnectedAtRef = useRef<number | null>(null);
  const proactiveCaptureInFlightRef = useRef(false);
  const proactivePendingActionRef = useRef<'click' | 'type' | 'scroll' | null>(null);
  const proactiveLastCaptureRef = useRef(0);
  const proactiveTypingTimeoutRef = useRef<number | null>(null);
  const platformRaw = (window as any)?.electronAPI?.platform;
  const platformHint =
    platformRaw ?? window.navigator?.platform ?? window.navigator?.userAgent ?? '';
  const platformLower = String(platformHint).toLowerCase();
  const isWindows =
    typeof platformRaw === 'string'
      ? platformRaw === 'win32'
      : platformLower.startsWith('win') || platformLower.includes('windows');

  // Authentication state
  const { isAuthenticated, isAuthResolved } = useAuth();
  // Don't block on auth resolution - show the app immediately after setup check
  // Auth will resolve in the background and update the UI accordingly
  const isBootstrapping = !initialSetupChecked;

  // Hide HTML splash when app is ready (APIs loaded)
  useEffect(() => {
    if (!isBootstrapping) {
      const splash = document.getElementById('initial-startup-screen');
      if (splash) {
        splash.classList.add('startup-hidden');
        setTimeout(() => splash.remove(), 600);
      }
    }
  }, [isBootstrapping]);

  useEffect(() => {
    void loadTvs({ includePackages: false, includeMdns: true, mdnsTimeoutMs: 600 });
  }, [loadTvs]);

  // Clean up Chrome JS polling on unmount
  useEffect(() => {
    return () => {
      if (chromeJsPollingRef.current) {
        clearInterval(chromeJsPollingRef.current);
      }
    };
  }, []);

  const primeGeminiProviderDefaults = useCallback(async () => {
    await typedApi.put('/system/user-settings', {
      providerSettings: {
        chatProvider: 'gemini',
        chatModel: getDefaultModelForProvider('gemini') ?? '',
        visionProvider: 'gemini',
        visionModel: getDefaultVisionModelForProvider('gemini') ?? '',
      },
    });
  }, []);

  // Console error toast notifications
  const { errors, removeError } = useConsoleErrorToast();

  // Toast notifications
  const { toasts, removeToast, addToast } = useToastStore();

  // Auto-updater notifications
  const {
    notifications: updateNotifications,
    removeNotification: removeUpdateNotification,
    downloadUpdate,
    installUpdate,
  } = useAutoUpdater();

  const [challengeQueue, setChallengeQueue] = useState<RemoteTwoFactorChallenge[]>([]);
  const [activeChallenge, setActiveChallenge] = useState<RemoteTwoFactorChallenge | null>(null);
  const knownChallengeIdsRef = useRef<Set<string>>(new Set());
  const snoozedChallengeIdsRef = useRef<Set<string>>(new Set());
  const activeChallengeIdRef = useRef<string | null>(null);
  const challengeStreamRef = useRef<EventSource | null>(null);

  // Stream active sessions from backend
  // Desktop: enable once auth resolves (login not required for local use)
  // Remote: require authentication
  const isDesktop = typeof window !== 'undefined' && Boolean((window as any).electronAPI);
  const isOverlayWindow =
    typeof window !== 'undefined' && Boolean((window as any).avatarOverlayAPI);
  const interactiveLearningEnabled = providerSettingsStore(
    state => state.interactiveLearningEnabled
  );
  const proactiveUILearningEnabled = providerSettingsStore(
    state => state.proactiveUILearningEnabled
  );
  const proactiveAgentModeEnabled = providerSettingsStore(state => state.proactiveAgentModeEnabled);
  const showEnterpriseExtensionSetup = providerSettingsStore(
    state => state.showEnterpriseExtensionSetup
  );
  const setShowEnterpriseExtensionSetup = providerSettingsStore(
    state => state.setShowEnterpriseExtensionSetup
  );
  const setWakeWordSummonEnabled = providerSettingsStore(state => state.setWakeWordSummonEnabled);
  const setProactiveAgentModeEnabled = providerSettingsStore(
    state => state.setProactiveAgentModeEnabled
  );
  useActiveSessionsStream(isDesktop ? isAuthResolved : isAuthenticated && isAuthResolved);

  // Subscription sync
  const { syncNow } = useSubscriptionSync();

  const setPendingAgentImport = usePageStore(state => state.setPendingAgentImport);

  useEffect(() => {
    if (!isDesktop || !window.electronAPI?.invoke) return;
    if (!interactiveLearningEnabled) {
      void window.electronAPI.invoke('interactive-learning:close', {});
    }
  }, [interactiveLearningEnabled, isDesktop]);

  useEffect(() => {
    if (!isDesktop || !window.electronAPI?.invoke) return;
    if (!proactiveUILearningEnabled) {
      void window.electronAPI.invoke('proactive-learning:close', {});
    }
  }, [proactiveUILearningEnabled, isDesktop]);

  useEffect(() => {
    if (!isDesktop || !window.electronAPI?.invoke) return;
    if (!proactiveUILearningEnabled || isOverlayWindow) return;

    let cancelled = false;
    type FrontmostInfo = {
      appId: string;
      windowId?: string;
      ownerName?: string;
      title?: string;
      capturedAt: number;
    };
    const lastFrontmostRef = { current: null as FrontmostInfo | null };

    const shouldCaptureTyping = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return false;
      if (event.key.length === 1) return true;
      return event.key === 'Enter' || event.key === 'Backspace' || event.key === 'Delete';
    };

    const triggerCapture = async (
      action: 'click' | 'type' | 'scroll',
      frontmostOverride?: FrontmostInfo | null
    ) => {
      if (cancelled) return;
      if (proactiveCaptureInFlightRef.current) {
        proactivePendingActionRef.current = action;
        return;
      }
      const now = Date.now();
      if (now - proactiveLastCaptureRef.current < PROACTIVE_CAPTURE_COOLDOWN_MS) {
        proactivePendingActionRef.current = action;
        return;
      }

      proactiveCaptureInFlightRef.current = true;
      proactiveLastCaptureRef.current = now;

      try {
        console.log(`[ProactiveLearning] Capture triggered (${action})`);
        const actionContextPromise = (async () => {
          const fallbackFrontmost =
            frontmostOverride && now - frontmostOverride.capturedAt < 5000
              ? frontmostOverride
              : null;
          const frontmostPromise = window.electronAPI?.invoke
            ? window.electronAPI.invoke('proactive-learning:get-frontmost-window')
            : Promise.resolve(null);
          const cursorPromise =
            action === 'click'
              ? executeTool({
                  toolName: 'p1_desktop',
                  args: { action: 'get_cursor_position' },
                  sessionId: 'proactive-learning',
                  x_aglit_ai_tool_reason: 'UI: Capture cursor position for proactive action',
                })
              : Promise.resolve(null);

          const [frontmostResult, cursorResult] = await Promise.all([
            frontmostPromise,
            cursorPromise,
          ]);

          const frontmostData =
            fallbackFrontmost ??
            (frontmostResult && typeof frontmostResult === 'object' && frontmostResult.success
              ? frontmostResult.data
              : null);
          const cursorData =
            cursorResult && cursorResult.success && cursorResult.data ? cursorResult.data : null;

          return {
            frontmost: frontmostData
              ? {
                  appId: frontmostData.appId,
                  windowId: frontmostData.windowId,
                  ownerName: frontmostData.ownerName,
                  title: frontmostData.title,
                }
              : undefined,
            cursor:
              cursorData && typeof cursorData.x === 'number' && typeof cursorData.y === 'number'
                ? { x: cursorData.x, y: cursorData.y }
                : undefined,
          };
        })();
        const target = { appId: 'desktop', captureTarget: 'desktop' } as const;
        const args: P1DesktopInput = { action: 'view', appId: target.appId };
        const capturePromise = executeTool({
          toolName: 'p1_desktop',
          args,
          sessionId: 'proactive-learning',
          x_aglit_ai_tool_reason: `UI: Capture ${target.captureTarget} view after ${action} action`,
        });
        const timeoutPromise = new Promise<never>((_, reject) => {
          window.setTimeout(() => reject(new Error('Capture timeout')), 15000);
        });
        const [result, actionContext] = await Promise.all([
          Promise.race([capturePromise, timeoutPromise]),
          actionContextPromise,
        ]);

        if (!cancelled && result.success && result.data) {
          const payload =
            result.data && typeof result.data === 'object'
              ? {
                  ...(result.data as unknown as Record<string, unknown>),
                  captureTarget: target.captureTarget,
                  captureAppId: target.appId,
                  captureWindowId: undefined,
                  actionContext,
                }
              : result.data;
          await window.electronAPI?.invoke?.('proactive-learning:record-frame', {
            action,
            timestamp: now,
            payload,
          });
        } else if (!cancelled) {
          console.warn('[ProactiveLearning] Capture returned no data:', result);
        }
      } catch (error) {
        console.warn('[ProactiveLearning] Failed to capture desktop state:', error);
      } finally {
        proactiveCaptureInFlightRef.current = false;
        if (proactivePendingActionRef.current) {
          const pending = proactivePendingActionRef.current;
          proactivePendingActionRef.current = null;
          void triggerCapture(pending);
        }
      }
    };

    const handleClick = () => {
      if (window.electronAPI?.invoke) {
        void window.electronAPI
          .invoke('proactive-learning:get-frontmost-window')
          .then(response => {
            if (response?.success && response.data?.appId) {
              lastFrontmostRef.current = {
                appId: response.data.appId,
                windowId: response.data.windowId,
                ownerName: response.data.ownerName,
                title: response.data.title,
                capturedAt: Date.now(),
              };
            }
          })
          .finally(() => {
            void triggerCapture('click', lastFrontmostRef.current);
          });
        return;
      }
      void triggerCapture('click');
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!shouldCaptureTyping(event)) return;
      if (window.electronAPI?.invoke) {
        void window.electronAPI.invoke('proactive-learning:get-frontmost-window').then(response => {
          if (response?.success && response.data?.appId) {
            lastFrontmostRef.current = {
              appId: response.data.appId,
              windowId: response.data.windowId,
              ownerName: response.data.ownerName,
              title: response.data.title,
              capturedAt: Date.now(),
            };
          }
        });
      }
      if (proactiveTypingTimeoutRef.current) {
        window.clearTimeout(proactiveTypingTimeoutRef.current);
      }
      proactiveTypingTimeoutRef.current = window.setTimeout(() => {
        proactiveTypingTimeoutRef.current = null;
        void triggerCapture('type', lastFrontmostRef.current);
      }, PROACTIVE_TYPING_DELAY_MS);
    };

    const handleUserActivity = (payload?: { type?: string; inputType?: string }) => {
      const rawType =
        typeof payload === 'string' ? payload : (payload?.inputType ?? payload?.type ?? '');
      const normalized = String(rawType).toLowerCase();
      if (!normalized || normalized === 'unknown' || normalized === 'idle') {
        if (proactiveTypingTimeoutRef.current) {
          window.clearTimeout(proactiveTypingTimeoutRef.current);
        }
        proactiveTypingTimeoutRef.current = window.setTimeout(() => {
          proactiveTypingTimeoutRef.current = null;
          void triggerCapture('type', lastFrontmostRef.current);
        }, PROACTIVE_TYPING_DELAY_MS);
        return;
      }
      if (normalized.includes('scroll')) {
        void triggerCapture('scroll', lastFrontmostRef.current);
        return;
      }
      if (normalized.includes('key')) {
        if (proactiveTypingTimeoutRef.current) {
          window.clearTimeout(proactiveTypingTimeoutRef.current);
        }
        proactiveTypingTimeoutRef.current = window.setTimeout(() => {
          proactiveTypingTimeoutRef.current = null;
          void triggerCapture('type', lastFrontmostRef.current);
        }, PROACTIVE_TYPING_DELAY_MS);
        return;
      }
      if (normalized.includes('mouse') || normalized.includes('click')) {
        void triggerCapture('click', lastFrontmostRef.current);
      }
    };

    const electronAPI = window.electronAPI;
    electronAPI?.on?.('proactive-learning:user-activity', handleUserActivity);
    document.addEventListener('click', handleClick, true);
    document.addEventListener('keydown', handleKeyDown, true);

    return () => {
      cancelled = true;
      electronAPI?.removeListener?.('proactive-learning:user-activity', handleUserActivity);
      document.removeEventListener('click', handleClick, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      if (proactiveTypingTimeoutRef.current) {
        window.clearTimeout(proactiveTypingTimeoutRef.current);
        proactiveTypingTimeoutRef.current = null;
      }
    };
  }, [isDesktop, proactiveUILearningEnabled, isOverlayWindow]);

  // Handle agent import deep links (aglit-ai://agents/{agentId})
  useEffect(() => {
    if (!isDesktop) return;

    const electronAPI = (window as any).electronAPI;
    if (!electronAPI?.onAgentImport) return;

    const cleanup = electronAPI.onAgentImport((data: { agentId: string }) => {
      console.log('🤖 [App] Agent import deep link received:', data);
      // Store the pending import and navigate to agents page
      setPendingAgentImport(data);
      setCurrentView('agents');
    });

    return cleanup;
  }, [isDesktop, setPendingAgentImport, setCurrentView]);

  useEffect(() => {
    if (!isDesktop) return;
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI?.onOpenSettings) return;
    const cleanup = electronAPI.onOpenSettings((data: { tab?: string }) => {
      useSettingsStore.getState().openSettings(data?.tab as any);
    });
    return cleanup;
  }, [isDesktop]);

  // Handle voice commands from overlay windows
  // Overlay sends start/stop commands via IPC, main window controls the WebSocket
  // and forwards voice events back to overlay via IPC
  const overlaySubscriptionRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    console.log('🎤 [App] Voice command effect running:', { isDesktop, isOverlayWindow });
    if (!isDesktop || isOverlayWindow) {
      console.log('🎤 [App] Skipping voice command listener setup');
      return;
    }

    const electronAPI = (
      window as {
        electronAPI?: {
          avatarMode?: {
            onVoiceCommand?: (
              callback: (data: {
                sessionId?: string | null;
                agentId?: string;
                command: 'start' | 'stop';
                summonedViaWakeWord?: boolean;
              }) => void
            ) => () => void;
          };
        };
      }
    ).electronAPI;

    if (!electronAPI?.avatarMode?.onVoiceCommand) {
      console.log('🎤 [App] electronAPI.avatarMode.onVoiceCommand not available');
      return;
    }

    console.log('🎤 [App] Setting up voice command listener');
    const cleanup = electronAPI.avatarMode.onVoiceCommand(async data => {
      console.log('🎤 [App] Voice command from overlay:', data);
      try {
        const voiceService = useVoiceServiceStore.getState();

        if (data.command === 'start') {
          if (!data.agentId || !data.sessionId) {
            console.warn('🎤 [App] Missing agentId or sessionId in voice command');
            return;
          }

          console.log('🎤 [App] Starting voice capture for overlay session:', data.sessionId);

          // Look up agent details for subscription
          const agent = useAgentStore.getState().agents.find(a => a.id === data.agentId);

          // Subscribe to ensure config is sent to backend
          // This creates a "proxy" subscription that routes events to overlay via IPC forwarding
          if (overlaySubscriptionRef.current) {
            overlaySubscriptionRef.current();
          }
          overlaySubscriptionRef.current = voiceService.subscribe({
            agentId: data.agentId,
            sessionId: data.sessionId,
            agentName: agent?.name ?? data.agentId,
            wakeWords: agent?.wakeWords ?? [],
            serverLoop: true, // Overlay typically uses server loop for voice mode
            summonedViaWakeWord: data.summonedViaWakeWord === true,
            ttsVoice: agent?.providerSettings?.ttsVoice ?? null,
            ttsSpeed: agent?.providerSettings?.ttsSpeed ?? null,
            // Callbacks are no-ops since events are forwarded to overlay via IPC
            onTranscription: () => {},
            onEvent: () => {},
            onTTSAudio: () => {},
          });

          // Set active agent and start capture
          voiceService.setActiveAgent(data.agentId, data.sessionId);
          console.log('🎤 [App] Calling voiceService.startCapture()');
          await voiceService.startCapture();
          console.log('🎤 [App] startCapture completed');
        } else {
          // Stop capture and clean up subscription
          voiceService.stopCapture();
          voiceService.clearActiveAgent(); // Clear so WakeWordSummonListener can resume capture
          if (overlaySubscriptionRef.current) {
            overlaySubscriptionRef.current();
            overlaySubscriptionRef.current = null;
          }
        }
      } catch (err) {
        console.error('🎤 [App] Error handling voice command:', err);
      }
    });

    return () => {
      cleanup();
      // Clean up subscription on unmount
      if (overlaySubscriptionRef.current) {
        overlaySubscriptionRef.current();
        overlaySubscriptionRef.current = null;
      }
      // Also clear active agent on unmount
      useVoiceServiceStore.getState().clearActiveAgent();
    };
  }, [isDesktop, isOverlayWindow]);

  const overlayPendingMessagesRef = useRef<PendingOverlayMessage[]>([]);
  const activeVoiceAgentId = useVoiceServiceStore(state => state.activeAgentId);
  const activeSessionId = useVoiceServiceStore(state => state.activeSessionId);
  const voiceSubscriptionCount = useVoiceServiceStore(state => state.subscriptions.size);

  const resolveOverlayMessageRoute = useCallback(
    (dataAgentId?: string, dataSessionId?: string | null) => {
      const voiceService = useVoiceServiceStore.getState();
      const subscriptions = Array.from(voiceService.subscriptions.values());
      const fallbackSub =
        subscriptions.find(sub => sub.serverLoop) ?? subscriptions[0] ?? undefined;
      const agentId = dataAgentId ?? voiceService.activeAgentId ?? fallbackSub?.agentId;
      const sessionId = dataSessionId ?? voiceService.activeSessionId ?? fallbackSub?.sessionId;

      if (!agentId || !sessionId) {
        return null;
      }

      return { agentId, sessionId };
    },
    []
  );

  const queueOverlayMessage = useCallback((pending: PendingOverlayMessage) => {
    const queue = overlayPendingMessagesRef.current;
    const last = queue[queue.length - 1];
    if (last && last.text === pending.text && pending.enqueuedAt - last.enqueuedAt < 1000) {
      return;
    }
    const nextQueue = [...queue, pending];
    if (nextQueue.length > MAX_PENDING_OVERLAY_MESSAGES) {
      nextQueue.splice(0, nextQueue.length - MAX_PENDING_OVERLAY_MESSAGES);
    }
    overlayPendingMessagesRef.current = nextQueue;
    console.warn('🎤 [App] Queued overlay message (awaiting session)', {
      text: pending.text,
      agentId: pending.agentId,
      sessionId: pending.sessionId,
      queueSize: nextQueue.length,
    });
  }, []);

  // Listen for user messages from overlay windows and forward to voice WebSocket
  const overlayMessagePipeline = useMemo(
    () =>
      createConversationPipeline({
        isEnabled: () => true,
        getSessionId: async sessionIdOverride => sessionIdOverride ?? null,
        sendText: (text, { sessionId, agentId }) => {
          if (!agentId) {
            console.warn('[OverlayConversationPipeline] Missing agentId for dispatch');
            return;
          }
          const voiceService = useVoiceServiceStore.getState();
          voiceService.sendTextMessage(text, agentId, sessionId);
        },
        logPrefix: 'OverlayConversationPipeline',
      }),
    []
  );

  const flushOverlayMessageQueue = useCallback(async () => {
    const pendingQueue = overlayPendingMessagesRef.current;
    if (pendingQueue.length === 0) {
      return;
    }
    console.log('🎤 [App] Flushing overlay message queue', { count: pendingQueue.length });
    const remaining: PendingOverlayMessage[] = [];

    for (const pending of pendingQueue) {
      const route = resolveOverlayMessageRoute(pending.agentId, pending.sessionId);
      if (!route) {
        remaining.push(pending);
        continue;
      }
      console.log('🎤 [App] Sending queued overlay message', {
        text: pending.text,
        agentId: route.agentId,
        sessionId: route.sessionId,
      });
      await overlayMessagePipeline.sendUserText(pending.text, {
        source: 'overlay-user-message-queued',
        sessionId: route.sessionId,
        agentId: route.agentId,
      });
    }

    overlayPendingMessagesRef.current = remaining;
    if (remaining.length > 0) {
      console.warn('🎤 [App] Overlay message queue still pending', {
        count: remaining.length,
      });
    }
  }, [overlayMessagePipeline, resolveOverlayMessageRoute]);

  useEffect(() => {
    void flushOverlayMessageQueue();
  }, [flushOverlayMessageQueue, activeVoiceAgentId, activeSessionId, voiceSubscriptionCount]);

  // Listen for user messages from overlay windows and forward to voice WebSocket
  useEffect(() => {
    if (!isDesktop || isOverlayWindow) {
      return;
    }

    const electronAPI = (
      window as {
        electronAPI?: {
          avatarMode?: {
            onUserMessage?: (
              callback: (data: {
                sessionId?: string | null;
                agentId?: string;
                message: string;
              }) => void
            ) => () => void;
          };
        };
      }
    ).electronAPI;

    if (!electronAPI?.avatarMode?.onUserMessage) {
      console.log('🎤 [App] electronAPI.avatarMode.onUserMessage not available');
      return;
    }

    console.log('🎤 [App] Setting up user message listener for overlay');
    const cleanup = electronAPI.avatarMode.onUserMessage(async data => {
      console.log('🎤 [App] User message from overlay:', data);
      if (!data.message?.trim()) {
        return;
      }

      const route = resolveOverlayMessageRoute(data.agentId, data.sessionId);
      if (!route) {
        queueOverlayMessage({
          text: data.message.trim(),
          agentId: data.agentId,
          sessionId: data.sessionId ?? null,
          enqueuedAt: Date.now(),
        });
        console.warn('🎤 [App] Queued overlay message awaiting session', {
          dataAgentId: data.agentId,
          dataSessionId: data.sessionId,
        });
        return;
      }

      const voiceService = useVoiceServiceStore.getState();
      const { agentId, sessionId } = route;

      // Look up agent details for subscription
      const agent = useAgentStore.getState().agents.find(a => a.id === agentId);

      // Ensure we have a subscription set up for this agent/session
      // This is critical for wake word summon - the message arrives BEFORE voice starts
      if (!overlaySubscriptionRef.current) {
        console.log('🎤 [App] Creating subscription for overlay text message');
        overlaySubscriptionRef.current = voiceService.subscribe({
          agentId,
          sessionId,
          agentName: agent?.name ?? agentId,
          wakeWords: agent?.wakeWords ?? [],
          serverLoop: true,
          summonedViaWakeWord: true,
          ttsVoice: agent?.providerSettings?.ttsVoice ?? null,
          ttsSpeed: agent?.providerSettings?.ttsSpeed ?? null,
          onTranscription: () => {},
          onEvent: () => {},
          onTTSAudio: () => {},
        });
      }

      // Set active agent before sending
      voiceService.setActiveAgent(agentId, sessionId);

      // Ensure WebSocket is connected before sending
      if (voiceService.connectionState !== 'connected') {
        console.log('🎤 [App] WebSocket not connected, connecting first...');
        await voiceService.connect();
      }

      // Send through the voice WebSocket
      console.log('🎤 [App] Sending text message via voice WebSocket', { agentId, sessionId });
      await overlayMessagePipeline.sendUserText(data.message.trim(), {
        source: 'overlay-user-message',
        sessionId,
        agentId,
      });
    });

    return cleanup;
  }, [
    isDesktop,
    isOverlayWindow,
    overlayMessagePipeline,
    queueOverlayMessage,
    resolveOverlayMessageRoute,
  ]);

  const findEditableElement = useCallback((target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof HTMLElement)) {
      return null;
    }

    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target.isContentEditable
    ) {
      return target;
    }

    const editableAncestor = target.closest(
      'input, textarea, [contenteditable]:not([contenteditable="false"])'
    );
    return editableAncestor instanceof HTMLElement ? editableAncestor : null;
  }, []);

  const isReadOnlyEditableElement = useCallback((element: HTMLElement): boolean => {
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      return Boolean(element.readOnly || element.disabled);
    }
    const attr = element.getAttribute('contenteditable');
    return attr === 'false';
  }, []);

  const selectAllEditableContent = useCallback((element: HTMLElement) => {
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      element.select();
      return;
    }

    const selection = window.getSelection();
    if (!selection) {
      return;
    }

    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  }, []);

  // Check Chrome JavaScript from Apple Events on startup (macOS only)
  useEffect(() => {
    if (chromeJsCheckDoneRef.current) return;
    chromeJsCheckDoneRef.current = true;

    const checkChromeJsAccess = async () => {
      try {
        const response = await typedApi.get('/system/chrome-js-access-status');

        if (response.chromeInstalled && !response.jsAccessEnabled) {
          setShowChromeJsSetupDialog(true);
        }
      } catch (error) {
        // Silent failure - not critical
        console.warn('⚠️ [App] Chrome JS access check failed:', error);
      }
    };

    // Delay to not compete with critical startup
    const timer = setTimeout(checkChromeJsAccess, 2000);
    return () => clearTimeout(timer);
  }, []);

  // Check if wake word is disabled on startup and show upsell dialog
  const isSettingsInitialized = providerSettingsStore(state => state.isInitialized);
  useEffect(() => {
    if (wakeWordCheckDoneRef.current) return;

    // Only check on desktop
    if (!isDesktop) return;

    // Wait for settings to be loaded before checking
    if (!isSettingsInitialized) return;

    // Mark as done now that settings are initialized
    wakeWordCheckDoneRef.current = true;

    // Delay to let other setup dialogs appear first
    const timer = setTimeout(() => {
      // Check current value from store (not stale closure)
      const currentEnabled = providerSettingsStore.getState().wakeWordSummonEnabled;
      if (!currentEnabled) {
        setShowWakeWordUpsellDialog(true);
      }
    }, 3000);

    return () => clearTimeout(timer);
  }, [isDesktop, isSettingsInitialized]);

  const handleDismissProactiveAgentPrompt = useCallback(() => {
    setShowProactiveAgentPrompt(false);
    try {
      window.localStorage?.setItem(PROACTIVE_AGENT_PROMPT_STORAGE_KEY, 'true');
    } catch {
      // Ignore storage failures
    }
  }, []);

  const handleEnableProactiveAgentMode = useCallback(async () => {
    try {
      await setProactiveAgentModeEnabled(true);
    } catch (error) {
      console.warn('[App] Failed to enable proactive agent mode:', error);
    } finally {
      handleDismissProactiveAgentPrompt();
    }
  }, [handleDismissProactiveAgentPrompt, setProactiveAgentModeEnabled]);

  useEffect(() => {
    if (proactiveAgentPromptDoneRef.current) return;
    if (!isDesktop) return;
    if (!isSettingsInitialized) return;

    proactiveAgentPromptDoneRef.current = true;

    const timer = setTimeout(() => {
      const enabled = proactiveAgentModeEnabled;
      let dismissed = false;
      try {
        dismissed = window.localStorage?.getItem(PROACTIVE_AGENT_PROMPT_STORAGE_KEY) === 'true';
      } catch {
        dismissed = false;
      }
      if (!enabled && !dismissed) {
        setShowProactiveAgentPrompt(true);
      }
    }, 3500);

    return () => clearTimeout(timer);
  }, [isDesktop, isSettingsInitialized, proactiveAgentModeEnabled]);

  useEffect(() => {
    if (proactiveAgentModeEnabled) {
      setShowProactiveAgentPrompt(false);
    }
  }, [proactiveAgentModeEnabled]);

  const shouldShowChromeExtensionSetup = useCallback(
    (status?: any) => {
      if (forceChromeExtensionSetup && !status?.extensionInstalled) {
        return true;
      }
      if (!status?.extensionInstalled) {
        return false;
      }
      if (!status?.connected) {
        return false;
      }
      if (status?.userScriptsEnabled === false || status?.userScriptsLastError) {
        return true;
      }
      if (status?.userScriptsSupported && status?.userScriptsEnabled === false) {
        return true;
      }
      let dismissed = false;
      try {
        dismissed =
          window.localStorage?.getItem(CHROME_EXTENSION_USER_SCRIPTS_STORAGE_KEY) === 'true';
      } catch {
        dismissed = false;
      }
      return !dismissed;
    },
    [forceChromeExtensionSetup]
  );

  const shouldShowChromeExtensionStore = useCallback(
    (status?: any) => {
      if (forceChromeExtensionSetup) {
        return false;
      }
      if (!status?.chromeInstalled) {
        return false;
      }
      return !status?.extensionInstalled;
    },
    [forceChromeExtensionSetup]
  );

  const shouldShowChromeExtensionReconnect = useCallback((status?: any) => {
    if (!status?.extensionInstalled) {
      return false;
    }
    if (status?.connected !== false) {
      return false;
    }
    const disconnectedAt = chromeExtensionDisconnectedAtRef.current;
    if (!disconnectedAt) {
      return false;
    }
    return Date.now() - disconnectedAt > 15000;
  }, []);

  const getChromeExtensionSetupStep = useCallback((status?: any) => {
    if (!status?.connected) {
      return 0;
    }
    if (status?.userScriptsEnabled === false || status?.userScriptsLastError) {
      return 1;
    }
    if (
      status?.extensionInstalled &&
      status?.userScriptsSupported &&
      status?.userScriptsEnabled === false
    ) {
      return 1;
    }
    return 0;
  }, []);

  const shouldShowChromeExtensionReload = useCallback(
    (status?: any) => {
      if (!showEnterpriseExtensionSetup) {
        return false;
      }
      const bundleVersion = status?.bundleVersion;
      const installedVersion = status?.installedVersion;
      if (status?.extensionId === CHROME_EXTENSION_STORE_ID || status?.extensionFromWebstore) {
        return false;
      }
      let dismissedVersion: string | null = null;
      try {
        dismissedVersion = window.localStorage?.getItem(CHROME_EXTENSION_RELOAD_STORAGE_KEY);
      } catch {
        dismissedVersion = null;
      }
      if (bundleVersion && dismissedVersion === bundleVersion) {
        return false;
      }
      if (!bundleVersion || !installedVersion) {
        return false;
      }
      if (compareVersionStrings(bundleVersion, installedVersion) <= 0) {
        return false;
      }
      return dismissedVersion !== bundleVersion;
    },
    [showEnterpriseExtensionSetup]
  );

  useEffect(() => {
    const container = chromeExtensionSetupPillsRef.current;
    if (!container) {
      return;
    }
    const active = container.querySelector('[data-active-step="true"]') as HTMLElement | null;
    active?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [chromeExtensionSetupStep]);

  useEffect(() => {
    const container = chromeExtensionReloadPillsRef.current;
    if (!container) {
      return;
    }
    const active = container.querySelector('[data-active-step="true"]') as HTMLElement | null;
    active?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [chromeExtensionReloadStep]);

  useEffect(() => {
    const container = enterpriseChromeExtensionSetupPillsRef.current;
    if (!container) {
      return;
    }
    const active = container.querySelector('[data-active-step="true"]') as HTMLElement | null;
    active?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [enterpriseChromeExtensionSetupStep]);

  const refreshChromeExtensionStatus = useCallback(async () => {
    if (chromeExtensionStatusInFlightRef.current) {
      return null;
    }
    chromeExtensionStatusInFlightRef.current = true;
    try {
      await typedApi.post('/system/chrome-extension-ensure', undefined as never);
      const response = (await typedApi.get('/system/chrome-extension-status')) as any;
      if (
        response?.extensionInstalled &&
        response?.connected === false &&
        response?.nativeHostManifestExists === false
      ) {
        try {
          await (typedApi as any).post('/system/chrome-extension-install-native-host', undefined);
        } catch (error) {
          console.warn('⚠️ [App] Failed to install Chrome native host:', error);
        }
      }
      setChromeExtensionStatus(response);
      if (response?.extensionInstalled && response?.connected === false) {
        if (!chromeExtensionDisconnectedAtRef.current) {
          chromeExtensionDisconnectedAtRef.current = Date.now();
        }
      } else {
        chromeExtensionDisconnectedAtRef.current = null;
      }
      chromeExtensionBundleVersionRef.current =
        typeof response?.bundleVersion === 'string' ? response.bundleVersion : null;
      if (shouldShowChromeExtensionReload(response)) {
        if (!showChromeExtensionReloadDialog) {
          setChromeExtensionReloadStep(0);
        }
        setShowChromeExtensionReloadDialog(true);
        setShowChromeExtensionSetupDialog(false);
        setShowChromeExtensionStoreDialog(false);
        setShowChromeExtensionReconnectDialog(false);
        return response ?? null;
      }
      if (!shouldShowChromeExtensionReload(response) && showChromeExtensionReloadDialog) {
        setShowChromeExtensionReloadDialog(false);
      }
      if (response?.extensionInstalled && forceChromeExtensionSetup) {
        setForceChromeExtensionSetup(false);
      }
      if (shouldShowChromeExtensionStore(response)) {
        setShowChromeExtensionStoreDialog(true);
        setShowChromeExtensionSetupDialog(false);
        setShowChromeExtensionReconnectDialog(false);
        return response ?? null;
      }
      if (shouldShowChromeExtensionReconnect(response)) {
        setShowChromeExtensionReconnectDialog(true);
        setShowChromeExtensionSetupDialog(false);
        setShowChromeExtensionStoreDialog(false);
        return;
      }
      if (shouldShowChromeExtensionSetup(response)) {
        const desiredStep = getChromeExtensionSetupStep(response);
        if (!showChromeExtensionSetupDialog || desiredStep > chromeExtensionSetupStep) {
          setChromeExtensionSetupStep(desiredStep);
        }
        setShowChromeExtensionSetupDialog(true);
        setShowChromeExtensionStoreDialog(false);
        setShowChromeExtensionReconnectDialog(false);
      } else if (showChromeExtensionSetupDialog) {
        setShowChromeExtensionSetupDialog(false);
      }
      if (!shouldShowChromeExtensionStore(response) && showChromeExtensionStoreDialog) {
        setShowChromeExtensionStoreDialog(false);
      }
      if (!shouldShowChromeExtensionReconnect(response) && showChromeExtensionReconnectDialog) {
        setShowChromeExtensionReconnectDialog(false);
      }
      return response ?? null;
    } catch (error) {
      console.warn('⚠️ [App] Chrome extension status check failed:', error);
      return null;
    } finally {
      chromeExtensionStatusInFlightRef.current = false;
    }
  }, [
    chromeExtensionSetupStep,
    getChromeExtensionSetupStep,
    shouldShowChromeExtensionReload,
    shouldShowChromeExtensionSetup,
    shouldShowChromeExtensionStore,
    shouldShowChromeExtensionReconnect,
    showChromeExtensionReloadDialog,
    showChromeExtensionSetupDialog,
    showChromeExtensionStoreDialog,
    showChromeExtensionReconnectDialog,
    forceChromeExtensionSetup,
  ]);

  useEffect(() => {
    if (!chromeExtensionStatus?.extensionInstalled || chromeExtensionStatus?.connected) {
      return;
    }
    const timer = setInterval(() => {
      void refreshChromeExtensionStatus();
    }, 5000);
    return () => clearInterval(timer);
  }, [
    chromeExtensionStatus?.connected,
    chromeExtensionStatus?.extensionInstalled,
    refreshChromeExtensionStatus,
  ]);

  useEffect(() => {
    if (!chromeExtensionStatus?.extensionInstalled || !chromeExtensionStatus?.connected) {
      return;
    }
    const timer = setInterval(() => {
      void refreshChromeExtensionStatus();
    }, 60000);
    return () => clearInterval(timer);
  }, [
    chromeExtensionStatus?.connected,
    chromeExtensionStatus?.extensionInstalled,
    refreshChromeExtensionStatus,
  ]);

  // Check Chrome extension install status on startup (macOS only)
  useEffect(() => {
    if (chromeExtensionCheckDoneRef.current) return;
    chromeExtensionCheckDoneRef.current = true;
    const timer = setTimeout(refreshChromeExtensionStatus, 2500);
    return () => clearTimeout(timer);
  }, [refreshChromeExtensionStatus]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshChromeExtensionStatus();
      }
    };
    const handleFocus = () => {
      void refreshChromeExtensionStatus();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, [refreshChromeExtensionStatus]);

  // Trigger background dependency installation on app load
  useEffect(() => {
    if (dependencyInstallTriggeredRef.current) {
      return;
    }

    dependencyInstallTriggeredRef.current = true;

    const triggerBackgroundInstall = async () => {
      try {
        const response = await typedApi.post(
          '/system/setup/dependencies/install-all',
          undefined as never
        );
        if (response?.success && response.installId) {
          console.log('ℹ️ [App] Background dependency install started:', response.installId);
        }
      } catch (error) {
        console.warn('⚠️ [App] Background dependency install failed to start:', error);
      }
    };

    // Delay slightly to not compete with critical startup tasks
    const installTimer = setTimeout(() => {
      triggerBackgroundInstall();
    }, 3000);

    return () => {
      clearTimeout(installTimer);
    };
  }, []);

  // Preload root agent avatar model for faster smart summons UPL
  // This runs on app startup with a delay to not compete with critical tasks
  useEffect(() => {
    const preloadRootAgentAvatar = async () => {
      try {
        // Find the root agent's avatar model
        const rootAgentModel = AVATAR_MODELS.find(m => m.id === ROOT_AGENT_AVATAR_ID);
        if (!rootAgentModel) {
          console.warn('[App] Root agent avatar model not found:', ROOT_AGENT_AVATAR_ID);
          return;
        }

        // Resolve the model path (handles dev vs production asset paths)
        const modelPath = getAssetPath(rootAgentModel.path);
        console.log('[App] Preloading root agent avatar model:', modelPath);

        const success = await preloadVRM(modelPath);
        if (success) {
          console.log('[App] ✅ Root agent avatar model preloaded successfully');
        } else {
          console.warn('[App] ⚠️ Root agent avatar model preload failed');
        }
      } catch (error) {
        console.warn('[App] Failed to preload root agent avatar:', error);
      }
    };

    // Delay preload to not compete with critical startup (after dependency install)
    const preloadTimer = setTimeout(preloadRootAgentAvatar, 5000);

    return () => {
      clearTimeout(preloadTimer);
    };
  }, []);

  // Evaluate whether the guided setup should be shown (provider setup only now)
  useEffect(() => {
    console.log('[App] 🕐 Setup useEffect triggered');
    if (skipSetupFlag) {
      setShowGeminiAutoSetupDialog(false);
      setShowProviderSetupDialog(false);
      setShowVisionProviderSetupDialog(false);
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
        const setupStart = performance.now();
        console.log('[App] 🕐 Starting setup check...');
        try {
          const credentialsStart = performance.now();
          const credentialsResponse = await typedApi.get(
            '/system/setup/providers/gemini/credentials'
          );
          console.log(
            `[App] 🕐 Gemini credentials check: ${(performance.now() - credentialsStart).toFixed(0)}ms`
          );
          const hasGeminiCredentials = Boolean(credentialsResponse?.data?.exists);

          const providerStatusStart = performance.now();
          const providerStatus = await fetchProviderSetupStatus();
          console.log(
            `[App] 🕐 Provider status fetch: ${(performance.now() - providerStatusStart).toFixed(0)}ms`
          );
          // Initialize SSOT provider settings store
          const refreshStart = performance.now();
          providerSettingsStore.getState().refresh();
          console.log(
            `[App] 🕐 Provider settings refresh: ${(performance.now() - refreshStart).toFixed(0)}ms`
          );
          const chatProvider = providerStatus.providerSettings?.chatProvider ?? null;
          const normalizedChatProvider =
            typeof chatProvider === 'string' ? chatProvider.trim().toLowerCase() : null;
          const isGeminiTarget = !normalizedChatProvider || normalizedChatProvider === 'gemini';
          const missingGeminiAuth =
            !providerStatus.providerAuthenticated || !providerStatus.visionProviderAuthenticated;
          const missingGeminiConfig =
            !providerStatus.providerConfigured || !providerStatus.visionProviderConfigured;

          const shouldAutoSetupGemini =
            isGeminiTarget &&
            (!hasGeminiCredentials || missingGeminiAuth || missingGeminiConfig) &&
            !geminiAutoSetupTriggeredRef.current;

          if (shouldAutoSetupGemini) {
            geminiAutoSetupTriggeredRef.current = true;
            try {
              await primeGeminiProviderDefaults();
              setShowGeminiAutoSetupDialog(true);
              setShowProviderSetupDialog(false);
              setShowVisionProviderSetupDialog(false);
              return;
            } catch (error) {
              console.warn('⚠️ [App] Gemini auto-setup priming failed:', error);
            }
          }

          const needsChatProvider =
            !providerStatus.providerConfigured || !providerStatus.providerAuthenticated;
          const needsVisionProvider =
            providerSupportsVision(chatProvider) &&
            (!providerStatus.visionProviderConfigured ||
              !providerStatus.visionProviderAuthenticated);

          if (needsChatProvider || needsVisionProvider) {
            setShowProviderSetupDialog(false);
            setShowVisionProviderSetupDialog(false);
          } else {
            setShowProviderSetupDialog(false);
            setShowVisionProviderSetupDialog(false);
          }
        } catch (error) {
          console.warn('⚠️ [App] Failed to evaluate setup status:', error);
          setShowProviderSetupDialog(false);
          setShowVisionProviderSetupDialog(false);
        } finally {
          console.log(
            `[App] 🕐 Total setup check: ${(performance.now() - setupStart).toFixed(0)}ms`
          );
          setInitialSetupChecked(true);
        }
      };

      runInitialSetupCheck().catch(() => {
        setInitialSetupChecked(true);
        setShowProviderSetupDialog(false);
        setShowVisionProviderSetupDialog(false);
      });
    }, 0);

    return () => {
      clearTimeout(setupCheckTimer);
    };
  }, [skipSetupFlag, initialSetupChecked, primeGeminiProviderDefaults]);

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

  // Global keyboard shortcuts for editable fields
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (!e.key || e.key.toLowerCase() !== 'a' || (!e.metaKey && !e.ctrlKey)) {
        return;
      }

      const editableElement = findEditableElement(e.target);
      if (!editableElement) {
        return;
      }

      e.preventDefault();
      selectAllEditableContent(editableElement);
    };

    document.addEventListener('keydown', handleGlobalKeyDown);
    return () => document.removeEventListener('keydown', handleGlobalKeyDown);
  }, [findEditableElement, selectAllEditableContent]);

  // Native context menu for editable fields
  useEffect(() => {
    if (!window.electronAPI?.showEditContextMenu) {
      return;
    }

    const handleContextMenu = (event: MouseEvent) => {
      const editableElement = findEditableElement(event.target);
      if (!editableElement) {
        return;
      }

      event.preventDefault();
      window.electronAPI.showEditContextMenu?.({
        readOnly: isReadOnlyEditableElement(editableElement),
      });
    };

    document.addEventListener('contextmenu', handleContextMenu);
    return () => document.removeEventListener('contextmenu', handleContextMenu);
  }, [findEditableElement, isReadOnlyEditableElement]);

  useEffect(() => {
    const handleMouseEnter = () => {
      typedApi.post('/system/traffic-light-hover', { isHovered: true });
    };

    const handleMouseLeave = () => {
      typedApi.post('/system/traffic-light-hover', { isHovered: false });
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
      const response = await typedApi.get('/system/security/remote-sessions');

      if (!response?.success || !response.summary?.challenges) {
        pendingIds.forEach(id => knownChallengeIdsRef.current.add(id));
        return;
      }

      // API returns OpenAPI types; cast for legacy type compatibility
      const challenges = response.summary.challenges as unknown as RemoteTwoFactorChallenge[];
      const challengeMap = new Map(challenges.map(challenge => [challenge.challengeId, challenge]));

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
        const streamUrl = `${getApiBaseUrl()}/system/security/remote-sessions/stream`;
        console.log('🔐 [App] Opening remote sessions SSE stream:', streamUrl);
        const source = new EventSource(streamUrl, { withCredentials: true });

        challengeStreamRef.current = source;

        source.onopen = () => {
          console.log('🔐 [App] Remote sessions SSE stream connected');
        };

        source.onmessage = event => {
          try {
            const payload = JSON.parse(event.data) as {
              summary?: RemoteSessionSummary;
            };
            if (payload?.summary) {
              console.log(
                '🔐 [App] Remote sessions SSE received update:',
                payload.summary.challenges?.length ?? 0,
                'challenges,',
                payload.summary.sessions?.length ?? 0,
                'sessions'
              );
              void processChallengeSummary(payload.summary);
            }
          } catch (parseError) {
            console.error('❌ [App] Failed to parse remote session stream payload:', parseError);
          }
        };

        source.onerror = err => {
          console.error('🔐 [App] Remote sessions SSE stream error:', err);
          source.close();
          challengeStreamRef.current = null;
          if (!closed) {
            console.log('🔐 [App] Retrying remote sessions SSE stream in 5s...');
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
    if (challengeQueue.length === 0) {
      // No challenges in queue - clear active
      if (activeChallenge) {
        setActiveChallenge(null);
        activeChallengeIdRef.current = null;
      }
      return;
    }

    // Always show the newest challenge (last in queue since sorted by createdAt ascending)
    const newestChallenge = challengeQueue[challengeQueue.length - 1];
    if (!activeChallenge || activeChallenge.challengeId !== newestChallenge.challengeId) {
      setActiveChallenge(newestChallenge);
      activeChallengeIdRef.current = newestChallenge.challengeId;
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
      await typedApi.delete('/system/security/remote-challenges/{challengeId}', {
        params: { challengeId: activeChallenge.challengeId },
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

  const handleCancelNavigation = useCallback(() => {
    setPendingNavigationView(null);
  }, []);

  const handleCloseProviderSetup = useCallback(() => {
    setShowProviderSetupDialog(false);
  }, []);
  const handleCloseVisionProviderSetup = useCallback(() => {
    setShowVisionProviderSetupDialog(false);
  }, []);
  const handleCloseGeminiAutoSetup = useCallback(() => {
    setShowGeminiAutoSetupDialog(false);
  }, []);

  const handleChromeJsSetup = useCallback(async () => {
    try {
      await typedApi.post('/system/chrome-js-access-setup', undefined as never);
      setChromeJsPolling(true);

      // Start polling to check if the setting was enabled
      chromeJsPollingRef.current = setInterval(async () => {
        try {
          const response = await typedApi.get('/system/chrome-js-access-status');
          if (response.jsAccessEnabled) {
            // Setting enabled - close dialog automatically
            if (chromeJsPollingRef.current) {
              clearInterval(chromeJsPollingRef.current);
              chromeJsPollingRef.current = null;
            }
            setChromeJsPolling(false);
            setShowChromeJsSetupDialog(false);
          }
        } catch (error) {
          console.warn('⚠️ [App] Chrome JS polling check failed:', error);
        }
      }, 1500); // Poll every 1.5 seconds
    } catch (error) {
      console.warn('⚠️ [App] Chrome JS setup failed:', error);
    }
  }, []);

  const handleCloseChromeJsSetup = useCallback(() => {
    // Clean up polling interval when dialog is closed
    if (chromeJsPollingRef.current) {
      clearInterval(chromeJsPollingRef.current);
      chromeJsPollingRef.current = null;
    }
    setChromeJsPolling(false);
    setShowChromeJsSetupDialog(false);
  }, []);

  const handleWakeWordEnable = useCallback(() => {
    setWakeWordSummonEnabled(true);
    setShowWakeWordUpsellDialog(false);
  }, [setWakeWordSummonEnabled]);

  const handleCloseWakeWordUpsell = useCallback(() => {
    setShowWakeWordUpsellDialog(false);
  }, []);

  // Chrome extension setup handlers
  const handleCloseChromeExtensionSetup = useCallback(() => {
    setShowChromeExtensionSetupDialog(false);
    setChromeExtensionSetupStep(0);
    setForceChromeExtensionSetup(false);
    try {
      window.localStorage?.setItem(CHROME_EXTENSION_USER_SCRIPTS_STORAGE_KEY, 'true');
    } catch {
      // Ignore storage failures
    }
  }, []);

  const handleCloseChromeExtensionStore = useCallback(() => {
    setShowChromeExtensionStoreDialog(false);
  }, []);

  const handleCloseChromeExtensionReconnect = useCallback(() => {
    setShowChromeExtensionReconnectDialog(false);
  }, []);

  const handleCloseEnterpriseExtensionSetup = useCallback(() => {
    setShowEnterpriseExtensionSetup(false);
    setEnterpriseChromeExtensionSetupStep(0);
  }, [setShowEnterpriseExtensionSetup]);

  const handleCloseChromeExtensionReload = useCallback(() => {
    setShowChromeExtensionReloadDialog(false);
    setChromeExtensionReloadStep(0);
    const bundleVersion =
      chromeExtensionStatus?.bundleVersion ?? chromeExtensionBundleVersionRef.current;
    if (!bundleVersion) {
      return;
    }
    try {
      window.localStorage?.setItem(CHROME_EXTENSION_RELOAD_STORAGE_KEY, bundleVersion);
    } catch {
      // Ignore storage failures
    }
  }, [chromeExtensionStatus?.bundleVersion]);

  const handleOpenChromeExtensions = useCallback(async () => {
    const platform = (window as any)?.electronAPI?.platform;
    if (platform === 'win32') {
      return;
    }
    try {
      await typedApi.post('/system/chrome-extension-open-page', undefined as never);
    } catch (error) {
      try {
        await window.electronAPI?.openExternal?.('chrome://extensions/');
      } catch (fallbackError) {
        console.warn('⚠️ [App] Failed to open chrome://extensions:', fallbackError);
      }
      console.warn('⚠️ [App] Failed to open chrome://extensions:', error);
    }
  }, []);

  const getChromeExtensionDetailsUrl = useCallback(() => {
    const extensionId = chromeExtensionStatus?.extensionId || CHROME_EXTENSION_STORE_ID;
    return `chrome://extensions/?id=${extensionId}`;
  }, [chromeExtensionStatus?.extensionId]);

  const handleOpenChromeExtensionDetails = useCallback(async () => {
    const platform = (window as any)?.electronAPI?.platform;
    if (platform === 'win32') {
      return;
    }
    try {
      await typedApi.post('/system/chrome-extension-open-page', {
        extensionId: chromeExtensionStatus?.extensionId || CHROME_EXTENSION_STORE_ID,
      } as never);
    } catch (error) {
      try {
        await window.electronAPI?.openExternal?.(getChromeExtensionDetailsUrl());
      } catch (fallbackError) {
        console.warn('⚠️ [App] Failed to open extension details:', fallbackError);
      }
      console.warn('⚠️ [App] Failed to open extension details:', error);
    }
  }, [chromeExtensionStatus?.extensionId, getChromeExtensionDetailsUrl]);

  const handleRetryChromeExtensionConnection = useCallback(
    async (options?: { auto?: boolean }) => {
      const response = await refreshChromeExtensionStatus();
      if (!response?.extensionInstalled || response?.connected) {
        return;
      }

      try {
        await (typedApi as any).post('/system/chrome-extension-install-native-host', undefined);
      } catch (error) {
        console.warn('⚠️ [App] Failed to refresh Chrome native host manifest:', error);
      }

      if (!isWindows && !options?.auto) {
        await handleOpenChromeExtensionDetails();
      }

      setTimeout(() => {
        void refreshChromeExtensionStatus();
      }, 1500);
    },
    [handleOpenChromeExtensionDetails, isWindows, refreshChromeExtensionStatus]
  );

  useEffect(() => {
    if (!chromeExtensionStatus?.extensionInstalled) {
      chromeExtensionConnectionStateRef.current = chromeExtensionStatus?.connected ?? null;
      return;
    }
    const connected = chromeExtensionStatus?.connected;
    const previous = chromeExtensionConnectionStateRef.current;
    chromeExtensionConnectionStateRef.current = connected ?? null;
    if (connected !== false || previous === false) {
      return;
    }
    const now = Date.now();
    if (now - chromeExtensionAutoRetryAtRef.current < 30000) {
      return;
    }
    chromeExtensionAutoRetryAtRef.current = now;
    void handleRetryChromeExtensionConnection({ auto: true });
  }, [
    chromeExtensionStatus?.connected,
    chromeExtensionStatus?.extensionInstalled,
    handleRetryChromeExtensionConnection,
  ]);

  const handleCopyChromeExtensionDetailsUrl = useCallback(async () => {
    const url = getChromeExtensionDetailsUrl();
    try {
      await copyToClipboard(url);
      addToast('Copied chrome://extensions link.', 'info', 8000);
    } catch {
      addToast(`Copy this link: ${url}`, 'info', 8000);
    }
  }, [addToast, getChromeExtensionDetailsUrl]);

  const handleOpenChromeWebStore = useCallback(async () => {
    try {
      await window.electronAPI?.openExternal?.(CHROME_EXTENSION_STORE_URL);
    } catch (error) {
      console.warn('⚠️ [App] Failed to open Chrome Web Store:', error);
    }
  }, []);

  const handleCopyChromeWebStoreUrl = useCallback(async () => {
    try {
      await copyToClipboard(CHROME_EXTENSION_STORE_URL);
      addToast('Copied Chrome Web Store link.', 'info', 8000);
    } catch {
      addToast(`Copy this link: ${CHROME_EXTENSION_STORE_URL}`, 'info', 8000);
    }
  }, []);

  const handleCopyChromeExtensionsUrl = useCallback(async () => {
    const targetUrl = 'chrome://extensions/';
    try {
      await copyToClipboard(targetUrl);
      addToast(
        'Copied chrome://extensions/. Paste it into Chrome (Ctrl+L, Ctrl+V, Enter).',
        'info',
        10000
      );
    } catch {
      addToast(
        'Copy chrome://extensions/ and paste it into Chrome (Ctrl+L, Ctrl+V, Enter).',
        'info',
        10000
      );
    }
  }, []);

  const handleDownloadChromeExtension = useCallback(async () => {
    if (chromeExtensionDownloadBusy) {
      return;
    }
    setChromeExtensionDownloadBusy(true);
    try {
      await typedApi.post('/system/chrome-extension-download', undefined as never);
    } catch (error) {
      console.warn('⚠️ [App] Chrome extension download failed:', error);
    } finally {
      setChromeExtensionDownloadBusy(false);
    }
  }, [chromeExtensionDownloadBusy]);

  const handleGeminiAutoTerminalFinished = useCallback(async () => {
    try {
      const credentialsResponse = await typedApi.get('/system/setup/providers/gemini/credentials');

      if (!credentialsResponse?.data?.exists) {
        setShowGeminiAutoSetupDialog(true);
        setShowProviderSetupDialog(false);
        setShowVisionProviderSetupDialog(false);
        return;
      }

      const providerStatus = await fetchProviderSetupStatus();
      const chatProvider = providerStatus.providerSettings?.chatProvider ?? null;
      const providerReady =
        providerStatus.providerAuthenticated &&
        (!providerSupportsVision(chatProvider) || providerStatus.visionProviderAuthenticated);

      if (providerReady) {
        setShowGeminiAutoSetupDialog(false);
        setShowProviderSetupDialog(false);
        setShowVisionProviderSetupDialog(false);
        return;
      }

      // Not ready yet; keep Gemini setup dialog open so the user can finish OAuth.
      setShowGeminiAutoSetupDialog(true);
      setShowProviderSetupDialog(false);
      setShowVisionProviderSetupDialog(false);
    } catch (error) {
      console.warn('⚠️ [App] Failed to refresh provider status after Gemini login:', error);
    }
  }, []);

  // Ensure the Gemini quick-start dialog surfaces when OAuth creds are missing,
  // even if the initial setup check already ran.
  useEffect(() => {
    if (skipSetupFlag) {
      return;
    }

    const verifyGeminiCreds = async () => {
      try {
        const credentialsResponse = await typedApi.get(
          '/system/setup/providers/gemini/credentials'
        );

        if (!credentialsResponse?.data?.exists) {
          setShowGeminiAutoSetupDialog(true);
          setShowProviderSetupDialog(false);
          setShowVisionProviderSetupDialog(false);
        }
      } catch (error) {
        console.warn('⚠️ [App] Failed to verify Gemini credentials for auto-setup:', error);
      }
    };

    void verifyGeminiCreds();
  }, [skipSetupFlag]);

  useEffect(() => {
    (window as any).openSetupStepper = (options?: { step?: SetupStepKey }) => {
      const target = options?.step ?? 'provider';
      setShowGeminiAutoSetupDialog(false);
      if (target === 'provider') {
        setShowProviderSetupDialog(true);
        setShowVisionProviderSetupDialog(false);
      } else if (target === 'vision-provider') {
        setShowVisionProviderSetupDialog(true);
        setShowProviderSetupDialog(false);
      }
      // Dependencies now install automatically in background - no dialog needed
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

  const chromeExtensionSetupSteps = [
    {
      title: 'Download the extension bundle',
      description: 'Downloads the latest extension to your Downloads folder.',
      image: null as string | null,
      actionLabel: chromeExtensionDownloadBusy ? 'Downloading…' : 'Download Extension',
      onAction: async () => {
        await handleDownloadChromeExtension();
        setChromeExtensionSetupStep(1);
      },
      disabled: chromeExtensionDownloadBusy,
    },
    {
      title: 'Enable user scripts',
      description:
        'Open the extension details and ensure the extension is enabled, then turn on "Allow user scripts".',
      image: '/chrome-extension-user-scripts.png',
      actionLabel: 'Done',
      onAction: () => handleCloseChromeExtensionSetup(),
      disabled: false,
    },
  ];

  const enterpriseChromeExtensionSetupSteps = [
    {
      title: 'Download the extension bundle',
      description: 'Downloads the latest extension to your Downloads folder.',
      image: null as string | null,
      actionLabel: chromeExtensionDownloadBusy ? 'Downloading…' : 'Download Extension',
      onAction: async () => {
        await handleDownloadChromeExtension();
        setEnterpriseChromeExtensionSetupStep(1);
      },
      disabled: chromeExtensionDownloadBusy,
    },
    {
      title: 'Open chrome://extensions',
      description: isWindows
        ? 'Copy chrome://extensions/ and paste it into Chrome (Ctrl+L, Ctrl+V, Enter).'
        : 'Open the Chrome extensions page.',
      image: '/chrome-extension-step-extensions-page.png',
      actionLabel: isWindows ? 'I navigated to the extension page' : 'Open chrome://extensions',
      onAction: async () => {
        await handleOpenChromeExtensions();
        setEnterpriseChromeExtensionSetupStep(2);
      },
      disabled: false,
    },
    {
      title: 'Enable Developer mode',
      description: 'Toggle Developer mode in the top right.',
      image: '/chrome-extension-step-dev-mode.png',
      actionLabel: 'Developer mode enabled',
      onAction: () => setEnterpriseChromeExtensionSetupStep(3),
      disabled: false,
    },
    {
      title: 'Click Load unpacked',
      description: 'Press the Load unpacked button.',
      image: '/chrome-extension-step-load-unpacked.png',
      actionLabel: 'Loaded unpacked',
      onAction: () => setEnterpriseChromeExtensionSetupStep(4),
      disabled: false,
    },
    {
      title: 'Select the extension folder',
      description: 'Choose the latest aglit-chrome-extension folder in Downloads.',
      image: '/chrome-extension-step-select-folder.png',
      actionLabel: 'Selected folder',
      onAction: () => setEnterpriseChromeExtensionSetupStep(5),
      disabled: false,
    },
    {
      title: 'Enable user scripts',
      description:
        'Open the extension details and ensure the extension is enabled, then turn on "Allow user scripts" (and Developer mode if needed).',
      image: '/chrome-extension-user-scripts.png',
      actionLabel: 'Enabled user scripts',
      onAction: () => handleCloseEnterpriseExtensionSetup(),
      disabled: false,
    },
  ];

  const chromeExtensionReloadSteps = [
    {
      title: 'Open chrome://extensions',
      description: isWindows
        ? 'Copy chrome://extensions/ and paste it into Chrome (Ctrl+L, Ctrl+V, Enter).'
        : 'Open the Chrome extensions page.',
      image: '/chrome-extension-step-extensions-url.png',
      actionLabel: isWindows ? 'I navigated to the extension page' : 'Open chrome://extensions',
      onAction: async () => {
        await handleOpenChromeExtensions();
        setChromeExtensionReloadStep(1);
      },
      disabled: false,
    },
    {
      title: 'Reload the extension',
      description: 'Find the Aglit AI extension and click the reload icon.',
      image: '/chrome-extension-step-reload.png',
      actionLabel: 'I reloaded it',
      onAction: () => handleCloseChromeExtensionReload(),
      disabled: false,
    },
  ];

  const preloadChromeExtensionImages = useCallback(() => {
    const imageSources = [
      ...chromeExtensionSetupSteps.map(step => step.image),
      ...enterpriseChromeExtensionSetupSteps.map(step => step.image),
      ...chromeExtensionReloadSteps.map(step => step.image),
    ].filter((src): src is string => Boolean(src));

    imageSources.forEach(src => {
      const img = new Image();
      img.src = src;
    });
  }, [chromeExtensionReloadSteps, chromeExtensionSetupSteps, enterpriseChromeExtensionSetupSteps]);

  useEffect(() => {
    if (
      showChromeExtensionSetupDialog ||
      showChromeExtensionReloadDialog ||
      showEnterpriseExtensionSetup
    ) {
      preloadChromeExtensionImages();
    }
  }, [
    preloadChromeExtensionImages,
    showChromeExtensionReloadDialog,
    showChromeExtensionSetupDialog,
    showEnterpriseExtensionSetup,
  ]);

  return (
    <>
      <div
        className="relative h-screen app-background text-slate-900 dark:text-slate-100 overflow-hidden"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {/* Subtle ambient background - blends with sidebar */}
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
          <div className="absolute -top-36 left-1/4 h-[380px] w-[380px] rounded-full bg-sky-500/5 blur-[125px]"></div>
          <div className="absolute bottom-[-170px] right-[14%] h-[440px] w-[440px] rounded-full bg-blue-500/5 blur-[160px]"></div>
          <div className="absolute inset-0 bg-[linear-gradient(rgba(56,189,248,0.02)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.02)_1px,transparent_1px)] bg-[size:100px_100px] opacity-30 [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,#000_70%,transparent_110%)]"></div>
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
              <div className="pointer-events-none absolute -inset-8">
                <div className="absolute inset-0 rounded-[48px] bg-[radial-gradient(circle_at_18%_18%,rgba(59,130,246,0.35),transparent_60%)] opacity-70 blur-[110px] dark:bg-[radial-gradient(circle_at_18%_18%,rgba(37,99,235,0.3),transparent_60%)]" />
                <div className="absolute inset-0 rounded-[52px] bg-[radial-gradient(circle_at_80%_25%,rgba(192,132,252,0.28),transparent_62%)] opacity-70 blur-[120px] dark:bg-[radial-gradient(circle_at_82%_28%,rgba(147,51,234,0.28),transparent_62%)]" />
              </div>

              {/* Glass shell */}
              <div className="relative h-full w-full">
                <div className="absolute inset-0 rounded-[32px] bg-gradient-to-br from-sky-400/35 via-blue-200/25 to-indigo-200/30 opacity-95 blur-xl dark:from-slate-950/82 dark:via-blue-900/60 dark:to-slate-950/78"></div>
                <div className="relative flex h-full w-full flex-col overflow-hidden rounded-[28px] border border-white/25 bg-[rgba(15,23,42,0.04)] text-slate-900 shadow-[0_28px_90px_rgba(15,23,42,0.28)] backdrop-blur-[26px] dark:border-white/14 dark:bg-slate-950/80 dark:text-slate-100">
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
                    {currentView === 'tools-builtin' && (
                      <div className="absolute inset-0 animate-page-transition">
                        <BuiltInToolsPage />
                      </div>
                    )}
                    {currentView === 'tools-custom' && (
                      <div className="absolute inset-0 animate-page-transition">
                        <CustomToolsPage />
                      </div>
                    )}
                    {currentView === 'tools-mcp' && (
                      <div className="absolute inset-0 animate-page-transition">
                        <McpToolsPage />
                      </div>
                    )}
                    {currentView === 'devices' && (
                      <div className="absolute inset-0 animate-page-transition">
                        <DevicesPage />
                      </div>
                    )}
                    {currentView === 'devices-printers' && (
                      <div className="absolute inset-0 animate-page-transition">
                        <DevicesPrintersPage />
                      </div>
                    )}
                    {currentView === 'devices-smart-home' && (
                      <div className="absolute inset-0 animate-page-transition">
                        <DevicesSmartHomePage />
                      </div>
                    )}
                    {currentView === 'security-sessions' && (
                      <div className="absolute inset-0 animate-page-transition">
                        <SecuritySessionsPage />
                      </div>
                    )}
                    {currentView === 'apps' && (
                      <div className="absolute inset-0 animate-page-transition">
                        <AppsPage />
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
        <UpdateDialogContainer
          notifications={updateNotifications}
          onRemoveNotification={removeUpdateNotification}
          onDownload={downloadUpdate}
          onInstall={installUpdate}
        />

        {initialSetupChecked && showGeminiAutoSetupDialog && (
          <GeminiAutoSetupDialog
            isOpen={showGeminiAutoSetupDialog}
            onClose={handleCloseGeminiAutoSetup}
            onTerminalFinished={handleGeminiAutoTerminalFinished}
          />
        )}
        {initialSetupChecked && showProviderSetupDialog && (
          <ProviderSetupDialog
            isOpen={showProviderSetupDialog}
            onClose={handleCloseProviderSetup}
          />
        )}
        {initialSetupChecked && showVisionProviderSetupDialog && (
          <VisionProviderSetupDialog
            isOpen={showVisionProviderSetupDialog}
            onClose={handleCloseVisionProviderSetup}
          />
        )}

        <Dialog
          isOpen={Boolean(activeChallenge && activeChallenge.code)}
          onClose={handleDismissChallenge}
          title={t('dialogs.remoteDevice.title')}
          maxWidth="sm"
        >
          {activeChallenge ? (
            <div className="space-y-6">
              <p className="text-sm text-blue-100/80 leading-relaxed">
                {t('dialogs.remoteDevice.enterCode', {
                  device: activeChallenge.deviceLabel || t('dialogs.remoteDevice.theRemoteDevice'),
                })}
              </p>
              <div className="flex items-center gap-3">
                <div className="flex-1 rounded-2xl border border-blue-500/40 bg-slate-950/80 px-4 py-4 text-center text-4xl font-semibold tracking-[0.45em] text-blue-100">
                  {activeChallenge.code ?? '------'}
                </div>
                <button
                  type="button"
                  onClick={handleCopyChallengeCode}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-blue-400/40 bg-slate-900/70 text-blue-100 transition hover:border-blue-300 hover:text-white"
                  title={t('common.action.copy')}
                >
                  <Copy className="h-4 w-4" />
                </button>
              </div>
              <div className="space-y-1 text-xs text-blue-200/70">
                <p>
                  {t('dialogs.remoteDevice.userEmail')}:{' '}
                  <span className="font-medium text-blue-50">{activeChallenge.userEmail}</span>
                </p>
                <p>
                  {t('dialogs.remoteDevice.device')}:{' '}
                  <span className="font-medium text-blue-50">
                    {activeChallenge.deviceLabel || t('dialogs.remoteDevice.unnamedDevice')}
                  </span>
                </p>
                {activeChallenge.userAgentSummary ? (
                  <p>
                    {t('dialogs.remoteDevice.client')}:{' '}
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
                  {t('common.action.hide')}
                </button>
                <button
                  type="button"
                  onClick={handleCancelChallenge}
                  className="inline-flex items-center justify-center rounded-full border border-red-500/40 bg-red-500/10 px-4 py-2 text-xs font-semibold text-red-100 transition hover:border-red-400/60 hover:bg-red-500/20"
                >
                  {t('dialogs.remoteDevice.cancelCode')}
                </button>
              </div>
            </div>
          ) : null}
        </Dialog>

        <ConfirmDialog
          isOpen={pendingNavigationView !== null}
          onClose={handleCancelNavigation}
          onConfirm={handleConfirmNavigation}
          title={t('dialogs.unsavedChanges.title')}
          message={unsavedChangesMessage}
          confirmText={t('dialogs.unsavedChanges.leavePage')}
          cancelText={t('dialogs.unsavedChanges.stayHere')}
        />

        {/* Chrome JavaScript from Apple Events Setup Dialog */}
        <Dialog
          isOpen={showChromeJsSetupDialog}
          onClose={handleCloseChromeJsSetup}
          title={t('dialogs.browserAutomation.title')}
          maxWidth="lg"
        >
          <div className="space-y-4">
            <p className="text-sm text-blue-100/80 leading-relaxed">
              {t('dialogs.browserAutomation.instructions')}
            </p>
            <p className="text-sm text-blue-100/80 leading-relaxed">
              {t('dialogs.browserAutomation.pressSetup')}
            </p>
            <div className="rounded-lg overflow-hidden border border-blue-400/20">
              <img
                src="/chrome-js-apple-events.png"
                alt={t('dialogs.browserAutomation.imageAlt')}
                className="w-full"
              />
            </div>
            <div className="flex items-center justify-between pt-4 border-t border-blue-400/20">
              {chromeJsPolling && (
                <p className="text-xs text-blue-100/60">{t('dialogs.browserAutomation.waiting')}</p>
              )}
              <div className="flex-1" />
              <button
                type="button"
                onClick={handleChromeJsSetup}
                disabled={chromeJsPolling}
                className="inline-flex items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/20 px-4 py-2 text-xs font-semibold text-blue-100 transition hover:border-blue-400/60 hover:bg-blue-500/30 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {chromeJsPolling ? t('common.status.checking') : t('common.action.setup')}
              </button>
            </div>
          </div>
        </Dialog>

        {/* Wake Word Upsell Dialog */}
        <WakeWordUpsellDialog
          isOpen={showWakeWordUpsellDialog}
          onClose={handleCloseWakeWordUpsell}
          onEnable={handleWakeWordEnable}
        />

        <Dialog
          isOpen={showProactiveAgentPrompt}
          onClose={handleDismissProactiveAgentPrompt}
          title={t('dialogs.proactiveAgentMode.title')}
          maxWidth="sm"
        >
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-500/15">
                <Eye className="h-4 w-4 text-violet-200" />
              </div>
              <div className="flex-1">
                <p className="text-sm text-slate-100">
                  {t('dialogs.proactiveAgentMode.description')}
                </p>
                <p className="mt-2 text-xs text-slate-400">
                  {t('dialogs.proactiveAgentMode.disclaimer')}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-700/60 pt-4">
              <button
                type="button"
                onClick={handleDismissProactiveAgentPrompt}
                className="inline-flex items-center justify-center rounded-full border border-slate-600/60 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800/60"
              >
                {t('dialogs.proactiveAgentMode.later')}
              </button>
              <button
                type="button"
                onClick={handleEnableProactiveAgentMode}
                className="inline-flex items-center justify-center rounded-full border border-violet-400/50 bg-violet-500/20 px-4 py-2 text-xs font-semibold text-violet-100 transition hover:border-violet-300/60 hover:bg-violet-500/30"
              >
                {t('dialogs.proactiveAgentMode.enable')}
              </button>
            </div>
          </div>
        </Dialog>

        <Dialog
          isOpen={showChromeExtensionStoreDialog}
          onClose={handleCloseChromeExtensionStore}
          title="Install the Aglit Chrome Extension"
          maxWidth="lg"
        >
          <div className="space-y-4">
            <p className="text-sm text-blue-100/80 leading-relaxed">
              Install the official Chrome Web Store extension so Aglit can automate Chrome.
            </p>

            <div className="rounded-xl border border-blue-400/20 bg-blue-500/5 p-4 text-sm text-blue-100/80">
              <p className="font-semibold text-blue-100">Get it from the Chrome Web Store</p>
              <p className="mt-2 leading-relaxed">
                We&rsquo;ll open the store in Chrome. After installing, return here and we&rsquo;ll
                detect it automatically.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleOpenChromeWebStore}
                  className="inline-flex items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/20 px-4 py-2 text-xs font-semibold text-blue-100 transition hover:border-blue-400/60 hover:bg-blue-500/30"
                >
                  Open Chrome Web Store
                </button>
                <button
                  type="button"
                  onClick={handleCopyChromeWebStoreUrl}
                  className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                >
                  Copy link
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-blue-400/20 pt-4">
              <button
                type="button"
                onClick={handleCloseChromeExtensionStore}
                className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/70 transition hover:border-blue-400/60 hover:text-blue-100"
              >
                Not now
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowChromeExtensionStoreDialog(false);
                  setChromeExtensionSetupStep(0);
                  setForceChromeExtensionSetup(true);
                  setShowChromeExtensionSetupDialog(true);
                }}
                className="inline-flex items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/20 px-4 py-2 text-xs font-semibold text-blue-100 transition hover:border-blue-400/60 hover:bg-blue-500/30"
              >
                Install unpacked instead
              </button>
            </div>
          </div>
        </Dialog>

        <Dialog
          isOpen={showChromeExtensionReconnectDialog}
          onClose={handleCloseChromeExtensionReconnect}
          title="Reconnect the Aglit Chrome Extension"
          maxWidth="lg"
        >
          <div className="space-y-4">
            <p className="text-sm text-blue-100/80 leading-relaxed">
              The extension is installed, but it isn&rsquo;t connected. Reload the extension to
              restore the native messaging link.
            </p>

            <div className="rounded-xl border border-blue-400/20 bg-blue-500/5 p-4 text-sm text-blue-100/80">
              <p className="font-semibold text-blue-100">Reload the extension</p>
              <p className="mt-2 leading-relaxed">
                Open the extension details page, confirm the extension is enabled, and press Reload.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {!isWindows && (
                  <button
                    type="button"
                    onClick={handleOpenChromeExtensionDetails}
                    className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                  >
                    Open extension details
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCopyChromeExtensionDetailsUrl}
                  className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                >
                  Copy details link
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-blue-400/20 pt-4">
              <button
                type="button"
                onClick={handleCloseChromeExtensionReconnect}
                className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/70 transition hover:border-blue-400/60 hover:text-blue-100"
              >
                Not now
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleRetryChromeExtensionConnection();
                }}
                className="inline-flex items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/20 px-4 py-2 text-xs font-semibold text-blue-100 transition hover:border-blue-400/60 hover:bg-blue-500/30"
              >
                Retry connection
              </button>
            </div>
          </div>
        </Dialog>

        <Dialog
          isOpen={showEnterpriseExtensionSetup}
          onClose={handleCloseEnterpriseExtensionSetup}
          title="Enterprise Extension Setup"
          maxWidth="lg"
        >
          {(() => {
            const currentStep =
              enterpriseChromeExtensionSetupSteps[enterpriseChromeExtensionSetupStep] ??
              enterpriseChromeExtensionSetupSteps[0];
            return (
              <div className="space-y-4">
                <p className="text-sm text-blue-100/80 leading-relaxed">
                  Use this flow to install the unpacked extension in managed environments.
                </p>

                <div
                  ref={enterpriseChromeExtensionSetupPillsRef}
                  className="flex gap-2 overflow-x-auto pb-2 text-xs text-blue-100/70 scroll-smooth overscroll-x-contain"
                >
                  {enterpriseChromeExtensionSetupSteps.map((step, index) => {
                    const isActive = index === enterpriseChromeExtensionSetupStep;
                    const isCompleted = index < enterpriseChromeExtensionSetupStep;
                    return (
                      <button
                        key={step.title}
                        type="button"
                        onClick={() => setEnterpriseChromeExtensionSetupStep(index)}
                        data-active-step={isActive ? 'true' : 'false'}
                        className={`flex items-center gap-2 rounded-full border px-3 py-1 transition ${
                          isActive
                            ? 'border-blue-400/60 bg-blue-500/20 text-blue-100'
                            : isCompleted
                              ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100'
                              : 'border-blue-500/10 bg-blue-500/5 text-blue-100/60'
                        }`}
                      >
                        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-500/20 text-[10px] font-semibold text-blue-100">
                          {index + 1}
                        </span>
                        <span className="whitespace-nowrap">{step.title}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="rounded-xl border border-blue-400/20 bg-blue-500/5 p-4 text-sm text-blue-100/80">
                  <p className="font-semibold text-blue-100">{currentStep.title}</p>
                  <p className="mt-2 leading-relaxed">{currentStep.description}</p>
                  {isWindows && currentStep.title === 'Open chrome://extensions' && (
                    <button
                      type="button"
                      onClick={handleCopyChromeExtensionsUrl}
                      className="mt-3 inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                    >
                      Copy chrome://extensions
                    </button>
                  )}
                  {currentStep.title === 'Enable user scripts' && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {!isWindows && (
                        <button
                          type="button"
                          onClick={handleOpenChromeExtensionDetails}
                          className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                        >
                          Open extension details
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleCopyChromeExtensionDetailsUrl}
                        className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                      >
                        Copy details link
                      </button>
                    </div>
                  )}
                  {currentStep.image && (
                    <div className="mt-4 overflow-hidden rounded-lg border border-blue-400/20">
                      <img src={currentStep.image} alt={currentStep.title} className="w-full" />
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-blue-400/20 pt-4">
                  <button
                    type="button"
                    onClick={() =>
                      setEnterpriseChromeExtensionSetupStep(
                        Math.max(0, enterpriseChromeExtensionSetupStep - 1)
                      )
                    }
                    disabled={enterpriseChromeExtensionSetupStep === 0}
                    className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/70 transition hover:border-blue-400/60 hover:text-blue-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={currentStep.onAction}
                    disabled={currentStep.disabled}
                    className="inline-flex items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/20 px-5 py-2 text-xs font-semibold text-blue-100 transition hover:border-blue-400/60 hover:bg-blue-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {currentStep.actionLabel}
                  </button>
                </div>
              </div>
            );
          })()}
        </Dialog>

        <Dialog
          isOpen={showChromeExtensionSetupDialog}
          onClose={handleCloseChromeExtensionSetup}
          title="Install the Aglit Chrome Extension"
          maxWidth="lg"
        >
          {(() => {
            const currentStep =
              chromeExtensionSetupSteps[chromeExtensionSetupStep] ?? chromeExtensionSetupSteps[0];
            return (
              <div className="space-y-4">
                <p className="text-sm text-blue-100/80 leading-relaxed">
                  Download the extension bundle, then enable user scripts so Aglit can automate
                  Chrome.
                </p>

                <div
                  ref={chromeExtensionSetupPillsRef}
                  className="flex gap-2 overflow-x-auto pb-2 text-xs text-blue-100/70 scroll-smooth overscroll-x-contain"
                >
                  {chromeExtensionSetupSteps.map((step, index) => {
                    const isActive = index === chromeExtensionSetupStep;
                    const isCompleted = index < chromeExtensionSetupStep;
                    return (
                      <button
                        key={step.title}
                        type="button"
                        onClick={() => setChromeExtensionSetupStep(index)}
                        data-active-step={isActive ? 'true' : 'false'}
                        className={`flex items-center gap-2 rounded-full border px-3 py-1 transition ${
                          isActive
                            ? 'border-blue-400/60 bg-blue-500/20 text-blue-100'
                            : isCompleted
                              ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100'
                              : 'border-blue-500/10 bg-blue-500/5 text-blue-100/60'
                        }`}
                      >
                        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-500/20 text-[10px] font-semibold text-blue-100">
                          {index + 1}
                        </span>
                        <span className="whitespace-nowrap">{step.title}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="rounded-xl border border-blue-400/20 bg-blue-500/5 p-4 text-sm text-blue-100/80">
                  <p className="font-semibold text-blue-100">{currentStep.title}</p>
                  <p className="mt-2 leading-relaxed">{currentStep.description}</p>
                  {isWindows && currentStep.title === 'Open chrome://extensions' && (
                    <button
                      type="button"
                      onClick={handleCopyChromeExtensionsUrl}
                      className="mt-3 inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                    >
                      Copy chrome://extensions
                    </button>
                  )}
                  {currentStep.title === 'Enable user scripts' && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {!isWindows && (
                        <button
                          type="button"
                          onClick={handleOpenChromeExtensionDetails}
                          className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                        >
                          Open extension details
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleCopyChromeExtensionDetailsUrl}
                        className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                      >
                        Copy details link
                      </button>
                    </div>
                  )}
                  {currentStep.image && (
                    <div className="mt-4 overflow-hidden rounded-lg border border-blue-400/20">
                      <img src={currentStep.image} alt={currentStep.title} className="w-full" />
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-blue-400/20 pt-4">
                  <button
                    type="button"
                    onClick={() =>
                      setChromeExtensionSetupStep(Math.max(0, chromeExtensionSetupStep - 1))
                    }
                    disabled={chromeExtensionSetupStep === 0}
                    className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/70 transition hover:border-blue-400/60 hover:text-blue-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={currentStep.onAction}
                    disabled={currentStep.disabled}
                    className="inline-flex items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/20 px-5 py-2 text-xs font-semibold text-blue-100 transition hover:border-blue-400/60 hover:bg-blue-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {currentStep.actionLabel}
                  </button>
                </div>
              </div>
            );
          })()}
        </Dialog>

        <Dialog
          isOpen={showChromeExtensionReloadDialog}
          onClose={handleCloseChromeExtensionReload}
          title="Reload the Aglit Chrome Extension"
          maxWidth="lg"
        >
          {(() => {
            const currentStep =
              chromeExtensionReloadSteps[chromeExtensionReloadStep] ??
              chromeExtensionReloadSteps[0];
            return (
              <div className="space-y-4">
                <p className="text-sm text-blue-100/80 leading-relaxed">
                  A newer bundled extension is ready. Reload the unpacked extension to apply
                  updates.
                </p>

                <div
                  ref={chromeExtensionReloadPillsRef}
                  className="flex gap-2 overflow-x-auto pb-2 text-xs text-blue-100/70 scroll-smooth overscroll-x-contain"
                >
                  {chromeExtensionReloadSteps.map((step, index) => {
                    const isActive = index === chromeExtensionReloadStep;
                    const isCompleted = index < chromeExtensionReloadStep;
                    return (
                      <button
                        key={step.title}
                        type="button"
                        onClick={() => setChromeExtensionReloadStep(index)}
                        data-active-step={isActive ? 'true' : 'false'}
                        className={`flex items-center gap-2 rounded-full border px-3 py-1 transition ${
                          isActive
                            ? 'border-blue-400/60 bg-blue-500/20 text-blue-100'
                            : isCompleted
                              ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100'
                              : 'border-blue-500/10 bg-blue-500/5 text-blue-100/60'
                        }`}
                      >
                        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-500/20 text-[10px] font-semibold text-blue-100">
                          {index + 1}
                        </span>
                        <span className="whitespace-nowrap">{step.title}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="rounded-xl border border-blue-400/20 bg-blue-500/5 p-4 text-sm text-blue-100/80">
                  <p className="font-semibold text-blue-100">{currentStep.title}</p>
                  <p className="mt-2 leading-relaxed">{currentStep.description}</p>
                  {isWindows && currentStep.title === 'Open chrome://extensions' && (
                    <button
                      type="button"
                      onClick={handleCopyChromeExtensionsUrl}
                      className="mt-3 inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                    >
                      Copy chrome://extensions
                    </button>
                  )}
                  {currentStep.image && (
                    <div className="mt-4 overflow-hidden rounded-lg border border-blue-400/20">
                      <img src={currentStep.image} alt={currentStep.title} className="w-full" />
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-blue-400/20 pt-4">
                  <button
                    type="button"
                    onClick={() =>
                      setChromeExtensionReloadStep(Math.max(0, chromeExtensionReloadStep - 1))
                    }
                    disabled={chromeExtensionReloadStep === 0}
                    className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/70 transition hover:border-blue-400/60 hover:text-blue-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={currentStep.onAction}
                    disabled={currentStep.disabled}
                    className="inline-flex items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/20 px-5 py-2 text-xs font-semibold text-blue-100 transition hover:border-blue-400/60 hover:bg-blue-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {currentStep.actionLabel}
                  </button>
                </div>
              </div>
            );
          })()}
        </Dialog>
      </div>
    </>
  );
}

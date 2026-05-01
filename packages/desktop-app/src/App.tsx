import { type TypedTFunction, useTypedTranslation } from '@/i18n';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  AVATAR_MODELS,
  P1DesktopInput,
  ROOT_AGENT_AVATAR_ID,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
  type TranslationKey,
  buildWorkspaceReferenceIconPath,
} from '@aglit-ai/types';
import { Copy, Eye } from 'lucide-react';

import type { ScreenOverlayState } from '../shared/screen-overlay';
// Load debug tools
import analyticsService from './analytics';
import { typedApi } from './api/desktop-api';
import { ConfirmDialog, Dialog } from './components/Dialog';
import { ErrorToastContainer } from './components/ErrorToast';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastNotification';
import { UpdateDialogContainer } from './components/UpdateDialog';
import { UpgradePlanDialog } from './components/UpgradePlanDialog';
import { RemoteDesktopWebRtcHostProvider } from './components/chat/RemoteDesktopWebRtcHost';
import { preloadVRM } from './components/chat/voice';
import { RemoteDesktopDownloadActions } from './components/remote/RemoteDesktopDownloadActions';
import {
  ProviderSetupDialog,
  VisionProviderSetupDialog,
} from './components/setup/ProviderSetupDialog';
import { UnifiedSetupWizard } from './components/setup/wizard/UnifiedSetupWizard';
import { SecureImage } from './components/shared/SecureMedia';
import {
  getApiBaseUrl,
  getDesktopLocalPackageResourceUrl,
  isRemotePublicChatPagePath,
  isRemoteWorkspacePagePath,
} from './config/api';
import { useActiveSessionsStream } from './hooks/useActiveSessionsStream';
import { useAuth } from './hooks/useAuth';
import { useAutoUpdater } from './hooks/useAutoUpdater';
import { useConsoleErrorToast } from './hooks/useConsoleErrorToast';
import { createConversationPipeline } from './hooks/useConversationPipeline';
import { useToastStore } from './hooks/useToast';
import executeTool from './hooks/useToolsAPI';
import { useSubscriptionSync, useUserContext } from './hooks/useUser';
import { useWorkspace } from './hooks/useWorkspace';
import { useWorkspaceBranding, useWorkspaceThemeStyle } from './hooks/useWorkspaceBranding';
import { DashboardPage } from './pages/DashboardPage';
import { NewChatPage } from './pages/NewChatPage';
import { RemoteChatPage } from './pages/RemoteChatPage';
import { AgentsPage } from './pages/agent/AgentsPage';
import { WorkspacePage } from './pages/aglits/WorkspacePage';
import { AppsPage } from './pages/apps/AppsPage';
import { BrowserPage } from './pages/browser/BrowserPage';
import { AdminConsolePage, CompanyDevicesPage } from './pages/company/CompanyDevicesPage';
import { ContainersPage } from './pages/containers/ContainersPage';
import { DevicesPage } from './pages/devices/DevicesPage';
import { DevicesPrintersPage } from './pages/devices/DevicesPrintersPage';
import { DevicesSmartHomePage } from './pages/devices/DevicesSmartHomePage';
import { DevicesTvPage } from './pages/devices/DevicesTvPage';
import { SecuritySessionsPage } from './pages/security/SecuritySessionsPage';
import { SkillsPage } from './pages/skills/SkillsPage';
import { TasksPage } from './pages/task/TasksPage';
import { BuiltInToolsPage, CustomToolsPage, McpToolsPage } from './pages/tools/ToolsCategoryPage';
import { WidgetsPage } from './pages/widgets/WidgetsPage';
import { useAgentStore } from './stores/agentStore';
import { View, usePageStore } from './stores/pageStore';
import { useProfileNavigationStore } from './stores/profileNavigationStore';
import { useProviderSettingsStore as providerSettingsStore } from './stores/providerSettingsStore';
import { useSessionConversationStore } from './stores/sessionConversationStore';
import { useSettingsStore } from './stores/settingsStore';
import { useUnsavedChangesStore } from './stores/unsavedChangesStore';
import { useVoiceServiceStore } from './stores/voiceServiceStore';
import { useWorkspaceAccessStore } from './stores/workspaceAccessStore';
import { getAssetPath } from './utils/assets';
import './utils/debugHelpers';
import { syncRemoteScopedUrlForView } from './utils/remoteScopedNavigation';
import { type SetupStepKey } from './utils/setupChecks';
import {
  getUserTierFromPlan,
  isCompanyPlan,
  isPaidPlan,
  toPlanCardId,
} from './utils/subscriptionPlans';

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
const DEPENDENCY_INSTALL_POLL_INTERVAL_MS = 1200;
const DEPENDENCY_INSTALL_TIMEOUT_MS = 20 * 60 * 1000;
const TRIAL_UPGRADE_NAG_INTERVAL_MS = 15 * 60 * 1000;
const SCREEN_OVERLAY_MIN_VISIBLE_MS = 6000;

const DEPENDENCY_SPLASH_LABEL_KEYS: Record<string, TranslationKey> = {
  chrome: 'common.startup.dependencies.chrome',
  podman: 'common.startup.dependencies.containers',
  cloudflared: 'common.startup.dependencies.anywhereAccess',
  ffmpeg: 'common.startup.dependencies.mediaTools',
  python: 'common.startup.dependencies.python',
  whisper: 'common.startup.dependencies.speechRecognition',
  vision: 'common.startup.dependencies.vision',
  'kokoro-tts': 'common.startup.dependencies.voice',
};

const isAppDebugLoggingEnabled = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return window.localStorage?.getItem('aglit-debug-app') === '1';
  } catch {
    return false;
  }
};

const setSplashStatusText = (message: string): void => {
  const statusEl = document.getElementById('initial-startup-status');
  if (statusEl) {
    const trimmed = message.trim();
    const nextText = trimmed.endsWith('...') ? trimmed : `${trimmed}...`;
    if (statusEl.textContent === nextText) {
      return;
    }
    statusEl.classList.add('is-updating');
    window.setTimeout(() => {
      statusEl.textContent = nextText;
      statusEl.classList.remove('is-updating');
    }, 90);
  }
};

const getDependencyLabel = (dependencyId: string | null | undefined, t: TypedTFunction): string => {
  if (!dependencyId) {
    return t('common.startup.dependencies.generic');
  }
  const normalized = dependencyId.trim().toLowerCase();
  const translationKey = DEPENDENCY_SPLASH_LABEL_KEYS[normalized];
  if (translationKey) {
    return t(translationKey);
  }
  return normalized.replace(/[-_]+/g, ' ');
};

const resolveWorkspaceLogoSrc = (
  workspaceId?: string,
  companyLogoUrl?: string,
  documentIconUrl?: string
): string | null => {
  const rawLogo =
    (typeof documentIconUrl === 'string' && documentIconUrl.trim()) ||
    (typeof companyLogoUrl === 'string' && companyLogoUrl.trim()) ||
    '';
  if (!rawLogo) {
    return null;
  }
  if (
    /^https?:\/\//i.test(rawLogo) ||
    rawLogo.startsWith('/') ||
    rawLogo.startsWith('./') ||
    rawLogo.startsWith('../')
  ) {
    return rawLogo;
  }
  const normalizedReferenceId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!normalizedReferenceId) {
    return null;
  }
  if (!rawLogo.startsWith('./') && !rawLogo.startsWith('../')) {
    return getDesktopLocalPackageResourceUrl(
      buildWorkspaceReferenceIconPath(normalizedReferenceId)
    );
  }
  return getDesktopLocalPackageResourceUrl(buildWorkspaceReferenceIconPath(normalizedReferenceId));
};

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'AGLIT_SIDEBAR_COLLAPSED';

const DEVELOPER_ONLY_VIEWS: View[] = [
  'agents',
  'tasks',
  'tools-builtin',
  'tools-custom',
  'tools-mcp',
  'skills',
  'devices',
  'devices-tv',
  'devices-smart-home',
  'devices-printers',
  'widgets',
  'apps',
  'browser',
  'container',
];

const isDeveloperOnlyView = (view: View): boolean => DEVELOPER_ONLY_VIEWS.includes(view);

type WorkspaceAccessResponse = {
  success?: boolean;
  canAccessWorkspacePage?: boolean;
};

type RemoteDevicesAccessResponse = {
  success?: boolean;
  registrations?: Array<unknown>;
};

type RemoteSessionsAccessResponse = {
  success?: boolean;
  summary?: Pick<RemoteSessionSummary, 'sessions'>;
};

const canAccessView = (
  view: View,
  options: {
    developerModeEnabled: boolean;
    canAccessWorkspacePage: boolean;
    canAccessCompanyDevicesPage: boolean;
    canAccessRemoteSessionsPage: boolean;
  }
): boolean => {
  if (view === 'aglits') {
    return options.canAccessWorkspacePage;
  }
  if (view === 'company-devices') {
    return options.canAccessCompanyDevicesPage;
  }
  if (view === 'security-sessions') {
    return options.canAccessRemoteSessionsPage;
  }
  if (isDeveloperOnlyView(view)) {
    return options.developerModeEnabled;
  }
  return true;
};

interface AppProps {
  remoteScoped?: boolean;
  initialView?: View;
  hideRemoteWorkspaceBanner?: boolean;
  remoteAuthenticated?: boolean;
  remoteAuthResolved?: boolean;
  remoteAccountLabel?: string | null;
  remoteAccountSecondaryLabel?: string | null;
  onRemoteAccountLogout?: (() => void | Promise<void>) | null;
  remoteHeaderDevices?: Array<{
    deviceId: string;
    deviceName: string;
  }>;
  remoteHeaderSelectedDeviceId?: string | null;
  onSelectRemoteHeaderDevice?: ((deviceId: string) => void) | null;
  onSelectRemoteHeaderWorkspace?: ((workspaceId: string) => void) | null;
}

// Window typings are declared in src/electron.d.ts
// Aglit AI - AI-powered workspace with modern design and chat functionality
export default function App({
  remoteScoped = false,
  initialView,
  hideRemoteWorkspaceBanner = false,
  remoteAuthenticated = false,
  remoteAuthResolved = false,
  remoteAccountLabel = null,
  remoteAccountSecondaryLabel = null,
  onRemoteAccountLogout = null,
  remoteHeaderDevices = [],
  remoteHeaderSelectedDeviceId = null,
  onSelectRemoteHeaderDevice = null,
  onSelectRemoteHeaderWorkspace = null,
}: AppProps = {}) {
  const { t } = useTypedTranslation();
  const currentView = usePageStore(state => state.currentView);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const [hasMountedNewChatOnce, setHasMountedNewChatOnce] = useState(() => remoteScoped);
  const activeWorkspaceAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const { selectedWorkspace: shellWorkspace } = useWorkspace({
    forcedReferenceId: remoteScoped ? (activeWorkspaceAccess?.workspaceId ?? null) : null,
  });
  const shellWorkspaceThemeStyle = useWorkspaceThemeStyle(shellWorkspace);
  const shellWorkspaceBranding = useWorkspaceBranding(shellWorkspace);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    try {
      const storedValue = window.localStorage?.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
      return storedValue === null ? true : storedValue === 'true';
    } catch {
      return true;
    }
  });
  const trafficLightRef = useRef<HTMLDivElement>(null);
  const initialRemoteViewAppliedRef = useRef(false);
  const hasSyncedRemoteScopedUrlRef = useRef(false);

  // Set platform CSS class on <html> for platform-specific styling (e.g., title bar padding)
  useEffect(() => {
    const platform = (window as any).electronAPI?.platform;
    if (platform) {
      document.documentElement.classList.add(`platform-${platform}`);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const pathname = window.location?.pathname || '';
    const isRemoteRuntimeSurface =
      isRemotePublicChatPagePath(pathname) ||
      isRemoteWorkspacePagePath(pathname) ||
      pathname.startsWith('/remote-access/');
    if (isRemoteRuntimeSurface) {
      return;
    }
    delete (window as any).__CHAT_MODE__;
    delete (window as any).__REMOTE_CHAT_SCOPE__;
    delete (window as any).__REMOTE_RUNTIME_API_BASE_PATH__;
    delete (window as any).__REMOTE_CHAT_BASE_PATH__;
    const injectedBaseUrl =
      typeof (window as any).__API_BASE_URL__ === 'string'
        ? (window as any).__API_BASE_URL__.trim()
        : '';
    if (injectedBaseUrl.startsWith('http://') && injectedBaseUrl.includes('/remote-access/')) {
      try {
        (window as any).__API_BASE_URL__ = new URL(injectedBaseUrl).origin;
      } catch {
        // Ignore malformed injected URLs; config/api.ts also sanitizes on read.
      }
    }
  }, []);

  const hasUnsavedChanges = useUnsavedChangesStore(state => state.hasUnsavedChanges());
  const unsavedChangesMessage = useUnsavedChangesStore(state => state.getWarningMessage());
  const [pendingNavigationView, setPendingNavigationView] = useState<View | null>(null);

  const resolveViewPath = useCallback((view: View) => {
    switch (view) {
      case 'aglits':
        return '/aglits';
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
      case 'skills':
        return '/skills';
      case 'security-sessions':
        return '/security/sessions';
      case 'devices':
        return '/security/devices';
      case 'devices-tv':
        return '/security/devices/tv';
      case 'devices-printers':
        return '/security/devices/printers';
      case 'devices-smart-home':
        return '/security/devices/smart-home';
      case 'widgets':
        return '/widgets';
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

  useEffect(() => {
    let lastSignature = '';
    let lastSentAt = 0;

    const shouldSkipDuplicate = (signature: string): boolean => {
      const now = Date.now();
      if (signature === lastSignature && now - lastSentAt < 2000) {
        return true;
      }
      lastSignature = signature;
      lastSentAt = now;
      return false;
    };

    const onUnhandledError = (event: ErrorEvent) => {
      const message = (event.message || 'Unknown renderer error').slice(0, 240);
      const signature = `${message}:${event.filename || ''}:${event.lineno || 0}:${event.colno || 0}`;
      if (shouldSkipDuplicate(signature)) {
        return;
      }
      analyticsService.trackEvent('app_unhandled_error', {
        message,
        filename: event.filename || undefined,
        line: event.lineno || undefined,
        column: event.colno || undefined,
      });
    };

    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason =
        typeof event.reason === 'string'
          ? event.reason
          : event.reason instanceof Error
            ? event.reason.message
            : 'Unhandled rejection';
      const message = String(reason || 'Unhandled rejection').slice(0, 240);
      const signature = `promise:${message}`;
      if (shouldSkipDuplicate(signature)) {
        return;
      }
      analyticsService.trackEvent('app_unhandled_rejection', {
        message,
      });
    };

    window.addEventListener('error', onUnhandledError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => {
      window.removeEventListener('error', onUnhandledError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  }, []);

  // Guided setup dialogs
  const [showProviderSetupDialog, setShowProviderSetupDialog] = useState(false);
  const [showVisionProviderSetupDialog, setShowVisionProviderSetupDialog] = useState(false);
  const [showTrialUpgradeDialog, setShowTrialUpgradeDialog] = useState(false);
  const [showWorkspacePlanUpgradeDialog, setShowWorkspacePlanUpgradeDialog] = useState(false);
  const [initialSetupChecked, setInitialSetupChecked] = useState(() => remoteScoped);
  const [dependencyInstallChecked, setDependencyInstallChecked] = useState(() => remoteScoped);
  const [skipSetupFlag, setSkipSetupFlag] = useState(() =>
    remoteScoped ? true : resolveSkipSetupFlag()
  );
  const dependencyInstallTriggeredRef = useRef(false);

  // Proactive autopilot prompt
  const [showProactiveAgentPrompt, setShowProactiveAgentPrompt] = useState(false);
  const proactiveAgentPromptDoneRef = useRef(false);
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
  const {
    user,
    isAuthenticated: storeIsAuthenticated,
    isAuthResolved: storeIsAuthResolved,
  } = useAuth();
  const isAuthenticated = remoteScoped ? remoteAuthenticated : storeIsAuthenticated;
  const isAuthResolved = remoteScoped ? remoteAuthResolved : storeIsAuthResolved;
  const isBootstrapping = !initialSetupChecked || !dependencyInstallChecked;
  const lastAglitSyncIdentityRef = useRef<string | null>(null);

  // Hide HTML splash when app is ready (APIs loaded)
  useEffect(() => {
    if (!isBootstrapping) {
      const requestHide = (window as any).__AGLIT_REQUEST_STARTUP_HIDE__;
      if (typeof requestHide === 'function') {
        requestHide();
        return;
      }
      const splash = document.getElementById('initial-startup-screen');
      if (splash) {
        splash.classList.add('startup-hidden');
        setTimeout(() => splash.remove(), 900);
      }
    }
  }, [isBootstrapping]);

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
  } = useAutoUpdater({ emitAnalytics: true, analyticsSource: 'app_shell' });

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
  const isWorkspaceRemoteContext =
    typeof window !== 'undefined' &&
    (((window as any).__CHAT_MODE__ === 'workspace' ||
      isRemoteWorkspacePagePath(window.location.pathname)) ??
      false);
  const isPublicRemoteContext =
    typeof window !== 'undefined' &&
    (((window as any).__CHAT_MODE__ === 'public' ||
      isRemotePublicChatPagePath(window.location.pathname)) ??
      false);
  const isDemoComputer =
    typeof window !== 'undefined' && (window as any).__AGLIT_DEMO_COMPUTER__ === true;
  const isOverlayWindow =
    typeof window !== 'undefined' && Boolean((window as any).avatarOverlayAPI);
  const interactiveLearningEnabled = providerSettingsStore(
    state => state.interactiveLearningEnabled
  );
  const developerModeEnabled = providerSettingsStore(state => state.developerModeEnabled);
  const [hasWorkspaceAdminAccess, setHasWorkspaceAdminAccess] = useState(false);
  const [hasCompanyDevicesPage, setHasCompanyDevicesPage] = useState(false);
  const [hasRemoteSessionsPage, setHasRemoteSessionsPage] = useState(false);
  const canAccessWorkspacePage = hasWorkspaceAdminAccess;
  const proactiveUILearningEnabled = providerSettingsStore(
    state => state.proactiveUILearningEnabled
  );
  const [trayDesktopRecordingEnabled, setTrayDesktopRecordingEnabled] = useState(false);
  const wakeWordSummonEnabled = providerSettingsStore(state => state.wakeWordSummonEnabled);
  const proactiveAgentModeEnabled = providerSettingsStore(state => state.proactiveAgentModeEnabled);
  const setProactiveAgentModeEnabled = providerSettingsStore(
    state => state.setProactiveAgentModeEnabled
  );
  const agents = useAgentStore(state => state.agents);
  const conversations = useSessionConversationStore(state => state.conversations);
  const voiceConnectionState = useVoiceServiceStore(state => state.connectionState);
  const voiceConnectionReasons = useVoiceServiceStore(state => state.connectionReasons);
  const voiceIsCapturing = useVoiceServiceStore(state => state.isCapturing);

  useEffect(() => {
    if (!remoteScoped || !initialView) {
      return;
    }
    if (initialRemoteViewAppliedRef.current) {
      return;
    }
    initialRemoteViewAppliedRef.current = true;
    if (currentView !== initialView) {
      setCurrentView(initialView);
    }
  }, [currentView, initialView, remoteScoped, setCurrentView]);

  useEffect(() => {
    if (remoteScoped) {
      if (!hasMountedNewChatOnce) {
        setHasMountedNewChatOnce(true);
      }
      return;
    }
    if (currentView !== 'new-chat' || hasMountedNewChatOnce) {
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      setHasMountedNewChatOnce(true);
    });

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [currentView, hasMountedNewChatOnce, remoteScoped]);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      (window.location.hostname !== 'localhost' &&
        window.location.hostname !== '127.0.0.1' &&
        !window.location.hostname.endsWith('.localhost'))
    ) {
      return;
    }
    try {
      const payload = {
        remoteScoped,
        initialView,
        currentView,
        hasMountedNewChatOnce,
        isAuthenticated,
        isAuthResolved,
      };
      const debugNodeId = 'aglit-app-debug';
      const existingNode = document.getElementById(debugNodeId);
      const serialized = JSON.stringify(payload);
      if (existingNode) {
        existingNode.textContent = serialized;
      } else {
        const node = document.createElement('script');
        node.id = debugNodeId;
        node.type = 'application/json';
        node.textContent = serialized;
        document.head?.appendChild(node);
      }
    } catch {
      // best effort dev-only debug signal
    }
  }, [
    currentView,
    hasMountedNewChatOnce,
    initialView,
    isAuthenticated,
    isAuthResolved,
    remoteScoped,
  ]);

  useActiveSessionsStream(
    (isDesktop ? isAuthResolved : isAuthenticated && isAuthResolved) &&
      !isPublicRemoteContext &&
      !isWorkspaceRemoteContext
  );

  // Subscription sync
  const { syncNow } = useSubscriptionSync();
  const subscription = useUserContext(state => state.subscription);

  const setPendingAgentImport = usePageStore(state => state.setPendingAgentImport);
  const requestTaskNavigation = usePageStore(state => state.requestTaskNavigation);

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
    if (!isDesktop || !window.electronAPI?.on) {
      return;
    }
    const electronAPI = window.electronAPI;
    const handleTrayRecordingChanged = (payload?: { enabled?: boolean }) => {
      setTrayDesktopRecordingEnabled(payload?.enabled === true);
    };
    electronAPI.on?.('proactive-learning:tray-recording-changed', handleTrayRecordingChanged);
    return () => {
      electronAPI.removeListener?.(
        'proactive-learning:tray-recording-changed',
        handleTrayRecordingChanged
      );
    };
  }, [isDesktop]);

  useEffect(() => {
    if (!isDesktop || !window.electronAPI?.invoke) return;
    const desktopActionRecordingEnabled = proactiveUILearningEnabled || trayDesktopRecordingEnabled;
    if (!desktopActionRecordingEnabled || isOverlayWindow) return;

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
  }, [isDesktop, proactiveUILearningEnabled, trayDesktopRecordingEnabled, isOverlayWindow]);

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

  // Handle chat deep links (aglit-ai://chats/{sessionId})
  useEffect(() => {
    if (!isDesktop || isOverlayWindow) return;

    const electronAPI = (window as any).electronAPI as
      | {
          onOpenChat?: (
            callback: (data: {
              sessionId: string;
              agentId: string;
              mode?: 'text' | 'voice';
              skipIntroPhrase?: boolean;
            }) => void
          ) => () => void;
          avatarMode?: {
            enable?: (
              agentId: string,
              sessionId: string | null,
              mode: 'text' | 'voice',
              options?: {
                skipMinimize?: boolean;
                skipIntroPhrase?: boolean;
              }
            ) => Promise<{ success: boolean; error?: string }>;
          };
        }
      | undefined;

    if (!electronAPI?.onOpenChat) return;

    const cleanup = electronAPI.onOpenChat(async data => {
      const sessionId = typeof data?.sessionId === 'string' ? data.sessionId.trim() : '';
      const agentId = typeof data?.agentId === 'string' ? data.agentId.trim() : '';
      const mode: 'text' | 'voice' = data?.mode === 'voice' ? 'voice' : 'text';
      if (!sessionId || !agentId) {
        console.warn('[App] Chat deep link missing sessionId/agentId:', data);
        return;
      }
      if (!electronAPI.avatarMode?.enable) {
        console.warn('[App] avatarMode.enable not available; cannot open chat deep link:', data);
        return;
      }
      try {
        console.log('[App] Opening chat deep link:', { agentId, sessionId, mode });
        await electronAPI.avatarMode.enable(agentId, sessionId, mode, {
          skipMinimize: true,
          skipIntroPhrase: data?.skipIntroPhrase === true,
        });
      } catch (error) {
        console.warn('[App] Failed to open chat deep link:', error);
      }
    });

    return cleanup;
  }, [isDesktop, isOverlayWindow]);

  useEffect(() => {
    if (!isDesktop || isOverlayWindow) return;

    const electronAPI = (window as any).electronAPI as
      | {
          onDeepLinkNavigate?: (
            callback: (data: {
              view:
                | 'home'
                | 'aglits'
                | 'agents'
                | 'tasks'
                | 'chat'
                | 'container'
                | 'browser'
                | 'widgets';
              sourceUrl?: string;
              searchQuery?: string;
              agentId?: string;
              taskId?: string;
              containerProfileId?: string;
              browserProfileId?: string;
              workspaceId?: string;
              resourceType?: 'agent' | 'task' | 'skill' | 'custom_tool';
              resourceId?: string;
            }) => void
          ) => () => void;
        }
      | undefined;
    if (!electronAPI?.onDeepLinkNavigate) return;

    const cleanup = electronAPI.onDeepLinkNavigate(data => {
      const view = data?.view;
      if (!view) {
        return;
      }

      if (view === 'tasks') {
        if (typeof data.taskId === 'string' && data.taskId.trim()) {
          requestTaskNavigation(data.taskId.trim());
        }
        setCurrentView('tasks');
        return;
      }

      if (view === 'aglits') {
        if (
          !canAccessView('aglits', {
            developerModeEnabled,
            canAccessWorkspacePage,
            canAccessCompanyDevicesPage: hasCompanyDevicesPage,
            canAccessRemoteSessionsPage: hasRemoteSessionsPage,
          })
        ) {
          setCurrentView('new-chat');
          return;
        }
        usePageStore.getState().requestAglitNavigation({
          workspaceId:
            typeof data.workspaceId === 'string' && data.workspaceId.trim().length > 0
              ? data.workspaceId.trim()
              : undefined,
          resourceType:
            data.resourceType === 'agent' ||
            data.resourceType === 'task' ||
            data.resourceType === 'skill' ||
            data.resourceType === 'custom_tool'
              ? data.resourceType
              : undefined,
          resourceId:
            typeof data.resourceId === 'string' && data.resourceId.trim().length > 0
              ? data.resourceId.trim()
              : undefined,
          sourceUrl:
            typeof data.sourceUrl === 'string' && data.sourceUrl.trim().length > 0
              ? data.sourceUrl
              : undefined,
        });
        setCurrentView('aglits');
        return;
      }

      if (view === 'browser') {
        if (typeof data.browserProfileId === 'string' && data.browserProfileId.trim()) {
          useProfileNavigationStore.getState().requestNavigation({
            type: 'browser',
            profileId: data.browserProfileId.trim(),
            createdAt: Date.now(),
          });
        }
        setCurrentView('browser');
        return;
      }

      if (view === 'container') {
        if (typeof data.containerProfileId === 'string' && data.containerProfileId.trim()) {
          useProfileNavigationStore.getState().requestNavigation({
            type: 'container',
            profileId: data.containerProfileId.trim(),
            createdAt: Date.now(),
          });
        }
        setCurrentView('container');
        return;
      }

      if (view === 'chat') {
        setCurrentView('chat');
        const query = typeof data.searchQuery === 'string' ? data.searchQuery.trim() : '';
        if (query) {
          window.dispatchEvent(
            new CustomEvent('aglit:conversation-search', {
              detail: {
                query,
                agentId: typeof data.agentId === 'string' ? data.agentId.trim() : undefined,
              },
            })
          );
        }
        return;
      }

      setCurrentView(view);
    });

    return cleanup;
  }, [
    canAccessWorkspacePage,
    developerModeEnabled,
    hasCompanyDevicesPage,
    hasRemoteSessionsPage,
    isDesktop,
    isOverlayWindow,
    requestTaskNavigation,
    setCurrentView,
  ]);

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
    if (!isDesktop || isOverlayWindow) {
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
      return;
    }

    const cleanup = electronAPI.avatarMode.onVoiceCommand(async data => {
      if (isAppDebugLoggingEnabled()) {
        console.log('Voice command from overlay:', data);
      }
      try {
        const voiceService = useVoiceServiceStore.getState();

        if (data.command === 'start') {
          if (!data.agentId || !data.sessionId) {
            console.warn('🎤 [App] Missing agentId or sessionId in voice command');
            return;
          }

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
          await voiceService.startCapture();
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
  const voiceSubscriptions = useVoiceServiceStore(state => state.subscriptions);
  const screenOverlayVisibleUntilRef = useRef(0);
  const [screenOverlayState, setScreenOverlayState] = useState<ScreenOverlayState | null>(null);

  const desiredScreenOverlayState = useMemo<ScreenOverlayState | null>(() => {
    const executingDesktopTool = Object.values(conversations).some(conversation =>
      (Array.isArray(conversation?.toolExecutions) ? conversation.toolExecutions : []).some(
        execution => {
          const resolvedToolId = execution.toolExecutionContext?.resolvedToolId;
          const toolName = execution.toolName;
          const isDesktopTool =
            (typeof resolvedToolId === 'string' && resolvedToolId.startsWith('p1_desktop')) ||
            (typeof toolName === 'string' && toolName.startsWith('p1_desktop'));
          return isDesktopTool && execution.toolExecutionContext?.status === 'executing';
        }
      )
    );

    if (executingDesktopTool) {
      return {
        mode: 'desktop-control',
        label: 'Aglit is controlling your computer',
      };
    }

    const voiceChatActive = voiceConnectionReasons.has('voiceChat');
    const wakeWordListenerActive = voiceConnectionReasons.has('wakeWordSummon');
    const wakeWordVoiceSubscription =
      (activeVoiceAgentId ? voiceSubscriptions.get(activeVoiceAgentId) : undefined) ??
      Array.from(voiceSubscriptions.values()).find(
        subscription =>
          subscription.summonedViaWakeWord === true &&
          subscription.agentId !== 'wake-word-summon-listener'
      );

    if (
      voiceChatActive &&
      voiceIsCapturing &&
      wakeWordVoiceSubscription?.summonedViaWakeWord === true
    ) {
      const listeningAgentName =
        wakeWordVoiceSubscription.agentName ||
        agents.find(agent => agent.id === wakeWordVoiceSubscription.agentId)?.name ||
        'Aglit';
      return {
        mode: 'voice-listening',
        label: `${listeningAgentName} is listening to you`,
      };
    }

    if (
      wakeWordSummonEnabled &&
      wakeWordListenerActive &&
      voiceConnectionState === 'connected' &&
      voiceIsCapturing &&
      !voiceChatActive
    ) {
      return {
        mode: 'wake-word-listening',
        label: 'Aglit is listening for wake words',
      };
    }

    return null;
  }, [
    activeVoiceAgentId,
    agents,
    conversations,
    voiceConnectionReasons,
    voiceConnectionState,
    voiceIsCapturing,
    voiceSubscriptions,
    wakeWordSummonEnabled,
  ]);

  useEffect(() => {
    if (!isDesktop || isOverlayWindow) {
      return;
    }

    if (desiredScreenOverlayState) {
      screenOverlayVisibleUntilRef.current = Date.now() + SCREEN_OVERLAY_MIN_VISIBLE_MS;
      setScreenOverlayState(desiredScreenOverlayState);
      return;
    }

    const remaining = screenOverlayVisibleUntilRef.current - Date.now();
    if (remaining <= 0) {
      setScreenOverlayState(null);
      return;
    }

    const timer = window.setTimeout(() => {
      screenOverlayVisibleUntilRef.current = 0;
      setScreenOverlayState(null);
    }, remaining);

    return () => {
      window.clearTimeout(timer);
    };
  }, [desiredScreenOverlayState, isDesktop, isOverlayWindow]);

  useEffect(() => {
    if (!isDesktop || isOverlayWindow) {
      return;
    }

    const overlayApi = window.electronAPI?.screenOverlay;
    if (!overlayApi) {
      return;
    }

    if (screenOverlayState) {
      console.info('[App] Publishing screen overlay state', screenOverlayState);
      void overlayApi.setState(screenOverlayState).catch(error => {
        console.warn('[App] Failed to update screen overlay state:', error);
      });
      return;
    }

    console.info('[App] Clearing screen overlay state');
    void overlayApi.clearState().catch(error => {
      console.warn('[App] Failed to clear screen overlay state:', error);
    });
  }, [isDesktop, isOverlayWindow, screenOverlayState]);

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
    const remaining: PendingOverlayMessage[] = [];

    for (const pending of pendingQueue) {
      const route = resolveOverlayMessageRoute(pending.agentId, pending.sessionId);
      if (!route) {
        remaining.push(pending);
        continue;
      }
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
                summonedViaWakeWord?: boolean;
              }) => void
            ) => () => void;
          };
        };
      }
    ).electronAPI;

    if (!electronAPI?.avatarMode?.onUserMessage) {
      return;
    }

    const cleanup = electronAPI.avatarMode.onUserMessage(async data => {
      if (isAppDebugLoggingEnabled()) {
        console.log('User message from overlay:', data);
      }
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
        overlaySubscriptionRef.current = voiceService.subscribe({
          agentId,
          sessionId,
          agentName: agent?.name ?? agentId,
          wakeWords: agent?.wakeWords ?? [],
          serverLoop: true,
          summonedViaWakeWord: data.summonedViaWakeWord === true,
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
        await voiceService.connect();
      }

      // Send through the voice WebSocket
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

  const isSettingsInitialized = providerSettingsStore(state => state.isInitialized);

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

  // Trigger dependency installation on app load, but do not block initial navigation.
  // Installers continue in the background and can finish after Home is visible.
  useEffect(() => {
    if (remoteScoped) {
      setDependencyInstallChecked(true);
      return;
    }
    if (dependencyInstallTriggeredRef.current) {
      return;
    }

    dependencyInstallTriggeredRef.current = true;
    let cancelled = false;
    let startupUnblocked = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;

    type InstallDependencyState = {
      id?: string;
      name?: string;
      status?: 'pending' | 'installing' | 'installed' | 'failed' | 'skipped';
      error?: string;
    };

    type InstallStatusPayload = {
      installId?: string;
      status?: 'running' | 'completed' | 'failed';
      dependencies?: InstallDependencyState[];
      currentDependency?: string;
      error?: string;
      alreadyInstalled?: boolean;
    };

    const getPayload = (response: any): InstallStatusPayload => {
      if (
        response &&
        typeof response === 'object' &&
        response.data &&
        typeof response.data === 'object'
      ) {
        return response.data as InstallStatusPayload;
      }
      return (response ?? {}) as InstallStatusPayload;
    };

    const unblockStartup = () => {
      if (startupUnblocked || cancelled) {
        return;
      }
      startupUnblocked = true;
      setDependencyInstallChecked(true);
    };

    const triggerDependencyInstall = async () => {
      try {
        setSplashStatusText(t('common.startup.status.checkingDependencies'));
        const response = await typedApi.post(
          '/system/setup/dependencies/install-all',
          undefined as never
        );
        const startPayload = getPayload(response);
        const installId =
          typeof startPayload.installId === 'string' && startPayload.installId.length > 0
            ? startPayload.installId
            : null;
        if (startPayload.alreadyInstalled || !installId) {
          setSplashStatusText(t('common.startup.status.dependenciesReady'));
          unblockStartup();
          return;
        }

        console.log('ℹ️ [App] Dependency install started:', installId);
        const initialDep = Array.isArray(startPayload.dependencies)
          ? startPayload.dependencies.find(dep => dep?.id)
          : null;
        if (initialDep?.id) {
          setSplashStatusText(
            t('common.startup.status.installingDependency', {
              dependency: getDependencyLabel(initialDep.id, t),
            })
          );
        } else {
          setSplashStatusText(t('common.startup.status.installingDependencies'));
        }
        // Continue in the background so first launch reaches Home quickly.
        unblockStartup();

        const installDeadline = Date.now() + DEPENDENCY_INSTALL_TIMEOUT_MS;
        while (!cancelled) {
          const statusResponse = await typedApi.call({
            method: 'GET',
            path: `/system/setup/dependencies/install-status/${encodeURIComponent(installId)}`,
          });
          const statusPayload = getPayload(statusResponse);

          const dependencyStates = Array.isArray(statusPayload.dependencies)
            ? statusPayload.dependencies
            : [];
          const activeDependencyId =
            statusPayload.currentDependency ||
            dependencyStates.find(dep => dep.status === 'installing')?.id ||
            dependencyStates.find(dep => dep.status === 'pending')?.id;

          if (activeDependencyId) {
            setSplashStatusText(
              t('common.startup.status.installingDependency', {
                dependency: getDependencyLabel(activeDependencyId, t),
              })
            );
          } else {
            setSplashStatusText(t('common.startup.status.installingDependencies'));
          }

          if (statusPayload.status === 'completed') {
            setSplashStatusText(t('common.startup.status.dependenciesReady'));
            break;
          }

          if (statusPayload.status === 'failed') {
            const failedDep = dependencyStates.find(dep => dep.status === 'failed');
            if (failedDep?.id) {
              setSplashStatusText(
                t('common.startup.status.setupIncompleteWithDependency', {
                  dependency: getDependencyLabel(failedDep.id, t),
                })
              );
            } else {
              setSplashStatusText(t('common.startup.status.setupIncomplete'));
            }
            break;
          }

          if (Date.now() > installDeadline) {
            console.warn('⚠️ [App] Dependency install timed out while waiting for completion');
            setSplashStatusText(t('common.startup.status.installTakingLonger'));
            break;
          }

          await new Promise<void>(resolve => {
            pollTimer = setTimeout(resolve, DEPENDENCY_INSTALL_POLL_INTERVAL_MS);
          });
        }
      } catch (error) {
        console.warn('⚠️ [App] Dependency install failed to start:', error);
        setSplashStatusText(t('common.startup.status.startingApp'));
        unblockStartup();
      } finally {
        unblockStartup();
      }
    };

    void triggerDependencyInstall();

    return () => {
      cancelled = true;
      if (pollTimer) {
        clearTimeout(pollTimer);
      }
    };
  }, [remoteScoped, t]);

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
        const success = await preloadVRM(modelPath);
        if (!success) {
          console.warn('[App] ⚠️ Root agent avatar model preload failed');
        }
      } catch (error) {
        console.warn('[App] Failed to preload root agent avatar:', error);
      }
    };

    // Delay preload to avoid competing with critical startup tasks.
    const preloadTimer = setTimeout(preloadRootAgentAvatar, 5000);

    return () => {
      clearTimeout(preloadTimer);
    };
  }, []);

  useEffect(() => {
    if (remoteScoped) {
      if (!initialSetupChecked) {
        setInitialSetupChecked(true);
      }
      return;
    }
    if (skipSetupFlag) {
      if (!initialSetupChecked) {
        setInitialSetupChecked(true);
      }
      return;
    }

    if (initialSetupChecked) {
      return;
    }

    const setupCheckTimer = setTimeout(() => {
      providerSettingsStore
        .getState()
        .refresh()
        .catch(error => {
          console.warn('⚠️ [App] Failed to refresh provider settings during setup init:', error);
        })
        .finally(() => {
          setInitialSetupChecked(true);
        });
    }, 0);

    return () => {
      clearTimeout(setupCheckTimer);
    };
  }, [initialSetupChecked, remoteScoped, skipSetupFlag]);

  useEffect(() => {
    if (remoteScoped) {
      return;
    }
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

  // When auth completes, force a server-scope Aglit sync so company pointers
  // are available immediately instead of waiting for the background auto-refresh window.
  useEffect(() => {
    const pathname = typeof window !== 'undefined' ? (window.location.pathname ?? '') : '';
    const isRemoteRuntimeSurface =
      pathname.startsWith('/remote-access/') ||
      isRemoteWorkspacePagePath(pathname) ||
      isRemotePublicChatPagePath(pathname);
    if (!isAuthResolved || !isAuthenticated || !user) {
      lastAglitSyncIdentityRef.current = null;
      return;
    }
    if (isRemoteRuntimeSurface) {
      lastAglitSyncIdentityRef.current = null;
      return;
    }

    const identity = `${user.userId}:${user.id}:${user.email}`;
    if (lastAglitSyncIdentityRef.current === identity) {
      return;
    }
    lastAglitSyncIdentityRef.current = identity;

    let cancelled = false;
    const syncTimer = setTimeout(() => {
      void (async () => {
        try {
          const response = await typedApi.call<{ success?: boolean; error?: string }>({
            method: 'POST',
            path: '/system/package-resources/references/sync-server',
            body: {},
          });

          if (!response?.success) {
            throw new Error(response?.error || 'Failed to sync company Workspaces after sign-in.');
          }
        } catch (error) {
          console.warn(
            '⚠️ [App] Company Aglit sync after sign-in failed:',
            error instanceof Error ? error.message : error
          );
          return;
        }

        if (cancelled) {
          return;
        }

        try {
          await useAgentStore.getState().refreshAgents();
        } catch (error) {
          console.warn(
            '⚠️ [App] Failed to refresh agents after company Aglit sync:',
            error instanceof Error ? error.message : error
          );
        }
      })();
    }, 0);

    return () => {
      cancelled = true;
      clearTimeout(syncTimer);
    };
  }, [isAuthResolved, isAuthenticated, user]);

  useEffect(() => {
    if (!isAuthResolved || !isAuthenticated || !user) {
      setHasWorkspaceAdminAccess(false);
      setHasCompanyDevicesPage(false);
      setHasRemoteSessionsPage(false);
      return;
    }

    let cancelled = false;
    void (async () => {
      const [workspaceAccess, remoteDevices, remoteSessions] = await Promise.allSettled([
        typedApi.call<WorkspaceAccessResponse>({
          method: 'GET',
          path: '/system/package-resources/access',
        }),
        typedApi.call<RemoteDevicesAccessResponse>({
          method: 'GET',
          path: '/oauth/remote-devices',
        }),
        typedApi.call<RemoteSessionsAccessResponse>({
          method: 'GET',
          path: '/system/security/remote-sessions',
        }),
      ]);

      if (cancelled) {
        return;
      }

      setHasWorkspaceAdminAccess(
        workspaceAccess.status === 'fulfilled' &&
          workspaceAccess.value?.canAccessWorkspacePage === true
      );
      setHasCompanyDevicesPage(
        remoteDevices.status === 'fulfilled' &&
          remoteDevices.value?.success === true &&
          Array.isArray(remoteDevices.value.registrations) &&
          remoteDevices.value.registrations.length > 0
      );
      setHasRemoteSessionsPage(
        remoteSessions.status === 'fulfilled' &&
          remoteSessions.value?.success === true &&
          Array.isArray(remoteSessions.value.summary?.sessions) &&
          remoteSessions.value.summary.sessions.length > 0
      );

      if (workspaceAccess.status === 'rejected') {
        console.warn(
          '⚠️ [App] Failed to resolve workspace access:',
          workspaceAccess.reason instanceof Error
            ? workspaceAccess.reason.message
            : workspaceAccess.reason
        );
      }
      if (remoteDevices.status === 'rejected') {
        console.warn(
          '⚠️ [App] Failed to resolve company devices visibility:',
          remoteDevices.reason instanceof Error
            ? remoteDevices.reason.message
            : remoteDevices.reason
        );
      }
      if (remoteSessions.status === 'rejected') {
        console.warn(
          '⚠️ [App] Failed to resolve remote sessions visibility:',
          remoteSessions.reason instanceof Error
            ? remoteSessions.reason.message
            : remoteSessions.reason
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isAuthResolved, isAuthenticated, user]);

  useEffect(() => {
    if (isOverlayWindow) {
      return;
    }

    let cancelled = false;

    const evaluateTrialState = () => {
      const current = useUserContext.getState().subscription;
      const hasPaidPlan = isPaidPlan(current.plan);
      const isExpiredByDate =
        typeof current.planExpirationDate === 'number' && current.planExpirationDate <= Date.now();
      const trialExpired = current.isExpired === true || isExpiredByDate;
      const shouldShow = !hasPaidPlan && trialExpired;

      if (cancelled) {
        return;
      }

      setShowTrialUpgradeDialog(previous => (previous === shouldShow ? previous : shouldShow));
    };

    const pollTrialStatus = async () => {
      if (isAuthenticated) {
        try {
          await syncNow();
        } catch (error) {
          console.warn('⚠️ [App] Trial nag sync failed:', error);
        }
      }
      evaluateTrialState();
    };

    void pollTrialStatus();
    const intervalId = window.setInterval(() => {
      void pollTrialStatus();
    }, TRIAL_UPGRADE_NAG_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [
    isAuthenticated,
    isOverlayWindow,
    subscription.isExpired,
    subscription.plan,
    subscription.planExpirationDate,
    syncNow,
  ]);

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
    if (remoteScoped || !isDesktop) {
      return;
    }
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
  }, [isDesktop, remoteScoped]);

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
    if (remoteScoped) {
      return;
    }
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
        const source = new EventSource(streamUrl, { withCredentials: true });

        challengeStreamRef.current = source;

        source.onopen = () => {};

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

        source.onerror = err => {
          if (!(err instanceof Event)) {
            console.error('🔐 [App] Remote sessions SSE stream error:', err);
          }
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
  }, [processChallengeSummary, remoteScoped]);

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
      if (
        !canAccessView(view, {
          developerModeEnabled,
          canAccessWorkspacePage,
          canAccessCompanyDevicesPage: hasCompanyDevicesPage,
          canAccessRemoteSessionsPage: hasRemoteSessionsPage,
        })
      ) {
        setCurrentView('new-chat');
        return;
      }
      if (view === currentView) {
        return;
      }

      if (hasUnsavedChanges) {
        setPendingNavigationView(view);
        return;
      }

      if (view === 'agents') {
        useAgentStore.getState().setCurrentAgent(null);
      }
      setCurrentView(view);
    },
    [
      canAccessWorkspacePage,
      currentView,
      developerModeEnabled,
      hasCompanyDevicesPage,
      hasRemoteSessionsPage,
      hasUnsavedChanges,
      setCurrentView,
    ]
  );

  const handleConfirmNavigation = useCallback(() => {
    if (!pendingNavigationView) {
      return;
    }

    if (
      !canAccessView(pendingNavigationView, {
        developerModeEnabled,
        canAccessWorkspacePage,
        canAccessCompanyDevicesPage: hasCompanyDevicesPage,
        canAccessRemoteSessionsPage: hasRemoteSessionsPage,
      })
    ) {
      setCurrentView('new-chat');
      setPendingNavigationView(null);
      return;
    }

    if (pendingNavigationView === 'agents') {
      useAgentStore.getState().setCurrentAgent(null);
    }
    setCurrentView(pendingNavigationView);
    setPendingNavigationView(null);
  }, [
    canAccessWorkspacePage,
    developerModeEnabled,
    hasCompanyDevicesPage,
    hasRemoteSessionsPage,
    pendingNavigationView,
    setCurrentView,
  ]);

  useEffect(() => {
    if (
      !canAccessView(currentView, {
        developerModeEnabled,
        canAccessWorkspacePage,
        canAccessCompanyDevicesPage: hasCompanyDevicesPage,
        canAccessRemoteSessionsPage: hasRemoteSessionsPage,
      })
    ) {
      setCurrentView('new-chat');
    }
  }, [
    canAccessWorkspacePage,
    currentView,
    developerModeEnabled,
    hasCompanyDevicesPage,
    hasRemoteSessionsPage,
    setCurrentView,
  ]);

  useEffect(() => {
    if (!remoteScoped) {
      return;
    }
    if (currentView !== 'new-chat' && currentView !== 'home' && currentView !== 'chat') {
      setCurrentView('new-chat');
    }
  }, [currentView, remoteScoped, setCurrentView]);

  useEffect(() => {
    if (!remoteScoped) {
      return;
    }
    if (!hasSyncedRemoteScopedUrlRef.current && initialView && currentView !== initialView) {
      return;
    }
    syncRemoteScopedUrlForView(currentView);
    hasSyncedRemoteScopedUrlRef.current = true;
  }, [currentView, initialView, remoteScoped]);

  const resolveRemoteScopedViewFromUrl = useCallback((): View | null => {
    if (!remoteScoped || typeof window === 'undefined') {
      return null;
    }
    const params = new URLSearchParams(window.location.search);
    const hasSessionId = Boolean(params.get('sessionId')?.trim());
    if (hasSessionId) {
      return 'chat';
    }
    const surface = params.get('surface')?.trim().toLowerCase();
    if (surface === 'home') {
      return 'home';
    }
    if (surface === 'new-chat') {
      return 'new-chat';
    }
    if (surface === 'chat') {
      return hasSessionId ? 'chat' : 'new-chat';
    }
    return null;
  }, [remoteScoped]);

  useEffect(() => {
    if (!remoteScoped || typeof window === 'undefined') {
      return;
    }

    const applyUrlScopedView = () => {
      const urlView = resolveRemoteScopedViewFromUrl();
      if (!urlView) {
        return;
      }
      if (urlView !== currentView) {
        setCurrentView(urlView);
      }
    };

    applyUrlScopedView();
    window.addEventListener('popstate', applyUrlScopedView);
    window.addEventListener('aglit:remote-url-changed', applyUrlScopedView as EventListener);

    return () => {
      window.removeEventListener('popstate', applyUrlScopedView);
      window.removeEventListener('aglit:remote-url-changed', applyUrlScopedView as EventListener);
    };
  }, [currentView, remoteScoped, resolveRemoteScopedViewFromUrl, setCurrentView]);

  // Memoized callbacks to prevent unnecessary re-renders
  const handleToggleSidebarCollapse = useCallback(() => {
    setSidebarCollapsed(prev => !prev);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage?.setItem(
        SIDEBAR_COLLAPSED_STORAGE_KEY,
        sidebarCollapsed ? 'true' : 'false'
      );
    } catch {
      // Ignore localStorage failures.
    }
  }, [sidebarCollapsed]);
  const activeWorkspaceBannerText = useMemo(() => {
    if (!activeWorkspaceAccess) {
      return null;
    }
    const companyLabel = activeWorkspaceAccess.companyName || activeWorkspaceAccess.companyId;
    if (companyLabel) {
      return companyLabel;
    }
    return activeWorkspaceAccess.displayName || activeWorkspaceAccess.slug;
  }, [activeWorkspaceAccess]);
  const activeWorkspaceLogoSrc = useMemo(
    () =>
      resolveWorkspaceLogoSrc(
        activeWorkspaceAccess?.workspaceId,
        activeWorkspaceAccess?.companyLogoUrl,
        activeWorkspaceAccess?.documentIconUrl
      ),
    [
      activeWorkspaceAccess?.companyLogoUrl,
      activeWorkspaceAccess?.documentIconUrl,
      activeWorkspaceAccess?.workspaceId,
    ]
  );
  const activeWorkspaceBannerTitle = useMemo(() => {
    const label = activeWorkspaceBannerText?.trim();
    if (!label) {
      return null;
    }
    return isDemoComputer ? `${label} Demo Workspace` : `${label} Workspace`;
  }, [activeWorkspaceBannerText, isDemoComputer]);
  const showWorkspaceBanner =
    !remoteScoped &&
    Boolean(activeWorkspaceAccess && activeWorkspaceBannerTitle) &&
    !hideRemoteWorkspaceBanner &&
    (currentView === 'new-chat' || currentView === 'home');
  const currentWorkspacePlan = useMemo(() => toPlanCardId(subscription.plan), [subscription.plan]);
  const showWorkspacePlanUpgradeHint =
    remoteScoped && isPublicRemoteContext && !isCompanyPlan(currentWorkspacePlan);
  const showWorkspaceInfoTooltip = remoteScoped && isPublicRemoteContext;
  const appShellStyle = useMemo<React.CSSProperties>(
    () => ({
      WebkitAppRegion: remoteScoped ? 'no-drag' : 'drag',
      ...(shellWorkspaceThemeStyle ?? {}),
      ...(shellWorkspaceBranding.fontFamily
        ? { fontFamily: shellWorkspaceBranding.fontFamily }
        : {}),
      ...(shellWorkspaceBranding.backgroundLayer
        ? {
            backgroundImage: shellWorkspaceBranding.backgroundLayer,
            backgroundAttachment: 'fixed',
            backgroundPosition: 'center',
            backgroundSize: 'cover',
          }
        : {}),
    }),
    [
      remoteScoped,
      shellWorkspaceBranding.backgroundLayer,
      shellWorkspaceBranding.fontFamily,
      shellWorkspaceThemeStyle,
    ]
  );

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

  useEffect(() => {
    (window as any).openSetupStepper = (options?: { step?: SetupStepKey }) => {
      const target = options?.step ?? 'provider';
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

  return (
    <RemoteDesktopWebRtcHostProvider sessionId={null}>
      <div
        className="relative h-screen app-background text-slate-900 dark:text-slate-100 overflow-hidden"
        style={appShellStyle}
      >
        {/* Subtle ambient background - blends with sidebar */}
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
          <div
            className="absolute -top-36 left-1/4 h-[380px] w-[380px] rounded-full blur-[125px]"
            style={{ background: 'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.1)' }}
          ></div>
          <div
            className="absolute bottom-[-170px] right-[14%] h-[440px] w-[440px] rounded-full blur-[160px]"
            style={{ background: 'rgb(var(--aglit-theme-secondary-rgb, 37 99 235) / 0.1)' }}
          ></div>
          <div
            className="absolute inset-0 bg-[size:100px_100px] opacity-30 [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,#000_70%,transparent_110%)]"
            style={{
              backgroundImage:
                'linear-gradient(rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.08) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.08) 1px, transparent 1px)',
            }}
          ></div>
        </div>

        <div
          className={`relative z-10 flex h-full w-full py-6 lg:py-8 ${sidebarCollapsed ? 'gap-1.5 pl-1.5 pr-2 sm:pr-3 lg:pr-4' : 'gap-4 px-2 sm:px-3 lg:px-4'}`}
        >
          <Sidebar
            onNavigate={handleSidebarClick}
            currentView={currentView}
            collapsed={sidebarCollapsed}
            onToggleCollapse={handleToggleSidebarCollapse}
            remoteScoped={remoteScoped}
            remoteAccountLabel={remoteAccountLabel}
            remoteAccountSecondaryLabel={remoteAccountSecondaryLabel}
            onRemoteAccountLogout={onRemoteAccountLogout}
            canAccessWorkspacePage={canAccessWorkspacePage}
            canAccessCompanyDevicesPage={hasCompanyDevicesPage}
            canAccessRemoteSessionsPage={hasRemoteSessionsPage}
          />

          <main className="relative flex-1">
            <div className="relative flex h-full w-full">
              {/* Outer glow */}
              <div className="pointer-events-none absolute -inset-8">
                <div
                  className="absolute inset-0 rounded-[48px] opacity-70 blur-[110px]"
                  style={{
                    background:
                      'radial-gradient(circle at 18% 18%, rgb(var(--aglit-theme-secondary-rgb, 59 130 246) / 0.34), transparent 60%)',
                  }}
                />
                <div
                  className="absolute inset-0 rounded-[52px] opacity-70 blur-[120px]"
                  style={{
                    background:
                      'radial-gradient(circle at 80% 25%, rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.28), transparent 62%)',
                  }}
                />
              </div>

              {/* Glass shell */}
              <div className="relative h-full w-full">
                <div
                  className="absolute inset-0 rounded-[32px] opacity-95 blur-xl"
                  style={{
                    background:
                      'linear-gradient(135deg, rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.35), rgb(var(--aglit-theme-secondary-rgb, 59 130 246) / 0.22), rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.28))',
                  }}
                ></div>
                <div className="relative flex h-full w-full flex-col overflow-hidden rounded-[28px] border border-white/25 bg-[rgba(15,23,42,0.04)] text-slate-900 shadow-[0_28px_90px_rgba(15,23,42,0.28)] backdrop-blur-[26px] dark:border-white/14 dark:bg-slate-950/80 dark:text-slate-100">
                  <div
                    className="pointer-events-none absolute inset-0 opacity-75"
                    style={{
                      background:
                        'radial-gradient(circle at top left, rgb(var(--aglit-theme-primary-rgb, 147 197 253) / 0.22), transparent 65%)',
                    }}
                  ></div>

                  {/* macOS traffic light safe area with hover zone */}
                  {!remoteScoped ? (
                    <div
                      ref={trafficLightRef}
                      className="absolute top-3 left-5 z-20 h-8 w-16 group"
                    >
                      <div className="absolute inset-0 rounded-br-xl bg-black/5 opacity-0 transition-opacity duration-200 group-hover:opacity-100"></div>
                    </div>
                  ) : null}

                  {/* Draggable zones for window movement */}
                  {!remoteScoped ? (
                    <div
                      className="absolute top-0 left-20 right-0 z-30 h-6 pointer-events-auto"
                      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
                    />
                  ) : null}

                  {/* Page content with transitions */}
                  <div
                    className="relative z-10 h-full w-full"
                    style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                  >
                    {showWorkspaceBanner ? (
                      <>
                        {isDemoComputer ? (
                          <div className="absolute top-1 right-4 z-30">
                            <RemoteDesktopDownloadActions
                              layout="inline"
                              surface="demo_workspace_banner"
                              className="justify-end"
                            />
                          </div>
                        ) : null}
                        <div
                          className="absolute inset-x-0 top-0 z-20 border-b px-4 py-2 pr-[21rem]"
                          style={{
                            borderBottomColor:
                              'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.35)',
                            background: 'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.12)',
                          }}
                        >
                          <div className="flex min-w-0 max-w-full items-center gap-2">
                            {activeWorkspaceLogoSrc ? (
                              <SecureImage
                                src={activeWorkspaceLogoSrc}
                                alt={activeWorkspaceBannerTitle ?? undefined}
                                className="h-5 w-5 flex-shrink-0 object-contain"
                              />
                            ) : null}
                            <div className="max-w-[13rem] truncate text-sm font-semibold tracking-[0.01em] text-slate-50">
                              {activeWorkspaceBannerTitle ?? ''}
                            </div>
                            {showWorkspaceInfoTooltip ? (
                              <details className="relative flex-shrink-0">
                                <summary
                                  aria-label={
                                    isDemoComputer
                                      ? 'Show shared demo workspace details'
                                      : 'Show workspace details'
                                  }
                                  className="flex h-5 w-5 cursor-pointer list-none items-center justify-center rounded-full border border-white/14 bg-white/6 text-[11px] font-semibold text-slate-100/88 transition hover:border-white/22 hover:bg-white/10 hover:text-white [&::-webkit-details-marker]:hidden"
                                >
                                  ?
                                </summary>
                                <div className="absolute left-1/2 top-[calc(100%+0.5rem)] z-40 w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 rounded-2xl border border-slate-800/90 bg-slate-950/96 p-3 text-[11px] leading-5 text-slate-200 shadow-[0_20px_60px_rgba(2,6,23,0.55)] backdrop-blur-xl">
                                  {isDemoComputer ? (
                                    <>
                                      <p>
                                        You are on a shared demo computer. Do not enter sensitive
                                        info on the demo computer.
                                      </p>
                                      <p className="mt-1.5">
                                        You can also share docs or email{' '}
                                        <a
                                          href="mailto:lucas@aglit.ai"
                                          className="font-medium text-slate-50 underline decoration-white/25 underline-offset-2 hover:decoration-white/55"
                                        >
                                          lucas@aglit.ai
                                        </a>{' '}
                                        if you have attachments.
                                      </p>
                                      <p className="mt-1.5">
                                        <a
                                          href="/pricing"
                                          onClick={event => {
                                            event.preventDefault();
                                            setShowWorkspacePlanUpgradeDialog(true);
                                          }}
                                          className="font-medium text-slate-50 underline decoration-white/25 underline-offset-2 hover:decoration-white/55"
                                        >
                                          Upgrade your company plan
                                        </a>{' '}
                                        and download the app locally for isolation, security, and
                                        custom workspaces.
                                      </p>
                                    </>
                                  ) : (
                                    <>
                                      <p>
                                        This workspace is company-branded and access is gated by
                                        your signed-in account.
                                      </p>
                                      <p className="mt-1.5">
                                        You can also share docs or email{' '}
                                        <a
                                          href="mailto:lucas@aglit.ai"
                                          className="font-medium text-slate-50 underline decoration-white/25 underline-offset-2 hover:decoration-white/55"
                                        >
                                          lucas@aglit.ai
                                        </a>{' '}
                                        if you have attachments or need to share resources.
                                      </p>
                                      {showWorkspacePlanUpgradeHint ? (
                                        <p className="mt-1.5">
                                          <a
                                            href="/pricing"
                                            onClick={event => {
                                              event.preventDefault();
                                              setShowWorkspacePlanUpgradeDialog(true);
                                            }}
                                            className="font-medium text-slate-50 underline decoration-white/25 underline-offset-2 hover:decoration-white/55"
                                          >
                                            Upgrade your company plan
                                          </a>{' '}
                                          to unlock local installs, isolated workspaces, and
                                          additional enterprise controls.
                                        </p>
                                      ) : null}
                                    </>
                                  )}
                                </div>
                              </details>
                            ) : null}
                          </div>
                        </div>
                      </>
                    ) : null}
                    {currentView === 'new-chat' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        {!hasMountedNewChatOnce ? (
                          <div className="flex h-full w-full items-center justify-center px-6">
                            <div className="w-full max-w-md rounded-2xl border border-white/15 bg-slate-950/35 px-5 py-6 text-center shadow-[0_18px_60px_-34px_rgba(15,23,42,0.9)] backdrop-blur-md">
                              <div className="mx-auto mb-3 h-7 w-7 animate-spin rounded-full border-2 border-cyan-200/35 border-t-cyan-200" />
                              <p className="text-sm font-medium text-slate-100/92">
                                Preparing new chat...
                              </p>
                            </div>
                          </div>
                        ) : (
                          <NewChatPage
                            remoteHeaderDevices={remoteHeaderDevices}
                            remoteHeaderSelectedDeviceId={remoteHeaderSelectedDeviceId}
                            onSelectRemoteHeaderDevice={onSelectRemoteHeaderDevice}
                            onSelectRemoteHeaderWorkspace={onSelectRemoteHeaderWorkspace}
                          />
                        )}
                      </div>
                    )}
                    {currentView === 'home' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <DashboardPage onNavigateToAgents={handleNavigateToAgents} />
                      </div>
                    )}
                    {currentView === 'chat' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <RemoteChatPage embedded={true} />
                      </div>
                    )}
                    {currentView === 'aglits' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <WorkspacePage />
                      </div>
                    )}
                    {currentView === 'agents' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <AgentsPage />
                      </div>
                    )}
                    {currentView === 'tasks' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <TasksPage />
                      </div>
                    )}
                    {currentView === 'tools-builtin' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <BuiltInToolsPage />
                      </div>
                    )}
                    {currentView === 'tools-custom' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <CustomToolsPage />
                      </div>
                    )}
                    {currentView === 'tools-mcp' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <McpToolsPage />
                      </div>
                    )}
                    {currentView === 'skills' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <SkillsPage />
                      </div>
                    )}
                    {currentView === 'devices' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <DevicesPage />
                      </div>
                    )}
                    {currentView === 'devices-tv' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <DevicesTvPage />
                      </div>
                    )}
                    {currentView === 'devices-printers' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <DevicesPrintersPage />
                      </div>
                    )}
                    {currentView === 'devices-smart-home' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <DevicesSmartHomePage />
                      </div>
                    )}
                    {currentView === 'company-devices' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <CompanyDevicesPage canAccessCompanyDevicesPage={hasCompanyDevicesPage} />
                      </div>
                    )}
                    {currentView === 'admin-console' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <AdminConsolePage />
                      </div>
                    )}
                    {currentView === 'security-sessions' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <SecuritySessionsPage />
                      </div>
                    )}
                    {currentView === 'widgets' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <WidgetsPage />
                      </div>
                    )}
                    {currentView === 'apps' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <AppsPage />
                      </div>
                    )}
                    {currentView === 'browser' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
                        <BrowserPage />
                      </div>
                    )}
                    {currentView === 'container' && (
                      <div
                        className={`absolute inset-0 animate-page-transition ${
                          showWorkspaceBanner ? 'pt-10' : ''
                        }`}
                      >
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
        {!remoteScoped ? (
          <UpdateDialogContainer
            notifications={updateNotifications}
            onRemoveNotification={removeUpdateNotification}
            onDownload={downloadUpdate}
            onInstall={installUpdate}
          />
        ) : null}

        {!remoteScoped && initialSetupChecked && showProviderSetupDialog && (
          <ProviderSetupDialog
            isOpen={showProviderSetupDialog}
            onClose={handleCloseProviderSetup}
          />
        )}
        {!remoteScoped && initialSetupChecked && showVisionProviderSetupDialog && (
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

        {!remoteScoped ? (
          <UnifiedSetupWizard
            initialSetupChecked={initialSetupChecked}
            dependencyInstallChecked={dependencyInstallChecked}
            skipSetupFlag={skipSetupFlag}
            isWindows={isWindows}
          />
        ) : null}

        {!remoteScoped ? (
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
        ) : null}

        <UpgradePlanDialog
          currentTier={getUserTierFromPlan(subscription.plan)}
          currentPlan={subscription.plan}
          open={showWorkspacePlanUpgradeDialog}
          onOpenChange={setShowWorkspacePlanUpgradeDialog}
          hideTrigger
          visiblePlanIds={
            remoteScoped
              ? (['Business', 'EnterpriseBasic', 'EnterprisePro'] as const)
              : (['Free', 'Business', 'EnterpriseBasic', 'EnterprisePro'] as const)
          }
        />

        <UpgradePlanDialog
          currentTier="free"
          currentPlan={subscription.plan}
          open={showTrialUpgradeDialog}
          onOpenChange={setShowTrialUpgradeDialog}
          hideTrigger
        />
      </div>
    </RemoteDesktopWebRtcHostProvider>
  );
}

import { type TypedTFunction, useTypedTranslation } from '@/i18n';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  P1DesktopInput,
  type RemoteRouteChangedEventDetail,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
  type TranslationKey,
  isBrowserHostedAppHostname,
} from '@aglit-ai/types';
import { Copy, Eye } from 'lucide-react';

import type { ScreenOverlayState } from '../shared/screen-overlay';
// Load debug tools
import analyticsService from './analytics';
import { typedApi } from './api/desktop-api';
import { CompanyEmailLoginDialog } from './components/CompanyEmailLoginDialog';
import { ConfirmDialog, Dialog } from './components/Dialog';
import { ErrorToastContainer } from './components/ErrorToast';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastNotification';
import { UpdateDialogContainer } from './components/UpdateDialog';
import { UpgradePlanDialog } from './components/UpgradePlanDialog';
import { WebChatDock } from './components/chat/multi-chat/WebChatDock';
import { closeMiniChat, expandMiniChat } from './components/chat/multi-chat/miniChatNavigation';
import { LocalEmployeeSetupPage } from './components/setup/LocalEmployeeSetupPage';
import {
  ProviderSetupDialog,
  VisionProviderSetupDialog,
} from './components/setup/ProviderSetupDialog';
import { getApiBaseUrl } from './config/api';
import {
  isBrowserHostedAppContext,
  isElectronDesktopContext,
} from './config/app-execution-context';
import { resolveInitialLocalView, resolveLocalViewPath } from './config/app-startup-paths';
import { matchRemoteRoute } from './config/remote-route-paths';
import {
  clearRemoteRuntimeWindowState,
  getRemoteRuntime,
  hasRemoteWorkspaceContext,
  isRemoteRuntimeScoped,
} from './config/remote-runtime';
import { useActiveSessionsStream } from './hooks/useActiveSessionsStream';
import { useAuth } from './hooks/useAuth';
import { useAutoUpdater } from './hooks/useAutoUpdater';
import { useConsoleErrorToast } from './hooks/useConsoleErrorToast';
import { createConversationPipeline } from './hooks/useConversationPipeline';
import { useOpenedChatLayout } from './hooks/useOpenedChatLayout';
import {
  RemoteMobileAppDownloadHint,
  isSelectedDeviceUnavailableError,
  useRemoteAppBootstrap,
} from './hooks/useRemoteAppBootstrap';
import { useRestoredDockChatState } from './hooks/useRestoredDockChats';
import { useToastStore } from './hooks/useToast';
import executeTool from './hooks/useToolsAPI';
import { useSubscriptionSync, useUserContext } from './hooks/useUser';
import { useUserNotificationAttention } from './hooks/useUserNotificationAttention';
import { useWebChatAttentionNotifications } from './hooks/useWebChatAttentionNotifications';
import { useWebPushNotifications } from './hooks/useWebPushNotifications';
import { useWorkspace } from './hooks/useWorkspace';
import { useWorkspaceBranding, useWorkspaceThemeStyle } from './hooks/useWorkspaceBranding';
import { NewChatPage } from './pages/NewChatPage';
import { RemoteTwoFactorPage } from './pages/RemoteTwoFactorPage';
import { TasksPage } from './pages/TasksPage';
import { WorkspacePage } from './pages/aglits/WorkspacePage';
import { AppsPage } from './pages/apps/AppsPage';
import { BrowserPage } from './pages/browser/BrowserPage';
import { ContainersPage } from './pages/containers/ContainersPage';
import { DevicesPage } from './pages/devices/DevicesPage';
import { DevicesPrintersPage } from './pages/devices/DevicesPrintersPage';
import { DevicesSmartHomePage } from './pages/devices/DevicesSmartHomePage';
import { DevicesTvPage } from './pages/devices/DevicesTvPage';
import { SkillsPage } from './pages/skills/SkillsPage';
import { useAgentStore } from './stores/agentStore';
import { View, usePageStore } from './stores/pageStore';
import { useProfileNavigationStore } from './stores/profileNavigationStore';
import { useProviderSettingsStore as providerSettingsStore } from './stores/providerSettingsStore';
import { useRemoteBootstrapStore } from './stores/remoteBootstrapStore';
import { useRemoteRouteStore } from './stores/remoteRouteStore';
import { useRemoteScopeStore } from './stores/remoteScopeStore';
import { useSessionConversationStore } from './stores/sessionConversationStore';
import { useSettingsStore } from './stores/settingsStore';
import { useUnsavedChangesStore } from './stores/unsavedChangesStore';
import { useVoiceServiceStore } from './stores/voiceServiceStore';
import {
  type MiniChatDescriptor,
  buildWebChatDockAccountScopeKey,
  filterUniversalDockChats,
  useWebChatDockStore,
} from './stores/webChatDockStore';
import './utils/debugHelpers';
import { type AuthorizedRemoteScope } from './utils/remoteBootstrapFailurePolicy';
import { syncRemoteScopedUrlForView } from './utils/remoteScopedNavigation';
import { buildRemoteWorkspaceHomepageLoginUrl } from './utils/remoteWorkspaceAuthRedirect';
import { type SetupStepKey } from './utils/setupChecks';
import { getUserTierFromPlan, isPaidPlan } from './utils/subscriptionPlans';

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

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'AGLIT_SIDEBAR_COLLAPSED';

const DEVELOPER_ONLY_VIEWS: View[] = [
  'skills',
  'devices',
  'devices-tv',
  'devices-smart-home',
  'devices-printers',
  'apps',
  'browser',
  'container',
];

const isDeveloperOnlyView = (view: View): boolean => DEVELOPER_ONLY_VIEWS.includes(view);

const RETIRED_PAGE_VIEWS: View[] = [
  'agents',
  'tools-builtin',
  'tools-custom',
  'tools-mcp',
  'security-sessions',
];

const isRetiredPageView = (view: View): boolean => RETIRED_PAGE_VIEWS.includes(view);
const resolveActiveView = (view: View): View => (isRetiredPageView(view) ? 'new-chat' : view);

const isRemoteRouteBoundView = (view: View): boolean =>
  view === 'new-chat' || view === 'home' || view === 'chat' || view === 'tasks';

type WorkspaceAccessResponse = {
  success?: boolean;
  canAccessWorkspacePage?: boolean;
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
    canAccessRemoteSessionsPage: boolean;
    remoteScoped?: boolean;
  }
): boolean => {
  if (view === 'aglits') {
    return options.canAccessWorkspacePage;
  }
  if (view === 'security-sessions') {
    return false;
  }
  if (isRetiredPageView(view)) {
    return false;
  }
  if (isDeveloperOnlyView(view)) {
    return options.developerModeEnabled;
  }
  return true;
};

interface AppProps {
  remoteScoped?: boolean;
  showShell?: boolean;
  initialView?: View;
  remoteAccountLabel?: string | null;
  remoteAccountSecondaryLabel?: string | null;
  onRemoteAccountLogout?: (() => void | Promise<void>) | null;
}

const isRemoteScopedRouteLocation = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = window.location.pathname || '';
  return pathname.startsWith('/employees/') || matchRemoteRoute(pathname).matched;
};

export default function App(props: AppProps = {}) {
  // Hosted entry pages share employee authentication and never bootstrap a local desktop.
  const isHostedBrowser =
    !isElectronDesktopContext() &&
    typeof window !== 'undefined' &&
    isBrowserHostedAppHostname(window.location.hostname);
  // Explicit login links belong to the homepage even with an existing session.
  // Handle them before bootstrap can choose a default employee and erase redirectTo.
  if (
    isHostedBrowser &&
    window.location.pathname === '/' &&
    new URLSearchParams(window.location.search).get('login') === '1'
  ) {
    return <HostedLoginHandoff />;
  }
  if (props.remoteScoped || isRemoteScopedRouteLocation() || isHostedBrowser) {
    return <RemoteScopedApp />;
  }
  return <AppShell {...props} />;
}

function HostedLoginHandoff() {
  useEffect(() => {
    window.location.replace(buildRemoteWorkspaceHomepageLoginUrl(window.location.href));
  }, []);
  return <div className="aglit-remote-loading-mark" aria-label="Opening login" />;
}

function RemoteScopedApp() {
  const { t } = useTypedTranslation();
  const remote = useRemoteAppBootstrap();
  const dockAccountScopeKey = remote.remoteAuthenticated
    ? buildWebChatDockAccountScopeKey(remote.remoteAccountLabel)
    : null;
  useLayoutEffect(() => {
    useWebChatDockStore.getState().setAccountScope(dockAccountScopeKey);
  }, [dockAccountScopeKey, remote.remoteAuthenticated]);
  const retainedChatDock =
    remote.remoteAuthenticated &&
    (remote.status === 'authenticated' ||
      remote.status === 'booting' ||
      (remote.status === 'error' && isSelectedDeviceUnavailableError(remote.error))) ? (
      <UniversalChatDock
        authorizedScopes={remote.authorizedDockScopes}
        accountScopeKey={dockAccountScopeKey}
      />
    ) : null;
  const shouldRenderShellForUnavailableDevice =
    remote.status === 'authenticated' && isSelectedDeviceUnavailableError(remote.error);
  const shouldRedirectBrowserHostedRemoteLogin =
    !isElectronDesktopContext() &&
    typeof window !== 'undefined' &&
    isBrowserHostedAppHostname(window.location.hostname) &&
    remote.status === 'needs_email' &&
    remote.showLoginDialog;

  useEffect(() => {
    if (!shouldRedirectBrowserHostedRemoteLogin || typeof window === 'undefined') {
      return;
    }
    window.location.replace(buildRemoteWorkspaceHomepageLoginUrl(window.location.href));
  }, [shouldRedirectBrowserHostedRemoteLogin]);

  if (remote.status === 'needs_2fa') {
    return <RemoteTwoFactorPage onComplete={remote.onTwoFactorComplete} />;
  }

  if (remote.status === 'error') {
    return (
      <>
        <div className="safe-area-container flex min-h-screen w-full items-center justify-center bg-[#fbfbfc] px-6 text-neutral-950">
          {remote.shouldShowMobileAppHint ? (
            <RemoteMobileAppDownloadHint
              bestExperienceLabel={t('home.anywhereAccess.bestExperience')}
              downloadAppLabel={t('home.anywhereAccess.downloadApp')}
              downloadAndroidAppLabel={t('home.anywhereAccess.downloadAndroidApp')}
              orLabel={t('home.anywhereAccess.or')}
              onDownloadClick={remote.onDownloadClick}
            />
          ) : null}
          <div className="max-w-md rounded-xl border border-neutral-200 bg-white/88 p-6 shadow-[0_24px_80px_-42px_rgba(15,23,42,0.38)]">
            <h2 className="text-lg font-semibold">Error</h2>
            <p className="mt-2 text-sm text-neutral-600">{remote.error}</p>
            <button
              type="button"
              className="mt-4 rounded-lg bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-700"
              onClick={remote.onRetry}
            >
              {remote.retryLabel}
            </button>
          </div>
        </div>
        {retainedChatDock}
      </>
    );
  }

  if (remote.status !== 'authenticated') {
    return (
      <>
        <div className="safe-area-container relative flex h-screen min-h-screen w-full flex-col bg-[#fbfbfc]">
          {remote.shouldShowMobileAppHint && !remote.showLoginDialog ? (
            <RemoteMobileAppDownloadHint
              bestExperienceLabel={t('home.anywhereAccess.bestExperience')}
              downloadAppLabel={t('home.anywhereAccess.downloadApp')}
              downloadAndroidAppLabel={t('home.anywhereAccess.downloadAndroidApp')}
              orLabel={t('home.anywhereAccess.or')}
              onDownloadClick={remote.onDownloadClick}
            />
          ) : null}
          {remote.showLoginDialog && !shouldRedirectBrowserHostedRemoteLogin ? (
            <div className="fixed inset-0 z-[60] flex items-center justify-center bg-white/78 p-4 backdrop-blur-[6px]">
              <CompanyEmailLoginDialog
                isOpen={remote.showLoginDialog}
                onSuccess={remote.onLoginSuccess}
              />
            </div>
          ) : null}
          {!remote.showLoginDialog && !remote.shouldShowMobileAppHint ? (
            <div className="flex flex-1 items-center justify-center">
              <div className="aglit-remote-loading-mark" aria-label="Loading Aglit" />
            </div>
          ) : null}
        </div>
        {retainedChatDock}
      </>
    );
  }

  // Keep the authenticated shell at the same tree position when transport health
  // changes. Auth/login/2FA gates above still unmount it when access is unavailable.
  return (
    <>
      <AppShell remoteScoped={true} />
      {retainedChatDock}
      {shouldRenderShellForUnavailableDevice && remote.error ? (
        <div className="pointer-events-none fixed inset-x-0 top-0 z-[70] flex justify-center p-4">
          <div className="pointer-events-auto flex max-w-lg items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-950/90 px-4 py-3 text-sm text-amber-100 shadow-lg">
            <span>{remote.error}</span>
            <button
              type="button"
              className="shrink-0 rounded-md border border-amber-300/40 px-2.5 py-1.5 font-medium hover:bg-amber-100/10"
              onClick={remote.onRetry}
            >
              Retry
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}

function UniversalChatDock({
  authorizedScopes,
  accountScopeKey,
}: {
  authorizedScopes?: AuthorizedRemoteScope[];
  accountScopeKey: string | null;
}) {
  useOpenedChatLayout(accountScopeKey);
  const dockChats = useWebChatDockStore(state => state.chats);
  const activeAccountScopeKey = useWebChatDockStore(state => state.accountScopeKey);
  const remoteRouteSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const expandedChat = dockChats.filter(
    chat =>
      chat.sessionId === remoteRouteSessionId &&
      chat.deviceId === routeDeviceId &&
      chat.workspaceId === routeWorkspaceId
  );
  const excludedIdentity = expandedChat.length === 1 ? expandedChat[0] : null;
  const { authorizedChatKeys } = useRestoredDockChatState(
    dockChats,
    activeAccountScopeKey === accountScopeKey ? accountScopeKey : null,
    authorizedScopes
  );
  const visibleDockChats = useMemo(
    () =>
      filterUniversalDockChats(dockChats, {
        excludeIdentity: excludedIdentity,
        authorizedScopes,
        authorizedChatKeys,
      }),
    [authorizedScopes, authorizedChatKeys, dockChats, excludedIdentity]
  );
  const handleCloseDockChat = useCallback((chat: MiniChatDescriptor) => {
    closeMiniChat(chat);
  }, []);
  const handleExpandDockChat = useCallback((chat: MiniChatDescriptor) => {
    expandMiniChat(chat);
  }, []);

  if (activeAccountScopeKey !== accountScopeKey) return null;

  return (
    <WebChatDock
      key={accountScopeKey ?? 'unscoped'}
      chats={visibleDockChats}
      layoutChats={dockChats}
      onClose={handleCloseDockChat}
      onExpand={handleExpandDockChat}
    />
  );
}

const detectMobileEmbeddedRemote = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const bridge = (window as any).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') {
    return true;
  }
  if ((window as any).__AGLIT_MOBILE_CLIENT__ === true) {
    return true;
  }
  return false;
};

// Window typings are declared in src/electron.d.ts
// Aglit AI - AI-powered workspace with modern design and chat functionality
function AppShell({
  remoteScoped = false,
  showShell = true,
  initialView,
  remoteAccountLabel = null,
  remoteAccountSecondaryLabel = null,
  onRemoteAccountLogout = null,
}: AppProps = {}) {
  const { t } = useTypedTranslation();
  const storeShowShell = useRemoteBootstrapStore(state => state.showShell);
  const storeInitialView = useRemoteBootstrapStore(state => state.initialView);
  const storeRemoteAuthResolved = useRemoteBootstrapStore(state => state.remoteAuthResolved);
  const storeRemoteRuntimeAuthReady = useRemoteBootstrapStore(
    state => state.remoteRuntimeAuthReady
  );
  const storeRemoteAccountLabel = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const storeRemoteAccountSecondaryLabel = useRemoteBootstrapStore(
    state => state.remoteAccountSecondaryLabel
  );
  const storeOnRemoteAccountLogout = useRemoteBootstrapStore(state => state.onRemoteAccountLogout);
  const effectiveShowShell = remoteScoped ? storeShowShell : showShell;
  const effectiveInitialView = remoteScoped ? storeInitialView : initialView;
  const effectiveRemoteAccountLabel = remoteScoped ? storeRemoteAccountLabel : remoteAccountLabel;
  const effectiveRemoteAccountSecondaryLabel = remoteScoped
    ? storeRemoteAccountSecondaryLabel
    : remoteAccountSecondaryLabel;
  const effectiveOnRemoteAccountLogout = remoteScoped
    ? storeOnRemoteAccountLogout
    : onRemoteAccountLogout;
  const currentView = usePageStore(state => state.currentView);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const remoteRouteView = useRemoteRouteStore(state => state.view);
  const remoteRouteDeviceId = useRemoteRouteStore(state => state.deviceId);
  const remoteRouteWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const hydrateRemoteRouteFromLocation = useRemoteRouteStore(state => state.hydrateFromLocation);
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const remoteScopeWorkspaceId = useRemoteScopeStore(state => state.workspaceId);
  const locationDockRoute =
    remoteScoped && typeof window !== 'undefined'
      ? matchRemoteRoute(window.location.pathname ?? '')
      : null;
  const dockEmployeeDeviceId =
    locationDockRoute?.deviceId?.trim() ||
    remoteRouteDeviceId?.trim() ||
    remoteScopeDeviceId?.trim() ||
    null;
  const dockEmployeeWorkspaceId =
    locationDockRoute?.workspaceId?.trim() ||
    remoteRouteWorkspaceId?.trim() ||
    remoteScopeWorkspaceId?.trim() ||
    null;
  useWebChatAttentionNotifications({
    enabled: remoteScoped && !isElectronDesktopContext(),
    deviceId: dockEmployeeDeviceId,
    workspaceId: dockEmployeeWorkspaceId,
  });
  const [hasMountedNewChatOnce, setHasMountedNewChatOnce] = useState(() => remoteScoped);
  const shellForcedReferenceId = remoteScoped
    ? remoteScopeWorkspaceId?.trim() || remoteRouteWorkspaceId?.trim() || null
    : null;
  const { selectedWorkspace: shellWorkspace } = useWorkspace({
    forcedReferenceId: shellForcedReferenceId,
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
  const isMobileEmbeddedRemote = remoteScoped && detectMobileEmbeddedRemote();
  const [remoteLocationHref, setRemoteLocationHref] = useState(() => {
    if (!remoteScoped || typeof window === 'undefined') {
      return '';
    }
    return `${window.location.pathname}${window.location.search}${window.location.hash}`;
  });
  const remoteRouteFromLocation = useMemo(() => {
    if (!remoteScoped || typeof window === 'undefined') {
      return null;
    }
    return matchRemoteRoute(window.location.pathname ?? '');
  }, [remoteLocationHref, remoteScoped]);
  const liveRemoteRouteFromLocation =
    remoteScoped && typeof window !== 'undefined'
      ? matchRemoteRoute(window.location.pathname ?? '')
      : null;

  const effectiveRemoteView: View = remoteScoped
    ? ((liveRemoteRouteFromLocation?.matched
        ? liveRemoteRouteFromLocation.page
        : remoteRouteView) as View)
    : (remoteRouteFromLocation?.page ?? currentView);
  const effectiveView = remoteScoped ? effectiveRemoteView : currentView;
  const isTasksSurface = effectiveView === 'tasks';
  const isMockChatSurface =
    effectiveView === 'new-chat' || effectiveView === 'chat' || isTasksSurface;
  const showSharedShell = effectiveShowShell && !isMobileEmbeddedRemote && !isMockChatSurface;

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
    if (!remoteScoped && !isRemoteRuntimeScoped()) {
      clearRemoteRuntimeWindowState();
    }
  }, [remoteScoped]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const isRemoteRuntimeSurface = isRemoteRuntimeScoped();
    if (isRemoteRuntimeSurface) {
      return;
    }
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
    if (isRetiredPageView(view)) {
      return '/home';
    }
    switch (view) {
      case 'aglits':
        return '/aglits';
      case 'tasks':
        return '/tasks';
      case 'skills':
        return '/skills';
      case 'devices':
        return '/security/devices';
      case 'devices-tv':
        return '/security/devices/tv';
      case 'devices-printers':
        return '/security/devices/printers';
      case 'devices-smart-home':
        return '/security/devices/smart-home';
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

  // Authentication state
  const {
    user,
    isAuthenticated: storeIsAuthenticated,
    isAuthResolved: storeIsAuthResolved,
  } = useAuth();
  const isAuthenticated = remoteScoped ? storeRemoteRuntimeAuthReady : storeIsAuthenticated;
  const isAuthResolved = remoteScoped ? storeRemoteAuthResolved : storeIsAuthResolved;
  const dockAccountScopeKey =
    !remoteScoped && storeIsAuthenticated && storeIsAuthResolved
      ? buildWebChatDockAccountScopeKey(user?.email, user?.userId || user?.id)
      : null;
  useLayoutEffect(() => {
    if (!remoteScoped) {
      useWebChatDockStore.getState().setAccountScope(dockAccountScopeKey);
    }
  }, [dockAccountScopeKey, remoteScoped, storeIsAuthenticated]);
  useUserNotificationAttention(
    remoteScoped && isAuthenticated && isAuthResolved && !isElectronDesktopContext()
  );
  const isBootstrapping = !initialSetupChecked || !dependencyInstallChecked;
  const lastAglitSyncIdentityRef = useRef<string | null>(null);
  useWebPushNotifications(!isElectronDesktopContext() && isAuthResolved && isAuthenticated);

  // Hide HTML splash when app is ready (APIs loaded)
  useEffect(() => {
    console.debug('[AppStartup] bootstrapping state changed', {
      initialSetupChecked,
      dependencyInstallChecked,
      isBootstrapping,
    });
    if (!isBootstrapping) {
      const requestHide =
        (window as any).__AGLIT_HIDE_STARTUP_SPLASH__ ??
        (window as any).__AGLIT_REQUEST_STARTUP_HIDE__;
      if (typeof requestHide === 'function') {
        console.debug('[AppStartup] requesting startup splash hide');
        requestHide();
        return;
      }
      const splash = document.getElementById('initial-startup-screen');
      if (splash) {
        console.debug('[AppStartup] hiding startup splash directly');
        splash.classList.add('startup-hidden');
        setTimeout(() => splash.remove(), 900);
      }
    }
  }, [dependencyInstallChecked, initialSetupChecked, isBootstrapping]);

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
  const isDesktop = isElectronDesktopContext();
  const isBrowserHostedAppShell = !isDesktop && isBrowserHostedAppContext();
  const shouldRedirectBrowserHostedLogin =
    isBrowserHostedAppShell && !remoteScoped && isAuthResolved && !isAuthenticated;
  const remoteRuntime = typeof window !== 'undefined' ? getRemoteRuntime() : null;
  const isWorkspaceRemoteContext =
    typeof window !== 'undefined' &&
    Boolean(
      hasRemoteWorkspaceContext(remoteRuntime ?? undefined) &&
      isRemoteRuntimeScoped(remoteRuntime ?? undefined)
    );
  const isPublicRemoteContext =
    typeof window !== 'undefined' &&
    Boolean(
      isRemoteRuntimeScoped(remoteRuntime ?? undefined) &&
      !hasRemoteWorkspaceContext(remoteRuntime ?? undefined)
    );
  const isRemoteRuntimeSurface = remoteScoped || isWorkspaceRemoteContext || isPublicRemoteContext;
  const isOverlayWindow =
    typeof window !== 'undefined' && Boolean((window as any).avatarOverlayAPI);
  const interactiveLearningEnabled = providerSettingsStore(
    state => state.interactiveLearningEnabled
  );
  const developerModeEnabled = providerSettingsStore(state => state.developerModeEnabled);
  const [hasWorkspaceAdminAccess, setHasWorkspaceAdminAccess] = useState(false);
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
    if (!effectiveInitialView) {
      return;
    }
    if (initialRemoteViewAppliedRef.current) {
      return;
    }
    initialRemoteViewAppliedRef.current = true;
    if (currentView !== effectiveInitialView) {
      setCurrentView(resolveActiveView(effectiveInitialView));
    }
  }, [currentView, effectiveInitialView, setCurrentView]);

  useEffect(() => {
    if (remoteScoped) {
      if (!hasMountedNewChatOnce) {
        setHasMountedNewChatOnce(true);
      }
      return;
    }
    if (
      (currentView !== 'new-chat' && currentView !== 'home' && currentView !== 'chat') ||
      hasMountedNewChatOnce
    ) {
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
    if (!remoteScoped || typeof window === 'undefined') {
      return;
    }

    const syncRemoteRoute = () => {
      setRemoteLocationHref(
        `${window.location.pathname}${window.location.search}${window.location.hash}`
      );
      hydrateRemoteRouteFromLocation();
    };
    const syncRemoteRouteStoreChange = (event: Event) => {
      const detail =
        event instanceof CustomEvent
          ? (event.detail as RemoteRouteChangedEventDetail | undefined)
          : undefined;
      if (detail?.route) {
        setRemoteLocationHref(
          `${window.location.pathname}${window.location.search}${window.location.hash}`
        );
        return;
      }
      syncRemoteRoute();
    };

    syncRemoteRoute();
    window.addEventListener('popstate', syncRemoteRoute);
    window.addEventListener('aglit:remote-route-change', syncRemoteRouteStoreChange);
    window.addEventListener('aglit:remote-url-changed', syncRemoteRoute as EventListener);
    return () => {
      window.removeEventListener('popstate', syncRemoteRoute);
      window.removeEventListener('aglit:remote-route-change', syncRemoteRouteStoreChange);
      window.removeEventListener('aglit:remote-url-changed', syncRemoteRoute as EventListener);
    };
  }, [hydrateRemoteRouteFromLocation, remoteScoped]);

  useEffect(() => {
    if (remoteScoped || typeof window === 'undefined') {
      return;
    }

    const syncLocalView = () => {
      const nextView = resolveInitialLocalView(window.location.pathname);
      if (nextView) {
        setCurrentView(resolveActiveView(nextView));
      }
    };

    window.addEventListener('popstate', syncLocalView);
    return () => {
      window.removeEventListener('popstate', syncLocalView);
    };
  }, [remoteScoped, setCurrentView]);

  useEffect(() => {
    if (!remoteScoped || typeof window === 'undefined') {
      return;
    }

    const handleOpenChat = () => {
      const route = useRemoteRouteStore.getState();
      if (route.view === 'chat') {
        return;
      }
      route.pushRoute({
        view: 'chat',
        sessionId: route.sessionId,
        agentId: route.agentId,
        sessionInitAgentId: route.sessionInitAgentId,
      });
    };

    window.addEventListener('aglit:remote-surface-open-chat', handleOpenChat);
    return () => {
      window.removeEventListener('aglit:remote-surface-open-chat', handleOpenChat);
    };
  }, [remoteScoped]);

  useEffect(() => {
    if (!remoteScoped || !remoteRouteFromLocation?.matched) {
      return;
    }
    if (remoteRouteFromLocation.page === remoteRouteView) {
      return;
    }
    hydrateRemoteRouteFromLocation();
  }, [hydrateRemoteRouteFromLocation, remoteRouteFromLocation, remoteRouteView, remoteScoped]);

  useActiveSessionsStream(
    !remoteScoped &&
      (isDesktop ? isAuthResolved : isAuthenticated && isAuthResolved) &&
      !isPublicRemoteContext &&
      !isWorkspaceRemoteContext
  );

  // Subscription sync
  const { syncNow } = useSubscriptionSync();
  const subscription = useUserContext(state => state.subscription);

  const setPendingAgentImport = usePageStore(state => state.setPendingAgentImport);

  useEffect(() => {
    if (!isDesktop || !window.electronAPI?.invoke) return;
    if (!interactiveLearningEnabled) {
      void window.electronAPI.invoke('interactive-learning:close', {});
    }
  }, [interactiveLearningEnabled, isDesktop]);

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
        const actionContext = await actionContextPromise;
        const targetWindowId = actionContext.frontmost?.windowId;
        const targetAppId = actionContext.frontmost?.appId;
        if (!targetWindowId || !targetAppId) {
          throw new Error('Exact frontmost window target was unavailable for proactive capture');
        }
        const target = {
          appId: targetAppId,
          windowId: targetWindowId,
          captureTarget: 'window',
        } as const;
        const args: P1DesktopInput = {
          action: 'view',
          appId: target.appId,
          windowId: target.windowId,
        };
        const capturePromise = executeTool({
          toolName: 'p1_desktop',
          args,
          sessionId: 'proactive-learning',
          x_aglit_ai_tool_reason: `UI: Capture ${target.captureTarget} view after ${action} action`,
        });
        const timeoutPromise = new Promise<never>((_, reject) => {
          window.setTimeout(() => reject(new Error('Capture timeout')), 15000);
        });
        const result = await Promise.race([capturePromise, timeoutPromise]);

        if (!cancelled && result.success && result.data) {
          const payload =
            result.data && typeof result.data === 'object'
              ? {
                  ...(result.data as unknown as Record<string, unknown>),
                  captureTarget: target.captureTarget,
                  captureAppId: target.appId,
                  captureWindowId: target.windowId,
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
      // The old agents page is retired; keep the link from opening a removed surface.
      setPendingAgentImport(data);
      setCurrentView('new-chat');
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
              focus?: boolean;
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
      if (data?.focus === false) {
        console.log('[App] Ignoring no-focus chat deep link for background session launch:', {
          agentId,
          sessionId,
          mode,
        });
        return;
      }
      if (mode === 'text') {
        console.log('[App] Opening chat timeline deep link:', { agentId, sessionId });
        useRemoteRouteStore.getState().replaceRoute({
          deviceId: null,
          workspaceId: null,
          view: 'chat',
          sessionId,
          mode: 'text',
          agentId,
          sessionInitAgentId: agentId,
        });
        setCurrentView('chat');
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
  }, [isDesktop, isOverlayWindow, setCurrentView]);

  useEffect(() => {
    if (!isDesktop || isOverlayWindow) return;

    const electronAPI = (window as any).electronAPI as
      | {
          onDeepLinkNavigate?: (
            callback: (data: {
              view: 'home' | 'aglits' | 'agents' | 'tasks' | 'chat' | 'container' | 'browser';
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
        setCurrentView('tasks');
        return;
      }

      if (view === 'aglits') {
        if (
          !canAccessView('aglits', {
            developerModeEnabled,
            canAccessWorkspacePage,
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
        setCurrentView(remoteScoped ? 'new-chat' : 'container');
        return;
      }

      if (view === 'chat') {
        setCurrentView(remoteScoped ? 'new-chat' : 'chat');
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

      setCurrentView(resolveActiveView(view));
    });

    return cleanup;
  }, [
    canAccessWorkspacePage,
    developerModeEnabled,
    hasRemoteSessionsPage,
    isDesktop,
    isOverlayWindow,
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
  const lastPublishedScreenOverlayStateRef = useRef<string | null>(null);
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
          const suppressControlIndicator =
            execution.toolExecutionContext?.suppressControlIndicator === true ||
            execution.metadata?.suppressControlIndicator === true;
          return (
            isDesktopTool &&
            !suppressControlIndicator &&
            execution.toolExecutionContext?.status === 'executing'
          );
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

    const nextStateKey = screenOverlayState ? JSON.stringify(screenOverlayState) : '__cleared__';
    if (lastPublishedScreenOverlayStateRef.current === nextStateKey) {
      return;
    }

    if (screenOverlayState) {
      console.info('[App] Publishing screen overlay state', screenOverlayState);
      lastPublishedScreenOverlayStateRef.current = nextStateKey;
      void overlayApi.setState(screenOverlayState).catch(error => {
        lastPublishedScreenOverlayStateRef.current = null;
        console.warn('[App] Failed to update screen overlay state:', error);
      });
      return;
    }

    console.info('[App] Clearing screen overlay state');
    lastPublishedScreenOverlayStateRef.current = nextStateKey;
    void overlayApi.clearState().catch(error => {
      lastPublishedScreenOverlayStateRef.current = null;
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
        const response = await typedApi.call({
          method: 'POST',
          path: '/system/setup/dependencies/install-all?source=startup',
        });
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
    if (isRemoteRuntimeSurface) {
      return;
    }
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
  }, [isRemoteRuntimeSurface, syncNow, isAuthenticated]); // Only run once on auth state change

  // When auth completes, force a server-scope Aglit sync so company pointers
  // are available immediately instead of waiting for the background auto-refresh window.
  useEffect(() => {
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
            path: '/workspaces/sync-server',
            body: {},
          });

          if (!response?.success) {
            throw new Error(response?.error || 'Failed to sync company Workspaces after sign-in.');
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error ?? '');
          if (message.includes('403 Forbidden')) {
            return;
          }
          console.warn('⚠️ [App] Company Aglit sync after sign-in failed:', message);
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
  }, [isAuthResolved, isAuthenticated, isRemoteRuntimeSurface, user]);

  useEffect(() => {
    if (!isAuthResolved || !isAuthenticated || !user) {
      setHasWorkspaceAdminAccess(false);
      setHasRemoteSessionsPage(false);
      return;
    }
    if (isRemoteRuntimeSurface) {
      setHasWorkspaceAdminAccess(false);
      setHasRemoteSessionsPage(false);
      return;
    }

    let cancelled = false;
    void (async () => {
      const [workspaceAccess, remoteSessions] = await Promise.allSettled([
        typedApi.call<WorkspaceAccessResponse>({
          method: 'GET',
          path: '/workspaces/access',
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
  }, [isAuthResolved, isAuthenticated, isRemoteRuntimeSurface, user]);

  useEffect(() => {
    if (isRemoteRuntimeSurface) {
      return;
    }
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
    isRemoteRuntimeSurface,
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

  useEffect(() => {
    if (!shouldRedirectBrowserHostedLogin || typeof window === 'undefined') {
      return;
    }
    window.location.replace(buildRemoteWorkspaceHomepageLoginUrl(window.location.href));
  }, [shouldRedirectBrowserHostedLogin]);

  // Handle sidebar navigation
  const handleSidebarClick = useCallback(
    (view: View) => {
      if (
        !canAccessView(view, {
          developerModeEnabled,
          canAccessWorkspacePage,
          canAccessRemoteSessionsPage: hasRemoteSessionsPage,
          remoteScoped,
        })
      ) {
        setCurrentView('new-chat');
        if (remoteScoped) {
          syncRemoteScopedUrlForView('new-chat', { history: 'push' });
        }
        return;
      }
      const nextView = remoteScoped && view === 'container' ? 'new-chat' : view;
      if (nextView === effectiveView) {
        return;
      }

      if (hasUnsavedChanges) {
        setPendingNavigationView(view);
        return;
      }

      if (isRetiredPageView(view)) {
        setCurrentView('new-chat');
        if (remoteScoped) {
          syncRemoteScopedUrlForView('new-chat', { history: 'push' });
        }
        return;
      }

      if (view === 'agents') {
        useAgentStore.getState().setCurrentAgent(null);
      }
      setCurrentView(nextView);
      if (remoteScoped) {
        syncRemoteScopedUrlForView(nextView, { history: 'push' });
      } else if (typeof window !== 'undefined') {
        const nextPath = resolveLocalViewPath(nextView);
        if (nextPath) {
          window.history.pushState(window.history.state, '', nextPath);
        }
      }
    },
    [
      canAccessWorkspacePage,
      developerModeEnabled,
      effectiveView,
      hasRemoteSessionsPage,
      hasUnsavedChanges,
      remoteScoped,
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
        canAccessRemoteSessionsPage: hasRemoteSessionsPage,
        remoteScoped,
      })
    ) {
      setCurrentView('new-chat');
      if (remoteScoped) {
        syncRemoteScopedUrlForView('new-chat', { history: 'push' });
      }
      setPendingNavigationView(null);
      return;
    }

    if (pendingNavigationView === 'agents') {
      useAgentStore.getState().setCurrentAgent(null);
    }
    const nextView =
      remoteScoped && pendingNavigationView === 'container' ? 'new-chat' : pendingNavigationView;
    setCurrentView(nextView);
    if (remoteScoped) {
      syncRemoteScopedUrlForView(nextView, { history: 'push' });
    } else if (typeof window !== 'undefined') {
      const nextPath = resolveLocalViewPath(nextView);
      if (nextPath) {
        window.history.pushState(window.history.state, '', nextPath);
      }
    }
    setPendingNavigationView(null);
  }, [
    canAccessWorkspacePage,
    developerModeEnabled,
    hasRemoteSessionsPage,
    pendingNavigationView,
    remoteScoped,
    setCurrentView,
  ]);

  useEffect(() => {
    if (
      effectiveView === 'local-employee-setup' &&
      (remoteScoped || (storeIsAuthResolved && (!storeIsAuthenticated || !user?.email)))
    ) {
      setCurrentView('new-chat');
    }
  }, [
    effectiveView,
    remoteScoped,
    setCurrentView,
    storeIsAuthResolved,
    storeIsAuthenticated,
    user?.email,
  ]);

  useEffect(() => {
    if (
      !canAccessView(effectiveView, {
        developerModeEnabled,
        canAccessWorkspacePage,
        canAccessRemoteSessionsPage: hasRemoteSessionsPage,
        remoteScoped,
      })
    ) {
      setCurrentView('new-chat');
      if (remoteScoped) {
        syncRemoteScopedUrlForView('new-chat');
      }
    }
  }, [
    canAccessWorkspacePage,
    developerModeEnabled,
    effectiveView,
    hasRemoteSessionsPage,
    remoteScoped,
    setCurrentView,
  ]);

  useEffect(() => {
    if (remoteScoped) {
      return;
    }
    if (currentView === 'computer' || currentView === 'terminal') {
      setCurrentView('new-chat');
    }
  }, [currentView, remoteScoped, setCurrentView]);

  useEffect(() => {
    if (!remoteScoped) {
      return;
    }
    if (
      effectiveView !== 'new-chat' &&
      effectiveView !== 'home' &&
      effectiveView !== 'chat' &&
      effectiveView !== 'tasks'
    ) {
      setCurrentView('new-chat');
      syncRemoteScopedUrlForView('new-chat');
    }
  }, [effectiveView, remoteScoped, setCurrentView]);

  useEffect(() => {
    if (!remoteScoped) {
      return;
    }
    if (effectiveRemoteView === currentView) {
      return;
    }
    if (!isRemoteRouteBoundView(currentView)) {
      return;
    }
    setCurrentView(effectiveRemoteView);
  }, [
    currentView,
    effectiveRemoteView,
    remoteLocationHref,
    remoteRouteView,
    remoteScoped,
    setCurrentView,
  ]);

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
  const appShellStyle = useMemo<React.CSSProperties>(
    () => ({
      WebkitAppRegion: remoteScoped ? 'no-drag' : 'drag',
      ...(shellWorkspaceThemeStyle ?? {}),
      ...(shellWorkspaceBranding.fontFamily
        ? { fontFamily: shellWorkspaceBranding.fontFamily }
        : { fontFamily: '"Sora", "Manrope", "Segoe UI", sans-serif' }),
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
    if (remoteScoped) {
      return;
    }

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
  }, [remoteScoped]);

  useEffect(() => {
    if (typeof window === 'undefined' || !skipSetupFlag) {
      return;
    }

    (window as any).aglitSetView = (view: View) => {
      setCurrentView(resolveActiveView(view));
    };

    return () => {
      if ((window as any).aglitSetView) {
        delete (window as any).aglitSetView;
      }
    };
  }, [setCurrentView, skipSetupFlag]);

  return (
    <div
      className={`relative h-screen text-slate-900 dark:text-slate-100 overflow-hidden ${
        isMockChatSurface ? 'aglit-mock-app-background' : 'app-background'
      }`}
      style={appShellStyle}
    >
      {/* The legacy app-shell glow must not bleed through the inset chat/task surfaces. */}
      {!isMockChatSurface ? (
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
      ) : null}

      <div
        className={`relative z-10 flex h-full w-full ${
          !showSharedShell
            ? 'gap-0 p-0'
            : sidebarCollapsed
              ? 'gap-1.5 py-6 pl-1.5 pr-2 sm:pr-3 lg:py-8 lg:pr-4'
              : 'gap-4 px-2 py-6 sm:px-3 lg:px-4 lg:py-8'
        }`}
      >
        {showSharedShell ? (
          <Sidebar
            onNavigate={handleSidebarClick}
            currentView={effectiveView}
            collapsed={sidebarCollapsed}
            onToggleCollapse={handleToggleSidebarCollapse}
            remoteScoped={remoteScoped}
            remoteAccountLabel={effectiveRemoteAccountLabel}
            remoteAccountSecondaryLabel={effectiveRemoteAccountSecondaryLabel}
            onRemoteAccountLogout={effectiveOnRemoteAccountLogout}
            canAccessWorkspacePage={canAccessWorkspacePage}
          />
        ) : null}

        <main className="relative flex-1">
          <div className="relative flex h-full w-full">
            {/* Keep app-shell decoration out of the remote chat/task canvas. */}
            {!isMockChatSurface ? (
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
            ) : null}

            {/* Glass shell */}
            <div className="relative h-full w-full">
              {!isMockChatSurface ? (
                <div
                  className={`${isMobileEmbeddedRemote ? 'absolute inset-0 opacity-95 blur-xl' : 'absolute inset-0 rounded-[32px] opacity-95 blur-xl'}`}
                  style={{
                    background:
                      'linear-gradient(135deg, rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.35), rgb(var(--aglit-theme-secondary-rgb, 59 130 246) / 0.22), rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.28))',
                  }}
                ></div>
              ) : null}
              <div
                className={`relative flex h-full w-full flex-col overflow-hidden text-slate-900 dark:text-slate-100 ${
                  isMockChatSurface
                    ? 'border-0 bg-transparent shadow-none backdrop-blur-none'
                    : isMobileEmbeddedRemote
                      ? 'border-0 bg-slate-950 shadow-none backdrop-blur-none'
                      : 'rounded-[28px] border border-white/25 bg-[rgba(15,23,42,0.04)] shadow-[0_28px_90px_rgba(15,23,42,0.28)] backdrop-blur-[26px] dark:border-white/14 dark:bg-slate-950/80'
                }`}
              >
                {!isMockChatSurface ? (
                  <div
                    className="pointer-events-none absolute inset-0 opacity-75"
                    style={{
                      background:
                        'radial-gradient(circle at top left, rgb(var(--aglit-theme-primary-rgb, 147 197 253) / 0.22), transparent 65%)',
                    }}
                  ></div>
                ) : null}

                {/* macOS traffic light safe area with hover zone */}
                {!remoteScoped ? (
                  <div ref={trafficLightRef} className="absolute top-3 left-5 z-20 h-8 w-16 group">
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
                  {isTasksSurface ? (
                    <div
                      className={`absolute inset-0 ${
                        remoteScoped ? '' : 'animate-page-transition'
                      }`}
                    >
                      <TasksPage />
                    </div>
                  ) : null}
                  {(effectiveView === 'new-chat' ||
                    effectiveView === 'home' ||
                    effectiveView === 'chat' ||
                    isMockChatSurface ||
                    (remoteScoped && hasMountedNewChatOnce)) && (
                    <div
                      data-aglit-persistent-chat-spa-surface="true"
                      aria-hidden={isTasksSurface || undefined}
                      className={`absolute inset-0 ${
                        isTasksSurface ? 'invisible pointer-events-none' : ''
                      } ${remoteScoped ? '' : 'animate-page-transition'}`}
                    >
                      {!remoteScoped && !hasMountedNewChatOnce ? (
                        <div className="flex h-full w-full items-center justify-center px-6">
                          <div className="aglit-remote-loading-mark" aria-label="Preparing chat" />
                        </div>
                      ) : (
                        <NewChatPage />
                      )}
                    </div>
                  )}
                  {effectiveView === 'aglits' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <WorkspacePage />
                    </div>
                  )}
                  {effectiveView === 'skills' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <SkillsPage />
                    </div>
                  )}
                  {effectiveView === 'devices' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <DevicesPage />
                    </div>
                  )}
                  {effectiveView === 'local-employee-setup' &&
                    !remoteScoped &&
                    storeIsAuthResolved &&
                    storeIsAuthenticated &&
                    user?.email && (
                      <div className="absolute inset-0 overflow-y-auto animate-page-transition">
                        <LocalEmployeeSetupPage ownerEmail={user.email} />
                      </div>
                    )}
                  {effectiveView === 'devices-tv' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <DevicesTvPage />
                    </div>
                  )}
                  {effectiveView === 'devices-printers' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <DevicesPrintersPage />
                    </div>
                  )}
                  {effectiveView === 'devices-smart-home' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <DevicesSmartHomePage />
                    </div>
                  )}
                  {effectiveView === 'apps' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <AppsPage />
                    </div>
                  )}
                  {effectiveView === 'browser' && (
                    <div className="absolute inset-0 animate-page-transition">
                      <BrowserPage />
                    </div>
                  )}
                  {effectiveView === 'container' && !remoteScoped && (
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

      {!remoteScoped ? <UniversalChatDock accountScopeKey={dockAccountScopeKey} /> : null}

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
        <ProviderSetupDialog isOpen={showProviderSetupDialog} onClose={handleCloseProviderSetup} />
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
            <p className="text-sm text-neutral-600 leading-relaxed">
              {t('dialogs.remoteDevice.enterCode', {
                device: activeChallenge.deviceLabel || t('dialogs.remoteDevice.theRemoteDevice'),
              })}
            </p>
            <div className="flex items-center gap-3">
              <div className="flex-1 rounded-2xl border border-neutral-200 bg-neutral-50 px-4 py-4 text-center text-4xl font-semibold tracking-[0.45em] text-neutral-950">
                {activeChallenge.code ?? '------'}
              </div>
              <button
                type="button"
                onClick={handleCopyChallengeCode}
                className="inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-neutral-200 bg-white text-neutral-700 transition hover:border-neutral-300 hover:text-neutral-950"
                title={t('common.action.copy')}
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-1 text-xs text-neutral-500">
              <p>
                {t('dialogs.remoteDevice.userEmail')}:{' '}
                <span className="font-medium text-neutral-900">{activeChallenge.userEmail}</span>
              </p>
              <p>
                {t('dialogs.remoteDevice.device')}:{' '}
                <span className="font-medium text-neutral-900">
                  {activeChallenge.deviceLabel || t('dialogs.remoteDevice.unnamedDevice')}
                </span>
              </p>
              {activeChallenge.userAgentSummary ? (
                <p>
                  {t('dialogs.remoteDevice.client')}:{' '}
                  <span className="font-medium text-neutral-900">
                    {activeChallenge.userAgentSummary}
                  </span>
                </p>
              ) : null}
            </div>
            <div className="flex justify-between gap-3 pt-4 border-t border-neutral-200">
              <button
                type="button"
                onClick={handleDismissChallenge}
                className="inline-flex items-center justify-center rounded-full border border-neutral-200 px-4 py-2 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100"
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

      {shouldRedirectBrowserHostedLogin ? (
        <div className="fixed inset-0 z-[2000] bg-white" aria-hidden="true" />
      ) : null}
    </div>
  );
}

import { RemoteConnectionFailureDetails } from './components/RemoteConnectionFailureDetails';
import { NativeWorkspaceBoundary } from './components/setup/NativeWorkspaceBoundary';
import { NativeAppLinkHandoff } from './components/NativeAppLinkHandoff';
import { nativeAppRouteLink } from './utils/nativeAppLinks';
import { detectMobileEmbed } from './utils/mobileEmbed';
import { installAppNavigationInterceptor } from './utils/appNavigation';
import { RemoteAccountSettings } from './components/settings/RemoteAccountSettings';
import { isPrivateNativeRuntimeView, privateNativeRuntimeBridge, privateNativeRuntimeConfiguredAgent, mobileNativeRuntimeBridge } from './api/private-native-runtime';
import { parseTeamInvitationUrl } from '@aglit-ai/types';
import { type TypedTFunction, useTypedTranslation } from '@/i18n';

import React, { lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { observeResponsiveLayout } from './constants/responsiveLayout';

import {
  type RemoteRouteChangedEventDetail,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
  REMOTE_ROUTE_PATTERNS,
  type TranslationKey,
  isBrowserHostedAppHostname,
  isHostedEnvironmentAppHostname,
} from '@aglit-ai/types';
import { RemoteSecurityCodeDialog } from './components/settings/RemoteSecurityCodeDialog';
import { RemoteSecurityCodeContent } from './components/settings/RemoteSecurityCodeContent';

import type { ScreenOverlayState } from '../../desktop-app/shared/native/screen-overlay';
// Load debug tools
import analyticsService from './analytics';
import { isResizeObserverNotice, rendererErrorCallSite } from './utils/rendererErrors';
import { typedApi } from './api/desktop-api';
import { CompanyEmailLoginDialog } from './components/CompanyEmailLoginDialog';
import { isStandaloneServer } from './config/standaloneServer';
import { SettingsLoginDialog } from './components/settings/SettingsLoginDialog';
import { ErrorToastContainer } from './components/ErrorToast';
import { installEmployeeChatLinkInterceptor } from './components/employeeChatLinkNavigation';
import { ToastContainer } from './components/ToastNotification';
import { retryTransientModuleLoad } from './config/stale-chunk-recovery';
import { AgentConfigDialogHost } from './components/aglit/AgentConfigDialogHost';
import { Dialog } from './components/Dialog';
import { StartupPhaseStatus } from './components/StartupPhaseStatus';
import { getDesktopVmSetupBridge } from './components/setup/customerSetupBridge';
const LocalEmployeeSetupPage = lazy(() => import('./components/setup/LocalEmployeeSetupPage').then(module => ({ default: module.LocalEmployeeSetupPage })));
const DesktopVmSetupPage = lazy(() => import('./components/setup/DesktopVmSetupPage').then(module => ({ default: module.DesktopVmSetupPage })));
import { getApiBaseUrl } from './config/api';
import {
  isBrowserHostedAppContext,
  isElectronDesktopContext,
} from './config/app-execution-context';
import { resolveInitialLocalView } from './config/app-startup-paths';
import { isLocalDesktopRoute, matchRemoteRoute } from './config/remote-route-paths';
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
import {
  RemoteMobileAppDownloadHint,
  useRemoteAppBootstrap,
} from './hooks/useRemoteAppBootstrap';
import { useToastStore } from './hooks/useToast';
import { useSubscriptionSync } from './hooks/useUser';
import { useUserNotificationAttention } from './hooks/useUserNotificationAttention';
import { useWebChatAttentionNotifications } from './hooks/useWebChatAttentionNotifications';
import { useWebPushNotifications } from './hooks/useWebPushNotifications';
import { ChatSurfaceVisibleContext } from './components/chat/live-stream/VmDisplayVisibilityContext';
import { NewChatPage } from './pages/NewChatPage';
import { DeferredTasksPage, preloadTasksPage } from './components/tasks/DeferredTasksPage';
import { useChatCompanionPageStore } from './stores/chatCompanionPageStore';
import { PageStreamThumbnailLabel, pageStreamFrameProps, usePageStreamFrame } from './components/chat/live-stream/PageStream';
import { useAgentStore } from './stores/agentStore';
import { View, resolveActiveView, usePageStore } from './stores/pageStore';
import { useProviderSettingsStore as providerSettingsStore } from './stores/providerSettingsStore';
import { useRemoteBootstrapStore } from './stores/remoteBootstrapStore';
import { DESKTOP_UPDATE_NOTICE } from './utils/desktopUpdate';
import { useRemoteRouteStore } from './stores/remoteRouteStore';
import { useSessionConversationStore } from './stores/sessionConversationStore';
import { useSettingsStore } from './stores/settingsStore';
import { useVoiceServiceStore } from './stores/voiceServiceStore';
import {
  buildWebChatDockAccountScopeKey,
  useWebChatDockStore,
} from './stores/webChatDockStore';
if (import.meta.env.DEV || import.meta.env.VITE_ENABLE_PERFORMANCE_MONITORING === 'true') {
  void import('./utils/debugHelpers').catch(error => console.warn('Profiling tools unavailable', error));
}
import { syncRemoteScopedUrlForView } from './utils/remoteScopedNavigation';
const TeamInvitationPage = lazy(() => import('./edition/InvitationRoute'));
const ConsoleEmployeeOnboarding = lazy(() => import('./components/ConsoleEmployeeOnboarding').then(module => ({ default: module.ConsoleEmployeeOnboarding })));
import { buildRemoteWorkspaceHomepageLoginUrl } from './utils/remoteWorkspaceAuthRedirect';
import { type SetupStepKey } from './utils/setupChecks';

// Load secondary pages only when the user opens them.
const UpdateDialogContainer = lazy(() =>
  retryTransientModuleLoad(() => import('./components/UpdateDialog'))
    .then(module => ({ default: module.UpdateDialogContainer }))
);
const DesktopWebPage = lazy(() => import('./pages/DesktopWebPage').then(module => ({ default: module.DesktopWebPage })));
const UniversalChatDock = lazy(() => import('./components/chat/multi-chat/UniversalChatDock').then(module => ({ default: module.UniversalChatDock })));
const AgentModelsSettings = lazy(() => import('./components/settings/AgentModelSettingsPanel').then(module => ({ default: module.AgentModelsSettings })));
const RemoteTwoFactorPage = lazy(() => import('./pages/RemoteTwoFactorPage').then(module => ({ default: module.RemoteTwoFactorPage })));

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
const DEPENDENCY_INSTALL_POLL_INTERVAL_MS = 1200;
const DEPENDENCY_INSTALL_TIMEOUT_MS = 20 * 60 * 1000;
const SCREEN_OVERLAY_MIN_VISIBLE_MS = 6000;

const DEPENDENCY_SPLASH_LABEL_KEYS: Record<string, TranslationKey> = {
  chrome: 'common.startup.dependencies.chrome',
  cloudflared: 'common.startup.dependencies.anywhereAccess',
  ffmpeg: 'common.startup.dependencies.mediaTools',
  python: 'common.startup.dependencies.python',
  whisper: 'common.startup.dependencies.speechRecognition',
  vision: 'common.startup.dependencies.vision',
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

const isRemoteRouteBoundView = (view: View): boolean =>
  view === 'new-chat' || view === 'home' || view === 'chat' || view === 'tasks';

interface AppProps {
  remoteScoped?: boolean;
  initialView?: View;
  remoteAccountLabel?: string | null;
}

const isRemoteScopedRouteLocation = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = window.location.pathname || '';
  return !isLocalDesktopRoute(pathname) && matchRemoteRoute(pathname).matched;
};

export default function App(props: AppProps = {}) {
  useLayoutEffect(observeResponsiveLayout, []);
  // The choice lasts for the browser tab, so later full page loads open the page directly.
  const [continueInBrowser, setContinueInBrowser] = useState(() => {
    if (typeof window === 'undefined') return false;
    if (new URLSearchParams(window.location.search).get('openInBrowser') === '1') return true;
    try { return window.sessionStorage.getItem('aglit.continueInBrowser') === '1'; } catch { return false; }
  });
  useEffect(() => {
    const openRequestedSettings = () => {
      const url = new URL(window.location.href);
      const requested = url.searchParams.get('settings');
      if (requested === 'pipelines') {
        url.pathname = '/projects';
        url.searchParams.delete('settings');
        const pipelineDeviceId = url.searchParams.get('deviceId');
        if (pipelineDeviceId && url.searchParams.has('pipelineId')) url.searchParams.set('pipelineDeviceId', pipelineDeviceId);
        url.searchParams.delete('deviceId');
        url.searchParams.set('view', 'pipelines');
        // A retained mobile WebView turns document replacement into in-app routing,
        // which rejects Pipeline keys, so a notification tap never reached its run.
        // Route in place and keep the device in the history scope /projects reads.
        window.history.replaceState({
          ...window.history.state,
          aglitRemoteRouteScope: { deviceId: pipelineDeviceId, employeeId: null, sessionId: null },
        }, '', url.pathname + url.search + url.hash);
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
      } else if (requested === 'teams') {
        useSettingsStore.getState().openSettings('teams');
      } else if (requested === 'account') {
        useSettingsStore.getState().openSettings('account');
      } else if (requested === 'devices') {
        useSettingsStore.getState().openSettings('devices');
      }
    };
    openRequestedSettings();
    window.addEventListener('popstate', openRequestedSettings);
    return () => window.removeEventListener('popstate', openRequestedSettings);
  }, []);
  const [privateNativeSurface] = useState(() =>
    Boolean(mobileNativeRuntimeBridge()) || isPrivateNativeRuntimeView()
  );
  if (typeof window !== 'undefined' && !privateNativeSurface && !isElectronDesktopContext() && new URLSearchParams(window.location.search).get('desktopWeb') === '1') {
    return <React.Suspense fallback={<StartupPhaseStatus label="Opening desktop" />}><DesktopWebPage /></React.Suspense>;
  }
  if (privateNativeSurface) return <NativeWorkspaceBoundary><AppShell {...props} remoteScoped={false} /><RemoteAccountSettings /></NativeWorkspaceBoundary>;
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
  const inviteTeamId = typeof window !== 'undefined' ? parseTeamInvitationUrl(window.location.href) : null;
  if (isHostedBrowser && inviteTeamId) return <TeamInvitationPage teamId={inviteTeamId} />;
  // Browser-entitled iOS apps use an explicit custom-scheme handoff.
  const externalIOSBrowser = isHostedBrowser && !detectMobileEmbed() &&
    (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) &&
    /Safari/.test(navigator.userAgent);
  const nativeLink = externalIOSBrowser && !continueInBrowser && new URLSearchParams(window.location.search).get('openInBrowser') !== '1' ? nativeAppRouteLink(window.location.href) : null;
  if (nativeLink) return <NativeAppLinkHandoff href={nativeLink} onContinueInBrowser={() => {
    const url = new URL(window.location.href); url.searchParams.set('openInBrowser', '1');
    window.history.replaceState(window.history.state, '', url.href);
    try { window.sessionStorage.setItem('aglit.continueInBrowser', '1'); } catch { /* private mode: the URL flag still applies */ }
    setContinueInBrowser(true);
  }} />;
  if (props.remoteScoped || isRemoteScopedRouteLocation() || isHostedBrowser || isStandaloneServer()) {
    return <><RemoteScopedApp /><RemoteAccountSettings /></>;
  }
  return <NativeWorkspaceBoundary><AppShell {...props} /></NativeWorkspaceBoundary>;
}

function HostedLoginHandoff() {
  useEffect(() => {
    window.location.replace(buildRemoteWorkspaceHomepageLoginUrl(window.location.href));
  }, []);
  return <div className="aglit-remote-loading-mark" aria-label="Opening login" />;
}

function PrivateEnvironmentLoginDialog({ onSuccess }: { onSuccess: () => void }) {
  const auth = useAuth();
  const completed = useRef(false);
  useEffect(() => {
    if (!auth.user) { completed.current = false; return; }
    if (auth.isAuthResolved && !completed.current) { completed.current = true; onSuccess(); }
  }, [auth.user, auth.isAuthResolved, onSuccess]);
  return <SettingsLoginDialog isOpen enabledProviders={['google', 'apple']}
    isSigningIn={auth.isSigningIn} onGoogleSignIn={auth.signIn} onAppleSignIn={auth.signInWithApple}
    onXSignIn={auth.signInWithX} onFacebookSignIn={auth.signInWithFacebook} onMicrosoftSignIn={auth.signInWithMicrosoft} />;
}

function RemoteScopedApp() {
  const { t } = useTypedTranslation();
  const remote = useRemoteAppBootstrap();
  useEffect(() => {
    if (matchRemoteRoute(window.location.pathname).page === 'tasks') preloadTasksPage();
  }, []);
  // Open chats belong to the authenticated account, independently of the
  // selected employee's connection, challenge or bootstrap status.
  const dockAccountScopeKey = buildWebChatDockAccountScopeKey(remote.accountScopeEmail);
  const attentionEnabled = Boolean(dockAccountScopeKey) && !isElectronDesktopContext();
  // Attention belongs to the account-level dock, including while the selected
  // employee is reconnecting and its AppShell has not mounted yet.
  useWebChatAttentionNotifications({ enabled: attentionEnabled });
  useUserNotificationAttention(attentionEnabled, dockAccountScopeKey);
  useLayoutEffect(() => {
    useWebChatDockStore.getState().setAccountScope(dockAccountScopeKey);
  }, [dockAccountScopeKey]);
  const retainedChatDock =
    dockAccountScopeKey ? (
      <React.Suspense fallback={null}>
        <UniversalChatDock accountScopeKey={dockAccountScopeKey} />
      </React.Suspense>
    ) : null;
  const shouldRedirectBrowserHostedRemoteLogin =
    !isElectronDesktopContext() &&
    typeof window !== 'undefined' &&
    isBrowserHostedAppHostname(window.location.hostname) &&
    !remote.accountScopeEmail && remote.showLoginDialog;

  useEffect(() => {
    if (!shouldRedirectBrowserHostedRemoteLogin || typeof window === 'undefined') {
      return;
    }
    window.location.replace(buildRemoteWorkspaceHomepageLoginUrl(window.location.href));
  }, [shouldRedirectBrowserHostedRemoteLogin]);

  const bootstrapFallback = remote.status === 'needs_2fa' ? (
    <React.Suspense fallback={<StartupPhaseStatus label="Preparing device verification" />}>
      <RemoteTwoFactorPage onComplete={remote.onTwoFactorComplete} onCancel={remote.onTwoFactorCancel} />
    </React.Suspense>
  ) : (
    <>
      <div className="safe-area-container relative flex h-screen min-h-screen w-full flex-col bg-[var(--aglit-color-canvas)] text-[var(--aglit-color-text)]">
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
          isHostedEnvironmentAppHostname(window.location.hostname) ? (
            <PrivateEnvironmentLoginDialog onSuccess={remote.onLoginSuccess} />
          ) : <div className="fixed inset-0 z-[60] flex items-center justify-center bg-white/78 p-4 backdrop-blur-[6px]">
            <CompanyEmailLoginDialog
              isOpen={remote.showLoginDialog}
              onSuccess={remote.onLoginSuccess}
            />
          </div>
        ) : null}
        {!remote.showLoginDialog ? (
          <div className="flex flex-1 items-center justify-center">
            {remote.error ? (
              <div className="flex max-w-sm flex-col items-center gap-4 px-4 text-center" role="status">
                <p>{remote.error}</p>
                <RemoteConnectionFailureDetails value={remote.connectionFailure} />
                <button type="button" className="rounded-lg bg-neutral-900 px-4 py-2 text-sm text-white" onClick={remote.onRetry}>{remote.retryLabel}</button>
              </div>
            ) : <StartupPhaseStatus label="Restoring account" />}
          </div>
        ) : null}
      </div>
    </>
  );

  const canMountEmployeeShell = remote.hasResolvedDeviceContext ||
    (!remote.isUnscopedConsoleLanding && !isStandaloneServer());
  return (
    <>
      {remote.status !== 'needs_2fa' && remote.accountScopeEmail
        ? remote.hasNoConsoleEmployees
          ? <React.Suspense fallback={bootstrapFallback}>
            <ConsoleEmployeeOnboarding key={remote.accountScopeEmail} onEmployeesChanged={remote.onConsoleEmployeesChanged} checkForComputer={remote.checkForConsoleComputer} />
          </React.Suspense>
          : canMountEmployeeShell ? <AppShell remoteScoped={true} /> : bootstrapFallback
        : bootstrapFallback}
      {remote.desktopUpdating && (
        <div
          role="status"
          className="pointer-events-none fixed left-1/2 z-[60] w-max -translate-x-1/2 rounded-xl bg-neutral-900 px-4 py-2 text-center text-sm text-white shadow-lg"
          style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 5rem)', maxWidth: 'calc(100% - 2rem)' }}
        >
          {DESKTOP_UPDATE_NOTICE}
        </div>
      )}
      <React.Activity mode={remote.status === 'needs_2fa' ? 'hidden' : 'visible'}>
        {retainedChatDock}
      </React.Activity>
    </>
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
  initialView,
}: AppProps = {}) {
  const { t } = useTypedTranslation();
  const storeInitialView = useRemoteBootstrapStore(state => state.initialView);
  const storeRemoteAccountLabel = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const effectiveInitialView = remoteScoped ? storeInitialView : initialView;
  const currentView = usePageStore(state => state.currentView);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const remoteRouteView = useRemoteRouteStore(state => state.view);
  const hydrateRemoteRouteFromLocation = useRemoteRouteStore(state => state.hydrateFromLocation);
  useEffect(() => installEmployeeChatLinkInterceptor(), []);
  useEffect(() => installAppNavigationInterceptor(), []);
  const [hasMountedNewChatOnce, setHasMountedNewChatOnce] = useState(() => remoteScoped);
  const trafficLightRef = useRef<HTMLDivElement>(null);
  const initialRemoteViewAppliedRef = useRef(false);
  const isMobileEmbeddedRemote = remoteScoped && detectMobileEmbeddedRemote();
  const [routeHref, setRouteHref] = useState(() => {
    if (typeof window === 'undefined') return '';
    return `${window.location.pathname}${window.location.search}${window.location.hash}`;
  });
  const remoteRouteFromLocation = useMemo(() => {
    if (!remoteScoped || typeof window === 'undefined') {
      return null;
    }
    return matchRemoteRoute(window.location.pathname ?? '');
  }, [routeHref, remoteScoped]);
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
  const isChatSurface = ['new-chat', 'home', 'chat'].includes(effectiveView);
  // A chat opened from Tasks shows the board as a page stream: the mounted Tasks page is laid
  // over the chat's stage, or scaled into its thumbnail, instead of being rendered twice.
  const tasksPageStream = usePageStreamFrame('tasks', isChatSurface);
  const showTasksBesideChat = Boolean(isChatSurface && tasksPageStream);
  const setPageStreamLayer = useChatCompanionPageStore(state => state.setLayer);
  // Defer the unused Tasks graph on first launch, then retain its mounted state.
  const [hasMountedTasksOnce, setHasMountedTasksOnce] = useState(isTasksSurface);
  useEffect(() => { if (isTasksSurface) setHasMountedTasksOnce(true); }, [isTasksSurface]);
  const isMockChatSurface =
    effectiveView === 'new-chat' || effectiveView === 'chat' || isTasksSurface;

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

  const resolveViewPath = useCallback((view: View) => {
    if (resolveActiveView(view) !== view) {
      return '/home';
    }
    switch (view) {
      case 'tasks':
        return REMOTE_ROUTE_PATTERNS.tasks;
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
      case 'file-editor':
        return REMOTE_ROUTE_PATTERNS.deviceFileEditor;
      case 'computer':
        return REMOTE_ROUTE_PATTERNS.deviceHome;
      case 'terminal':
        return '/terminal';
      default:
        return '/home';
    }
  }, []);

  // Projects and Console share the same view. Track their distinct routes
  // without counting changes to the selected project or task as navigation.
  const routePath = routeHref.split(/[?#]/, 1)[0];
  const analyticsPath = remoteScoped || (currentView === 'new-chat' && routePath === REMOTE_ROUTE_PATTERNS.projects)
    ? routePath
    : resolveViewPath(currentView);
  useEffect(() => {
    analyticsService.trackPageView(analyticsPath);
  }, [analyticsPath]);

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
      if (isResizeObserverNotice(event.message)) {
        return;
      }
      const message = (event.message || 'Unknown renderer error').slice(0, 240);
      const signature = `${message}:${event.filename || ''}:${event.lineno || 0}:${event.colno || 0}`;
      if (shouldSkipDuplicate(signature)) {
        return;
      }
      analyticsService.trackEvent('app_unhandled_error', {
        message,
        // The page address can carry employee and device ids; a script address cannot.
        filename: (event.filename || '').split(/[?#]/, 1)[0] || undefined,
        line: event.lineno || undefined,
        column: event.colno || undefined,
        call_site: rendererErrorCallSite(event.error),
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
        call_site: rendererErrorCallSite(event.reason),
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
  const [modelSetupEmployeeId, setModelSetupEmployeeId] = useState<string | null>(null);
  const [initialSetupChecked, setInitialSetupChecked] = useState(() => remoteScoped || Boolean(privateNativeRuntimeBridge()));
  const [dependencyInstallChecked, setDependencyInstallChecked] = useState(() => remoteScoped || Boolean(privateNativeRuntimeBridge()));
  const [skipSetupFlag, setSkipSetupFlag] = useState(() =>
    remoteScoped ? true : resolveSkipSetupFlag()
  );
  const dependencyInstallTriggeredRef = useRef(false);

  // Authentication state
  const {
    user,
    isAuthenticated: storeIsAuthenticated,
    isAuthResolved: storeIsAuthResolved,
  } = useAuth();
  const isAuthenticated = remoteScoped ? Boolean(storeRemoteAccountLabel) : storeIsAuthenticated;
  const isAuthResolved = remoteScoped || storeIsAuthResolved;
  const dockAccountScopeKey =
    !remoteScoped && storeIsAuthenticated && storeIsAuthResolved
      ? buildWebChatDockAccountScopeKey(user?.email, user?.userId || user?.id)
      : null;
  useLayoutEffect(() => {
    if (!remoteScoped) {
      useWebChatDockStore.getState().setAccountScope(dockAccountScopeKey);
    }
  }, [dockAccountScopeKey, remoteScoped, storeIsAuthenticated]);
  const isBootstrapping = !initialSetupChecked || !dependencyInstallChecked;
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
  const usesWindowsDragRegions = isDesktop && window.electronAPI?.platform === 'win32';
  const isNativeHostWindow = Boolean(privateNativeRuntimeBridge());
  const isBrowserHostedAppShell = !isDesktop && !isNativeHostWindow && isBrowserHostedAppContext();
  const shouldRedirectBrowserHostedLogin =
    isBrowserHostedAppShell && !isHostedEnvironmentAppHostname(window.location.hostname) &&
    !remoteScoped && isAuthResolved && !isAuthenticated;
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
  const isOverlayWindow = false;
  const wakeWordSummonEnabled = providerSettingsStore(state => state.wakeWordSummonEnabled);
  const agents = useAgentStore(state => state.agents);
  // Select the boolean, not the map: the app root must not re-render on every chat event.
  const executingDesktopTool = useSessionConversationStore(
    state =>
      isDesktop &&
      Object.values(state.conversations).some(conversation =>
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
      )
  );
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
      setRouteHref(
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
        setRouteHref(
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
      // Notification/back links use the same history path as remote navigation.
      hydrateRemoteRouteFromLocation();
      setRouteHref(window.location.pathname);
      const nextView = resolveInitialLocalView(window.location.pathname);
      if (nextView) {
        setCurrentView(resolveActiveView(nextView));
      }
    };

    window.addEventListener('popstate', syncLocalView);
    return () => {
      window.removeEventListener('popstate', syncLocalView);
    };
  }, [hydrateRemoteRouteFromLocation, remoteScoped, setCurrentView]);

  useEffect(() => {
    if (!isDesktop || remoteScoped || !window.electronAPI?.onOpenChat) return;
    return window.electronAPI.onOpenChat(data => {
      if (data.focus === false || typeof data.sessionId !== 'string' ||
          typeof data.employeeId !== 'string') return;
      const sessionId = data.sessionId.trim();
      const employeeId = data.employeeId.trim();
      if (!sessionId || !employeeId) return;
      // Navigation selects a target; the runtime still authorizes every chat read.
      useRemoteRouteStore.getState().pushRoute({
        deviceId: null,
        view: 'chat',
        sessionId,
        employeeId,
        sessionInitEmployeeId: employeeId,
        mode: data.mode === 'voice' ? 'voice' : 'text',
      });
      setCurrentView('new-chat');
    });
  }, [isDesktop, remoteScoped, setCurrentView]);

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
        employeeId: route.employeeId,
        sessionInitEmployeeId: route.sessionInitEmployeeId,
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

  // Handle agent import deep links (aglit-ai://agents/{employeeId})
  useEffect(() => {
    if (!isDesktop) return;

    const electronAPI = (window as any).electronAPI;
    if (!electronAPI?.onAgentImport) return;

    const cleanup = electronAPI.onAgentImport((data: { employeeId: string }) => {
      console.log('🤖 [App] Agent import deep link received:', data);
      // The old agents page is retired; keep the link from opening a removed surface.
      setCurrentView('new-chat');
    });

    return cleanup;
  }, [isDesktop, setCurrentView]);

  useEffect(() => {
    if (!isDesktop || isOverlayWindow) return;

    const electronAPI = (window as any).electronAPI as
      | {
          onDeepLinkNavigate?: (
            callback: (data: {
              view: 'home' | 'aglits' | 'agents' | 'tasks' | 'chat' | 'container' | 'browser';
              sourceUrl?: string;
              searchQuery?: string;
              employeeId?: string;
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

      if (view === 'browser') {
        setCurrentView('new-chat');
        return;
      }

      if (view === 'container') {
        setCurrentView('new-chat');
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
                employeeId: typeof data.employeeId === 'string' ? data.employeeId.trim() : undefined,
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
  const activeVoiceEmployeeId = useVoiceServiceStore(state => state.activeEmployeeId);
  const voiceSubscriptions = useVoiceServiceStore(state => state.subscriptions);
  const screenOverlayVisibleUntilRef = useRef(0);
  const lastPublishedScreenOverlayStateRef = useRef<string | null>(null);
  const [screenOverlayState, setScreenOverlayState] = useState<ScreenOverlayState | null>(null);

  const desiredScreenOverlayState = useMemo<ScreenOverlayState | null>(() => {
    if (executingDesktopTool) {
      return {
        mode: 'desktop-control',
        label: 'Aglit is controlling your computer',
      };
    }

    const voiceChatActive = voiceConnectionReasons.has('voiceChat');
    const wakeWordListenerActive = voiceConnectionReasons.has('wakeWordSummon');
    const wakeWordVoiceSubscription =
      (activeVoiceEmployeeId ? voiceSubscriptions.get(activeVoiceEmployeeId) : undefined) ??
      Array.from(voiceSubscriptions.values()).find(
        subscription =>
          subscription.summonedViaWakeWord === true &&
          subscription.employeeId !== 'wake-word-summon-listener'
      );

    if (
      voiceChatActive &&
      voiceIsCapturing &&
      wakeWordVoiceSubscription?.summonedViaWakeWord === true
    ) {
      const listeningAgentName =
        wakeWordVoiceSubscription.agentName ||
        agents.find(agent => agent.id === wakeWordVoiceSubscription.employeeId)?.name ||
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
    activeVoiceEmployeeId,
    agents,
    executingDesktopTool,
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

  // Trigger dependency installation on app load, but do not block initial navigation.
  // Installers continue in the background and can finish after Home is visible.
  useEffect(() => {
    // Native Host setup owns prerequisite installation before entering this UI.
    if (remoteScoped || isNativeHostWindow) {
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
  }, [isNativeHostWindow, remoteScoped, t]);

  useEffect(() => {
    if (remoteScoped || isNativeHostWindow) {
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
  }, [initialSetupChecked, isNativeHostWindow, remoteScoped, skipSetupFlag]);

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


    return () => {
      window.removeEventListener('storage', handleSkipUpdate);
      window.removeEventListener('aglit:skip-setup', handleSkipUpdate as EventListener);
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
    if (remoteScoped || !isDesktop || isNativeHostWindow) {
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
  }, [isDesktop, isNativeHostWindow, remoteScoped]);

  const challengeSummaryRevisionRef = useRef(0);
  const processChallengeSummary = useCallback(async (summary: RemoteSessionSummary) => {
    const revision = ++challengeSummaryRevisionRef.current;
    const pending = (summary?.challenges ?? []).filter(
      challenge => challenge.status === 'pending' && Date.parse(challenge.expiresAt) > Date.now()
    );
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

      if (revision !== challengeSummaryRevisionRef.current) return;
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
          Date.parse(detailed.expiresAt) > Date.now() &&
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
    // These security challenges belong to the local computer. The hosted
    // account shell has no device scope and must not retry this local-only API.
    // Native Host has its enrolled guest SDK; cloud challenge SSE has no native transport.
    if (remoteScoped || isNativeHostWindow || isBrowserHostedAppShell || !isAuthResolved) {
      return;
    }
    if ((window as unknown as {electronAPI?:{remoteSecurity?:unknown}}).electronAPI?.remoteSecurity) {
      return; // Native Desktop owns the standalone security-code window.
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
  }, [isAuthResolved, isNativeHostWindow, isBrowserHostedAppShell, processChallengeSummary, remoteScoped]);

  useEffect(() => {
    if (challengeQueue.length === 0) {
      // No challenges in queue - clear active
      if (activeChallenge) {
        setActiveChallenge(null);
        activeChallengeIdRef.current = null;
      }
      return;
    }

    // Keep actions bound to the displayed request while other requests arrive.
    const newestChallenge = challengeQueue.find(
      challenge => challenge.challengeId === activeChallengeIdRef.current
    ) ?? challengeQueue[challengeQueue.length - 1];
    if (!activeChallenge || activeChallenge.challengeId !== newestChallenge.challengeId) {
      setActiveChallenge(newestChallenge);
      activeChallengeIdRef.current = newestChallenge.challengeId;
    }
  }, [challengeQueue, activeChallenge]);

  useEffect(() => {
    if (!activeChallenge) return;
    const expiresAt = Date.parse(activeChallenge.expiresAt);
    const timer = window.setTimeout(() => {
      setChallengeQueue(prev => prev.filter(challenge => Date.parse(challenge.expiresAt) > Date.now()));
    }, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [activeChallenge]);

  const handleCancelChallenge = useCallback(async () => {
    if (!activeChallenge) {
      return;
    }
    try {
      const response = await typedApi.delete('/system/security/remote-challenges/{challengeId}', {
        params: { challengeId: activeChallenge.challengeId },
      });
      if (response?.success && response.summary) {
        await processChallengeSummary(response.summary as unknown as RemoteSessionSummary);
      }
    } catch (error) {
      console.error('❌ [App] Failed to cancel remote challenge:', error);
    }
  }, [activeChallenge, processChallengeSummary]);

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
    routeHref,
    remoteRouteView,
    remoteScoped,
    setCurrentView,
  ]);

  const appShellStyle = useMemo<React.CSSProperties>(
    () => ({
      WebkitAppRegion: usesWindowsDragRegions ? undefined : remoteScoped ? 'no-drag' : 'drag',
      fontFamily: '"Sora", "Manrope", "Segoe UI", sans-serif',
    }),
    [remoteScoped, usesWindowsDragRegions]
  );

  useEffect(() => {
    if (remoteScoped) {
      return;
    }

    (window as any).openSetupStepper = async (options?: { step?: SetupStepKey }) => {
      if (options?.step && options.step !== 'provider') return;
      try {
        const employeeId = isPrivateNativeRuntimeView()
          ? await privateNativeRuntimeConfiguredAgent()
          : useAgentStore.getState().currentEmployeeId;
        if (!employeeId) throw new Error('Select an employee to configure its models.');
        setModelSetupEmployeeId(employeeId);
      } catch {
        useToastStore.getState().addToast('Select an employee to configure its models.', 'error');
      }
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
      data-aglit-app-navigation-shell="true"
      className={`aglit-app-shell relative h-screen text-slate-900 dark:text-slate-100 overflow-hidden ${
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

      <div className="relative z-10 flex h-full w-full gap-0 p-0">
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
                {!remoteScoped && !isNativeHostWindow ? (
                  <div ref={trafficLightRef} className="absolute top-3 left-5 z-20 h-8 w-16 group">
                    <div className="absolute inset-0 rounded-br-xl bg-black/5 opacity-0 transition-opacity duration-200 group-hover:opacity-100"></div>
                  </div>
                ) : null}

                {/* Draggable zones for window movement */}
                {!remoteScoped && !isNativeHostWindow ? (
                  <div
                    className="absolute top-0 left-20 right-0 z-30 h-6 pointer-events-auto"
                    style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
                  />
                ) : null}

                {/* Page content with transitions */}
                <div
                  className="relative z-10 h-full w-full"
                  style={usesWindowsDragRegions ? undefined : { WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                >
                  {(isTasksSurface || hasMountedTasksOnce || showTasksBesideChat) && (() => {
                    // Beside the chat, the board is a page stream: over the stage, or scaled into its thumbnail.
                    const besideChat = showTasksBesideChat && tasksPageStream ? pageStreamFrameProps(tasksPageStream) : null;
                    return <div
                      {...besideChat}
                      aria-hidden={besideChat ? besideChat['aria-hidden'] : !isTasksSurface || undefined}
                      className={besideChat
                        ? `${besideChat.className} [&_.aglit-tasks-surface]:!min-h-0`
                        : `absolute inset-0 ${isTasksSurface ? '' : 'invisible pointer-events-none'}`}
                    >
                      <div className="flex h-full w-full min-h-0 flex-col" style={besideChat ? tasksPageStream?.inner : undefined}>
                        <DeferredTasksPage active={isTasksSurface || showTasksBesideChat} showWorkspaceHeader={!besideChat} />
                      </div>
                      {besideChat && !tasksPageStream?.onStage && <PageStreamThumbnailLabel page="tasks" />}
                    </div>;
                  })()}
                  {/* Page streams owned by the chat page (Projects) portal here so they never remount. */}
                  <div ref={setPageStreamLayer} className="contents" />
                  {(isChatSurface || isTasksSurface || hasMountedNewChatOnce) && (
                    <div
                      data-aglit-persistent-chat-spa-surface="true"
                      aria-hidden={!isChatSurface || undefined}
                      className={`absolute inset-0 ${isChatSurface ? '' : 'invisible pointer-events-none'}`}
                    >
                      {!remoteScoped && !hasMountedNewChatOnce ? (
                        <div className="flex h-full w-full items-center justify-center px-6">
                          <div className="aglit-remote-loading-mark" aria-label="Preparing chat" />
                        </div>
                      ) : (
                        <ChatSurfaceVisibleContext.Provider value={isChatSurface}>
                          <NewChatPage />
                        </ChatSurfaceVisibleContext.Provider>
                      )}
                    </div>
                  )}
                  {effectiveView === 'local-employee-setup' &&
                    !remoteScoped &&
                    storeIsAuthResolved &&
                    storeIsAuthenticated &&
                    user?.email && (
                      <div className="absolute inset-0 overflow-y-auto animate-page-transition">
                        <React.Suspense fallback={<StartupPhaseStatus label="Opening setup" />}>
                          {getDesktopVmSetupBridge() ? <DesktopVmSetupPage /> : <LocalEmployeeSetupPage ownerEmail={user.email} />}
                        </React.Suspense>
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

      {!remoteScoped && !isPrivateNativeRuntimeView() ? <RemoteAccountSettings /> : null}

      {!remoteScoped ? (
        <React.Suspense fallback={null}><UniversalChatDock accountScopeKey={dockAccountScopeKey} /></React.Suspense>
      ) : null}
      <AgentConfigDialogHost />

      {/* Error Toast Container */}
      <ErrorToastContainer errors={errors} onRemoveError={removeError} />

      {/* Update Notification Container */}
      {!remoteScoped && updateNotifications.some(notification => notification.type !== 'checking') ? (
        <React.Suspense fallback={null}>
          <UpdateDialogContainer
            notifications={updateNotifications}
            onRemoveNotification={removeUpdateNotification}
            onDownload={downloadUpdate}
            onInstall={installUpdate}
          />
        </React.Suspense>
      ) : null}

      {!remoteScoped && initialSetupChecked && modelSetupEmployeeId && (
        <Dialog isOpen onClose={() => setModelSetupEmployeeId(null)} title="Models" showHeaderIcon={false}
          maxWidth="lg" zIndex={100016} className="bg-white text-[var(--aglit-color-text)]" contentClassName="bg-white text-[var(--aglit-color-text)]">
          <div className="p-5"><React.Suspense fallback={<p role="status">Loading model settings…</p>}>
            <AgentModelsSettings employeeId={modelSetupEmployeeId} />
          </React.Suspense></div>
        </Dialog>
      )}

      <RemoteSecurityCodeDialog
        isOpen={Boolean(activeChallenge && activeChallenge.code)}
        onClose={handleCancelChallenge}
      >
        {activeChallenge ? (
          <RemoteSecurityCodeContent key={activeChallenge.challengeId} challenge={activeChallenge} onCopy={handleCopyChallengeCode} onCancel={handleCancelChallenge} />
        ) : null}
      </RemoteSecurityCodeDialog>

      {shouldRedirectBrowserHostedLogin ? (
        <div className="fixed inset-0 z-[2000] bg-[var(--aglit-color-canvas)]" aria-hidden="true" />
      ) : null}
    </div>
  );
}

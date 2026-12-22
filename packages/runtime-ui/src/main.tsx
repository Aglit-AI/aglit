import './config/legacy-code-route';
import { isStandaloneServer } from './config/standaloneServer';
import { remoteSecurityBridge } from './utils/remoteSecurityBridge';
import { getCustomerLocalSetupBridge } from './components/setup/customerSetupBridge';
import { installMobileDevRefresh } from './config/mobile-dev-refresh';
import { mobileNativeRuntimeBridge, privateNativeRuntimeBridge } from './api/private-native-runtime';
import { startStartupTiming, reportStartupTiming } from './utils/startupTiming';
import { installRendererErrorLogging, reportRenderError } from './utils/rendererErrors';
import { Suspense, lazy, useSyncExternalStore } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

import { isBrowserHostedAppHostname, isChatRoutePath } from '@aglit-ai/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { StartupErrorBoundary } from './components/StartupErrorBoundary';
import { StartupPhaseStatus } from './components/StartupPhaseStatus';
import { retryTransientModuleLoad } from './config/stale-chunk-recovery';
import { installGlobalTopLoading } from './components/ui/top-loading-bar';
import { readMetaContent } from './config/api-auth-storage';
import { isElectronDesktopContext } from './config/app-execution-context';
import {
  resolveBrowserHostedStartupPath,
  resolveInitialLocalView,
} from './config/app-startup-paths';
import { isLocalDesktopRoute, isRemoteBrowserRoutePath, isRemoteDevHostLocation } from './config/remote-route-paths';
import { clearRemoteRuntimeWindowState, isRemoteRuntimeScoped } from './config/remote-runtime';
// Initialize i18n before rendering - must be imported early
import i18n from './i18n';
import './index.css';
import './appearance.css';
import { useThemeStore } from './stores/themeStore';

// main.tsx is the bootstrap: it reads these modules once at startup and must
// not run again (it owns createRoot). Accept their updates without re-running
// so edits to config, stores, i18n or @aglit-ai/types hot-update through the
// app tree instead of reloading the page. An import missing from this list
// only falls back to a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(
    [
      './config/standaloneServer',
      './utils/remoteSecurityBridge',
      './config/mobile-dev-refresh',
      './api/private-native-runtime',
      './utils/startupTiming',
      '@aglit-ai/types',
      './config/stale-chunk-recovery',
      './config/api-auth-storage',
      './config/app-execution-context',
      './config/app-startup-paths',
      './config/remote-route-paths',
      './config/remote-runtime',
      './i18n',
      './stores/themeStore',
    ],
    () => {}
  );
}

// Keep the isolated WebRTC host genuinely lightweight. A static App import
// makes Vite transform the entire desktop UI graph in the hidden host renderer
// even though that branch never renders App, which can get the host killed
// before it answers a viewer offer on constrained managed VMs.
const RemoteTwoFactorPage = lazy(() => import('./pages/RemoteTwoFactorPage').then(module => ({ default: module.RemoteTwoFactorPage })));

const AccountServerPage=lazy(()=>import('./pages/AccountServerPage'));
const App = lazy(() => retryTransientModuleLoad(() => import('./App')));
const RemoteSecurityWindow = lazy(() => import('./components/settings/RemoteSecurityWindow'));
const CustomerHostConsolePage = lazy(() => import('./components/setup/CustomerHostConsolePage').then(module => ({
  default: module.NativeRuntimeConsolePage,
})));
const RemoteDesktopWebRtcHostProvider = lazy(() =>
  import('./components/chat/RemoteDesktopWebRtcHost').then(module => ({
    default: module.RemoteDesktopWebRtcHostProvider,
  }))
);
const WakeWordSummonListener = lazy(() =>
  import('./components/voice/WakeWordSummonListener').then(module => ({
    default: module.WakeWordSummonListener,
  }))
);

const RemoteAppLoader = () => {
  return <App remoteScoped />;
};

if (typeof window !== 'undefined') {
  startStartupTiming();
  reportStartupTiming('Main module evaluated');
  installMobileDevRefresh();
  (window as { __AGLIT_WINDOW_ROLE__?: string }).__AGLIT_WINDOW_ROLE__ = 'main';
  (window as { __AGLIT_MAIN_STAGE__?: string }).__AGLIT_MAIN_STAGE__ = 'module-start';
}

const isTwoFactorMode = window.location.pathname.includes('/two-factor');
const startupPathname = window.location.pathname || '';
const startupSearchParams = new URLSearchParams(window.location.search);
const isRemoteAccessPath =
  startupPathname === '/remote-access' || startupPathname.startsWith('/remote-access/');
const isLegacyLocalRemoteDesktopHostPath = startupPathname === '/host-remote-desktop';
const isDedicatedLocalRemoteDesktopHostPath =
  startupPathname === '/remote-desktop-host' ||
  startupSearchParams.get('aglitRemoteDesktopHost') === '1';
const isInjectedRemoteSurface =
  typeof window !== 'undefined' && readMetaContent('aglit-app-surface') === 'remote';
const isRemotePageMode =
  isStandaloneServer() ||
  isInjectedRemoteSurface ||
  (!isElectronDesktopContext() && isBrowserHostedAppHostname(window.location.hostname)) ||
  isLegacyLocalRemoteDesktopHostPath ||
  isRemoteRuntimeScoped() ||
  (typeof window !== 'undefined' && isRemoteDevHostLocation(window.location)) ||
  (isRemoteAccessPath && !isLocalDesktopRoute(startupPathname)) ||
  isRemoteBrowserRoutePath(startupPathname);
const isLocalEmployeeSetupPath = startupPathname === '/setup/local-employee';
// The phone can install its private runtime at WebView load end. Keep the
// setup document mounted until then so remote startup cannot navigate it away.
const webView = (window as Window & { ReactNativeWebView?: { postMessage?: unknown } }).ReactNativeWebView;
// The local approval WebView pushes /chats as soon as its native bridge
// connects. On a cold load that can happen before this module evaluates.
// A regular remote chat also has client=mobile, but has no private runtime.
const isPhoneSetupDocument = !startupSearchParams.has('cloud') && startupSearchParams.get('login') !== '1' && (
  (isLocalEmployeeSetupPath && startupSearchParams.get('client') === 'mobile' && typeof webView?.postMessage === 'function') ||
  ((isLocalEmployeeSetupPath || isChatRoutePath(startupPathname)) && Boolean(mobileNativeRuntimeBridge()))
);

function subscribeToPhoneBridge(listener: () => void) {
  window.addEventListener('aglitMobileBridgeReady', listener);
  return () => window.removeEventListener('aglitMobileBridgeReady', listener);
}

function PhoneSetupDocument() {
  const bridge = useSyncExternalStore(subscribeToPhoneBridge, mobileNativeRuntimeBridge);
  return bridge ? <CustomerHostConsolePage /> : <div role="status">Connecting to this phone…</div>;
}

const isNativeSetupMode = isPhoneSetupDocument || (isLocalEmployeeSetupPath
  ? Boolean(getCustomerLocalSetupBridge())
  :
  (Boolean(mobileNativeRuntimeBridge() || privateNativeRuntimeBridge()) &&
    !startupSearchParams.has('cloud') && startupSearchParams.get('login') !== '1' &&
    !startupPathname.startsWith('/remote-access/') && !isRemoteBrowserRoutePath(startupPathname)));
const shouldTreatAsRemoteChat = isTwoFactorMode || isRemotePageMode;

if (
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname.endsWith('.localhost') ||
    window.location.hostname === 'aglit.test' ||
    window.location.hostname.endsWith('.aglit.test') ||
    window.location.hostname === 'aglit.app' ||
    window.location.hostname.endsWith('.aglit.app'))
) {
  const existingErrors = Array.isArray((window as any).__AGLIT_ERROR_LOG__)
    ? ((window as any).__AGLIT_ERROR_LOG__ as unknown[])
    : [];
  (window as any).__AGLIT_ERROR_LOG__ = existingErrors;
  if (!(window as any).__AGLIT_ERROR_LOG_LISTENERS_INSTALLED__) {
    (window as any).__AGLIT_ERROR_LOG_LISTENERS_INSTALLED__ = true;
    window.addEventListener('error', event => {
      existingErrors.push({
        type: 'error',
        message: event.message,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      });
    });
    window.addEventListener('unhandledrejection', event => {
      const reason =
        typeof event.reason === 'string'
          ? event.reason
          : event.reason && typeof event.reason === 'object' && 'message' in event.reason
            ? String((event.reason as { message?: unknown }).message)
            : String(event.reason);
      existingErrors.push({
        type: 'unhandledrejection',
        reason,
      });
    });
  }
}
if (
  typeof window !== 'undefined' &&
  !isRemotePageMode &&
  !shouldTreatAsRemoteChat &&
  !isTwoFactorMode
) {
  clearRemoteRuntimeWindowState();
}
if (!isRemotePageMode && !shouldTreatAsRemoteChat && !isTwoFactorMode) {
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
}
const effectiveStartupPathname =
  typeof window === 'undefined'
    ? startupPathname
    : resolveBrowserHostedStartupPath({
        hostname: window.location.hostname || '',
        pathname: startupPathname,
        isRemotePageMode,
        isTwoFactorMode,
      });

if (typeof window !== 'undefined' && effectiveStartupPathname !== startupPathname) {
  window.history.replaceState(window.history.state, '', effectiveStartupPathname);
}

// Only add minimum splash time for desktop app, not remote chat (which had issues with delays)
const MIN_STARTUP_SCREEN_MS = isRemotePageMode || isNativeSetupMode ? 0 : 5000;
const splashShownAt = performance.now();
const SPLASH_DEPENDENCY_STATUS_RATIO = 0.5;

const setInitialStartupStatus = (message: string) => {
  const status = document.getElementById('initial-startup-status');
  if (status) {
    const trimmed = message.trim();
    const nextText = trimmed.endsWith('...') ? trimmed : `${trimmed}...`;
    if (status.textContent === nextText) {
      return;
    }
    status.classList.add('is-updating');
    window.setTimeout(() => {
      status.textContent = nextText;
      status.classList.remove('is-updating');
    }, 90);
  }
};

const hideInitialStartupScreen = () => {
  const requestHide =
    (window as any).__AGLIT_HIDE_STARTUP_SPLASH__ ??
    (window as any).__AGLIT_REQUEST_STARTUP_HIDE__;
  if (typeof requestHide === 'function') {
    requestHide();
    return;
  }
  const splash = document.getElementById('initial-startup-screen');
  if (!splash) {
    return;
  }
  splash.classList.add('startup-hidden');
  window.setTimeout(() => {
    splash.remove();
  }, 900);
};

const scheduleInitialSplashHide = () => {
  const elapsed = performance.now() - splashShownAt;
  const remaining = Math.max(0, MIN_STARTUP_SCREEN_MS - elapsed);
  if (remaining <= 0) {
    hideInitialStartupScreen();
    return;
  }
  window.setTimeout(hideInitialStartupScreen, remaining);
};

const scheduleDependencyStatusMessage = () => {
  if (isRemotePageMode || MIN_STARTUP_SCREEN_MS <= 0) {
    return;
  }

  const dependencyMessageAtMs = MIN_STARTUP_SCREEN_MS * SPLASH_DEPENDENCY_STATUS_RATIO;
  const elapsed = performance.now() - splashShownAt;
  const remaining = Math.max(0, dependencyMessageAtMs - elapsed);
  const showMessage = () => {
    setInitialStartupStatus(i18n.t('common.startup.status.installingDependencies'));
  };

  if (remaining <= 0) {
    showMessage();
    return;
  }
  window.setTimeout(showMessage, remaining);
};

// Create a client
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000, // 5 minutes
      gcTime: 10 * 60 * 1000, // 10 minutes
      retry: 1,
    },
  },
});

// One thin top bar shows any data loading the user is waiting on.
installGlobalTopLoading();

// Make queryClient available globally for stores that can't use hooks
(window as any).__reactQueryClient = queryClient;

// Ensure theme preference applied on startup
useThemeStore.getState();

if (typeof window !== 'undefined') {
  (window as { __AGLIT_MAIN_STAGE__?: string }).__AGLIT_MAIN_STAGE__ = 'before-root-create';
}


const SessionAssetViewer = lazy(() => import('./components/shared/SessionAssetViewer'));
const isDirectSessionAsset = /^\/session-assets\/[^/]+\/[^/]+\//.test(window.location.pathname);

installRendererErrorLogging();
const root = ReactDOM.createRoot(document.getElementById('root')!, {
  onCaughtError(error, info) {
    reportRenderError(error, info.componentStack, true);
  },
  onUncaughtError(error, info) {
    reportRenderError(error, info.componentStack, false);
    // Local QA reads this list; React no longer raises a window 'error' for these.
    (window as any).__AGLIT_ERROR_LOG__?.push({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  },
});

if (typeof window !== 'undefined') {
  (window as { __AGLIT_MAIN_STAGE__?: string }).__AGLIT_MAIN_STAGE__ = 'after-root-create';
}

// Get external public key for 2FA mode (passed from mobile app)
const externalPublicKey =
  isTwoFactorMode && typeof (window as any).__2FA_EXTERNAL_PUBLIC_KEY__ === 'string'
    ? (window as any).__2FA_EXTERNAL_PUBLIC_KEY__
    : undefined;

if (typeof window !== 'undefined') {
  (window as { __AGLIT_MAIN_STAGE__?: string }).__AGLIT_MAIN_STAGE__ = 'before-root-render';
}

root.render(
  <StartupErrorBoundary>
    <QueryClientProvider client={queryClient}>
      {isDirectSessionAsset ? <Suspense fallback={<p role="status">Loading proof…</p>}><SessionAssetViewer /></Suspense> : window.location.pathname==='/account/server'?<Suspense fallback={<div role="status">Loading account setup…</div>}><AccountServerPage/></Suspense>:startupSearchParams.get('aglitSecurityCodeWindow') === '1' ? (
        Boolean(remoteSecurityBridge())
          ? <Suspense fallback={null}><RemoteSecurityWindow /></Suspense>
          : <main role="status">Device approval is unavailable. Reopen this request from Aglit on this computer.</main>
      ) : isDedicatedLocalRemoteDesktopHostPath ? (
        <Suspense fallback={null}>
          <RemoteDesktopWebRtcHostProvider sessionId={null}>
            <div data-testid="remote-desktop-webrtc-host-surface" />
          </RemoteDesktopWebRtcHostProvider>
        </Suspense>
      ) : isNativeSetupMode ? (
        <Suspense fallback={<div role="status" className="flex min-h-screen items-center justify-center">Loading setup…</div>}>
          {isPhoneSetupDocument ? <PhoneSetupDocument /> : <CustomerHostConsolePage />}
        </Suspense>
      ) : isTwoFactorMode ? (
        <BrowserRouter>
          <Routes>
            <Route
              path="*"
              element={<Suspense fallback={<div className="flex h-screen items-center justify-center"><div className="aglit-remote-loading-mark" aria-label="Loading Aglit" /></div>}><RemoteTwoFactorPage externalPublicKey={externalPublicKey} /></Suspense>}
            />
          </Routes>
        </BrowserRouter>
      ) : isRemotePageMode ? (
        <Suspense
          fallback={
            <div className="flex h-screen min-h-screen w-full items-center justify-center bg-[var(--aglit-color-canvas)]">
              <StartupPhaseStatus label="Loading interface" detail="Downloading and preparing the screen." />
            </div>
          }
        >
          <RemoteAppLoader />
        </Suspense>
      ) : (
        <>
          <WakeWordSummonListener />
          <Suspense fallback={<StartupPhaseStatus label="Loading interface" detail="Downloading and preparing the screen." />}>
            <App initialView={resolveInitialLocalView(effectiveStartupPathname)} />
          </Suspense>
        </>
      )}
      {/* Temporarily disabled ReactQueryDevtools to prevent forced display */}
      {/* {import.meta.env.DEV && <ReactQueryDevtools initialIsOpen={false} buttonPosition="bottom-right" />} */}
    </QueryClientProvider>
  </StartupErrorBoundary>
);

if (typeof window !== 'undefined') {
  (window as { __AGLIT_MAIN_STAGE__?: string }).__AGLIT_MAIN_STAGE__ = 'after-root-render-call';
  window.setTimeout(() => reportStartupTiming('Main render task completed'), 0);
}

// For remote chat, RemoteChatPage now controls when splash hides so there is no
// handoff to a second loading surface. Desktop app still hides after APIs load.
scheduleDependencyStatusMessage();
if (isDirectSessionAsset || window.location.pathname==='/account/server'||isRemotePageMode || isNativeSetupMode || startupSearchParams.get('aglitSecurityCodeWindow') === '1') {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      scheduleInitialSplashHide();
    });
  });
}

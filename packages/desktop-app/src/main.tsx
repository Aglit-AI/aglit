import ReactDOM from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

import '@fontsource/manrope/300.css';
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import '@fontsource/sora/400.css';
import '@fontsource/sora/500.css';
import '@fontsource/sora/600.css';
import '@fontsource/sora/700.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import App from './App';
import { RemoteDesktopWebRtcHostProvider } from './components/chat/RemoteDesktopWebRtcHost';
import { WakeWordSummonListener } from './components/voice/WakeWordSummonListener';
import {
  REMOTE_WORKSPACE_RUNTIME_API_PREFIX,
  getRemoteWorkspaceIdFromLocation,
} from './config/api';
import { REMOTE_ROUTE_PATTERNS, isRemoteWorkspaceRoutePath } from './config/remote-route-paths';
import {
  applyRemoteRuntimeWindowState,
  getRemoteRuntime,
  hasRemoteWorkspaceContext,
} from './config/remote-runtime';
// Initialize i18n before rendering - must be imported early
import i18n from './i18n';
import './index.css';
import { AvatarTestPage } from './pages/AvatarTestPage';
import { RemoteAppPage } from './pages/RemoteAppPage';
import { RemoteTwoFactorPage } from './pages/RemoteTwoFactorPage';
import { WebRtcLiveStreamE2EPage } from './pages/WebRtcLiveStreamE2EPage';
import { useThemeStore } from './stores/themeStore';

if (typeof window !== 'undefined') {
  (window as { __AGLIT_WINDOW_ROLE__?: string }).__AGLIT_WINDOW_ROLE__ = 'main';
}

const isTwoFactorMode = window.location.pathname.includes('/two-factor');
const hasWorkspaceReferenceId = Boolean(getRemoteWorkspaceIdFromLocation());
const startupPathname = window.location.pathname || '';
const isLocalVanityHost =
  typeof window !== 'undefined' && window.location.hostname.endsWith('.localhost');
const isLocalVanityRemoteShellMode = isLocalVanityHost;
const isRemoteShellMode =
  startupPathname.startsWith('/devices/') ||
  isRemoteWorkspaceRoutePath(startupPathname) ||
  isLocalVanityRemoteShellMode;
if (isRemoteShellMode) {
  const injectedRuntime = (window as any).__REMOTE_RUNTIME__;
  const apiBasePath =
    typeof injectedRuntime?.apiBasePath === 'string' &&
    injectedRuntime.apiBasePath.trim().length > 0
      ? injectedRuntime.apiBasePath.trim()
      : REMOTE_WORKSPACE_RUNTIME_API_PREFIX;
  applyRemoteRuntimeWindowState({
    workspaceId:
      getRemoteWorkspaceIdFromLocation() ||
      ((window as any).__AGLIT_ACCESS__?.workspaceId as string | undefined) ||
      null,
    apiBasePath,
    pageBasePath: apiBasePath.replace(/\/api$/, ''),
  });
}
const shouldTreatAsRemoteChat = isTwoFactorMode || isRemoteShellMode;

if (
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname.endsWith('.localhost'))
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
  (window as any).__AGLIT_MAIN_DEBUG__ = {
    startupPathname,
    startupSearch: window.location.search,
    hasWorkspaceReferenceId,
    isRemoteShellMode,
    shouldTreatAsRemoteChat,
    hasRemoteWorkspaceContext: hasRemoteWorkspaceContext(getRemoteRuntime()),
    authReady: getRemoteRuntime().authReady,
  };
  try {
    const debugNodeId = 'aglit-main-debug';
    const existingNode = document.getElementById(debugNodeId);
    const payload = JSON.stringify((window as any).__AGLIT_MAIN_DEBUG__);
    if (existingNode) {
      existingNode.textContent = payload;
    } else {
      const node = document.createElement('script');
      node.id = debugNodeId;
      node.type = 'application/json';
      node.textContent = payload;
      document.head?.appendChild(node);
    }
  } catch {
    // best effort dev-only debug signal
  }
}
if (!isRemoteShellMode && !shouldTreatAsRemoteChat && !isTwoFactorMode) {
  delete (window as any).__REMOTE_RUNTIME_API_BASE_PATH__;
  delete (window as any).__REMOTE_CHAT_BASE_PATH__;
  delete (window as any).__REMOTE_RUNTIME__;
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
const isAvatarTestMode = window.location.pathname === '/avatar-test';
const isWebRtcLiveStreamE2EMode = window.location.pathname === '/e2e/webrtc-live-stream';

// Only add minimum splash time for desktop app, not remote chat (which had issues with delays)
const MIN_STARTUP_SCREEN_MS =
  isRemoteShellMode || isAvatarTestMode || isWebRtcLiveStreamE2EMode ? 0 : 5000;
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
  if (isRemoteShellMode || isAvatarTestMode || MIN_STARTUP_SCREEN_MS <= 0) {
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

// Make queryClient available globally for stores that can't use hooks
(window as any).__reactQueryClient = queryClient;

// Ensure theme preference applied on startup
useThemeStore.getState();

const root = ReactDOM.createRoot(document.getElementById('root')!);

// Get external public key for 2FA mode (passed from mobile app)
const externalPublicKey =
  isTwoFactorMode && typeof (window as any).__2FA_EXTERNAL_PUBLIC_KEY__ === 'string'
    ? (window as any).__2FA_EXTERNAL_PUBLIC_KEY__
    : undefined;

root.render(
  <QueryClientProvider client={queryClient}>
    {isTwoFactorMode ? (
      <BrowserRouter>
        <Routes>
          <Route path="*" element={<RemoteTwoFactorPage externalPublicKey={externalPublicKey} />} />
        </Routes>
      </BrowserRouter>
    ) : isRemoteShellMode ? (
      <RemoteDesktopWebRtcHostProvider sessionId={null}>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<RemoteAppPage />} />
            <Route path={REMOTE_ROUTE_PATTERNS.remoteChat} element={<RemoteAppPage />} />
            <Route path={REMOTE_ROUTE_PATTERNS.remoteChatSession} element={<RemoteAppPage />} />
            <Route path={REMOTE_ROUTE_PATTERNS.workspaceNewChat} element={<RemoteAppPage />} />
            <Route path={REMOTE_ROUTE_PATTERNS.workspaceChatSession} element={<RemoteAppPage />} />
            <Route path={REMOTE_ROUTE_PATTERNS.workspaceDashboard} element={<RemoteAppPage />} />
            <Route path={REMOTE_ROUTE_PATTERNS.deviceComputer} element={<RemoteAppPage />} />
            <Route path={REMOTE_ROUTE_PATTERNS.deviceTerminal} element={<RemoteAppPage />} />
            <Route path="*" element={<RemoteAppPage />} />
          </Routes>
        </BrowserRouter>
      </RemoteDesktopWebRtcHostProvider>
    ) : isAvatarTestMode ? (
      <AvatarTestPage />
    ) : isWebRtcLiveStreamE2EMode ? (
      <WebRtcLiveStreamE2EPage />
    ) : (
      <>
        <WakeWordSummonListener />
        <App />
      </>
    )}
    {/* Temporarily disabled ReactQueryDevtools to prevent forced display */}
    {/* {import.meta.env.DEV && <ReactQueryDevtools initialIsOpen={false} buttonPosition="bottom-right" />} */}
  </QueryClientProvider>
);

// For remote chat, RemoteChatPage now controls when splash hides so there is no
// handoff to a second loading surface. Desktop app still hides after APIs load.
scheduleDependencyStatusMessage();
if (isRemoteShellMode || isAvatarTestMode) {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      scheduleInitialSplashHide();
    });
  });
}

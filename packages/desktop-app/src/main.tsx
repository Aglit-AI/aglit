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
import { WakeWordSummonListener } from './components/voice/WakeWordSummonListener';
import {
  getRemoteWorkspaceIdFromLocation,
  getResolvedRemoteAccessScope,
  isRemoteDesktopPagePath,
  isRemotePublicChatPagePath,
  isRemoteWorkspacePagePath,
} from './config/api';
// Initialize i18n before rendering - must be imported early
import i18n from './i18n';
import './index.css';
import { AvatarTestPage } from './pages/AvatarTestPage';
import { LocalRemoteDesktopHostPage } from './pages/LocalRemoteDesktopHostPage';
import { RemoteChatPage } from './pages/RemoteChatPage';
import { RemoteDesktopPage } from './pages/RemoteDesktopPage';
import { RemoteTwoFactorPage } from './pages/RemoteTwoFactorPage';
import { RemoteWorkspacePage } from './pages/RemoteWorkspacePage';
import { WebRtcLiveStreamE2EPage } from './pages/WebRtcLiveStreamE2EPage';
import { useThemeStore } from './stores/themeStore';

if (typeof window !== 'undefined') {
  (window as { __AGLIT_WINDOW_ROLE__?: string }).__AGLIT_WINDOW_ROLE__ = 'main';
}

// Check if we're in remote chat mode early (before splash timing)
let chatMode = (window as any).__CHAT_MODE__;
const isTwoFactorMode = chatMode === 'two-factor';
const startupSearchParams = new URLSearchParams(window.location.search);
const initialRemoteAccessScope = getResolvedRemoteAccessScope();
const hasWorkspaceReferenceId = Boolean(getRemoteWorkspaceIdFromLocation());
const startupPathname = window.location.pathname || '';
const isHostRemoteDesktopPath = startupPathname.startsWith('/host-remote-desktop');
const isRemoteDesktopMode = isRemoteDesktopPagePath(startupPathname);
const isWorkspaceScopedPath = isRemoteWorkspacePagePath(startupPathname);
const isRemoteWorkspaceMode =
  !isRemoteDesktopMode &&
  (initialRemoteAccessScope === 'workspace' ||
    isWorkspaceScopedPath ||
    ((startupSearchParams.get('surface')?.trim().toLowerCase() === 'home' ||
      hasWorkspaceReferenceId) &&
      (isRemotePublicChatPagePath(startupPathname) ||
        startupPathname.includes('/remote-access/'))));
if (isRemoteDesktopMode && !chatMode) {
  (window as any).__CHAT_MODE__ = 'user';
  (window as any).__REMOTE_CHAT_SCOPE__ = 'user';
  chatMode = 'user';
}
if (isRemoteWorkspaceMode && !chatMode) {
  (window as any).__CHAT_MODE__ = 'workspace';
  (window as any).__REMOTE_CHAT_SCOPE__ = 'workspace';
  chatMode = 'workspace';
}
const shouldTreatAsRemoteChat =
  chatMode === 'public' ||
  chatMode === 'workspace' ||
  chatMode === 'user' ||
  isTwoFactorMode ||
  isRemotePublicChatPagePath(window.location.pathname) ||
  window.location.pathname.startsWith('/public-') ||
  (window.location.pathname.includes('/remote-access') && !isHostRemoteDesktopPath) ||
  /^\/agents\/[^/]+\/chats/.test(window.location.pathname);
if (
  !isRemoteDesktopMode &&
  !isRemoteWorkspaceMode &&
  !shouldTreatAsRemoteChat &&
  !isTwoFactorMode
) {
  delete (window as any).__CHAT_MODE__;
  delete (window as any).__REMOTE_CHAT_SCOPE__;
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
const isRemoteChatMode =
  chatMode === 'public' ||
  chatMode === 'workspace' ||
  chatMode === 'user' ||
  isTwoFactorMode ||
  isRemotePublicChatPagePath(window.location.pathname) ||
  window.location.pathname.startsWith('/public-') ||
  (window.location.pathname.includes('/remote-access') && !isHostRemoteDesktopPath) ||
  /^\/agents\/[^/]+\/chats/.test(window.location.pathname);
const isAvatarTestMode = window.location.pathname === '/avatar-test';
const isLocalRemoteDesktopHostMode =
  window.location.pathname === '/host-remote-desktop' ||
  window.location.pathname.startsWith('/host-remote-desktop/');
const isWebRtcLiveStreamE2EMode = window.location.pathname === '/e2e/webrtc-live-stream';

// Only add minimum splash time for desktop app, not remote chat (which had issues with delays)
const MIN_STARTUP_SCREEN_MS =
  isRemoteDesktopMode ||
  isRemoteWorkspaceMode ||
  isRemoteChatMode ||
  isAvatarTestMode ||
  isLocalRemoteDesktopHostMode ||
  isWebRtcLiveStreamE2EMode
    ? 0
    : 5000;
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
  if (isRemoteChatMode || isAvatarTestMode || MIN_STARTUP_SCREEN_MS <= 0) {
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
    ) : isRemoteDesktopMode ? (
      <BrowserRouter>
        <Routes>
          <Route path="*" element={<RemoteDesktopPage />} />
        </Routes>
      </BrowserRouter>
    ) : isRemoteWorkspaceMode ? (
      <BrowserRouter>
        <Routes>
          <Route path="*" element={<RemoteWorkspacePage />} />
        </Routes>
      </BrowserRouter>
    ) : isLocalRemoteDesktopHostMode ? (
      <LocalRemoteDesktopHostPage />
    ) : isRemoteChatMode ? (
      <BrowserRouter>
        <Routes>
          <Route path="*" element={<RemoteChatPage />} />
        </Routes>
      </BrowserRouter>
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
if (
  isRemoteDesktopMode ||
  isRemoteWorkspaceMode ||
  isAvatarTestMode ||
  isLocalRemoteDesktopHostMode
) {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      scheduleInitialSplashHide();
    });
  });
}

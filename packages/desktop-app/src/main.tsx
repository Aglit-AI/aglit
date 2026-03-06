import ReactDOM from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

import '@fontsource/dancing-script/500.css';
import '@fontsource/dancing-script/600.css';
import '@fontsource/dancing-script/700.css';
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
// Initialize i18n before rendering - must be imported early
import i18n from './i18n';
import './index.css';
import { AvatarTestPage } from './pages/AvatarTestPage';
import { RemoteAglitPage } from './pages/RemoteAglitPage';
import { RemoteChatPage } from './pages/RemoteChatPage';
import { RemoteTwoFactorPage } from './pages/RemoteTwoFactorPage';
import { useThemeStore } from './stores/themeStore';

if (typeof window !== 'undefined') {
  (window as { __AGLIT_WINDOW_ROLE__?: string }).__AGLIT_WINDOW_ROLE__ = 'main';
}

// Check if we're in remote chat mode early (before splash timing)
let chatMode = (window as any).__CHAT_MODE__;
const isTwoFactorMode = chatMode === 'two-factor';
const startupSearchParams = new URLSearchParams(window.location.search);
const hasAglitReferenceId = startupSearchParams.get('aglitReferenceId')?.trim().length
  ? true
  : false;
const isRemoteAglitMode =
  hasAglitReferenceId || startupSearchParams.get('surface')?.trim().toLowerCase() === 'home';
if (hasAglitReferenceId && !chatMode) {
  (window as any).__CHAT_MODE__ = 'public';
  chatMode = 'public';
}
const isRemoteChatMode =
  chatMode === 'public' ||
  chatMode === 'user' ||
  isTwoFactorMode ||
  window.location.pathname.startsWith('/public-') ||
  window.location.pathname.includes('/remote-access') ||
  /^\/agents\/[^/]+\/chats/.test(window.location.pathname);
const isAvatarTestMode = window.location.pathname === '/avatar-test';

// Only add minimum splash time for desktop app, not remote chat (which had issues with delays)
const MIN_STARTUP_SCREEN_MS = isRemoteAglitMode || isRemoteChatMode || isAvatarTestMode ? 0 : 3500;
const splashShownAt = performance.now();
const SPLASH_DEPENDENCY_STATUS_RATIO = 0.5;
console.log(
  '[main.tsx] 🕐 React starting to render at',
  splashShownAt.toFixed(0),
  'ms from page load'
);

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
  }, 600);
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
    ) : isRemoteAglitMode ? (
      <BrowserRouter>
        <Routes>
          <Route path="*" element={<RemoteAglitPage />} />
        </Routes>
      </BrowserRouter>
    ) : isRemoteChatMode ? (
      <BrowserRouter>
        <Routes>
          <Route path="*" element={<RemoteChatPage />} />
        </Routes>
      </BrowserRouter>
    ) : isAvatarTestMode ? (
      <AvatarTestPage />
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

// For remote chat mode, hide splash immediately after React mounts
// For desktop app, App.tsx controls when splash hides (after APIs load)
scheduleDependencyStatusMessage();
if (isRemoteAglitMode || isRemoteChatMode || isAvatarTestMode) {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      scheduleInitialSplashHide();
    });
  });
}

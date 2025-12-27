import React from 'react';
import ReactDOM from 'react-dom/client';

import App from './App.tsx';
// Initialize i18n before rendering - must be imported early
import './i18n';
import './index.css';
import { setupGlobalFetchInterceptor } from './utils/fetchWithAuth.ts';

declare global {
  interface Window {
    __AGLIT_SHOW_STARTUP_SPLASH__?: boolean;
    __AGLIT_HIDE_STARTUP_SPLASH__?: () => void;
  }
}

const shouldShowStartupSplash = Boolean(window.__AGLIT_SHOW_STARTUP_SPLASH__);
const splashShownAt = performance.now();
const MIN_STARTUP_SCREEN_MS = 0;

const hideInitialStartupScreen = () => {
  const splash = document.getElementById('initial-startup-screen');
  if (!splash) {
    return;
  }
  splash.classList.add('startup-hidden');
  window.setTimeout(() => splash.remove(), 600);
};

const requestStartupSplashHide = () => {
  if (!shouldShowStartupSplash) {
    hideInitialStartupScreen();
    return;
  }
  const elapsed = performance.now() - splashShownAt;
  const remaining = Math.max(0, MIN_STARTUP_SCREEN_MS - elapsed);
  if (remaining <= 0) {
    hideInitialStartupScreen();
    return;
  }
  window.setTimeout(hideInitialStartupScreen, remaining);
};

window.__AGLIT_HIDE_STARTUP_SPLASH__ = requestStartupSplashHide;

// Setup global fetch interceptor to automatically redirect on 401 errors
setupGlobalFetchInterceptor();

const root = ReactDOM.createRoot(document.getElementById('root')!);

root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

if (!shouldShowStartupSplash) {
  hideInitialStartupScreen();
} else {
  // Failsafe hide in case the app never signals readiness.
  window.setTimeout(() => {
    requestStartupSplashHide();
  }, 15000);
}

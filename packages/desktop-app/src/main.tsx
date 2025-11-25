import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';

import App from './App';
import './index.css';
import { RemoteChatPage } from './pages/RemoteChatPage';
import { useThemeStore } from './stores/themeStore';

const MIN_STARTUP_SCREEN_MS = 5000;
const splashShownAt = performance.now();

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

// Check if we're in remote chat mode or public pages mode
const isPublicChatMode = (window as any).__PUBLIC_CHAT_MODE__;
const currentPath = window.location.pathname;
const isPublicPage = currentPath.startsWith('/public-');

const root = ReactDOM.createRoot(document.getElementById('root')!);

root.render(
  <QueryClientProvider client={queryClient}>
    {isPublicChatMode || isPublicPage ? (
      <BrowserRouter>
        <Routes>
          <Route path="*" element={<RemoteChatPage />} />
        </Routes>
      </BrowserRouter>
    ) : (
      <App />
    )}
    {/* Temporarily disabled ReactQueryDevtools to prevent forced display */}
    {/* {import.meta.env.DEV && <ReactQueryDevtools initialIsOpen={false} buttonPosition="bottom-right" />} */}
  </QueryClientProvider>
);

window.requestAnimationFrame(() => {
  window.requestAnimationFrame(() => {
    scheduleInitialSplashHide();
  });
});

import React from 'react';
import ReactDOM from 'react-dom/client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';

import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import App from './App';
import './index.css';
import { PublicChatPage } from './pages/PublicChatPage';
import { PublicAgentsPage } from './pages/PublicAgentsPage';
import { PublicChatsPage } from './pages/PublicChatsPage';
import { useThemeStore } from './stores/themeStore';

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

// Check if we're in public chat mode or public pages mode
const isPublicChatMode = (window as any).__PUBLIC_CHAT_MODE__;
const currentPath = window.location.pathname;
const isPublicPage = currentPath.startsWith('/public-');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    {isPublicChatMode || isPublicPage ? (
      <BrowserRouter>
        <Routes>
          <Route path="/public-agents" element={<PublicAgentsPage />} />
          <Route path="/public-chats" element={<PublicChatsPage />} />
          <Route path="/public-chat" element={<PublicChatPage />} />
          <Route path="/chat" element={<PublicChatPage />} />
          <Route path="*" element={<Navigate to="/public-agents" replace />} />
        </Routes>
      </BrowserRouter>
    ) : (
      <App />
    )}
    {/* Temporarily disabled ReactQueryDevtools to prevent forced display */}
    {/* {import.meta.env.DEV && <ReactQueryDevtools initialIsOpen={false} buttonPosition="bottom-right" />} */}
  </QueryClientProvider>
);

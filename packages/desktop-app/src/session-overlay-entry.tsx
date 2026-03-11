/**
 * Entry point for Windowed Chat Window
 *
 * This is a separate React app that runs in the floating windowed chat overlay.
 * Supports both chat mode and avatar/speak mode.
 */
import ReactDOM from 'react-dom/client';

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

import { RemoteDesktopWebRtcHostProvider } from './components/chat/RemoteDesktopWebRtcHost';
import { WindowedChatApp } from './components/windowed-chat/WindowedChatApp';
// Initialize i18n before rendering
import './i18n';
import './overlay.css';
// Ensure live stream store syncs from main window on startup
import { useLiveStreamStore } from './stores/liveStreamStore';
// Ensure session conversation store syncs from main window on startup
// This is critical for voice mode - messages created by voice server loop sync to overlay
import { useSessionConversationStore } from './stores/sessionConversationStore';
// Ensure session streaming store syncs from main window on startup
// This is critical for stop button to work - activeSessions state comes from main window
import { useSessionStreamingStore } from './stores/sessionStreamingStore';
// Ensure sketch scenes sync from main window on startup
import { useSketchStreamStore } from './stores/sketchStreamStore';
// Ensure theme is applied on startup (cross-window sync will keep it in sync)
import { useThemeStore } from './stores/themeStore';

if (typeof window !== 'undefined') {
  (window as { __AGLIT_WINDOW_ROLE__?: string }).__AGLIT_WINDOW_ROLE__ = 'session-overlay';
  window.addEventListener('error', event => {
    const err = (event as ErrorEvent).error ?? event.message;
    console.error('[SessionOverlay] Uncaught error:', err);
  });
  window.addEventListener('unhandledrejection', event => {
    console.error('[SessionOverlay] Unhandled rejection:', event.reason);
  });
}
if (typeof document !== 'undefined') {
  document.documentElement.dataset.windowRole = 'session-overlay';
}

// Initialize theme from store (triggers applyTheme via subscription)
useThemeStore.getState();

// Initialize live stream store (triggers crossWindowSync request-state to main window)
// This ensures frames are available when loading historical sessions in windowed mode
useLiveStreamStore.getState();

// Initialize session streaming store (triggers crossWindowSync request-state to main window)
// This ensures activeSessions state is available for stop button and session status
useSessionStreamingStore.getState();

// Initialize session conversation store (triggers crossWindowSync request-state to main window)
// This ensures conversation messages from voice mode are available in overlay
useSessionConversationStore.getState();

// Initialize sketch stream store (triggers crossWindowSync request-state to main window)
// This ensures sketch scenes are available in windowed chat when launched from new chat page
useSketchStreamStore.getState();

// Create a QueryClient for the overlay (same config as main window)
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000, // 5 minutes
      gcTime: 10 * 60 * 1000, // 10 minutes
      retry: 1,
    },
  },
});

// Mount the app
const root = document.getElementById('root');
if (root) {
  ReactDOM.createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RemoteDesktopWebRtcHostProvider sessionId={null}>
        <WindowedChatApp />
      </RemoteDesktopWebRtcHostProvider>
    </QueryClientProvider>
  );
}

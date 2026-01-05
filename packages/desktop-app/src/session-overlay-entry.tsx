/**
 * Entry point for Windowed Chat Window
 *
 * This is a separate React app that runs in the floating windowed chat overlay.
 * Supports both chat mode and avatar/speak mode.
 */
import ReactDOM from 'react-dom/client';

import { WindowedChatApp } from './components/windowed-chat/WindowedChatApp';
// Initialize i18n before rendering
import './i18n';
import './overlay.css';
// Ensure live stream store syncs from main window on startup
import { useLiveStreamStore } from './stores/liveStreamStore';
// Ensure session streaming store syncs from main window on startup
// This is critical for stop button to work - activeSessions state comes from main window
import { useSessionStreamingStore } from './stores/sessionStreamingStore';
// Ensure session conversation store syncs from main window on startup
// This is critical for voice mode - messages created by voice server loop sync to overlay
import { useSessionConversationStore } from './stores/sessionConversationStore';
// Ensure theme is applied on startup (cross-window sync will keep it in sync)
import { useThemeStore } from './stores/themeStore';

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

// Mount the app
const root = document.getElementById('root');
if (root) {
  ReactDOM.createRoot(root).render(<WindowedChatApp />);
}

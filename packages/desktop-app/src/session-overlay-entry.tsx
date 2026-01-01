/**
 * Entry point for Session Overlay Window
 *
 * This is a separate React app that runs in the floating session overlay window.
 * Supports both chat mode and avatar/speak mode.
 */
import ReactDOM from 'react-dom/client';

import { SessionOverlayApp } from './components/session-overlay/SessionOverlayApp';
// Initialize i18n before rendering
import './i18n';
import './overlay.css';
// Ensure theme is applied on startup (cross-window sync will keep it in sync)
import { useThemeStore } from './stores/themeStore';

// Initialize theme from store (triggers applyTheme via subscription)
useThemeStore.getState();

// Mount the app
const root = document.getElementById('root');
if (root) {
  ReactDOM.createRoot(root).render(<SessionOverlayApp />);
}

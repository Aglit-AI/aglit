/**
 * Entry point for Stream Dock Window
 *
 * This is a separate React app that runs in the floating stream dock window.
 * Displays live streams on the left side of the main overlay window.
 */
import ReactDOM from 'react-dom/client';

import { StreamDockApp } from './components/stream-dock/StreamDockApp';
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
  ReactDOM.createRoot(root).render(<StreamDockApp />);
}

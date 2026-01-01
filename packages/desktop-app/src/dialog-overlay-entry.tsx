/**
 * Entry point for Dialog Overlay Window
 *
 * This is a separate React app that runs in the full-screen transparent dialog overlay.
 * Used to render dialogs from small overlay windows in a full-screen context.
 */
import ReactDOM from 'react-dom/client';

import { DialogOverlayApp } from './components/dialog-overlay/DialogOverlayApp';
// Initialize i18n before rendering
import './i18n';
import './overlay.css';
// Ensure theme is applied on startup
import { useThemeStore } from './stores/themeStore';

// Initialize theme from store
useThemeStore.getState();

// Mount the app
const root = document.getElementById('root');
if (root) {
  ReactDOM.createRoot(root).render(<DialogOverlayApp />);
}

/**
 * Entry point for Screen Overlay Window
 *
 * This is a separate React app that runs in the transparent screen overlay window
 * for drawing borders around elements the AI is interacting with.
 */
import ReactDOM from 'react-dom/client';

import { ScreenOverlayApp } from './components/screen-overlay/ScreenOverlayApp';
import './index.css';

if (typeof window !== 'undefined') {
  (window as { __AGLIT_WINDOW_ROLE__?: string }).__AGLIT_WINDOW_ROLE__ = 'screen-overlay';
}

// Mount the app
const root = document.getElementById('root');
if (root) {
  ReactDOM.createRoot(root).render(<ScreenOverlayApp />);
}

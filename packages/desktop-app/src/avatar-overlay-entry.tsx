/**
 * Entry point for Avatar Overlay Window
 *
 * This is a separate React app that runs in the floating avatar overlay window.
 */
import ReactDOM from 'react-dom/client';

import { AvatarOverlayApp } from './components/avatar-overlay/AvatarOverlayApp';
import './overlay.css';

// Mount the app
const root = document.getElementById('root');
if (root) {
  ReactDOM.createRoot(root).render(<AvatarOverlayApp />);
}

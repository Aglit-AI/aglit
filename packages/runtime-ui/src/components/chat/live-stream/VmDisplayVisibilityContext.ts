import { createContext, useSyncExternalStore } from 'react';
import { readDocumentVisibility, subscribeToDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { isNativeViewerHidden } from '../../../utils/mobileAppLifecycle';

// A passkey sheet can leave iOS inactive while the desktop remains on screen.
// Read the native state on each event so inactive → background still releases media.
function readStreamDocumentVisibility() {
  const nativeState = typeof window !== 'undefined' &&
    (window as Window & { __AGLIT_MOBILE_APP_STATE__?: string }).__AGLIT_MOBILE_APP_STATE__;
  return typeof nativeState === 'string' ? !isNativeViewerHidden() : readDocumentVisibility();
}

export function useStreamDocumentVisibility() {
  return useSyncExternalStore(subscribeToDocumentVisibility, readStreamDocumentVisibility, () => true);
}

// The persistent chat route is CSS-hidden when another page is selected.
// IntersectionObserver still reports its children as intersecting.
export const ChatSurfaceVisibleContext = createContext(true);

/** Presentation only. The live getter lets unmount cleanup distinguish an
 * explicit display close from the ordinary warm viewer handoff. */
export const VmDisplayVisibilityContext = createContext<{
  visible: boolean;
  isVisible: () => boolean;
  setVisible?: (visible: boolean) => void;
}>({ visible: true, isVisible: () => true });

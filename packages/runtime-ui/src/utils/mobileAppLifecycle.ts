/**
 * The native Aglit mobile app reports its lifecycle into the Console WebView through
 * `window.__AGLIT_MOBILE_APP_STATE__` and an `aglitMobileAppStateChange` event
 * (packages/mobile-app/utils/mobileWebViewDocumentBridge.ts).
 *
 * Once the app is in the background the OS may suspend the WebView at any moment, and
 * a grace timer would never run: long-lived streams left open then only keep the radio
 * awake (device keep-alives every 30s) and all reconnect on every wake. Background work
 * that has no user to show it to is released right away and resumed on foreground.
 *
 * `inactive` (Control Center, app switcher, system sheets) is transient and keeps the
 * previous decision. Browser tabs and the desktop app never report a native state, so
 * this always reads "foreground" there.
 */
const MOBILE_APP_STATE_EVENT = 'aglitMobileAppStateChange';

type Listener = (backgrounded: boolean) => void;

const readNativeState = (): unknown =>
  typeof window === 'undefined'
    ? undefined
    : (window as Window & { __AGLIT_MOBILE_APP_STATE__?: unknown }).__AGLIT_MOBILE_APP_STATE__;

let backgrounded = readNativeState() === 'background';
const listeners = new Set<Listener>();

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener(MOBILE_APP_STATE_EVENT, () => {
    const state = readNativeState();
    const next = state === 'background' ? true : state === 'active' ? false : backgrounded;
    if (next === backgrounded) return;
    backgrounded = next;
    for (const listener of [...listeners]) {
      try { listener(next); } catch (error) { console.warn('[MobileAppLifecycle] listener failed', error); }
    }
  });
}

/** True while the native mobile app is in the background. Always false in browsers. */
export const isMobileAppBackgrounded = (): boolean => backgrounded;

/** Calls `listener` whenever the native mobile app enters or leaves the background. */
export function subscribeMobileAppBackground(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Android may hide the document before React Native delivers background. Keep
// transient iOS sheets on the previous decision and leave browser tabs alone.
export function isNativeViewerHidden(): boolean {
  const state = readNativeState();
  return isMobileAppBackgrounded() || state === 'background' ||
    (state === 'active' && typeof document !== 'undefined' && document.visibilityState === 'hidden');
}

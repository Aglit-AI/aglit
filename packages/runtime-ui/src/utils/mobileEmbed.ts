import { buildEmployeeChatPath, matchRemoteBrowserRoute } from '@aglit-ai/types';
import { navigateWithinApp } from './appNavigation';
import { closeTopDialog } from '../hooks/useEscapeToClose';

export const detectMobileEmbed = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  if (getMobileBridgePostMessage()) {
    return true;
  }

  if ((window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__ === true) {
    return true;
  }

  if (
    typeof (window as Window & { __AGLIT_MOBILE_SIGN_REQUEST__?: unknown })
      .__AGLIT_MOBILE_SIGN_REQUEST__ === 'function'
  ) {
    return true;
  }
  return false;
};

const MOBILE_COMPOSER_DRAFT_RESTORED_EVENT = 'aglitMobileComposerDraftRestored';
const MOBILE_COMPOSER_DRAFT_SAVE_DELAY_MS = 200;

type PendingMobileComposerDraft = {
  draft: string;
  timeoutId: number | null;
};

const pendingMobileComposerDrafts = new Map<string, PendingMobileComposerDraft>();
let mobileComposerDraftLifecycleListenersInstalled = false;

function getMobileBridgePostMessage(): ((value: string) => void) | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const candidates: Window[] = [window];
  try {
    if (window.parent && window.parent !== window) {
      candidates.push(window.parent);
    }
    if (window.top && !candidates.includes(window.top)) {
      candidates.push(window.top);
    }
  } catch {
    // Cross-origin parents are not readable; the local WebView bridge remains authoritative.
  }
  for (const candidate of candidates) {
    try {
      const bridge = (
        candidate as Window & { ReactNativeWebView?: { postMessage?: (value: string) => void } }
      ).ReactNativeWebView;
      if (typeof bridge?.postMessage === 'function') {
        return bridge.postMessage.bind(bridge);
      }
    } catch {
      // Continue to the next same-origin candidate.
    }
  }
  return null;
}

const deliverPendingMobileComposerDraft = (draftKey: string): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const pending = pendingMobileComposerDrafts.get(draftKey);
  if (!pending) {
    return;
  }
  if (pending.timeoutId !== null) {
    window.clearTimeout(pending.timeoutId);
    pending.timeoutId = null;
  }
  const postMessage = getMobileBridgePostMessage();
  if (!postMessage) return;
  try {
    postMessage(JSON.stringify({ type: 'persistMobileComposerDraft', draftKey, draft: pending.draft }));
    if (pendingMobileComposerDrafts.get(draftKey) === pending) pendingMobileComposerDrafts.delete(draftKey);
  } catch {
    // Keep the latest draft for bridge-ready or lifecycle delivery.
  }
};

const flushPendingMobileComposerDrafts = (): void => {
  for (const draftKey of pendingMobileComposerDrafts.keys()) {
    deliverPendingMobileComposerDraft(draftKey);
  }
};

const installMobileComposerDraftLifecycleListeners = (): void => {
  if (typeof window === 'undefined' || mobileComposerDraftLifecycleListenersInstalled) {
    return;
  }
  mobileComposerDraftLifecycleListenersInstalled = true;
  window.addEventListener('aglitMobileBridgeReady', flushPendingMobileComposerDrafts);
  window.addEventListener('aglitMobileBridgeRuntimeUpdated', flushPendingMobileComposerDrafts);
  window.addEventListener('pagehide', flushPendingMobileComposerDrafts);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingMobileComposerDrafts();
    }
  });
};

export const persistMobileComposerDraftToNative = (draftKey: string, draft: string): void => {
  const normalizedDraftKey = draftKey.trim();
  if (typeof window === 'undefined' || !normalizedDraftKey || !detectMobileEmbed()) {
    return;
  }
  installMobileComposerDraftLifecycleListeners();
  const existing = pendingMobileComposerDrafts.get(normalizedDraftKey);
  if (existing?.timeoutId !== null && existing?.timeoutId !== undefined) {
    window.clearTimeout(existing.timeoutId);
  }
  pendingMobileComposerDrafts.set(normalizedDraftKey, {
    draft,
    timeoutId: null,
  });
  // Browser storage already holds each edit. Avoid a native secure-storage write
  // per keystroke; lifecycle listeners flush the latest pending draft before exit.
  if (draft.length === 0) {
    deliverPendingMobileComposerDraft(normalizedDraftKey);
  } else {
    const pending = pendingMobileComposerDrafts.get(normalizedDraftKey)!;
    pending.timeoutId = window.setTimeout(() => {
      pending.timeoutId = null;
      deliverPendingMobileComposerDraft(normalizedDraftKey);
    }, MOBILE_COMPOSER_DRAFT_SAVE_DELAY_MS);
  }
};

export const requestMobileComposerDraftFromNative = (
  draftKey: string,
  timeoutMs = 1_500
): Promise<string | null> => {
  const postMessage = getMobileBridgePostMessage();
  if (typeof window === 'undefined' || !postMessage || !draftKey.trim()) {
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    let settled = false;
    const finish = (draft: string | null) => {
      if (settled) {
        return;
      }
      settled = true;
      window.removeEventListener(MOBILE_COMPOSER_DRAFT_RESTORED_EVENT, handleRestored);
      window.clearTimeout(timeoutId);
      resolve(draft);
    };
    const handleRestored = (event: Event) => {
      const detail = (event as CustomEvent<{ draftKey?: unknown; draft?: unknown }>).detail;
      if (detail?.draftKey !== draftKey) {
        return;
      }
      finish(typeof detail.draft === 'string' ? detail.draft : null);
    };
    const timeoutId = window.setTimeout(() => finish(null), Math.max(250, timeoutMs));
    window.addEventListener(MOBILE_COMPOSER_DRAFT_RESTORED_EVENT, handleRestored);
    try {
      postMessage(JSON.stringify({ type: 'requestMobileComposerDraft', draftKey }));
    } catch {
      finish(null);
    }
  });
};

export const hasMobileBridgeReady = (): boolean => {
  if (typeof window === 'undefined') {
    return true;
  }
  return (
    !detectMobileEmbed() ||
    (window as Window & { __AGLIT_MOBILE_BRIDGE_READY__?: boolean })
      .__AGLIT_MOBILE_BRIDGE_READY__ === true
  );
};

const normalizeExpectedRemoteDeviceId = (value?: string | null): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.length > 0 ? trimmed : null;
};

const getCurrentRemoteRouteDeviceId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const runtimeDeviceId = normalizeExpectedRemoteDeviceId(
    (window as Window & { __REMOTE_RUNTIME__?: { deviceId?: unknown } }).__REMOTE_RUNTIME__
      ?.deviceId as string | null | undefined
  );
  if (runtimeDeviceId) {
    return runtimeDeviceId;
  }
  const match = /^\/devices\/([^/]+)(?:\/|$)/.exec(window.location.pathname || '');
  return match ? normalizeExpectedRemoteDeviceId(decodeURIComponent(match[1])) : null;
};

export const hasMobileRemoteAuthMaterial = (expectedDeviceId?: string | null): boolean => {
  if (typeof window === 'undefined') {
    return true;
  }

  const win = window as Window & {
    __AGLIT_MOBILE_BRIDGE_READY__?: boolean;
    __AGLIT_MOBILE_SIGN_REQUEST__?: unknown;
    __AGLIT_MOBILE_CRYPTO_REQUEST__?: unknown;
    __AGLIT_NATIVE_SESSION_SCOPE__?: string;
    __AGLIT_RESTORED_REMOTE_SESSION_ID__?: string;
    __AGLIT_REMOTE_SESSION_TOKEN__?: string;
    __AGLIT_REMOTE_SESSION_DEVICE_ID__?: string;
    __AGLIT_RESTORED_ENCRYPTION_KEYS__?: {
      nativeBridge?: boolean;
      publicKeyBase64?: string;
      aesKeyBase64?: string;
      privateKeyBase64?: string;
      serverPublicKeyBase64?: string;
    } | null;
  };
  const hasRestoredRemoteSessionPair =
    typeof win.__AGLIT_RESTORED_REMOTE_SESSION_ID__ === 'string' &&
    win.__AGLIT_RESTORED_REMOTE_SESSION_ID__.trim().length > 0 &&
    typeof win.__AGLIT_REMOTE_SESSION_TOKEN__ === 'string' &&
    win.__AGLIT_REMOTE_SESSION_TOKEN__.trim().length > 0;
  const injectedEncryptionKeys = win.__AGLIT_RESTORED_ENCRYPTION_KEYS__;
  const hasInjectedAesKey = Boolean(
    injectedEncryptionKeys &&
    typeof injectedEncryptionKeys === 'object' &&
    typeof injectedEncryptionKeys.aesKeyBase64 === 'string' &&
    injectedEncryptionKeys.aesKeyBase64.trim().length > 0
  );
  const hasInjectedEcdhMaterial = Boolean(
    injectedEncryptionKeys &&
    typeof injectedEncryptionKeys === 'object' &&
    typeof injectedEncryptionKeys.privateKeyBase64 === 'string' &&
    injectedEncryptionKeys.privateKeyBase64.trim().length > 0 &&
    typeof injectedEncryptionKeys.serverPublicKeyBase64 === 'string' &&
    injectedEncryptionKeys.serverPublicKeyBase64.trim().length > 0
  );
  // Mobile exposes public material only; private keys and encryption operations
  // stay in the native vault. This is transport readiness, not authorization.
  const hasNativeEncryptionBridge = Boolean(
    injectedEncryptionKeys?.nativeBridge === true &&
    typeof injectedEncryptionKeys.publicKeyBase64 === 'string' &&
    injectedEncryptionKeys.publicKeyBase64.trim().length > 0 &&
    typeof injectedEncryptionKeys.serverPublicKeyBase64 === 'string' &&
    injectedEncryptionKeys.serverPublicKeyBase64.trim().length > 0 &&
    typeof win.__AGLIT_MOBILE_CRYPTO_REQUEST__ === 'function' &&
    typeof win.__AGLIT_NATIVE_SESSION_SCOPE__ === 'string' &&
    win.__AGLIT_NATIVE_SESSION_SCOPE__.trim().length > 0
  );
  const normalizedExpectedDeviceId =
    normalizeExpectedRemoteDeviceId(expectedDeviceId) ?? getCurrentRemoteRouteDeviceId();
  const restoredDeviceId = normalizeExpectedRemoteDeviceId(win.__AGLIT_REMOTE_SESSION_DEVICE_ID__);
  const hasExpectedDeviceMaterial =
    !normalizedExpectedDeviceId || restoredDeviceId === normalizedExpectedDeviceId;

  return (
    hasExpectedDeviceMaterial &&
    hasRestoredRemoteSessionPair &&
    typeof win.__AGLIT_MOBILE_SIGN_REQUEST__ === 'function' &&
    (hasInjectedAesKey || hasInjectedEcdhMaterial || hasNativeEncryptionBridge) &&
    hasMobileBridgeReady()
  );
};

export const hasMobileRemoteRequestAuthMaterial = (expectedDeviceId?: string | null): boolean => {
  if (typeof window === 'undefined') {
    return true;
  }

  const win = window as Window & {
    __AGLIT_MOBILE_BRIDGE_READY__?: boolean;
    __AGLIT_MOBILE_SIGN_REQUEST__?: unknown;
    __AGLIT_RESTORED_REMOTE_SESSION_ID__?: string;
    __AGLIT_REMOTE_SESSION_TOKEN__?: string;
    __AGLIT_REMOTE_SESSION_DEVICE_ID__?: string;
  };
  const normalizedExpectedDeviceId =
    normalizeExpectedRemoteDeviceId(expectedDeviceId) ?? getCurrentRemoteRouteDeviceId();
  const restoredDeviceId = normalizeExpectedRemoteDeviceId(win.__AGLIT_REMOTE_SESSION_DEVICE_ID__);
  const hasExpectedDeviceMaterial =
    !normalizedExpectedDeviceId || restoredDeviceId === normalizedExpectedDeviceId;

  return (
    hasExpectedDeviceMaterial &&
    typeof win.__AGLIT_RESTORED_REMOTE_SESSION_ID__ === 'string' &&
    win.__AGLIT_RESTORED_REMOTE_SESSION_ID__.trim().length > 0 &&
    typeof win.__AGLIT_REMOTE_SESSION_TOKEN__ === 'string' &&
    win.__AGLIT_REMOTE_SESSION_TOKEN__.trim().length > 0 &&
    typeof win.__AGLIT_MOBILE_SIGN_REQUEST__ === 'function' &&
    hasMobileBridgeReady()
  );
};

export const requestMobileRemoteSessionMaterial = (
  expectedDeviceId?: string | null,
  timeoutMs = 1_500
): Promise<boolean> => {
  if (typeof window === 'undefined' || !detectMobileEmbed()) {
    return Promise.resolve(false);
  }
  const bridge = (
    window as Window & { ReactNativeWebView?: { postMessage?: (value: string) => void } }
  ).ReactNativeWebView;
  const postMessage = bridge?.postMessage;
  if (typeof postMessage !== 'function') {
    return Promise.resolve(false);
  }
  const postToNative: (value: string) => void = postMessage;
  const normalizedExpectedDeviceId =
    normalizeExpectedRemoteDeviceId(expectedDeviceId) ?? getCurrentRemoteRouteDeviceId();
  // Native document-start injection may already have restored this device.
  // Do not wait for a second notification before starting server authentication.
  if (hasMobileRemoteAuthMaterial(normalizedExpectedDeviceId)) {
    return Promise.resolve(true);
  }

  return new Promise(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', onBridgeUpdated);
      window.clearTimeout(timeoutId);
      resolve(hasMobileRemoteAuthMaterial(normalizedExpectedDeviceId));
    };
    const onBridgeUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ deviceId?: unknown }>).detail;
      const updatedDeviceId = typeof detail?.deviceId === 'string'
        ? normalizeExpectedRemoteDeviceId(detail.deviceId) : null;
      // An update for another device cannot complete this device's restore.
      // Unscoped repair/revocation events keep their existing failure behavior.
      if (updatedDeviceId && normalizedExpectedDeviceId && updatedDeviceId !== normalizedExpectedDeviceId) return;
      finish();
    };
    const timeoutId = window.setTimeout(finish, Math.max(250, timeoutMs));
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', onBridgeUpdated);
    try {
      postToNative(
        JSON.stringify({
          type: 'requestRemoteSessionMaterial',
          deviceId: normalizedExpectedDeviceId,
        })
      );
    } catch {
      finish();
    }
  });
};

export const handleMobileBackNavigation = (): void => {
  if (closeTopDialog()) return;
  if (typeof window === 'undefined') {
    return;
  }

  const bridge = (
    window as Window & {
      ReactNativeWebView?: { postMessage?: (value: string) => void };
    }
  ).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') {
    bridge.postMessage(JSON.stringify({ type: 'mobileBackTapped' }));
    return;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    const closeUrl = params.get('closeUrl');
    if (closeUrl && closeUrl.trim().length > 0) {
      window.location.assign(closeUrl);
      return;
    }
  } catch {
    // Ignore URL parsing issues and fall through to history.
  }

  window.history.back();
};

export const handleMobileRemoteSurfaceBackNavigation = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const bridge = (
    window as Window & {
      ReactNativeWebView?: { postMessage?: (value: string) => void };
    }
  ).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') {
    bridge.postMessage(JSON.stringify({ type: 'mobileRemoteSurfaceBackTapped' }));
    return;
  }

  navigateToSafeRemoteBackTarget();
};

const REMOTE_BACK_TARGET_KEY = 'aglit.remote.lastInternalBackTarget';

const isSameOriginAglitUrl = (value: string | null | undefined): boolean => {
  if (typeof window === 'undefined' || !value) {
    return false;
  }
  try {
    const url = new URL(value, window.location.origin);
    return url.origin === window.location.origin;
  } catch {
    return false;
  }
};

const toRelativeAglitUrl = (value: string | null | undefined): string | null => {
  if (typeof window === 'undefined' || !isSameOriginAglitUrl(value)) {
    return null;
  }
  const url = new URL(value!, window.location.origin);
  return `${url.pathname}${url.search}${url.hash}`;
};

const isCurrentUrl = (value: string): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  return value === `${window.location.pathname}${window.location.search}${window.location.hash}`;
};

export const rememberRemoteBackTarget = (value: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const target = toRelativeAglitUrl(value);
  if (!target || isCurrentUrl(target)) {
    return;
  }
  try {
    window.sessionStorage.setItem(REMOTE_BACK_TARGET_KEY, target);
  } catch {
    // Session storage is best-effort only.
  }
};

const readRemoteBackTarget = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const stored = window.sessionStorage.getItem(REMOTE_BACK_TARGET_KEY);
    const target = toRelativeAglitUrl(stored);
    return target && !isCurrentUrl(target) ? target : null;
  } catch {
    return null;
  }
};

export const buildDefaultRemoteBackTarget = (): string => {
  if (typeof window === 'undefined') {
    return '/';
  }
  const route = matchRemoteBrowserRoute(window.location.pathname.replace(/\/+$/, ''));
  if (route && (route.routeId === 'employeeChat' || route.routeId === 'employeeChatSession') &&
      'employeeId' in route.params && route.params.employeeId) {
    return buildEmployeeChatPath(route.params.employeeId, {
      deviceId: new URLSearchParams(window.location.search).get('deviceId'),
    });
  }
  return '/';
};

export const navigateToSafeRemoteBackTarget = (): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const referrerTarget = toRelativeAglitUrl(document.referrer);
  const target =
    (referrerTarget && !isCurrentUrl(referrerTarget) ? referrerTarget : null) ??
    readRemoteBackTarget() ??
    buildDefaultRemoteBackTarget();
  if (!navigateWithinApp(target)) window.location.assign(target);
};

export const handleRemoteSurfaceBackNavigation = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (detectMobileEmbed()) {
    handleMobileRemoteSurfaceBackNavigation();
    return;
  }

  navigateToSafeRemoteBackTarget();
};

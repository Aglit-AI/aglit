export const detectMobileEmbed = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const bridge = (
    window as Window & { ReactNativeWebView?: { postMessage?: (value: string) => void } }
  ).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') {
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

export const hasMobileRemoteAuthMaterial = (): boolean => {
  if (typeof window === 'undefined') {
    return true;
  }

  const win = window as Window & {
    __AGLIT_MOBILE_BRIDGE_READY__?: boolean;
    __AGLIT_MOBILE_SIGN_REQUEST__?: unknown;
    __AGLIT_RESTORED_REMOTE_SESSION_ID__?: string;
    __AGLIT_REMOTE_SESSION_TOKEN__?: string;
    __AGLIT_RESTORED_ENCRYPTION_KEYS__?: {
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

  return (
    hasRestoredRemoteSessionPair &&
    typeof win.__AGLIT_MOBILE_SIGN_REQUEST__ === 'function' &&
    (hasInjectedAesKey || hasInjectedEcdhMaterial) &&
    hasMobileBridgeReady()
  );
};

export const handleMobileBackNavigation = (): void => {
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

export const handleRemoteSurfaceBackNavigation = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (detectMobileEmbed() && window.history.length > 1) {
    window.history.back();
    return;
  }

  if (window.history.length > 1) {
    window.history.back();
    return;
  }

  if (detectMobileEmbed()) {
    handleMobileBackNavigation();
    return;
  }

  window.location.assign('/');
};

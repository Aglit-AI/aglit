import { requestMobileRemoteSessionMaterial } from '../utils/mobileEmbed';
import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { readDocumentVisibility, subscribeToDocumentVisibility } from './useDocumentVisibility';

/** A suspended initial bootstrap has no mounted chat to reconnect it. */
export function useRemoteBootstrapResumeRecovery(recoverable: boolean, recover: () => void): void {
  const visible = useRef(readDocumentVisibility());
  const inputs = useRef({ recoverable, recover });
  inputs.current = { recoverable, recover };
  useEffect(
    () =>
      subscribeToDocumentVisibility(() => {
        const nextVisible = readDocumentVisibility();
        const resumed = nextVisible && !visible.current;
        visible.current = nextVisible;
        if (resumed && inputs.current.recoverable) inputs.current.recover();
      }),
    []
  );
}

export function useRemoteAuthRecoveryAction(options: {
  hasOAuthCallbackFailed: boolean;
  openNormalSignIn: () => void;
  runAuthCheck: () => Promise<void>;
  resetAuthFailure: () => void;
  setIsInitializing: (value: boolean) => void;
  setIsRemoteScopeSwitching: (value: boolean) => void;
}): { onRetry: () => void; retryLabel: string } {
  const {
    hasOAuthCallbackFailed,
    openNormalSignIn,
    runAuthCheck,
    resetAuthFailure,
    setIsInitializing,
    setIsRemoteScopeSwitching,
  } = options;
  const onRetry = useCallback(() => {
    if (hasOAuthCallbackFailed) {
      openNormalSignIn();
      return;
    }
    setIsInitializing(true);
    setIsRemoteScopeSwitching(false);
    resetAuthFailure();
    void runAuthCheck();
  }, [
    hasOAuthCallbackFailed,
    openNormalSignIn,
    runAuthCheck,
    resetAuthFailure,
    setIsInitializing,
    setIsRemoteScopeSwitching,
  ]);
  return {
    onRetry,
    retryLabel: hasOAuthCallbackFailed ? 'Sign in again' : 'Retry connection',
  };
}

export function useRemoteAuthBootstrapEffect(options: {
  deviceId: string | null | undefined;
  workspaceReferenceId: string | null | undefined;
  requestedSessionId: string | null | undefined;
  routeView: string;
  isOAuthCallbackPending: boolean;
  hasOAuthCallbackFailed: boolean;
  isMobileEmbed: boolean;
  mobileBridgeReady: boolean;
  runAuthCheckRef: MutableRefObject<() => Promise<void>>;
}): void {
  const {
    deviceId,
    workspaceReferenceId,
    requestedSessionId,
    routeView,
    isOAuthCallbackPending,
    hasOAuthCallbackFailed,
    isMobileEmbed,
    mobileBridgeReady,
    runAuthCheckRef,
  } = options;
  useEffect(() => {
    const recover = () => {
      if (deviceId && (window as any).__AGLIT_NATIVE_REVERIFICATION_DEVICE__ === deviceId)
        void runAuthCheckRef.current();
    };
    window.addEventListener('aglitNativeDeviceVerificationRequired', recover);
    return () => window.removeEventListener('aglitNativeDeviceVerificationRequired', recover);
  }, [deviceId, runAuthCheckRef]);
  useEffect(() => {
    if (isOAuthCallbackPending || hasOAuthCallbackFailed) {
      return;
    }
    // The embedded browser already has account auth before a device is selected.
    // Let the normal bootstrap discover employees and request that device's native
    // session; device authorization still requires its verified session material.
    const nativeBrowserAccountReady = typeof window !== 'undefined' &&
      typeof (window as any).__AGLIT_BROWSER_NATIVE_SCOPE__ === 'string' &&
      typeof (window as any).__AGLIT_MOBILE_CRYPTO_REQUEST__ === 'function';
    if (isMobileEmbed && !mobileBridgeReady && !nativeBrowserAccountReady) {
      return;
    }
    // The shared auth flow establishes the remote session using native vault
    // keys. Waiting for that session before starting auth deadlocks cold or
    // partial restores and hides the normal sign-in/2FA recovery path.
    if (nativeBrowserAccountReady && deviceId) {
      let cancelled = false;
      void requestMobileRemoteSessionMaterial(deviceId, 15000).then(() => {
        if (!cancelled) void runAuthCheckRef.current();
      });
      return () => { cancelled = true; };
    }
    void runAuthCheckRef.current();
  }, [
    deviceId,
    isOAuthCallbackPending,
    hasOAuthCallbackFailed,
    isMobileEmbed,
    mobileBridgeReady,
    requestedSessionId,
    routeView,
    workspaceReferenceId,
    runAuthCheckRef,
  ]);
}

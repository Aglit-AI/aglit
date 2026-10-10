import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { requestMobileRemoteSessionMaterial } from '../utils/mobileEmbed';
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
  mobileAuthBootstrapReady: boolean;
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
    mobileAuthBootstrapReady,
    runAuthCheckRef,
  } = options;
  useEffect(() => {
    if (isOAuthCallbackPending || hasOAuthCallbackFailed) {
      return;
    }
    if (isMobileEmbed && !mobileBridgeReady) {
      return;
    }
    if (isMobileEmbed && !mobileAuthBootstrapReady) {
      // A fresh install has no restored keys/session. Ask the native owner to
      // establish the scoped material instead of waiting for it indefinitely.
      // The readiness gate remains closed until the authenticated bridge update.
      void requestMobileRemoteSessionMaterial(deviceId).catch(error => {
        console.warn('[RemoteSurface] Failed to request native session material:', error);
      });
      return;
    }
    void runAuthCheckRef.current();
  }, [
    deviceId,
    isOAuthCallbackPending,
    hasOAuthCallbackFailed,
    isMobileEmbed,
    mobileAuthBootstrapReady,
    mobileBridgeReady,
    requestedSessionId,
    routeView,
    workspaceReferenceId,
    runAuthCheckRef,
  ]);
}

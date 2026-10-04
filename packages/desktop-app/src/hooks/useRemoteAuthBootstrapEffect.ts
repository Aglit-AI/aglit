import { useCallback, useEffect, type MutableRefObject } from 'react';

export function useRemoteAuthRecoveryAction(options: {
  hasOAuthCallbackFailed: boolean;
  openNormalSignIn: () => void;
  runAuthCheck: () => Promise<void>;
  setIsInitializing: (value: boolean) => void;
  setIsRemoteScopeSwitching: (value: boolean) => void;
}): { onRetry: () => void; retryLabel: string } {
  const {
    hasOAuthCallbackFailed,
    openNormalSignIn,
    runAuthCheck,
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
    void runAuthCheck();
  }, [
    hasOAuthCallbackFailed,
    openNormalSignIn,
    runAuthCheck,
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
    if (isMobileEmbed && (!mobileBridgeReady || !mobileAuthBootstrapReady)) {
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

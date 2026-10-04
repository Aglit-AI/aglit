import { useEffect, type MutableRefObject } from 'react';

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

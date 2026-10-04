import { renderHook } from '@testing-library/react';

import { useRemoteAuthBootstrapEffect } from './useRemoteAuthBootstrapEffect';

describe('remote bootstrap after an OAuth callback', () => {
  const initialOptions = (runAuthCheck: () => Promise<void>) => ({
    deviceId: null,
    workspaceReferenceId: null,
    requestedSessionId: null,
    routeView: 'new-chat',
    isOAuthCallbackPending: true,
    hasOAuthCallbackFailed: false,
    isMobileEmbed: false,
    mobileBridgeReady: true,
    mobileAuthBootstrapReady: true,
    runAuthCheckRef: { current: runAuthCheck },
  });

  it('retains the callback failure instead of replacing it with a devices 401', () => {
    let visibleError = 'The OAuth login state did not match. Please sign in again.';
    const devicesRequest = jest.fn(async () => {
      visibleError = 'Unable to resolve a remote workspace for this account.';
    });
    const options = initialOptions(devicesRequest);
    const hook = renderHook(props => useRemoteAuthBootstrapEffect(props), {
      initialProps: options,
    });
    expect(devicesRequest).not.toHaveBeenCalled();

    hook.rerender({
      ...options,
      isOAuthCallbackPending: false,
      hasOAuthCallbackFailed: true,
    });
    // A route/readiness update must not accidentally retry the failed sign-in either.
    hook.rerender({
      ...options,
      isOAuthCallbackPending: false,
      hasOAuthCallbackFailed: true,
      routeView: 'tasks',
    });
    expect(devicesRequest).not.toHaveBeenCalled();
    expect(visibleError).toBe('The OAuth login state did not match. Please sign in again.');
  });

  it('resolves devices after the callback succeeds', () => {
    const devicesRequest = jest.fn(async () => undefined);
    const options = initialOptions(devicesRequest);
    const hook = renderHook(props => useRemoteAuthBootstrapEffect(props), {
      initialProps: options,
    });
    hook.rerender({ ...options, isOAuthCallbackPending: false });
    expect(devicesRequest).toHaveBeenCalledTimes(1);
  });

  it('preserves the existing mobile readiness gate for ordinary bootstrap', () => {
    const devicesRequest = jest.fn(async () => undefined);
    const options = {
      ...initialOptions(devicesRequest),
      isOAuthCallbackPending: false,
      isMobileEmbed: true,
      mobileAuthBootstrapReady: false,
    };
    const hook = renderHook(props => useRemoteAuthBootstrapEffect(props), {
      initialProps: options,
    });
    expect(devicesRequest).not.toHaveBeenCalled();
    hook.rerender({ ...options, mobileAuthBootstrapReady: true });
    expect(devicesRequest).toHaveBeenCalledTimes(1);
  });
});

import { act, renderHook } from '@testing-library/react';

import { requestMobileRemoteSessionMaterial } from '../utils/mobileEmbed';
import {
  useRemoteAuthBootstrapEffect,
  useRemoteAuthRecoveryAction,
  useRemoteBootstrapResumeRecovery,
} from './useRemoteAuthBootstrapEffect';

jest.mock('../utils/mobileEmbed', () => ({
  requestMobileRemoteSessionMaterial: jest.fn(async () => false),
}));

describe('remote bootstrap after an OAuth callback', () => {
  beforeEach(() => jest.clearAllMocks());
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

  it('opens normal sign-in after failure and waits for successful authentication before devices', () => {
    let authenticated = false;
    let visibleError: string | null = 'The OAuth login state did not match. Please sign in again.';
    const devicesRequest = jest.fn(async () => {
      expect(authenticated).toBe(true);
      visibleError = null;
    });
    const openNormalSignIn = jest.fn();
    const setIsInitializing = jest.fn();
    const setIsRemoteScopeSwitching = jest.fn();
    const options = {
      ...initialOptions(devicesRequest),
      isOAuthCallbackPending: false,
      hasOAuthCallbackFailed: true,
    };
    const hook = renderHook(
      props => {
        useRemoteAuthBootstrapEffect(props);
        return useRemoteAuthRecoveryAction({
          hasOAuthCallbackFailed: props.hasOAuthCallbackFailed,
          openNormalSignIn,
          runAuthCheck: devicesRequest,
          setIsInitializing,
          setIsRemoteScopeSwitching,
        });
      },
      { initialProps: options }
    );

    expect(hook.result.current.retryLabel).toBe('Sign in again');
    hook.result.current.onRetry();
    expect(openNormalSignIn).toHaveBeenCalledTimes(1);
    expect(devicesRequest).not.toHaveBeenCalled();
    expect(setIsInitializing).not.toHaveBeenCalled();
    expect(setIsRemoteScopeSwitching).not.toHaveBeenCalled();
    expect(visibleError).toBe('The OAuth login state did not match. Please sign in again.');

    hook.rerender({ ...options, isOAuthCallbackPending: true });
    expect(devicesRequest).not.toHaveBeenCalled();
    authenticated = true;
    hook.rerender({ ...options, hasOAuthCallbackFailed: false });
    expect(devicesRequest).toHaveBeenCalledTimes(1);
    expect(visibleError).toBeNull();
    expect(hook.result.current.retryLabel).toBe('Retry connection');
  });

  it('keeps normal connection recovery working outside callback failure', () => {
    const runAuthCheck = jest.fn(async () => undefined);
    const openNormalSignIn = jest.fn();
    const setIsInitializing = jest.fn();
    const setIsRemoteScopeSwitching = jest.fn();
    const hook = renderHook(() =>
      useRemoteAuthRecoveryAction({
        hasOAuthCallbackFailed: false,
        openNormalSignIn,
        runAuthCheck,
        setIsInitializing,
        setIsRemoteScopeSwitching,
      })
    );
    hook.result.current.onRetry();
    expect(setIsInitializing).toHaveBeenCalledWith(true);
    expect(setIsRemoteScopeSwitching).toHaveBeenCalledWith(false);
    expect(runAuthCheck).toHaveBeenCalledTimes(1);
    expect(openNormalSignIn).not.toHaveBeenCalled();
  });

  it('requests missing native material for the device and keeps auth gated until it arrives', () => {
    const devicesRequest = jest.fn(async () => undefined);
    const options = {
      ...initialOptions(devicesRequest),
      isOAuthCallbackPending: false,
      isMobileEmbed: true,
      deviceId: 'employee-iris',
      mobileAuthBootstrapReady: false,
    };
    const hook = renderHook(props => useRemoteAuthBootstrapEffect(props), {
      initialProps: options,
    });
    expect(devicesRequest).not.toHaveBeenCalled();
    expect(requestMobileRemoteSessionMaterial).toHaveBeenCalledTimes(1);
    expect(requestMobileRemoteSessionMaterial).toHaveBeenCalledWith('employee-iris');
    hook.rerender({ ...options, mobileAuthBootstrapReady: true });
    expect(devicesRequest).toHaveBeenCalledTimes(1);
    expect(requestMobileRemoteSessionMaterial).toHaveBeenCalledTimes(1);
  });

  it('waits for the native bridge before requesting credentials', () => {
    const devicesRequest = jest.fn(async () => undefined);
    const options = {
      ...initialOptions(devicesRequest),
      isOAuthCallbackPending: false,
      isMobileEmbed: true,
      mobileBridgeReady: false,
      mobileAuthBootstrapReady: false,
    };
    const hook = renderHook(props => useRemoteAuthBootstrapEffect(props), {
      initialProps: options,
    });
    expect(requestMobileRemoteSessionMaterial).not.toHaveBeenCalled();
    expect(devicesRequest).not.toHaveBeenCalled();
    hook.rerender({ ...options, mobileBridgeReady: true });
    expect(requestMobileRemoteSessionMaterial).toHaveBeenCalledTimes(1);
    expect(devicesRequest).not.toHaveBeenCalled();
  });
});

describe('suspended native bootstrap recovery', () => {
  const appState = (state: string) => {
    (window as any).__AGLIT_MOBILE_APP_STATE__ = state;
    window.dispatchEvent(new Event('aglitMobileAppStateChange'));
  };
  afterEach(() => {
    delete (window as any).__AGLIT_MOBILE_APP_STATE__;
  });
  it('retries a stalled bootstrap once on foreground even when native transitions are batched', () => {
    appState('active');
    const recover = jest.fn();
    const hook = renderHook(
      ({ recoverable }) => useRemoteBootstrapResumeRecovery(recoverable, recover),
      {
        initialProps: { recoverable: true },
      }
    );
    act(() => {
      appState('background');
      appState('active');
      appState('active');
    });
    expect(recover).toHaveBeenCalledTimes(1);
    // Successful bootstrap or a sign-in/challenge keeps the current UI.
    hook.rerender({ recoverable: false });
    act(() => {
      appState('background');
      appState('active');
    });
    expect(recover).toHaveBeenCalledTimes(1);
    hook.unmount();
    act(() => {
      appState('background');
      appState('active');
    });
    expect(recover).toHaveBeenCalledTimes(1);
  });
});

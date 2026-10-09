/** @jest-environment jsdom */
import { beforeEach, expect, it, jest } from '@jest/globals';
import { act, renderHook } from '@testing-library/react';
import * as SecureStore from 'expo-secure-store';

import { createMobilePublicApiClient } from '../lib/publicApiClient';
import { useMobileBootstrapAndWebViewRuntime } from './useMobileBootstrapAndWebViewRuntime';

jest.mock(
  'react-native',
  () => ({
    Platform: { OS: 'ios' },
    AppState: { addEventListener: () => ({ remove: jest.fn() }) },
  }),
  { virtual: true }
);
jest.mock(
  'expo-secure-store',
  () => ({
    getItemAsync: jest.fn(),
    setItemAsync: jest.fn(async () => undefined),
    deleteItemAsync: jest.fn(async () => undefined),
  }),
  { virtual: true }
);
jest.mock('../lib/publicApiClient', () => ({ createMobilePublicApiClient: jest.fn() }));
jest.mock('@aglit-ai/public-api-client/mobile-remote-session-client', () => ({
  arrayBufferToBase64: jest.fn(),
  deriveECDHPublicKeyBase64: jest.fn(),
}));
jest.mock('../utils/mobileInjectedJavaScript', () => ({ injectSafeMobileJavaScript: jest.fn() }));
jest.mock('../utils/mobileWebViewBridgeRepair', () => ({
  injectMobileWebViewBridgeRepair: jest.fn(),
}));

const makeProps = () => {
  const props: any = {
    mountedChatTarget: null,
    userEmail: null,
    apiBaseUrl: 'https://console.aglit.ai',
  };
  for (const key of [
    'accessToken',
    'publicSessionId',
    'remoteSessionId',
    'remoteSessionToken',
    'clientInstanceId',
    'signingKeys',
    'encryptionKeys',
    'derivedAesKey',
    'hadValidSession',
    'remoteSessionByDevice',
    'activeRemoteDeviceId',
    'oauthProvider',
    'refreshToken',
    'refreshInFlight',
    'webViewAuthVersion',
    'webViewUserEmail',
    'csrfToken',
    'chatWebView',
  ]) {
    props[`${key}Ref`] = { current: key === 'remoteSessionByDevice' ? {} : null };
  }
  for (const key of [
    'setUserEmail',
    'setRemoteSessionByDevice',
    'setActiveRemoteDeviceId',
    'setHasSession',
    'setIsPublicLoginRequired',
    'setAuthError',
    'setIsRestoringSession',
    'setRemoteAuthBootstrapReady',
    'setAccessTokenVersion',
    'setAppLifecycleState',
    'setChatReady',
    'setWebViewReloadKey',
    'closeChatModal',
    'clearRefreshTimer',
    'refreshAccessToken',
    'deriveAESKey',
  ])
    props[key] = jest.fn();
  props.generateNonce = () => 'qa-client';
  for (const key of [
    'refreshToken',
    'userEmail',
    'oauthProvider',
    'csrfToken',
    'remoteSessionToken',
    'remoteSessionId',
    'remoteSessionMap',
    'activeRemoteDevice',
    'clientInstance',
    'signingKeys',
    'encryptionKeys',
  ])
    props[`${key}StorageKey`] = key;
  return props;
};

beforeEach(() => {
  jest.clearAllMocks();
});

it('reuses validated complete cookie material without a serial session transfer', async () => {
  const props = makeProps();
  jest
    .mocked(SecureStore.getItemAsync)
    .mockImplementation(async key =>
      key === 'aglit_public_session_id'
        ? 'stored-session'
        : key === 'csrfToken'
          ? 'stored-csrf'
          : null
    );
  const request = jest.fn(async () => ({
    ok: true,
    json: async () => ({ user: { email: 'review@example.com' } }),
  }));
  const invoke = jest.fn();
  jest.mocked(createMobilePublicApiClient).mockReturnValue({ request, invoke } as any);
  await act(async () => {
    renderHook(() => useMobileBootstrapAndWebViewRuntime(props));
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalled();
  expect(props.setHasSession).toHaveBeenCalledWith(true);
  expect(props.setRemoteAuthBootstrapReady).toHaveBeenCalledWith(true);
  expect(props.setIsPublicLoginRequired).not.toHaveBeenCalledWith(true);
});

it('starts the validated shell while a partial session transfer is still pending', async () => {
  const props = makeProps();
  jest
    .mocked(SecureStore.getItemAsync)
    .mockImplementation(async key => (key === 'aglit_public_session_id' ? 'stored-session' : null));
  let completeTransfer!: (value: any) => void;
  const invoke = jest.fn(
    () =>
      new Promise(resolve => {
        completeTransfer = resolve;
      })
  );
  jest.mocked(createMobilePublicApiClient).mockReturnValue({
    request: jest.fn(async () => ({
      ok: true,
      json: async () => ({ user: { email: 'review@example.com' } }),
    })),
    invoke,
  } as any);
  let hook!: ReturnType<typeof renderHook>;
  await act(async () => {
    hook = renderHook(() => useMobileBootstrapAndWebViewRuntime(props));
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(props.setHasSession).toHaveBeenCalledWith(true);
  expect(props.setRemoteAuthBootstrapReady).toHaveBeenCalledWith(true);
  await act(async () =>
    completeTransfer({ sessionId: 'transferred-session', csrfToken: 'transferred-csrf' })
  );
  expect(props.publicSessionIdRef.current).toBe('transferred-session');
  expect(props.csrfTokenRef.current).toBe('transferred-csrf');
  hook.unmount();
});

it('does not mount a session rejected by the public auth probe', async () => {
  const props = makeProps();
  jest
    .mocked(SecureStore.getItemAsync)
    .mockImplementation(async key =>
      key === 'aglit_public_session_id'
        ? 'expired-session'
        : key === 'csrfToken'
          ? 'stored-csrf'
          : null
    );
  const invoke = jest.fn();
  jest
    .mocked(createMobilePublicApiClient)
    .mockReturnValue({ request: jest.fn(async () => ({ ok: false, status: 401 })), invoke } as any);
  await act(async () => {
    renderHook(() => useMobileBootstrapAndWebViewRuntime(props));
  });
  expect(props.setHasSession).not.toHaveBeenCalledWith(true);
  expect(props.setHasSession).toHaveBeenCalledWith(false);
  expect(props.setIsPublicLoginRequired).toHaveBeenCalledWith(true);
  expect(invoke).not.toHaveBeenCalled();
});

it('starts public validation before restoring encryption but does not expose a session before validation', async () => {
  const props = makeProps();
  const order: string[] = [];
  jest
    .mocked(SecureStore.getItemAsync)
    .mockImplementation(async key =>
      key === 'aglit_public_session_id'
        ? 'stored-session'
        : key === 'csrfToken'
          ? 'stored-csrf'
          : key === 'encryptionKeys'
            ? JSON.stringify({
                privateKeyBase64: 'private',
                publicKeyBase64: 'public',
                serverPublicKeyBase64: 'server',
              })
            : null
    );
  props.deriveAESKey = jest.fn(() => {
    order.push('derive-key');
    return new Uint8Array(32);
  });
  let complete!: (response: any) => void;
  const request = jest.fn(() => {
    order.push('public-probe');
    return new Promise(resolve => {
      complete = resolve;
    });
  });
  jest.mocked(createMobilePublicApiClient).mockReturnValue({ request, invoke: jest.fn() } as any);
  let hook!: ReturnType<typeof renderHook>;
  await act(async () => {
    hook = renderHook(() => useMobileBootstrapAndWebViewRuntime(props));
  });
  expect(order).toEqual(['public-probe', 'derive-key']);
  expect(props.setHasSession).not.toHaveBeenCalledWith(true);
  await act(async () =>
    complete({ ok: true, json: async () => ({ user: { email: 'review@example.com' } }) })
  );
  expect(request).toHaveBeenCalledTimes(1);
  expect(props.setHasSession).toHaveBeenCalledWith(true);
  hook.unmount();
});

/** @jest-environment jsdom */

import {
  hasMobileRemoteAuthMaterial,
  hasMobileRemoteRequestAuthMaterial,
  requestMobileRemoteSessionMaterial,
} from './mobileEmbed';

const installMobileAuthMaterial = (deviceId: string) => {
  (window as any).__AGLIT_MOBILE_CLIENT__ = true;
  (window as any).__AGLIT_MOBILE_BRIDGE_READY__ = true;
  (window as any).__AGLIT_MOBILE_SIGN_REQUEST__ = jest.fn();
  (window as any).__AGLIT_RESTORED_REMOTE_SESSION_ID__ = 'session-1';
  (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = 'token-1';
  (window as any).__AGLIT_REMOTE_SESSION_DEVICE_ID__ = deviceId;
  (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__ = {
    aesKeyBase64: 'aes-1',
  };
};

describe('mobileEmbed remote auth material', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    for (const key of [
      '__AGLIT_MOBILE_CLIENT__',
      '__AGLIT_MOBILE_BRIDGE_READY__',
      '__AGLIT_MOBILE_SIGN_REQUEST__',
      '__AGLIT_RESTORED_REMOTE_SESSION_ID__',
      '__AGLIT_REMOTE_SESSION_TOKEN__',
      '__AGLIT_REMOTE_SESSION_DEVICE_ID__',
      '__AGLIT_RESTORED_ENCRYPTION_KEYS__',
      'ReactNativeWebView',
    ]) {
      delete (window as any)[key];
    }
  });

  it('requires restored mobile auth material to match the expected route device', () => {
    installMobileAuthMaterial('agle-device');

    expect(hasMobileRemoteAuthMaterial('agle-device')).toBe(true);
    expect(hasMobileRemoteAuthMaterial('eglit-device')).toBe(false);
    expect(hasMobileRemoteAuthMaterial()).toBe(true);
  });

  it('allows request-ready material before encryption material is restored', () => {
    installMobileAuthMaterial('agle-device');
    delete (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__;

    expect(hasMobileRemoteAuthMaterial('agle-device')).toBe(false);
    expect(hasMobileRemoteRequestAuthMaterial('agle-device')).toBe(true);
    expect(hasMobileRemoteRequestAuthMaterial('eglit-device')).toBe(false);
  });

  it('requests native remote session material for the expected route device', async () => {
    const postMessage = jest.fn((payload: string) => {
      const parsed = JSON.parse(payload);
      expect(parsed).toEqual({ type: 'requestRemoteSessionMaterial', deviceId: 'eglit-device' });
      installMobileAuthMaterial('eglit-device');
      window.dispatchEvent(new CustomEvent('aglitMobileBridgeRuntimeUpdated'));
    });
    (window as any).ReactNativeWebView = { postMessage };

    await expect(requestMobileRemoteSessionMaterial('eglit-device')).resolves.toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it('does not treat stale returned material for another device as ready', async () => {
    const postMessage = jest
      .fn()
      .mockImplementationOnce(() => {
        installMobileAuthMaterial('agle-device');
        window.dispatchEvent(new CustomEvent('aglitMobileBridgeRuntimeUpdated'));
      })
      .mockImplementationOnce(() => {
        installMobileAuthMaterial('eglit-device');
        window.dispatchEvent(new CustomEvent('aglitMobileBridgeRuntimeUpdated'));
      });
    (window as any).ReactNativeWebView = { postMessage };

    await expect(requestMobileRemoteSessionMaterial('eglit-device')).resolves.toBe(false);
    await expect(requestMobileRemoteSessionMaterial('eglit-device')).resolves.toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(2);
  });
});

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { NativeModules, Platform } from 'react-native';

import * as ExpoCrypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';

import { createMobilePublicApiClient } from '../lib/publicApiClient';
import {
  registerDeviceWithBackend,
  registerForPushNotificationsAsync,
} from './mobilePushRegistration';

jest.mock('react-native', () => ({
  NativeModules: {
    PushNotificationEnvironmentModule: {
      getAPNsEnvironment: jest.fn(),
    },
  },
  PermissionsAndroid: {},
  Platform: { OS: 'ios', Version: '18.5' },
}));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-crypto', () => ({ randomUUID: jest.fn() }));
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getDevicePushTokenAsync: jest.fn(),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
}));
jest.mock('../lib/publicApiClient', () => ({
  createMobilePublicApiClient: jest.fn(),
}));

const mockGetAPNsEnvironment = jest.mocked(
  NativeModules.PushNotificationEnvironmentModule.getAPNsEnvironment as () => Promise<string>
);
const mockCreateMobilePublicApiClient = jest.mocked(createMobilePublicApiClient);
const mockGetItemAsync = jest.mocked(SecureStore.getItemAsync);
const mockSetItemAsync = jest.mocked(SecureStore.setItemAsync);
const mockRandomUUID = jest.mocked(ExpoCrypto.randomUUID);
const mockGetPermissionsAsync = jest.mocked(Notifications.getPermissionsAsync);
const mockGetDevicePushTokenAsync = jest.mocked(Notifications.getDevicePushTokenAsync);

describe('mobilePushRegistration', () => {
  const invoke = jest.fn<
    (
      path: string,
      input: Record<string, unknown>
    ) => Promise<{ success: boolean; deviceId: string }>
  >(async () => ({ success: true, deviceId: 'push-device-1' }));
  const secureStore = new Map<string, string>();

  beforeEach(() => {
    jest.clearAllMocks();
    secureStore.clear();
    (Platform as { OS: string }).OS = 'ios';
    mockCreateMobilePublicApiClient.mockReturnValue({ invoke } as never);
    mockGetItemAsync.mockImplementation(async key => secureStore.get(key) ?? null);
    mockSetItemAsync.mockImplementation(async (key, value) => {
      secureStore.set(key, value);
    });
    mockRandomUUID.mockReturnValue('stable-installation-id');
    mockGetAPNsEnvironment.mockResolvedValue('development');
    mockGetPermissionsAsync.mockResolvedValue({
      status: 'granted',
      canAskAgain: true,
      granted: true,
      expires: 'never',
    } as Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>);
    mockGetDevicePushTokenAsync.mockResolvedValue({ type: 'ios', data: 'apns-token' });
  });

  it('reuses one SecureStore-backed installation ID across registrations', async () => {
    const options = {
      registration: {
        token: 'apns-token',
        platform: 'ios' as const,
        service: 'apns' as const,
        apnsEnvironment: 'development' as const,
      },
      authHeaders: {
        Cookie: 'aglit_session_id=session-id',
        'X-AGLIT-CSRF': 'csrf-token',
      },
      userEmail: 'user@example.com',
      encryptionPublicKey: 'mobile-encryption-public-key',
      apiBaseUrl: 'https://console.aglit.ai/api',
      appVersion: '1.0.214',
    };

    await expect(registerDeviceWithBackend(options)).resolves.toBe(true);
    await expect(registerDeviceWithBackend(options)).resolves.toBe(true);

    expect(mockRandomUUID).toHaveBeenCalledTimes(1);
    expect(mockSetItemAsync).toHaveBeenCalledTimes(1);
    const registrationBodies = invoke.mock.calls
      .filter(call => call[0] === '/users/me/push/devices')
      .map(call => call[1]);
    expect(registrationBodies).toHaveLength(2);
    expect(registrationBodies).toEqual([
      expect.objectContaining({ installationId: 'stable-installation-id' }),
      expect.objectContaining({ installationId: 'stable-installation-id' }),
    ]);
  });

  it('propagates the native iOS APNs environment into registration', async () => {
    const registration = await registerForPushNotificationsAsync({
      apiBaseUrl: 'https://console.aglit.ai/api',
      appVersion: '1.0.214',
    });
    expect(registration).toMatchObject({
      token: 'apns-token',
      platform: 'ios',
      service: 'apns',
      apnsEnvironment: 'development',
    });

    await expect(
      registerDeviceWithBackend({
        registration: registration!,
        authHeaders: {
          Cookie: 'aglit_session_id=session-id',
          'X-AGLIT-CSRF': 'csrf-token',
        },
        userEmail: 'user@example.com',
        encryptionPublicKey: 'mobile-encryption-public-key',
        apiBaseUrl: 'https://console.aglit.ai/api',
        appVersion: '1.0.214',
      })
    ).resolves.toBe(true);

    const registrationCall = invoke.mock.calls.find(call => call[0] === '/users/me/push/devices');
    expect(registrationCall?.[1]).toEqual(
      expect.objectContaining({ apnsEnvironment: 'development' })
    );
  });

  it('fails closed when the native iOS APNs environment cannot be read', async () => {
    mockGetAPNsEnvironment.mockRejectedValue(new Error('entitlement unavailable'));
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      registerForPushNotificationsAsync({
        apiBaseUrl: 'https://console.aglit.ai/api',
        appVersion: '1.0.214',
      })
    ).resolves.toBeNull();

    expect(invoke.mock.calls.some(call => call[0] === '/users/me/push/devices')).toBe(false);
    consoleError.mockRestore();
  });

  it('refuses to create a keyless native push registration', async () => {
    const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(
      registerDeviceWithBackend({
        registration: {
          token: 'apns-token',
          platform: 'ios',
          service: 'apns',
          apnsEnvironment: 'development',
        },
        authHeaders: {
          Cookie: 'aglit_session_id=session-id',
          'X-AGLIT-CSRF': 'csrf-token',
        },
        userEmail: 'user@example.com',
        encryptionPublicKey: null,
        apiBaseUrl: 'https://console.aglit.ai/api',
        appVersion: '1.0.214',
      })
    ).resolves.toBe(false);

    expect(invoke.mock.calls.some(call => call[0] === '/users/me/push/devices')).toBe(false);
    consoleWarn.mockRestore();
  });
});

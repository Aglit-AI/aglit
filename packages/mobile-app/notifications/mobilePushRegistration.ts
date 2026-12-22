import { NativeModules, PermissionsAndroid, Platform } from 'react-native';

import * as Device from 'expo-device';
import * as ExpoCrypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { createMobilePublicApiClient } from '../lib/publicApiClient';
import { CSRF_TOKEN_STORAGE_KEY, PUBLIC_SESSION_ID_STORAGE_KEY } from '../config/mobileStorageKeys';
import { buildMobilePublicAuthHeaders } from '../remote-access/mobilePublicAuthHeaders';

export type APNsEnvironment = 'development' | 'production';

const PUSH_INSTALLATION_ID_STORAGE_KEY = 'aglit_push_installation_id';

type PushNotificationEnvironmentModule = {
  getAPNsEnvironment(): Promise<string>;
};

export type PushRegistration = {
  token: string;
  platform: 'ios' | 'android';
  service: 'apns' | 'fcm';
  apnsEnvironment?: APNsEnvironment;
};

export type RegisteredMobileNotificationRecipient = {
  userEmail: string;
  pushDeviceId: string;
  pushToken: string;
  encryptionPublicKey: string;
  platform: 'ios' | 'android';
  service: 'apns' | 'fcm';
};

type PushContext = {
  apiBaseUrl: string;
  appVersion: string;
};

type RegisterDeviceWithBackendOptions = PushContext & {
  registration: PushRegistration;
  authHeaders: Record<string, string>;
  userEmail: string;
  encryptionPublicKey?: string | null;
};

const getAPNsEnvironment = async (): Promise<APNsEnvironment | undefined> => {
  if (Platform.OS !== 'ios') {
    return undefined;
  }

  const module = NativeModules.PushNotificationEnvironmentModule as
    | PushNotificationEnvironmentModule
    | undefined;
  if (!module?.getAPNsEnvironment) {
    throw new Error('PushNotificationEnvironmentModule is unavailable; rebuild the iOS app');
  }
  const value = await module.getAPNsEnvironment();
  if (value !== 'development' && value !== 'production') {
    throw new Error(`Unsupported APNs environment: ${value}`);
  }
  return value;
};

const getOrCreatePushInstallationId = async (): Promise<string> => {
  const existing = await SecureStore.getItemAsync(PUSH_INSTALLATION_ID_STORAGE_KEY);
  if (existing) {
    return existing;
  }
  const installationId = ExpoCrypto.randomUUID();
  await SecureStore.setItemAsync(PUSH_INSTALLATION_ID_STORAGE_KEY, installationId);
  return installationId;
};

export const logPushDiagnostic = async (
  context: PushContext,
  stage: string,
  data?: Record<string, unknown>
): Promise<boolean> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    // Reports belong to a signed-in account; a signed-out phone sends none.
    const [sessionId, csrfToken] = await Promise.all([
      SecureStore.getItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY),
      SecureStore.getItemAsync(CSRF_TOKEN_STORAGE_KEY),
    ]);
    if (!sessionId || !csrfToken) return false;
    const publicApiClient = createMobilePublicApiClient(context.apiBaseUrl);
    await publicApiClient.invoke(
      '/users/me/push/diagnostic',
      {
        ...data,
        stage,
        platform: Platform.OS,
        osVersion: Platform.Version?.toString() ?? 'unknown',
        appVersion: context.appVersion,
        timestamp: Date.now(),
      },
      {
        headers: { ...buildMobilePublicAuthHeaders({ sessionId, csrfToken }), 'Content-Type': 'application/json' },
        signal: controller.signal,
      }
    );
    return true;
  } catch {
    // Intentionally noop; diagnostics should never block the flow.
    return false;
  } finally {
    clearTimeout(timeout);
  }
};

export async function registerForPushNotificationsAsync(
  context: PushContext
): Promise<PushRegistration | null> {
  // A simulator cannot register a real APNs/FCM recipient. Check before
  // permission APIs: iOS simulator notification lookup can block Expo's shared
  // native async queue and stall unrelated SecureStore/account operations.
  if (!Device.isDevice) return null;
  await logPushDiagnostic(context, 'fn_start');

  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    await logPushDiagnostic(context, 'platform_unsupported', { detectedPlatform: Platform.OS });
    return null;
  }

  try {
    await logPushDiagnostic(context, 'checking_permissions');
    const permissionState = await Notifications.getPermissionsAsync();
    const { status: existingStatus, canAskAgain } = permissionState;
    console.log('[PushNotifications] Permission state', permissionState);
    await logPushDiagnostic(context, 'got_existing_status', { existingStatus, canAskAgain });
    let finalStatus = existingStatus;

    if (existingStatus !== 'granted') {
      if (!canAskAgain) {
        await logPushDiagnostic(context, 'permission_not_granted_cannot_ask_again', {
          canAskAgain,
        });
      } else {
        await logPushDiagnostic(context, 'requesting_permission', {
          canAskAgain,
        });
        const requestResult = await Notifications.requestPermissionsAsync();
        finalStatus = requestResult.status;
        await logPushDiagnostic(context, 'requested_permission_result', {
          finalStatus,
          canAskAgain: requestResult.canAskAgain,
        });
      }
    }

    if (finalStatus !== 'granted') {
      await logPushDiagnostic(context, 'permission_denied', {
        finalStatus,
        canAskAgain,
      });
      return null;
    }

    await logPushDiagnostic(context, 'getting_device_token');
    const tokenPromise = Notifications.getDevicePushTokenAsync();
    let tokenTimeout: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      tokenTimeout = setTimeout(() => reject(new Error('Token fetch timeout after 10s')), 10000);
    });

    let token: string | null = null;
    try {
      const tokenData = await Promise.race([tokenPromise, timeoutPromise]);
      await logPushDiagnostic(context, 'got_token_data', {
        hasData: !!tokenData?.data,
        dataType: typeof tokenData?.data,
      });
      token = typeof tokenData?.data === 'string' ? tokenData.data : null;
    } catch (tokenError) {
      const isSimulator = !Device.isDevice;
      if (isSimulator && __DEV__) {
        await logPushDiagnostic(context, 'using_simulator_mock_token');
        token = 'simulator_mock_' + '0'.repeat(50);
      } else {
        throw tokenError;
      }
    } finally {
      if (tokenTimeout) {
        clearTimeout(tokenTimeout);
      }
    }

    if (!token) {
      await logPushDiagnostic(context, 'token_empty');
      console.warn('[PushNotifications] Native push API returned an empty token');
      return null;
    }

    const platform = Platform.OS === 'ios' ? 'ios' : 'android';
    const service: PushRegistration['service'] = platform === 'ios' ? 'apns' : 'fcm';

    await logPushDiagnostic(context, 'token_success', {
      tokenLength: token.length,
      platform,
      service,
    });
    const apnsEnvironment = await getAPNsEnvironment();
    return { token, platform, service, apnsEnvironment };
  } catch (error) {
    await logPushDiagnostic(context, 'exception', {
      error: error instanceof Error ? error.message : String(error),
    });
    console.error('[PushNotifications] Failed to get push token:', error);
    return null;
  }
}

export async function registerDeviceWithBackend(
  options: RegisterDeviceWithBackendOptions
): Promise<RegisteredMobileNotificationRecipient | null> {
  const { registration, authHeaders, userEmail, encryptionPublicKey, apiBaseUrl, appVersion } =
    options;
  const normalizedEncryptionPublicKey = encryptionPublicKey?.trim() ?? '';
  if (!normalizedEncryptionPublicKey) {
    console.warn(
      '[PushNotifications] Refusing to register a native push device without an encryption key'
    );
    return null;
  }
  try {
    const publicApiClient = createMobilePublicApiClient(apiBaseUrl);
    const installationId = await getOrCreatePushInstallationId();
    const apnsEnvironment =
      registration.platform === 'ios'
        ? (registration.apnsEnvironment ?? (await getAPNsEnvironment()))
        : undefined;
    const deviceLabel =
      registration.platform === 'android' ? 'Android - Aglit Mobile' : 'iPhone - Aglit Mobile';

    const registrationResult = await publicApiClient.invoke(
      '/users/me/push/devices',
      {
        pushToken: registration.token,
        platform: registration.platform,
        service: registration.service,
        deviceLabel,
        installationId,
        apnsEnvironment,
        encryptionPublicKey: normalizedEncryptionPublicKey,
        appVersion,
        osVersion: Platform.Version?.toString() ?? 'unknown',
      },
      {
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          'x-cloudflare-oauth-email': userEmail,
        },
      }
    );
    console.log('[PushNotifications] Backend device record', {
      deviceId:
        registrationResult && typeof registrationResult.deviceId === 'string'
          ? registrationResult.deviceId
          : null,
    });
    if (!registrationResult || typeof registrationResult.deviceId !== 'string' ||
        !registrationResult.deviceId.trim()) return null;
    return {
      userEmail: userEmail.trim().toLowerCase(),
      pushDeviceId: registrationResult.deviceId.trim(),
      pushToken: registration.token,
      encryptionPublicKey: normalizedEncryptionPublicKey,
      platform: registration.platform,
      service: registration.service,
    };
  } catch (error) {
    console.error('[PushNotifications] Failed to register device:', error);
    return null;
  }
}

export async function requestCameraPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return true;
  }

  try {
    const alreadyGranted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA);
    if (alreadyGranted) {
      return true;
    }

    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch (error) {
    console.warn('[permissions] Failed to request camera permission', error);
    return false;
  }
}

export async function requestMicrophonePermission(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return true;
  }

  try {
    const alreadyGranted = await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
    );
    if (alreadyGranted) {
      return true;
    }

    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch (error) {
    console.warn('[permissions] Failed to request microphone permission', error);
    return false;
  }
}

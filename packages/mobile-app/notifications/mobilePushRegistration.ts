import { PermissionsAndroid, Platform } from 'react-native';

import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { createMobilePublicApiClient } from '../lib/publicApiClient';

export type PushRegistration = {
  token: string;
  platform: 'ios' | 'android';
  service: 'apns' | 'fcm';
};

type PushContext = {
  apiBaseUrl: string;
  appVersion: string;
};

type RegisterDeviceWithBackendOptions = PushContext & {
  registration: PushRegistration;
  accessToken: string;
  userEmail: string;
  encryptionPublicKey?: string | null;
};

const logPushDiagnostic = async (
  context: PushContext,
  stage: string,
  data?: Record<string, unknown>
): Promise<void> => {
  try {
    const publicApiClient = createMobilePublicApiClient(context.apiBaseUrl);
    await publicApiClient.invoke(
      '/users/me/push/diagnostic',
      {
        stage,
        ...data,
        platform: Platform.OS,
        osVersion: Platform.Version?.toString() ?? 'unknown',
        appVersion: context.appVersion,
        timestamp: Date.now(),
      },
      {
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch {
    // Intentionally noop; diagnostics should never block the flow.
  }
};

export async function registerForPushNotificationsAsync(
  context: PushContext
): Promise<PushRegistration | null> {
  await logPushDiagnostic(context, 'fn_start');

  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    await logPushDiagnostic(context, 'platform_unsupported', { detectedPlatform: Platform.OS });
    return null;
  }

  try {
    await logPushDiagnostic(context, 'checking_permissions');
    const { status: existingStatus, canAskAgain } = await Notifications.getPermissionsAsync();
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
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Token fetch timeout after 10s')), 10000)
    );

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
    return { token, platform, service };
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
): Promise<boolean> {
  const { registration, accessToken, userEmail, encryptionPublicKey, apiBaseUrl, appVersion } =
    options;
  try {
    const publicApiClient = createMobilePublicApiClient(apiBaseUrl);
    const deviceLabel =
      registration.platform === 'android' ? 'Android - Aglit Mobile' : 'iPhone - Aglit Mobile';

    await publicApiClient.invoke(
      '/users/me/push/devices',
      {
        pushToken: registration.token,
        platform: registration.platform,
        service: registration.service,
        deviceLabel,
        encryptionPublicKey: encryptionPublicKey ?? undefined,
        appVersion,
        osVersion: Platform.Version?.toString() ?? 'unknown',
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'x-cloudflare-oauth-email': userEmail,
          Authorization: accessToken.startsWith('Bearer ') ? accessToken : `Bearer ${accessToken}`,
        },
      }
    );
    return true;
  } catch (error) {
    console.error('[PushNotifications] Failed to register device:', error);
    return false;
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

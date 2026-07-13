import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Platform } from 'react-native';

import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';

import {
  type PushRegistration,
  registerDeviceWithBackend as registerDeviceWithBackendWithContext,
  registerForPushNotificationsAsync as registerForPushNotificationsAsyncWithContext,
} from '../notifications/mobilePushRegistration';

type EncryptionKeys = {
  publicKeyBase64?: string;
} | null;

type UsePushNotificationsProps = {
  hasSession: boolean;
  userEmail: string | null;
  accessTokenVersion: number;
  getAuthHeaders: () => Record<string, string>;
  encryptionKeysRef: MutableRefObject<EncryptionKeys>;
  pushTokenStorageKey: string;
  encryptionKeysStorageKey: string;
  apiBaseUrl: string;
  appVersion: string;
  onNotificationsEnabledChange?: (enabled: boolean) => void;
};

export function usePushNotifications(props: UsePushNotificationsProps) {
  const {
    hasSession,
    userEmail,
    accessTokenVersion,
    getAuthHeaders,
    encryptionKeysRef,
    pushTokenStorageKey,
    encryptionKeysStorageKey,
    apiBaseUrl,
    appVersion,
    onNotificationsEnabledChange,
  } = props;

  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const updateNotificationsEnabled = useCallback((enabled: boolean) => {
    setNotificationsEnabled(enabled);
    onNotificationsEnabledChange?.(enabled);
  }, [onNotificationsEnabledChange]);
  const pushRegistrationStateRef = useRef<{
    inFlight: boolean;
    completedKey: string | null;
  }>({
    inFlight: false,
    completedKey: null,
  });

  useEffect(() => {
    if (!hasSession || !userEmail) {
      pushRegistrationStateRef.current.completedKey = null;
      return;
    }

    const registrationKey = `${userEmail}::${Platform.OS}`;
    if (pushRegistrationStateRef.current.inFlight) {
      return;
    }
    if (pushRegistrationStateRef.current.completedKey === registrationKey) {
      return;
    }

    const setupPushNotifications = async () => {
      pushRegistrationStateRef.current.inFlight = true;
      try {
        const storedToken = await SecureStore.getItemAsync(pushTokenStorageKey);
        let storedRegistration: PushRegistration | null = null;
        if (storedToken) {
          try {
            const parsed = JSON.parse(storedToken) as Partial<PushRegistration>;
            if (
              typeof parsed?.token === 'string' &&
              (parsed.platform === 'ios' || parsed.platform === 'android')
            ) {
              storedRegistration = {
                token: parsed.token,
                platform: parsed.platform,
                service: parsed.service === 'fcm' && parsed.platform === 'android' ? 'fcm' : 'apns',
                apnsEnvironment:
                  parsed.apnsEnvironment === 'development' ||
                  parsed.apnsEnvironment === 'production'
                    ? parsed.apnsEnvironment
                    : undefined,
              };
            } else {
              storedRegistration = {
                token: storedToken,
                platform: 'ios',
                service: 'apns',
              };
            }
          } catch {
            storedRegistration = {
              token: storedToken,
              platform: 'ios',
              service: 'apns',
            };
          }
        }
        const authHeaders = getAuthHeaders();
        if (Object.keys(authHeaders).length === 0) {
          return;
        }

        const registration = await registerForPushNotificationsAsyncWithContext({
          apiBaseUrl,
          appVersion,
        });
        if (!registration) {
          console.warn('[PushNotifications] Native registration did not return a device token');
          updateNotificationsEnabled(false);
          return;
        }

        let encryptionPublicKey: string | null = encryptionKeysRef.current?.publicKeyBase64 ?? null;
        if (!encryptionPublicKey) {
          const storedEncryptionKeys = await SecureStore.getItemAsync(encryptionKeysStorageKey);
          if (storedEncryptionKeys) {
            try {
              const parsed = JSON.parse(storedEncryptionKeys) as {
                publicKeyBase64?: string;
              };
              if (typeof parsed.publicKeyBase64 === 'string') {
                encryptionPublicKey = parsed.publicKeyBase64;
              }
            } catch (error) {
              console.warn('[PushNotifications] Failed to parse stored encryption keys:', error);
            }
          }
        }

        const success = await registerDeviceWithBackendWithContext({
          registration,
          authHeaders,
          userEmail,
          encryptionPublicKey,
          apiBaseUrl,
          appVersion,
        });
        if (success) {
          await SecureStore.setItemAsync(pushTokenStorageKey, JSON.stringify(registration));
          console.log('[PushNotifications] Device registration active', {
            platform: registration.platform,
            service: registration.service,
            apnsEnvironment: registration.apnsEnvironment ?? null,
            appVersion,
          });
          updateNotificationsEnabled(true);
          pushRegistrationStateRef.current.completedKey = registrationKey;
        } else {
          console.warn('[PushNotifications] Backend registration failed');
          updateNotificationsEnabled(false);
        }
      } catch (error) {
        console.error('[PushNotifications] Setup failed:', error);
        updateNotificationsEnabled(false);
      } finally {
        pushRegistrationStateRef.current.inFlight = false;
      }
    };

    void setupPushNotifications();
  }, [
    accessTokenVersion,
    encryptionKeysRef,
    encryptionKeysStorageKey,
    hasSession,
    getAuthHeaders,
    pushTokenStorageKey,
    apiBaseUrl,
    appVersion,
    onNotificationsEnabledChange,
    updateNotificationsEnabled,
    userEmail,
  ]);

  useEffect(() => {
    if (Platform.OS === 'web') {
      return;
    }

    const initializeNotifications = async () => {
      try {
        const { status: existingStatus } = await Notifications.getPermissionsAsync();
        updateNotificationsEnabled(existingStatus === 'granted');
      } catch (error) {
        console.warn('[notifications] Failed to initialize notification permissions', error);
        updateNotificationsEnabled(false);
      }
    };

    void initializeNotifications();
  }, [updateNotificationsEnabled]);

  useEffect(() => {
    if (Platform.OS === 'web') {
      return;
    }
    const subscription = Notifications.addNotificationReceivedListener(notification => {
      console.log('[PushNotifications] Notification received', {
        requestId: notification.request.identifier,
        title: notification.request.content.title,
        hasImageUrl: typeof notification.request.content.data?.imageUrl === 'string',
        type: notification.request.content.data?.type ?? null,
      });
    });
    return () => subscription.remove();
  }, []);

  return {
    notificationsEnabled,
    setNotificationsEnabled,
  };
}

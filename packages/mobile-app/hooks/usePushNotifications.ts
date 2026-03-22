import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Platform } from 'react-native';

import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';

import {
  type PushRegistration,
  registerDeviceWithBackend as registerDeviceWithBackendWithContext,
  registerForPushNotificationsAsync as registerForPushNotificationsAsyncWithContext,
} from '../notifications/mobilePushRegistration';

type EncryptionKeys = {
  publicKeyBase64: string;
} | null;

type UsePushNotificationsProps = {
  hasSession: boolean;
  userEmail: string | null;
  accessTokenVersion: number;
  accessTokenRef: MutableRefObject<string | null>;
  encryptionKeysRef: MutableRefObject<EncryptionKeys>;
  pushTokenStorageKey: string;
  encryptionKeysStorageKey: string;
  apiBaseUrl: string;
  appVersion: string;
};

export function usePushNotifications(props: UsePushNotificationsProps) {
  const {
    hasSession,
    userEmail,
    accessTokenVersion,
    accessTokenRef,
    encryptionKeysRef,
    pushTokenStorageKey,
    encryptionKeysStorageKey,
    apiBaseUrl,
    appVersion,
  } = props;

  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const pushRegistrationStateRef = useRef<{
    inFlight: boolean;
    completedKey: string | null;
  }>({
    inFlight: false,
    completedKey: null,
  });

  useEffect(() => {
    console.log('[PushNotifications] useEffect triggered', {
      hasSession,
      userEmail: userEmail?.substring(0, 5) + '...',
      accessTokenVersion,
      hasAccessToken: !!accessTokenRef.current,
    });

    if (!hasSession || !userEmail) {
      console.log('[PushNotifications] Skipping - no session or email');
      pushRegistrationStateRef.current.completedKey = null;
      return;
    }

    const registrationKey = `${userEmail}::${Platform.OS}`;
    if (pushRegistrationStateRef.current.inFlight) {
      console.log('[PushNotifications] Skipping - registration already in flight');
      return;
    }
    if (pushRegistrationStateRef.current.completedKey === registrationKey) {
      console.log('[PushNotifications] Skipping - already registered for current session');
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
        const accessToken = accessTokenRef.current;

        if (!accessToken) {
          console.log('[PushNotifications] No access token, skipping registration');
          return;
        }

        const registration = await registerForPushNotificationsAsyncWithContext({
          apiBaseUrl,
          appVersion,
        });
        if (!registration) {
          console.log('[PushNotifications] Could not get push token');
          setNotificationsEnabled(false);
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

        console.log('[PushNotifications] Registering token with backend:', {
          tokenPreview: registration.token.substring(0, 20) + '...',
          platform: registration.platform,
          hasStoredToken: !!storedRegistration,
          storedTokenPreview: storedRegistration?.token?.substring(0, 20),
        });

        const success = await registerDeviceWithBackendWithContext({
          registration,
          accessToken,
          userEmail,
          encryptionPublicKey,
          apiBaseUrl,
          appVersion,
        });
        if (success) {
          await SecureStore.setItemAsync(pushTokenStorageKey, JSON.stringify(registration));
          setNotificationsEnabled(true);
          pushRegistrationStateRef.current.completedKey = registrationKey;
          console.log('[PushNotifications] Successfully registered device');
        } else {
          console.warn('[PushNotifications] Backend registration failed');
          setNotificationsEnabled(true);
        }
      } catch (error) {
        console.error('[PushNotifications] Setup failed:', error);
        setNotificationsEnabled(false);
      } finally {
        pushRegistrationStateRef.current.inFlight = false;
      }
    };

    void setupPushNotifications();
  }, [
    accessTokenRef,
    accessTokenVersion,
    encryptionKeysRef,
    encryptionKeysStorageKey,
    hasSession,
    pushTokenStorageKey,
    apiBaseUrl,
    appVersion,
    userEmail,
  ]);

  useEffect(() => {
    if (Platform.OS === 'web') {
      return;
    }

    const initializeNotifications = async () => {
      try {
        const { status: existingStatus, canAskAgain } = await Notifications.getPermissionsAsync();
        let finalStatus = existingStatus;
        if (existingStatus !== 'granted' && canAskAgain) {
          const { status: requestedStatus } = await Notifications.requestPermissionsAsync();
          finalStatus = requestedStatus;
        }
        setNotificationsEnabled(finalStatus === 'granted');
      } catch (error) {
        console.warn('[notifications] Failed to initialize notification permissions', error);
        setNotificationsEnabled(false);
      }
    };

    void initializeNotifications();
  }, []);

  return {
    notificationsEnabled,
    setNotificationsEnabled,
  };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { deriveECDHPublicKeyBase64 } from '@aglit-ai/public-api-client/mobile-remote-session-client';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';

import {
  type PushRegistration,
  type RegisteredMobileNotificationRecipient,
  registerDeviceWithBackend as registerDeviceWithBackendWithContext,
  registerForPushNotificationsAsync as registerForPushNotificationsAsyncWithContext,
} from '../notifications/mobilePushRegistration';
import {
  preparePersistentNotificationEncryptionIdentity,
  type NotificationEncryptionKeyStore,
} from '../notifications/mobilePushEncryptionIdentity';

type UsePushNotificationsProps = {
  hasSession: boolean;
  remoteAuthBootstrapReady: boolean;
  userEmail: string | null;
  accessTokenVersion: number;
  getAuthHeaders: () => Record<string, string>;
  encryptionPrivateKey: string | null;
  encryptionPublicKey: string | null;
  notificationEncryptionKeyStore?: NotificationEncryptionKeyStore;
  pushTokenStorageKey: string;
  apiBaseUrl: string;
  appVersion: string;
  onNotificationsEnabledChange?: (enabled: boolean) => void;
};

export function usePushNotifications(props: UsePushNotificationsProps) {
  const {
    hasSession,
    remoteAuthBootstrapReady,
    userEmail,
    accessTokenVersion,
    getAuthHeaders,
    encryptionPrivateKey,
    encryptionPublicKey,
    notificationEncryptionKeyStore,
    pushTokenStorageKey,
    apiBaseUrl,
    appVersion,
    onNotificationsEnabledChange,
  } = props;

  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [registeredRecipient, setRegisteredRecipient] =
    useState<RegisteredMobileNotificationRecipient | null>(null);
  const updateNotificationsEnabled = useCallback(
    (enabled: boolean) => {
      setNotificationsEnabled(enabled);
      onNotificationsEnabledChange?.(enabled);
    },
    [onNotificationsEnabledChange]
  );
  const [registrationRetryRevision, setRegistrationRetryRevision] = useState(0);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const pushRegistrationStateRef = useRef<{
    inFlight: boolean;
    pending: boolean;
    completedKey: string | null;
  }>({
    inFlight: false,
    pending: false,
    completedKey: null,
  });
  useEffect(() => {
    if (!hasSession || !userEmail || !remoteAuthBootstrapReady) {
      pushRegistrationStateRef.current.completedKey = null;
      setRegisteredRecipient(null);
      return;
    }

    if (pushRegistrationStateRef.current.inFlight) {
      pushRegistrationStateRef.current.pending = true;
      return;
    }

    const setupPushNotifications = async () => {
      pushRegistrationStateRef.current.inFlight = true;
      try {
        const authHeaders = getAuthHeaders();
        if (Object.keys(authHeaders).length === 0) {
          return;
        }

        const encryptionIdentity = await preparePersistentNotificationEncryptionIdentity({
          privateKeyBase64: encryptionPrivateKey,
          publicKeyBase64: encryptionPublicKey,
          keyStore: notificationEncryptionKeyStore,
          derivePublicKeyBase64: deriveECDHPublicKeyBase64,
        });
        if (!encryptionIdentity.ready) {
          console.warn(
            '[PushNotifications] Refusing registration without a verified notification encryption identity',
            { reason: encryptionIdentity.reason }
          );
          updateNotificationsEnabled(false);
          return;
        }
        const normalizedEncryptionPublicKey = encryptionIdentity.publicKeyBase64;
        if (!notificationEncryptionKeyStore?.setNotificationKeyFingerprint ||
            !await notificationEncryptionKeyStore.setNotificationKeyFingerprint(
              normalizedEncryptionPublicKey
            )) {
          updateNotificationsEnabled(false);
          return;
        }

        const registrationKey = `${userEmail}::${Platform.OS}::${normalizedEncryptionPublicKey}`;
        if (pushRegistrationStateRef.current.completedKey === registrationKey) {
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

        const success = await registerDeviceWithBackendWithContext({
          registration,
          authHeaders,
          userEmail,
          encryptionPublicKey: normalizedEncryptionPublicKey,
          apiBaseUrl,
          appVersion,
        });
        if (success) {
          setRegisteredRecipient(success);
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
        if (pushRegistrationStateRef.current.pending) {
          pushRegistrationStateRef.current.pending = false;
          if (mountedRef.current) {
            setRegistrationRetryRevision(revision => revision + 1);
          }
        }
      }
    };

    void setupPushNotifications();
  }, [
    registrationRetryRevision,
    accessTokenVersion,
    encryptionPrivateKey,
    encryptionPublicKey,
    hasSession,
    getAuthHeaders,
    pushTokenStorageKey,
    apiBaseUrl,
    appVersion,
    onNotificationsEnabledChange,
    notificationEncryptionKeyStore,
    remoteAuthBootstrapReady,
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
    const tokenSubscription = Notifications.addPushTokenListener(() => {
      pushRegistrationStateRef.current.completedKey = null;
      setRegistrationRetryRevision(revision => revision + 1);
    });
    return () => tokenSubscription.remove();
  }, []);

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
    registeredRecipient,
    notificationsEnabled,
    setNotificationsEnabled,
  };
}

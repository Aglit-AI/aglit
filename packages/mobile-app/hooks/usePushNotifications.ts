import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, NativeModules, Platform } from 'react-native';

import { deriveECDHPublicKeyBase64 } from '@aglit-ai/public-api-client/mobile-remote-session-client';
import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';

import {
  type PushRegistration,
  type RegisteredMobileNotificationRecipient,
  logPushDiagnostic,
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
    if (!Device.isDevice || !hasSession || !userEmail || !remoteAuthBootstrapReady) {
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
    // Push registration is physical-device-only. Simulator notification
    // permission lookup can wait indefinitely on Expo's shared async queue,
    // blocking SecureStore and the local-computer registry behind it.
    if (Platform.OS === 'web' || !Device.isDevice || !remoteAuthBootstrapReady) {
      return;
    }

    let revision = 0;
    const checkPermission = async (resumed: boolean) => {
      const current = ++revision;
      try {
        const { status } = await Notifications.getPermissionsAsync();
        if (current !== revision) return;
        updateNotificationsEnabled(status === 'granted');
        if (!resumed) return;
        if (status !== 'granted') {
          pushRegistrationStateRef.current.completedKey = null;
          setRegisteredRecipient(null);
        } else if (!pushRegistrationStateRef.current.completedKey) {
          // Returning from OS Settings does not change the account or push token.
          // Retry incomplete registration only after permission has been granted.
          setRegistrationRetryRevision(value => value + 1);
        }
      } catch (error) {
        if (current !== revision) return;
        console.warn('[notifications] Failed to initialize notification permissions', error);
        updateNotificationsEnabled(false);
      }
    };

    void checkPermission(false);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void checkPermission(true);
      else revision++;
    });
    return () => {
      revision++;
      subscription.remove();
    };
  }, [remoteAuthBootstrapReady, updateNotificationsEnabled]);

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
      const content = notification.request.content;
      console.log('[PushNotifications] Notification received', {
        requestId: notification.request.identifier,
        hasImageUrl: typeof content.data?.imageUrl === 'string',
        type: content.data?.type ?? null,
      });
      if (Platform.OS === 'ios' && content.data?.encryptedPayload) {
        void logPushDiagnostic({ apiBaseUrl, appVersion }, 'foreground_delivery', {
          presentation: content.body === 'Open Aglit to view this notification.'
            ? 'outer_fallback' : content.body?.trim() ? 'content' : 'empty',
          extensionMarker: typeof content.data._aglitVerifiedAccountHash === 'string',
          proofExpected: typeof content.data.imageUrl === 'string',
        });
      }
    });
    return () => subscription.remove();
  }, [apiBaseUrl, appVersion]);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !hasSession) return;
    const native = NativeModules.SharedKeychainModule as
      | {
          readNotificationServiceStages(): Promise<string[]>;
          acknowledgeNotificationServiceStages(stages: string[]): Promise<boolean>;
        }
      | undefined;
    let inFlight = false;
    const drain = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const stages = await native?.readNotificationServiceStages();
        const safe = stages?.filter(stage =>
          /^\d{13}:(started|verified|verification_or_decryption_failed|account_changed|mutable_copy_failed|delivered_unavailable|delivered_content|proof_image_missing|proof_image_handed_off|expired|trust_disabled|proof_structure_invalid|private_key_unavailable|proof_time_invalid|recipient_key_mismatch|trust_record_unavailable|account_mismatch|source_anchor_missing|source_anchor_invalid|signature_invalid|replay_store_failed|replay_store_invalid|replay_duplicate|payload_structure_invalid|decrypt_failed|decrypted_json_invalid|avatar_image_ready|avatar_image_failed|avatar_image_missing|avatar_image_unreadable|avatar_donation_failed|avatar_fallback|avatar_applied)$/.test(stage)
        ).slice(-64);
        if (safe?.length) {
          const delivered = await logPushDiagnostic({ apiBaseUrl, appVersion }, 'notification_service_outcomes',
            { stages: safe });
          if (delivered && stages) await native?.acknowledgeNotificationServiceStages(stages);
        }
      } catch {
        // Diagnostics never affect notification registration or presentation.
      } finally {
        inFlight = false;
      }
    };
    void drain();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void drain();
    });
    return () => subscription.remove();
  }, [apiBaseUrl, appVersion, hasSession]);

  return {
    registeredRecipient,
    notificationsEnabled,
    setNotificationsEnabled,
  };
}

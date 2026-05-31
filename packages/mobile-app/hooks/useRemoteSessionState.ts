import { useCallback, type MutableRefObject } from 'react';

import * as SecureStore from 'expo-secure-store';

import type { RemoteSessionRecord } from '../remote-access/deviceSessionSelection';
import { injectMobileWebViewBridgeRepair } from '../utils/mobileWebViewBridgeRepair';

type SigningKeys = {
  privateKeyBase64: string;
  publicKeyBase64: string;
  algorithm?: 'Ed25519' | 'RSA-SHA256';
} | null;

type EncryptionKeys = {
  privateKeyBase64: string;
  publicKeyBase64: string;
  serverPublicKeyBase64: string;
} | null;

type UseRemoteSessionStateProps = {
  activeRemoteDeviceIdRef: MutableRefObject<string | null>;
  setActiveRemoteDeviceId: (value: string | null) => void;
  remoteSessionByDeviceRef: MutableRefObject<Record<string, RemoteSessionRecord>>;
  setRemoteSessionByDevice: (value: Record<string, RemoteSessionRecord>) => void;
  remoteSessionTokenRef: MutableRefObject<string | null>;
  remoteSessionIdRef: MutableRefObject<string | null>;
  signingKeysRef: MutableRefObject<SigningKeys>;
  encryptionKeysRef: MutableRefObject<EncryptionKeys>;
  derivedAesKeyRef: MutableRefObject<Uint8Array | null>;
  forceNewChallengeRef: MutableRefObject<boolean>;
  setRemoteSessionCookieResetKey: (value: number | ((current: number) => number)) => void;
  setWebViewReloadKey: (value: number | ((current: number) => number)) => void;
  chatWebViewRef?: MutableRefObject<any>;
  sharedKeychainModule?: { deleteEncryptionKey?: () => Promise<boolean> } | null;
  deriveAESKey: (privateKeyBase64: string, serverPublicKeyBase64: string) => Uint8Array;
  remoteSessionMapStorageKey: string;
  activeRemoteDeviceStorageKey: string;
  signingKeysStorageKey: string;
  encryptionKeysStorageKey: string;
  remoteSessionTokenStorageKey: string;
  remoteSessionIdStorageKey: string;
};

type ResetRemoteAccessCredentialsOptions = {
  clearDeviceKeys?: boolean;
};

export function useRemoteSessionState(props: UseRemoteSessionStateProps) {
  const {
    activeRemoteDeviceIdRef,
    setActiveRemoteDeviceId,
    remoteSessionByDeviceRef,
    setRemoteSessionByDevice,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    forceNewChallengeRef,
    setRemoteSessionCookieResetKey,
    setWebViewReloadKey,
    chatWebViewRef,
    sharedKeychainModule,
    deriveAESKey,
    remoteSessionMapStorageKey,
    activeRemoteDeviceStorageKey,
    signingKeysStorageKey,
    encryptionKeysStorageKey,
    remoteSessionTokenStorageKey,
    remoteSessionIdStorageKey,
  } = props;

  const persistRemoteSessionMap = useCallback(
    (nextMap: Record<string, RemoteSessionRecord>) => {
      remoteSessionByDeviceRef.current = nextMap;
      setRemoteSessionByDevice(nextMap);
      void SecureStore.setItemAsync(remoteSessionMapStorageKey, JSON.stringify(nextMap)).catch(
        err => console.warn('[remote-access] Failed to persist session map:', err)
      );
    },
    [remoteSessionByDeviceRef, remoteSessionMapStorageKey, setRemoteSessionByDevice]
  );

  const applyRemoteSessionForDevice = useCallback(
    (deviceId: string | null, options?: { reloadWebView?: boolean }) => {
      const previousActiveDeviceId = activeRemoteDeviceIdRef.current;
      activeRemoteDeviceIdRef.current = deviceId;
      setActiveRemoteDeviceId(deviceId);
      if (deviceId && deviceId.trim().length > 0) {
        void SecureStore.setItemAsync(activeRemoteDeviceStorageKey, deviceId).catch(err =>
          console.warn('[remote-access] Failed to persist active device id:', err)
        );
      } else {
        void SecureStore.deleteItemAsync(activeRemoteDeviceStorageKey).catch(() => {});
      }

      const session = deviceId ? remoteSessionByDeviceRef.current[deviceId] : null;
      const currentEncryptionKeys = encryptionKeysRef.current;
      const sessionServerPublicKey =
        typeof session?.serverPublicKey === 'string' && session.serverPublicKey.trim().length > 0
          ? session.serverPublicKey.trim()
          : null;
      const currentServerPublicKey =
        typeof currentEncryptionKeys?.serverPublicKeyBase64 === 'string' &&
        currentEncryptionKeys.serverPublicKeyBase64.trim().length > 0
          ? currentEncryptionKeys.serverPublicKeyBase64.trim()
          : null;
      const canReuseCurrentServerPublicKey = !deviceId || previousActiveDeviceId === deviceId;
      const usableServerPublicKey =
        sessionServerPublicKey ?? (canReuseCurrentServerPublicKey ? currentServerPublicKey : null);
      if (deviceId && previousActiveDeviceId !== deviceId && !sessionServerPublicKey) {
        derivedAesKeyRef.current = null;
        if (currentEncryptionKeys?.privateKeyBase64) {
          encryptionKeysRef.current = {
            ...currentEncryptionKeys,
            serverPublicKeyBase64: '',
          };
          void SecureStore.setItemAsync(
            encryptionKeysStorageKey,
            JSON.stringify(encryptionKeysRef.current)
          ).catch(() => {});
        }
      }
      if (session?.sessionToken && session.sessionId && usableServerPublicKey) {
        remoteSessionTokenRef.current = session.sessionToken;
        remoteSessionIdRef.current = session.sessionId;
        void SecureStore.setItemAsync(remoteSessionTokenStorageKey, session.sessionToken).catch(
          () => {}
        );
        void SecureStore.setItemAsync(remoteSessionIdStorageKey, session.sessionId).catch(() => {});
      } else {
        remoteSessionTokenRef.current = null;
        remoteSessionIdRef.current = null;
        void SecureStore.deleteItemAsync(remoteSessionTokenStorageKey).catch(() => {});
        void SecureStore.deleteItemAsync(remoteSessionIdStorageKey).catch(() => {});
      }

      const privateKeyBase64 = currentEncryptionKeys?.privateKeyBase64;
      const serverPublicKey = usableServerPublicKey;
      if (serverPublicKey && privateKeyBase64) {
        const shouldPersistUpdatedServerKey =
          currentEncryptionKeys?.serverPublicKeyBase64 !== serverPublicKey;
        if (shouldPersistUpdatedServerKey) {
          encryptionKeysRef.current = {
            ...currentEncryptionKeys,
            serverPublicKeyBase64: serverPublicKey,
          };
        }
        if (shouldPersistUpdatedServerKey || !derivedAesKeyRef.current) {
          try {
            derivedAesKeyRef.current = deriveAESKey(privateKeyBase64, serverPublicKey);
          } catch (error) {
            derivedAesKeyRef.current = null;
            console.warn('[remote-access] Failed to derive AES key for active device:', error);
          }
        }
        if (shouldPersistUpdatedServerKey && encryptionKeysRef.current) {
          void SecureStore.setItemAsync(
            encryptionKeysStorageKey,
            JSON.stringify(encryptionKeysRef.current)
          ).catch(() => {});
        }
      }

      if (options?.reloadWebView === true) {
        setWebViewReloadKey(prev => prev + 1);
      } else {
        injectMobileWebViewBridgeRepair(chatWebViewRef, 'remote-session-device-applied');
      }
    },
    [
      activeRemoteDeviceIdRef,
      activeRemoteDeviceStorageKey,
      deriveAESKey,
      derivedAesKeyRef,
      encryptionKeysRef,
      encryptionKeysStorageKey,
      chatWebViewRef,
      remoteSessionByDeviceRef,
      remoteSessionIdRef,
      remoteSessionIdStorageKey,
      remoteSessionTokenRef,
      remoteSessionTokenStorageKey,
      setActiveRemoteDeviceId,
      setWebViewReloadKey,
    ]
  );

  const syncRemoteSessionMapForActiveDevice = useCallback(
    (
      sessionIdOverride?: string | null,
      sessionTokenOverride?: string | null,
      serverPublicKeyOverride?: string | null
    ) => {
      const deviceId = activeRemoteDeviceIdRef.current;
      if (!deviceId) {
        return false;
      }
      const sessionId = sessionIdOverride ?? remoteSessionIdRef.current;
      const sessionToken = sessionTokenOverride ?? remoteSessionTokenRef.current;
      if (!sessionId || !sessionToken) {
        return false;
      }
      const existing = remoteSessionByDeviceRef.current[deviceId];
      const serverPublicKey =
        serverPublicKeyOverride ??
        encryptionKeysRef.current?.serverPublicKeyBase64 ??
        existing?.serverPublicKey;
      if (
        existing?.sessionId === sessionId &&
        existing?.sessionToken === sessionToken &&
        (existing?.serverPublicKey ?? null) === (serverPublicKey ?? null)
      ) {
        return true;
      }
      const nextMap = {
        ...remoteSessionByDeviceRef.current,
        [deviceId]: {
          sessionId,
          sessionToken,
          serverPublicKey,
        },
      };
      persistRemoteSessionMap(nextMap);
      return true;
    },
    [
      activeRemoteDeviceIdRef,
      encryptionKeysRef,
      persistRemoteSessionMap,
      remoteSessionByDeviceRef,
      remoteSessionIdRef,
      remoteSessionTokenRef,
    ]
  );

  const resetRemoteAccessCredentials = useCallback(
    (reason?: string, options?: ResetRemoteAccessCredentialsOptions) => {
      const shouldClearDeviceKeys =
        options?.clearDeviceKeys === true ||
        reason === 'signing_failed' ||
        reason === 'corrupt_device_keys';
      const hasCredentials =
        !!remoteSessionTokenRef.current ||
        !!remoteSessionIdRef.current ||
        (shouldClearDeviceKeys &&
          (!!signingKeysRef.current ||
            !!encryptionKeysRef.current ||
            !!derivedAesKeyRef.current));

      if (!hasCredentials) {
        return false;
      }
      console.warn('[remote-access] Clearing remote session credentials to re-run 2FA', {
        reason,
        clearDeviceKeys: shouldClearDeviceKeys,
      });
      if (shouldClearDeviceKeys) {
        signingKeysRef.current = null;
        encryptionKeysRef.current = null;
        derivedAesKeyRef.current = null;
      } else {
        const currentEncryptionKeys = encryptionKeysRef.current;
        if (currentEncryptionKeys?.privateKeyBase64) {
          encryptionKeysRef.current = {
            privateKeyBase64: currentEncryptionKeys.privateKeyBase64,
            publicKeyBase64: currentEncryptionKeys.publicKeyBase64,
            serverPublicKeyBase64: '',
          };
        }
        derivedAesKeyRef.current = null;
      }
      remoteSessionTokenRef.current = null;
      remoteSessionIdRef.current = null;
      const activeDeviceId = activeRemoteDeviceIdRef.current;
      if (activeDeviceId && remoteSessionByDeviceRef.current[activeDeviceId]) {
        const nextMap = { ...remoteSessionByDeviceRef.current };
        delete nextMap[activeDeviceId];
        remoteSessionByDeviceRef.current = nextMap;
        setRemoteSessionByDevice(nextMap);
        if (Object.keys(nextMap).length > 0) {
          void SecureStore.setItemAsync(remoteSessionMapStorageKey, JSON.stringify(nextMap)).catch(
            () => {}
          );
        } else {
          void SecureStore.deleteItemAsync(remoteSessionMapStorageKey).catch(() => {});
        }
      }
      forceNewChallengeRef.current = true;
      setRemoteSessionCookieResetKey(prev => prev + 1);
      injectMobileWebViewBridgeRepair(chatWebViewRef, 'remote-access-credentials-reset');
      if (shouldClearDeviceKeys) {
        void SecureStore.deleteItemAsync(signingKeysStorageKey).catch(() => {});
        void SecureStore.deleteItemAsync(encryptionKeysStorageKey).catch(() => {});
        void sharedKeychainModule?.deleteEncryptionKey?.().catch(() => {});
      } else if (encryptionKeysRef.current?.privateKeyBase64) {
        void SecureStore.setItemAsync(
          encryptionKeysStorageKey,
          JSON.stringify(encryptionKeysRef.current)
        ).catch(() => {});
      }
      void SecureStore.deleteItemAsync(remoteSessionTokenStorageKey).catch(() => {});
      void SecureStore.deleteItemAsync(remoteSessionIdStorageKey).catch(() => {});
      return true;
    },
    [
      activeRemoteDeviceIdRef,
      derivedAesKeyRef,
      encryptionKeysRef,
      encryptionKeysStorageKey,
      forceNewChallengeRef,
      remoteSessionByDeviceRef,
      remoteSessionIdRef,
      remoteSessionIdStorageKey,
      remoteSessionMapStorageKey,
      remoteSessionTokenRef,
      remoteSessionTokenStorageKey,
      setRemoteSessionByDevice,
      setRemoteSessionCookieResetKey,
      sharedKeychainModule,
      chatWebViewRef,
      signingKeysRef,
      signingKeysStorageKey,
    ]
  );

  return {
    resetRemoteAccessCredentials,
    persistRemoteSessionMap,
    applyRemoteSessionForDevice,
    syncRemoteSessionMapForActiveDevice,
  };
}

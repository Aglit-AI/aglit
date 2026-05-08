import { useCallback } from 'react';

import * as SecureStore from 'expo-secure-store';

export function useRemoteSessionState(props) {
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
    deriveAESKey,
    remoteSessionMapStorageKey,
    activeRemoteDeviceStorageKey,
    signingKeysStorageKey,
    encryptionKeysStorageKey,
    remoteSessionTokenStorageKey,
    remoteSessionIdStorageKey,
  } = props;
  const persistRemoteSessionMap = useCallback(
    nextMap => {
      remoteSessionByDeviceRef.current = nextMap;
      setRemoteSessionByDevice(nextMap);
      void SecureStore.setItemAsync(remoteSessionMapStorageKey, JSON.stringify(nextMap)).catch(
        err => console.warn('[remote-access] Failed to persist session map:', err)
      );
    },
    [remoteSessionByDeviceRef, remoteSessionMapStorageKey, setRemoteSessionByDevice]
  );
  const applyRemoteSessionForDevice = useCallback(
    (deviceId, options) => {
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
      if (session?.sessionToken && session.sessionId) {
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
      const serverPublicKey = session?.serverPublicKey;
      if (serverPublicKey && encryptionKeysRef.current?.privateKeyBase64) {
        if (encryptionKeysRef.current.serverPublicKeyBase64 !== serverPublicKey) {
          encryptionKeysRef.current = {
            ...encryptionKeysRef.current,
            serverPublicKeyBase64: serverPublicKey,
          };
          derivedAesKeyRef.current = deriveAESKey(
            encryptionKeysRef.current.privateKeyBase64,
            serverPublicKey
          );
          void SecureStore.setItemAsync(
            encryptionKeysStorageKey,
            JSON.stringify(encryptionKeysRef.current)
          ).catch(() => {});
        }
      }
      if (options?.reloadWebView !== false) {
        setWebViewReloadKey(prev => prev + 1);
      }
    },
    [
      activeRemoteDeviceIdRef,
      activeRemoteDeviceStorageKey,
      deriveAESKey,
      derivedAesKeyRef,
      encryptionKeysRef,
      encryptionKeysStorageKey,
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
    (sessionIdOverride, sessionTokenOverride) => {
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
      if (existing?.sessionId === sessionId && existing?.sessionToken === sessionToken) {
        return true;
      }
      const serverPublicKey =
        encryptionKeysRef.current?.serverPublicKeyBase64 ?? existing?.serverPublicKey;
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
    reason => {
      const hasCredentials =
        !!remoteSessionTokenRef.current ||
        !!remoteSessionIdRef.current ||
        !!signingKeysRef.current ||
        !!encryptionKeysRef.current ||
        !!derivedAesKeyRef.current;
      if (!hasCredentials) {
        return false;
      }
      console.warn('[remote-access] Clearing device credentials to re-run 2FA', {
        reason,
      });
      signingKeysRef.current = null;
      encryptionKeysRef.current = null;
      derivedAesKeyRef.current = null;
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
      setWebViewReloadKey(prev => prev + 1);
      void SecureStore.deleteItemAsync(signingKeysStorageKey).catch(() => {});
      void SecureStore.deleteItemAsync(encryptionKeysStorageKey).catch(() => {});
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
      setWebViewReloadKey,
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

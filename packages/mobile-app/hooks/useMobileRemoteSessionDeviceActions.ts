import { Alert } from 'react-native';
import { useCallback } from 'react';

import * as SecureStore from 'expo-secure-store';

export function useMobileRemoteSessionDeviceActions(props: any) {
  const {
    accessTokenRef,
    t,
    logAppEvent,
    setDeletingRemoteDeviceIds,
    apiBaseUrl,
    remoteDevicesRef,
    setRemoteDevices,
    remoteSessionByDeviceRef,
    persistRemoteSessionMap,
    pinnedRemoteDeviceIdRef,
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    loadHomeWidgets,
    setTasks,
    setAvailableHomeReferences,
    setHomeWidgets,
    chatFetchLimit,
    clientInstanceIdRef,
    generateNonce,
    clientInstanceStorageKey,
    getSigningHeaders,
    remoteAccessApiUrl,
    applyChallengeTargetFromPayload,
    encryptionKeysRef,
    remoteSessionTokenRef,
  } = props;

  const deleteRemoteDevice = useCallback(
    async (deviceId: string) => {
      const token = accessTokenRef.current;
      if (!token) {
        Alert.alert(
          t('mobileApp.errors.unableRemoveComputer'),
          t('mobileApp.errors.signInAgainManageDevices')
        );
        return;
      }
      logAppEvent('remote_device_delete_started', { has_device_id: Boolean(deviceId) });

      setDeletingRemoteDeviceIds((prev: Record<string, boolean>) => ({
        ...prev,
        [deviceId]: true,
      }));

      try {
        const bearer = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
        const response = await fetch(
          `${apiBaseUrl}/users/me/devices/${encodeURIComponent(deviceId)}`,
          {
            method: 'DELETE',
            headers: {
              Authorization: bearer,
              'Content-Type': 'application/json',
            },
            credentials: 'include',
          }
        );

        if (!response.ok) {
          const errorPayload = await response.json().catch(() => null);
          throw new Error(errorPayload?.message || t('mobileApp.errors.failedRemoveComputer'));
        }

        const nextDevices = remoteDevicesRef.current.filter(
          (device: any) => device.deviceId !== deviceId
        );
        remoteDevicesRef.current = nextDevices;
        setRemoteDevices(nextDevices);

        const nextSessionMap = { ...remoteSessionByDeviceRef.current };
        if (nextSessionMap[deviceId]) {
          delete nextSessionMap[deviceId];
          persistRemoteSessionMap(nextSessionMap);
        }

        if (pinnedRemoteDeviceIdRef.current === deviceId) {
          pinnedRemoteDeviceIdRef.current = null;
        }

        if (activeRemoteDeviceIdRef.current === deviceId) {
          const fallbackDeviceId = nextDevices[0]?.deviceId ?? null;
          applyRemoteSessionForDevice(fallbackDeviceId);
          if (fallbackDeviceId) {
            void loadAgents();
            void loadChats(chatFetchLimit, { reset: true });
            void loadTasks();
            void loadHomeReferences();
            void loadHomeWidgets();
          } else {
            setTasks([]);
            setAvailableHomeReferences([]);
            setHomeWidgets([]);
          }
        }
        logAppEvent('remote_device_delete_completed', { has_device_id: Boolean(deviceId) });
      } catch (error) {
        console.warn('[remote-access] Failed to delete device:', error);
        logAppEvent('remote_device_delete_failed', {
          has_device_id: Boolean(deviceId),
          reason: error instanceof Error ? error.name : 'unknown',
        });
        Alert.alert(
          t('mobileApp.errors.unableRemoveComputer'),
          error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
        );
      } finally {
        setDeletingRemoteDeviceIds((prev: Record<string, boolean>) => {
          if (!prev[deviceId]) {
            return prev;
          }
          const next = { ...prev };
          delete next[deviceId];
          return next;
        });
      }
    },
    [
      accessTokenRef,
      activeRemoteDeviceIdRef,
      apiBaseUrl,
      applyRemoteSessionForDevice,
      chatFetchLimit,
      loadAgents,
      loadChats,
      loadHomeReferences,
      loadHomeWidgets,
      loadTasks,
      logAppEvent,
      persistRemoteSessionMap,
      pinnedRemoteDeviceIdRef,
      remoteDevicesRef,
      remoteSessionByDeviceRef,
      setAvailableHomeReferences,
      setDeletingRemoteDeviceIds,
      setHomeWidgets,
      setRemoteDevices,
      setTasks,
      t,
    ]
  );

  const tryReuseServerSessionForDevice = useCallback(
    async (deviceId: string): Promise<boolean> => {
      const trimmedDeviceId = deviceId.trim();
      if (!trimmedDeviceId) {
        return false;
      }
      const token = accessTokenRef.current;
      if (!token) {
        return false;
      }

      try {
        const clientInstanceId =
          clientInstanceIdRef.current && clientInstanceIdRef.current.trim().length > 0
            ? clientInstanceIdRef.current.trim()
            : generateNonce();
        if (!clientInstanceIdRef.current) {
          clientInstanceIdRef.current = clientInstanceId;
          void SecureStore.setItemAsync(clientInstanceStorageKey, clientInstanceId).catch(() => {});
        }
        const headers: Record<string, string> = {
          'X-Requested-With': 'XMLHttpRequest',
          'Cache-Control': 'no-cache',
          'X-Aglit-Client-Instance': clientInstanceId,
          Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}`,
          ...getSigningHeaders({}),
        };
        const targetDeviceToken = remoteSessionByDeviceRef.current[trimmedDeviceId]?.sessionToken;
        if (targetDeviceToken) {
          headers['X-Aglit-Remote-Session'] = targetDeviceToken;
        }

        const authUrl = `${remoteAccessApiUrl}/chats/auth?deviceId=${encodeURIComponent(trimmedDeviceId)}`;
        const response = await fetch(authUrl, {
          method: 'GET',
          headers,
        });
        if (!response.ok) {
          return false;
        }

        const payload = await response.json().catch(() => null);
        applyChallengeTargetFromPayload(payload, 'tryReuseServerSessionForDevice');
        const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
        const sessionToken =
          typeof payload?.sessionToken === 'string' ? payload.sessionToken.trim() : '';
        if (!payload?.authenticated || !sessionId || !sessionToken) {
          return false;
        }

        const existing = remoteSessionByDeviceRef.current[trimmedDeviceId];
        const serverPublicKey =
          typeof payload?.serverEncryptionPublicKey === 'string' &&
          payload.serverEncryptionPublicKey.trim().length > 0
            ? payload.serverEncryptionPublicKey.trim()
            : (existing?.serverPublicKey ?? encryptionKeysRef.current?.serverPublicKeyBase64);
        const nextMap: Record<string, any> = {
          ...remoteSessionByDeviceRef.current,
          [trimmedDeviceId]: {
            sessionId,
            sessionToken,
            serverPublicKey,
          },
        };
        persistRemoteSessionMap(nextMap);
        if (remoteSessionTokenRef) {
          pinnedRemoteDeviceIdRef.current = trimmedDeviceId;
        }
        applyRemoteSessionForDevice(trimmedDeviceId);
        return true;
      } catch (error) {
        console.warn('[remote-access] Failed to reuse server session for device', {
          deviceId: trimmedDeviceId,
          error,
        });
        return false;
      }
    },
    [
      accessTokenRef,
      apiBaseUrl,
      applyChallengeTargetFromPayload,
      applyRemoteSessionForDevice,
      clientInstanceIdRef,
      clientInstanceStorageKey,
      encryptionKeysRef,
      generateNonce,
      getSigningHeaders,
      persistRemoteSessionMap,
      pinnedRemoteDeviceIdRef,
      remoteAccessApiUrl,
      remoteSessionByDeviceRef,
      remoteSessionTokenRef,
    ]
  );

  return {
    deleteRemoteDevice,
    tryReuseServerSessionForDevice,
  };
}

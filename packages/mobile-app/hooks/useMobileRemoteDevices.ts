import { useCallback, useEffect, useMemo, useState } from 'react';
import * as SecureStore from 'expo-secure-store';

import {
  hasStoredRemoteSessionForDevice,
  pickPreferredRemoteDesktopDeviceId,
  type RemoteDesktopDevice,
} from '../remote-access/deviceSessionSelection';
import { createMobilePublicApiClient } from '../lib/publicApiClient';

const LAST_KNOWN_REMOTE_DEVICES_STORAGE_KEY = 'aglit_last_known_remote_devices';

export function useMobileRemoteDevices(props: any) {
  const {
    hasSession,
    refreshKey,
    apiBaseUrl,
    buildAuthHeaders,
    activeRemoteDeviceIdRef,
    pinnedRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    encryptionKeysRef,
    persistRemoteSessionMap,
    applyRemoteSessionForDevice,
  } = props;

  const [remoteDevices, setRemoteDevices] = useState<RemoteDesktopDevice[]>([]);
  const [remoteDevicesLoading, setRemoteDevicesLoading] = useState(false);
  const [remoteDevicesError, setRemoteDevicesError] = useState<string | null>(null);
  const publicApiClient = useMemo(() => createMobilePublicApiClient(apiBaseUrl), [apiBaseUrl]);
  const loadStoredRemoteDevices = useCallback(async (): Promise<RemoteDesktopDevice[]> => {
    try {
      const stored = await SecureStore.getItemAsync(LAST_KNOWN_REMOTE_DEVICES_STORAGE_KEY);
      if (!stored) {
        return [];
      }
      const parsed = JSON.parse(stored);
      return Array.isArray(parsed) ? (parsed as RemoteDesktopDevice[]) : [];
    } catch {
      return [];
    }
  }, []);

  const loadRemoteDevices = useCallback(async () => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
    setRemoteDevicesLoading(true);
    setRemoteDevicesError(null);
    try {
      const response = await publicApiClient.request('/users/me/devices', {}, {
        headers: {
          'Content-Type': 'application/json',
          ...buildAuthHeaders(),
        },
      });

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        setRemoteDevicesError(errorPayload?.message || 'Failed to load devices');
        const storedDevices = await loadStoredRemoteDevices();
        setRemoteDevices(current => (current.length > 0 ? current : storedDevices));
        return;
      }

      const payload = await response.json().catch(() => null);
      const fetchedDevices = Array.isArray(payload?.devices)
        ? (payload.devices as RemoteDesktopDevice[])
        : [];
      const storedDevices = await loadStoredRemoteDevices();
      const devices = fetchedDevices.length > 0 ? fetchedDevices : storedDevices;
      setRemoteDevices(devices);
      if (fetchedDevices.length > 0) {
        void SecureStore.setItemAsync(
          LAST_KNOWN_REMOTE_DEVICES_STORAGE_KEY,
          JSON.stringify(fetchedDevices)
        ).catch(() => {});
      }

      const existingActive = activeRemoteDeviceIdRef.current;
      const pinnedDeviceId = pinnedRemoteDeviceIdRef.current;
      const hasExistingActive = existingActive
        ? devices.some(device => device.deviceId === existingActive)
        : false;
      const hasPinnedDevice = pinnedDeviceId
        ? devices.some(device => device.deviceId === pinnedDeviceId)
        : false;
      const existingActiveHasSession = hasStoredRemoteSessionForDevice(
        remoteSessionByDeviceRef.current,
        existingActive
      );
      const preferredDeviceId = pickPreferredRemoteDesktopDeviceId(
        devices,
        remoteSessionByDeviceRef.current,
        pinnedDeviceId ?? null
      );
      const preferredDeviceHasSession = hasStoredRemoteSessionForDevice(
        remoteSessionByDeviceRef.current,
        preferredDeviceId
      );
      const firstAvailableDeviceId = devices[0]?.deviceId ?? null;
      const nextActiveDeviceId = hasPinnedDevice
        ? pinnedDeviceId
        : (preferredDeviceId ??
            (hasExistingActive && (existingActiveHasSession || !preferredDeviceHasSession)
              ? existingActive
              : firstAvailableDeviceId ?? null));

      const legacySessionForNextActiveDevice =
        nextActiveDeviceId &&
        !remoteSessionByDeviceRef.current[nextActiveDeviceId] &&
        remoteSessionTokenRef.current &&
        remoteSessionIdRef.current
          ? {
              sessionId: remoteSessionIdRef.current,
              sessionToken: remoteSessionTokenRef.current,
              ...(encryptionKeysRef.current?.serverPublicKeyBase64
                ? { serverPublicKey: encryptionKeysRef.current.serverPublicKeyBase64 }
                : {}),
            }
          : null;

      if (nextActiveDeviceId && legacySessionForNextActiveDevice) {
        persistRemoteSessionMap({
          ...remoteSessionByDeviceRef.current,
          [nextActiveDeviceId]: legacySessionForNextActiveDevice,
        });
      }

      if (nextActiveDeviceId && nextActiveDeviceId !== activeRemoteDeviceIdRef.current) {
        applyRemoteSessionForDevice(nextActiveDeviceId, { reloadWebView: false });
      }

      if (
        nextActiveDeviceId &&
        !remoteSessionByDeviceRef.current[nextActiveDeviceId] &&
        remoteSessionTokenRef.current &&
        remoteSessionIdRef.current
      ) {
        const nextMap = {
          ...remoteSessionByDeviceRef.current,
          [nextActiveDeviceId]: {
            sessionId: remoteSessionIdRef.current,
            sessionToken: remoteSessionTokenRef.current,
          },
        };
        persistRemoteSessionMap(nextMap);
      }
    } catch (error) {
      console.warn('[remote-access] Failed to load devices:', error);
      setRemoteDevicesError('Failed to load devices');
      const storedDevices = await loadStoredRemoteDevices();
      setRemoteDevices(current => (current.length > 0 ? current : storedDevices));
    } finally {
      setRemoteDevicesLoading(false);
    }
  }, [
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    encryptionKeysRef,
    hasSession,
    loadStoredRemoteDevices,
    persistRemoteSessionMap,
    pinnedRemoteDeviceIdRef,
    publicApiClient,
    remoteSessionByDeviceRef,
    remoteSessionIdRef,
    remoteSessionTokenRef,
  ]);

  useEffect(() => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
    void loadRemoteDevices();
  }, [hasSession, loadRemoteDevices, refreshKey]);

  return {
    remoteDevices,
    setRemoteDevices,
    remoteDevicesLoading,
    remoteDevicesError,
    loadRemoteDevices,
  };
}

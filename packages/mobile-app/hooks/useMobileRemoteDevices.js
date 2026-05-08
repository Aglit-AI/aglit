import { useCallback, useEffect, useMemo, useState } from 'react';

import * as SecureStore from 'expo-secure-store';

import { createMobilePublicApiClient } from '../lib/publicApiClient';
import {
  hasStoredRemoteSessionForDevice,
  pickPreferredRemoteDesktopDeviceId,
} from '../remote-access/deviceSessionSelection';

const LAST_KNOWN_REMOTE_DEVICES_STORAGE_KEY = 'aglit_last_known_remote_devices';
const LIST_REMOTE_DEVICES_ROUTE = '/users/me/devices';
const normalizeDeviceName = (deviceName, deviceId) => {
  const normalizedName = typeof deviceName === 'string' ? deviceName.trim() : '';
  if (normalizedName.length > 0 && normalizedName !== deviceId) {
    return normalizedName;
  }
  return 'Computer';
};
const normalizeRemoteDesktopDevice = device => {
  const deviceId = typeof device?.deviceId === 'string' ? device.deviceId.trim() : '';
  if (!deviceId || deviceId === 'legacy') {
    return null;
  }
  const rawPlatform = device?.platform;
  const platform =
    rawPlatform === 'mac' || rawPlatform === 'win' || rawPlatform === 'linux'
      ? rawPlatform
      : undefined;
  return {
    deviceId,
    deviceName: normalizeDeviceName(device?.deviceName, deviceId),
    platform,
    enabled: device?.enabled !== false,
    shared: device?.shared === true,
    registeredAt: typeof device?.registeredAt === 'string' ? device.registeredAt : undefined,
    lastSeen: typeof device?.lastSeen === 'string' ? device.lastSeen : undefined,
    lastUpdated: typeof device?.lastUpdated === 'string' ? device.lastUpdated : undefined,
  };
};
const normalizeRemoteDesktopDevices = devices =>
  devices.map(normalizeRemoteDesktopDevice).filter(device => Boolean(device));
export function useMobileRemoteDevices(props) {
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
  const [remoteDevices, setRemoteDevices] = useState([]);
  const [remoteDevicesLoading, setRemoteDevicesLoading] = useState(false);
  const [remoteDevicesError, setRemoteDevicesError] = useState(null);
  const publicApiClient = useMemo(
    () =>
      createMobilePublicApiClient(apiBaseUrl, {
        resolveHeaders: () => ({
          'Content-Type': 'application/json',
          ...buildAuthHeaders(),
        }),
      }),
    [apiBaseUrl, buildAuthHeaders]
  );
  const loadStoredRemoteDevices = useCallback(async () => {
    try {
      const stored = await SecureStore.getItemAsync(LAST_KNOWN_REMOTE_DEVICES_STORAGE_KEY);
      if (!stored) {
        return [];
      }
      const parsed = JSON.parse(stored);
      return Array.isArray(parsed) ? normalizeRemoteDesktopDevices(parsed) : [];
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
      const payload = await publicApiClient.invoke(LIST_REMOTE_DEVICES_ROUTE, {});
      const fetchedDevices = Array.isArray(payload?.devices)
        ? normalizeRemoteDesktopDevices(payload.devices)
        : [];
      const storedDevices = await loadStoredRemoteDevices();
      const devices = fetchedDevices.length > 0 ? fetchedDevices : storedDevices;
      const availableDeviceIds = new Set(devices.map(device => device.deviceId));
      setRemoteDevices(devices);
      if (fetchedDevices.length > 0) {
        void SecureStore.setItemAsync(
          LAST_KNOWN_REMOTE_DEVICES_STORAGE_KEY,
          JSON.stringify(fetchedDevices)
        ).catch(() => {});
      }
      const prunedSessionMap = Object.fromEntries(
        Object.entries(remoteSessionByDeviceRef.current).filter(([deviceId]) =>
          availableDeviceIds.has(deviceId)
        )
      );
      if (
        Object.keys(prunedSessionMap).length !==
        Object.keys(remoteSessionByDeviceRef.current).length
      ) {
        persistRemoteSessionMap(prunedSessionMap);
      }
      const existingActive = activeRemoteDeviceIdRef.current;
      const pinnedDeviceId = pinnedRemoteDeviceIdRef.current;
      if (pinnedDeviceId && !availableDeviceIds.has(pinnedDeviceId)) {
        pinnedRemoteDeviceIdRef.current = null;
      }
      const effectivePinnedDeviceId = pinnedRemoteDeviceIdRef.current;
      const hasExistingActive = existingActive
        ? devices.some(device => device.deviceId === existingActive)
        : false;
      const hasPinnedDevice = effectivePinnedDeviceId
        ? devices.some(device => device.deviceId === effectivePinnedDeviceId)
        : false;
      const existingActiveHasSession = hasStoredRemoteSessionForDevice(
        prunedSessionMap,
        existingActive
      );
      const preferredDeviceId = pickPreferredRemoteDesktopDeviceId(
        devices,
        prunedSessionMap,
        effectivePinnedDeviceId ?? null
      );
      const preferredDeviceHasSession = hasStoredRemoteSessionForDevice(
        prunedSessionMap,
        preferredDeviceId
      );
      const firstAvailableDeviceId = devices[0]?.deviceId ?? null;
      const nextActiveDeviceId = hasPinnedDevice
        ? effectivePinnedDeviceId
        : (preferredDeviceId ??
          (hasExistingActive && (existingActiveHasSession || !preferredDeviceHasSession)
            ? existingActive
            : (firstAvailableDeviceId ?? null)));
      const legacySessionForNextActiveDevice =
        nextActiveDeviceId &&
        !prunedSessionMap[nextActiveDeviceId] &&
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
          ...prunedSessionMap,
          [nextActiveDeviceId]: legacySessionForNextActiveDevice,
        });
      }
      if (nextActiveDeviceId !== activeRemoteDeviceIdRef.current) {
        applyRemoteSessionForDevice(nextActiveDeviceId, { reloadWebView: false });
      }
      if (
        nextActiveDeviceId &&
        !prunedSessionMap[nextActiveDeviceId] &&
        remoteSessionTokenRef.current &&
        remoteSessionIdRef.current
      ) {
        const nextMap = {
          ...prunedSessionMap,
          [nextActiveDeviceId]: {
            sessionId: remoteSessionIdRef.current,
            sessionToken: remoteSessionTokenRef.current,
            ...(encryptionKeysRef.current?.serverPublicKeyBase64
              ? { serverPublicKey: encryptionKeysRef.current.serverPublicKeyBase64 }
              : {}),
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

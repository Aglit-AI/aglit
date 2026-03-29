import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  hasStoredRemoteSessionForDevice,
  pickPreferredRemoteDesktopDeviceId,
  type RemoteDesktopDevice,
} from '../remote-access/deviceSessionSelection';
import { createMobilePublicApiClient } from '../lib/publicApiClient';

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
  const publicApiClient = useMemo(
    () => createMobilePublicApiClient(apiBaseUrl, () => buildAuthHeaders()),
    [apiBaseUrl, buildAuthHeaders]
  );

  const loadRemoteDevices = useCallback(async () => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
    setRemoteDevicesLoading(true);
    setRemoteDevicesError(null);
    try {
      const response = await publicApiClient.request('/users/me/devices', {});

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        setRemoteDevicesError(errorPayload?.message || 'Failed to load devices');
        setRemoteDevices([]);
        return;
      }

      const payload = await response.json().catch(() => null);
      const devices = Array.isArray(payload?.devices)
        ? (payload.devices as RemoteDesktopDevice[])
        : [];
      setRemoteDevices(devices);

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
        : hasExistingActive && (existingActiveHasSession || !preferredDeviceHasSession)
          ? existingActive
          : (firstAvailableDeviceId ?? preferredDeviceId ?? null);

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
    } finally {
      setRemoteDevicesLoading(false);
    }
  }, [
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    encryptionKeysRef,
    hasSession,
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

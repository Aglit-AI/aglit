import { useCallback, useState } from 'react';

export function useMobileRemoteDevices(props: any) {
  const {
    hasSession,
    apiBaseUrl,
    accessTokenRef,
    activeRemoteDeviceIdRef,
    pinnedRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    encryptionKeysRef,
    persistRemoteSessionMap,
    applyRemoteSessionForDevice,
    hasStoredRemoteSessionForDevice,
    pickPreferredRemoteDesktopDeviceId,
  } = props;

  const [remoteDevices, setRemoteDevices] = useState<any[]>([]);
  const [remoteDevicesLoading, setRemoteDevicesLoading] = useState(false);
  const [remoteDevicesError, setRemoteDevicesError] = useState<string | null>(null);

  const loadRemoteDevices = useCallback(async () => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
    setRemoteDevicesLoading(true);
    setRemoteDevicesError(null);
    try {
      const token = accessTokenRef.current;
      if (!token) {
        setRemoteDevices([]);
        return;
      }
      const bearer = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      const response = await fetch(`${apiBaseUrl}/users/me/devices`, {
        method: 'GET',
        headers: {
          Authorization: bearer,
          'Content-Type': 'application/json',
        },
        credentials: 'include',
      });

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        setRemoteDevicesError(errorPayload?.message || 'Failed to load devices');
        setRemoteDevices([]);
        return;
      }

      const payload = await response.json().catch(() => null);
      const devices = Array.isArray(payload?.devices) ? payload.devices : [];
      setRemoteDevices(devices);

      const existingActive = activeRemoteDeviceIdRef.current;
      const pinnedDeviceId = pinnedRemoteDeviceIdRef.current;
      const hasExistingActive = existingActive
        ? devices.some((device: any) => device.deviceId === existingActive)
        : false;
      const hasPinnedDevice = pinnedDeviceId
        ? devices.some((device: any) => device.deviceId === pinnedDeviceId)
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
      const nextActiveDeviceId = hasPinnedDevice
        ? pinnedDeviceId
        : hasExistingActive && (existingActiveHasSession || !preferredDeviceHasSession)
          ? existingActive
          : (preferredDeviceId ??
            (pinnedDeviceId ? null : devices.length > 0 ? devices[0].deviceId : null));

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
    accessTokenRef,
    activeRemoteDeviceIdRef,
    apiBaseUrl,
    applyRemoteSessionForDevice,
    encryptionKeysRef,
    hasSession,
    hasStoredRemoteSessionForDevice,
    persistRemoteSessionMap,
    pickPreferredRemoteDesktopDeviceId,
    pinnedRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    remoteSessionIdRef,
    remoteSessionTokenRef,
  ]);

  return {
    remoteDevices,
    setRemoteDevices,
    remoteDevicesLoading,
    remoteDevicesError,
    loadRemoteDevices,
  };
}

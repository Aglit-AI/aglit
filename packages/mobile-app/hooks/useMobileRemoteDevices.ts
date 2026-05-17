import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  PublicApiDeviceListResponse,
  RemoteDesktopDevice as PublicApiRemoteDesktopDevice,
  PublicApiRoutePath,
} from '@aglit-ai/public-api-client';

import {
  hasStoredRemoteSessionForDevice,
  pickPreferredRemoteDesktopDeviceId,
  type RemoteDesktopDevice,
  type RemoteSessionRecord,
} from '../remote-access/deviceSessionSelection';
import { createMobilePublicApiClient } from '../lib/publicApiClient';

const LIST_REMOTE_DEVICES_ROUTE = '/users/me/devices' satisfies PublicApiRoutePath;

const normalizeDeviceName = (deviceName: string | null | undefined, deviceId: string): string => {
  const normalizedName = typeof deviceName === 'string' ? deviceName.trim() : '';
  if (normalizedName.length > 0 && normalizedName !== deviceId) {
    return normalizedName;
  }
  return 'Desktop';
};

const normalizePositiveNumber = (value: unknown): number | undefined => {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const normalizeString = (value: unknown): string | undefined => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.length > 0 ? trimmed : undefined;
};

const normalizeDeviceSpecs = (value: unknown): RemoteDesktopDevice['specs'] => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const specs: NonNullable<RemoteDesktopDevice['specs']> = {
    ...(normalizeString(record.architecture)
      ? { architecture: normalizeString(record.architecture) }
      : {}),
    ...(normalizeString(record.osVersion) ? { osVersion: normalizeString(record.osVersion) } : {}),
    ...(normalizeString(record.cpuModel) ? { cpuModel: normalizeString(record.cpuModel) } : {}),
    ...(normalizePositiveNumber(record.cpuCores)
      ? { cpuCores: normalizePositiveNumber(record.cpuCores) }
      : {}),
    ...(normalizePositiveNumber(record.memoryGb)
      ? { memoryGb: normalizePositiveNumber(record.memoryGb) }
      : {}),
    ...(normalizePositiveNumber(record.storageGb)
      ? { storageGb: normalizePositiveNumber(record.storageGb) }
      : {}),
  };
  return Object.keys(specs).length > 0 ? specs : undefined;
};

const normalizeRemoteDesktopDevice = (
  device: PublicApiRemoteDesktopDevice | RemoteDesktopDevice | null | undefined
): RemoteDesktopDevice | null => {
  const deviceId = typeof device?.deviceId === 'string' ? device.deviceId.trim() : '';
  if (!deviceId || deviceId === 'legacy') {
    return null;
  }
  const rawPlatform = (device as { platform?: unknown } | null | undefined)?.platform;
  const platform =
    rawPlatform === 'mac' || rawPlatform === 'win' || rawPlatform === 'linux'
      ? rawPlatform
      : undefined;

  return {
    deviceId,
    deviceName: normalizeDeviceName(device?.deviceName, deviceId),
    platform,
    enabled: device?.enabled !== false,
    isHealthy:
      typeof (device as { isHealthy?: unknown } | null | undefined)?.isHealthy === 'boolean'
        ? (device as { isHealthy?: boolean }).isHealthy
        : undefined,
    shared: device?.shared === true,
    registrationType:
      device?.registrationType === 'personal' ||
      device?.registrationType === 'shared' ||
      device?.registrationType === 'managed'
        ? device.registrationType
        : device?.shared === true
          ? 'shared'
          : 'personal',
    scopeType:
      device?.scopeType === 'company' ||
      device?.scopeType === 'organization' ||
      device?.scopeType === 'team'
        ? device.scopeType
        : undefined,
    scopeId: typeof device?.scopeId === 'string' ? device.scopeId : undefined,
    companyId: typeof device?.companyId === 'string' ? device.companyId : undefined,
    organizationId: typeof device?.organizationId === 'string' ? device.organizationId : undefined,
    teamId: typeof device?.teamId === 'string' ? device.teamId : undefined,
    tags: Array.isArray(device?.tags)
      ? device.tags.filter((tag): tag is string => typeof tag === 'string')
      : undefined,
    registeredAt: typeof device?.registeredAt === 'string' ? device.registeredAt : undefined,
    lastSeen: typeof device?.lastSeen === 'string' ? device.lastSeen : undefined,
    lastUpdated: typeof device?.lastUpdated === 'string' ? device.lastUpdated : undefined,
    specs: normalizeDeviceSpecs(device?.specs),
  };
};

const normalizeRemoteDesktopDevices = (
  devices: Array<PublicApiRemoteDesktopDevice | RemoteDesktopDevice | null | undefined>
): RemoteDesktopDevice[] =>
  devices
    .map(normalizeRemoteDesktopDevice)
    .filter((device): device is RemoteDesktopDevice => Boolean(device));

export function useMobileRemoteDevices(props: any) {
  const {
    hasSession,
    remoteAuthBootstrapReady = true,
    refreshKey,
    apiBaseUrl,
    buildAuthHeaders,
    refreshAccessTokenSafely,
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
    () =>
      createMobilePublicApiClient(apiBaseUrl, {
        resolveHeaders: () => ({
          'Content-Type': 'application/json',
          ...buildAuthHeaders(),
        }),
      }),
    [apiBaseUrl, buildAuthHeaders]
  );
  const loadRemoteDevices = useCallback(async () => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
    if (!remoteAuthBootstrapReady) {
      return;
    }
    setRemoteDevicesLoading(true);
    setRemoteDevicesError(null);
    try {
      const fetchDevices = () => publicApiClient.invoke(LIST_REMOTE_DEVICES_ROUTE, {});
      let payload: PublicApiDeviceListResponse;
      try {
        payload = (await fetchDevices()) as PublicApiDeviceListResponse;
      } catch (error) {
        const status = (error as { status?: unknown } | null)?.status;
        if ((status === 401 || status === 403) && typeof refreshAccessTokenSafely === 'function') {
          await refreshAccessTokenSafely();
          payload = (await fetchDevices()) as PublicApiDeviceListResponse;
        } else {
          throw error;
        }
      }
      const fetchedDevices = Array.isArray((payload as PublicApiDeviceListResponse | null)?.devices)
        ? normalizeRemoteDesktopDevices((payload as PublicApiDeviceListResponse).devices)
        : [];
      const devices = fetchedDevices;
      const availableDeviceIds = new Set(devices.map(device => device.deviceId));
      setRemoteDevices(devices);

      const prunedSessionMap: Record<string, RemoteSessionRecord> = Object.fromEntries(
        Object.entries(remoteSessionByDeviceRef.current).filter(([deviceId]) =>
          availableDeviceIds.has(deviceId)
        )
      ) as Record<string, RemoteSessionRecord>;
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
      setRemoteDevices([]);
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
    refreshAccessTokenSafely,
    remoteAuthBootstrapReady,
    remoteSessionByDeviceRef,
    remoteSessionIdRef,
    remoteSessionTokenRef,
  ]);

  useEffect(() => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
    if (!remoteAuthBootstrapReady) {
      return;
    }
    void loadRemoteDevices();
  }, [hasSession, loadRemoteDevices, refreshKey, remoteAuthBootstrapReady]);

  return {
    remoteDevices,
    setRemoteDevices,
    remoteDevicesLoading,
    remoteDevicesError,
    loadRemoteDevices,
  };
}

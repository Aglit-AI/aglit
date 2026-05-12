import { useCallback, useEffect, useState } from 'react';

import type { PublicApiDeviceListResponse } from '@aglit-ai/public-api-client';

import { getPublicRemoteDeviceId } from '@/config/api';

const shouldSkipVanityRemoteUserDevicesFetch = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = window.location.hostname.trim().toLowerCase();
  return hostname.endsWith('.aglit.ai') && hostname !== 'app.aglit.ai';
};

type PublicApiClientLike = {
  invoke: (
    path: '/users/me/devices',
    input: Record<string, never>
  ) => Promise<Record<string, unknown> | PublicApiDeviceListResponse | null>;
};

const readTrimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeDeviceName = (value: string): string => value.trim();

const mapUserDeviceNamesById = (
  payload: PublicApiDeviceListResponse | null | undefined
): Record<string, string> => {
  const devices = Array.isArray(payload?.devices) ? payload.devices : [];
  const nextMap: Record<string, string> = {};

  devices.forEach(device => {
    if (!device || typeof device !== 'object') {
      return;
    }
    const deviceId =
      typeof device.deviceId === 'string' ? getPublicRemoteDeviceId(device.deviceId.trim()) : null;
    const deviceName =
      typeof device.deviceName === 'string' ? normalizeDeviceName(device.deviceName) : '';
    if (deviceId && deviceName) {
      nextMap[deviceId] = deviceName;
    }
  });

  return nextMap;
};

const areDeviceNameMapsEqual = (
  left: Record<string, string>,
  right: Record<string, string>
): boolean => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(key => readTrimmedString(left[key]) === readTrimmedString(right[key]))
  );
};

export function useRemoteUserDeviceNames({
  client,
  enabled = true,
}: {
  client: PublicApiClientLike;
  enabled?: boolean;
}): {
  remoteUserDeviceNameById: Record<string, string>;
  refreshRemoteUserDeviceNames: () => Promise<void>;
} {
  const [remoteUserDeviceNameById, setRemoteUserDeviceNameById] = useState<Record<string, string>>(
    {}
  );

  const refreshRemoteUserDeviceNames = useCallback(async () => {
    if (shouldSkipVanityRemoteUserDevicesFetch()) {
      return;
    }
    try {
      const response = (await client.invoke(
        '/users/me/devices',
        {}
      )) as PublicApiDeviceListResponse | null;
      if (!response || response.success !== true) {
        console.info(
          '[useRemoteUserDeviceNames] Skipping device-name map update: invalid response.',
          {
            hasResponse: Boolean(response),
            success: response && typeof response === 'object' ? response.success : undefined,
          }
        );
        return;
      }

      const nextMap = mapUserDeviceNamesById(response);
      console.info('[useRemoteUserDeviceNames] Loaded user devices.', {
        totalDevices: response.totalDevices,
        mappedDeviceIds: Object.keys(nextMap),
        mappedNames: nextMap,
      });
      if (Object.keys(nextMap).length === 0) {
        return;
      }

      setRemoteUserDeviceNameById(prev => (areDeviceNameMapsEqual(prev, nextMap) ? prev : nextMap));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error ?? '');
      if (message.toLowerCase().includes('missing authentication')) {
        return;
      }
      console.warn('[useRemoteUserDeviceNames] Failed to load user devices', error);
    }
  }, [client]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    void refreshRemoteUserDeviceNames();
  }, [enabled, refreshRemoteUserDeviceNames]);

  return {
    remoteUserDeviceNameById,
    refreshRemoteUserDeviceNames,
  };
}

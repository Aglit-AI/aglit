import { useCallback, useEffect, useState } from 'react';

import type { PublicApiDeviceListResponse } from '@aglit-ai/public-api-client';

import { getPublicRemoteDeviceId } from '@/config/api';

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
  loadDevices,
  enabled = true,
}: {
  loadDevices: () => Promise<PublicApiDeviceListResponse | null>;
  enabled?: boolean;
}): {
  remoteUserDeviceNameById: Record<string, string>;
  refreshRemoteUserDeviceNames: (response?: PublicApiDeviceListResponse | null) => Promise<void>;
} {
  const [remoteUserDeviceNameById, setRemoteUserDeviceNameById] = useState<Record<string, string>>(
    {}
  );

  const refreshRemoteUserDeviceNames = useCallback(
    async (snapshot?: PublicApiDeviceListResponse | null) => {
      try {
        // Names are a projection of the authorized roster, not another list request.
        const response = snapshot === undefined ? await loadDevices() : snapshot;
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
        setRemoteUserDeviceNameById(prev => (areDeviceNameMapsEqual(prev, nextMap) ? prev : nextMap));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error ?? '');
        if (message.toLowerCase().includes('missing authentication')) {
          return;
        }
        console.warn('[useRemoteUserDeviceNames] Failed to load user devices', error);
      }
    },
    [loadDevices]
  );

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

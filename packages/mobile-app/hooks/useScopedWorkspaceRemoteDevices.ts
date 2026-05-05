import { useCallback, useEffect, useMemo, useState } from 'react';

import { createMobilePublicApiClient } from '../lib/publicApiClient';
import type { ChatLandingAglitOption } from '../types/mobileApp';
import type { RemoteDesktopDevice } from '../remote-access/deviceSessionSelection';

const toTrimmedString = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const buildScopedWorkspaceQuery = (
  selectedChatLandingAglit: ChatLandingAglitOption | null | undefined
): Record<string, string> | null => {
  if (!selectedChatLandingAglit || selectedChatLandingAglit.kind !== 'reference') {
    return null;
  }

  const teamId = toTrimmedString(selectedChatLandingAglit.teamId);
  const organizationId = toTrimmedString(selectedChatLandingAglit.organizationId);
  const companyId = toTrimmedString(selectedChatLandingAglit.companyId);
  const scopeType =
    selectedChatLandingAglit.scopeType === 'team' ||
    selectedChatLandingAglit.scopeType === 'organization' ||
    selectedChatLandingAglit.scopeType === 'company'
      ? selectedChatLandingAglit.scopeType
      : teamId
        ? 'team'
        : organizationId
          ? 'organization'
          : companyId
            ? 'company'
            : null;
  const scopeId = teamId || organizationId || companyId;

  if (!scopeType || !scopeId) {
    return null;
  }

  return {
    scopeType,
    scopeId,
    ...(companyId ? { companyId } : {}),
    ...(organizationId ? { organizationId } : {}),
    ...(teamId ? { teamId } : {}),
  };
};

export function useScopedWorkspaceRemoteDevices(props: {
  hasSession: boolean;
  apiBaseUrl: string;
  buildAuthHeaders: () => Record<string, string>;
  selectedChatLandingAglit: ChatLandingAglitOption | null | undefined;
}) {
  const { hasSession, apiBaseUrl, buildAuthHeaders, selectedChatLandingAglit } = props;
  const publicApiClient = useMemo(() => createMobilePublicApiClient(apiBaseUrl), [apiBaseUrl]);
  const scopedQuery = useMemo(
    () => buildScopedWorkspaceQuery(selectedChatLandingAglit),
    [selectedChatLandingAglit]
  );
  const [scopedRemoteDevices, setScopedRemoteDevices] = useState<RemoteDesktopDevice[]>([]);
  const [scopedRemoteDevicesLoading, setScopedRemoteDevicesLoading] = useState(false);

  const loadScopedRemoteDevices = useCallback(async () => {
    if (!hasSession || !scopedQuery) {
      setScopedRemoteDevices([]);
      setScopedRemoteDevicesLoading(false);
      return;
    }

    setScopedRemoteDevicesLoading(true);
    try {
      const response = await publicApiClient.request(
        '/users/me/devices/scoped/scope',
        scopedQuery,
        {
          headers: {
            'Content-Type': 'application/json',
            ...buildAuthHeaders(),
          },
        }
      );

      if (!response.ok) {
        setScopedRemoteDevices([]);
        return;
      }

      const payload = await response.json().catch(() => null);
      const devices = Array.isArray(payload?.devices) ? payload.devices : [];
      setScopedRemoteDevices(
        devices
          .map((device: any) => ({
            deviceId: typeof device?.deviceId === 'string' ? device.deviceId.trim() : '',
            deviceName:
              typeof device?.deviceName === 'string' && device.deviceName.trim().length > 0
                ? device.deviceName.trim()
                : 'Shared Desktop',
            enabled: device?.enabled !== false,
            shared: true,
            registeredAt:
              typeof device?.registeredAt === 'string' ? device.registeredAt : undefined,
            lastSeen: typeof device?.lastSeen === 'string' ? device.lastSeen : undefined,
            lastUpdated: typeof device?.lastUpdated === 'string' ? device.lastUpdated : undefined,
          }))
          .filter((device: RemoteDesktopDevice) => device.deviceId.length > 0)
      );
    } catch (error) {
      console.warn('[remote-access] Failed to load scoped workspace devices:', error);
      setScopedRemoteDevices([]);
    } finally {
      setScopedRemoteDevicesLoading(false);
    }
  }, [buildAuthHeaders, hasSession, publicApiClient, scopedQuery]);

  useEffect(() => {
    void loadScopedRemoteDevices();
  }, [loadScopedRemoteDevices]);

  return {
    scopedRemoteDevices,
    scopedRemoteDevicesLoading,
  };
}

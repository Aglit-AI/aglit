import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { useMobileRemoteSelectionStore } from '../stores/mobile-remote-selection-store';
import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';

const LIST_REMOTE_DEVICES_ROUTE = '/users/me/devices' satisfies PublicApiRoutePath;

const normalizeDeviceName = (deviceName: string | null | undefined, deviceId: string): string => {
  const normalizedName = typeof deviceName === 'string' ? deviceName.trim() : '';
  if (normalizedName.length > 0) {
    return normalizedName;
  }
  return deviceId;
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

const getDemoDeviceOrder = (
  device: Pick<RemoteDesktopDevice, 'deviceName' | 'platform'>
): number => {
  const normalizedName = device.deviceName.trim().toLowerCase();
  if (
    normalizedName === 'demo mac' ||
    (normalizedName.startsWith('demo ') && device.platform === 'mac')
  ) {
    return 0;
  }
  if (
    normalizedName === 'demo windows' ||
    (normalizedName.startsWith('demo ') && device.platform === 'win')
  ) {
    return 1;
  }
  if (
    normalizedName === 'demo linux' ||
    (normalizedName.startsWith('demo ') && device.platform === 'linux')
  ) {
    return 2;
  }
  return Number.POSITIVE_INFINITY;
};

const orderDemoDevicesFirst = (devices: RemoteDesktopDevice[]): RemoteDesktopDevice[] =>
  devices
    .map((device, index) => ({ device, index }))
    .sort((left, right) => {
      const leftOrder = getDemoDeviceOrder(left.device);
      const rightOrder = getDemoDeviceOrder(right.device);
      if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }
      return left.index - right.index;
    })
    .map(entry => entry.device);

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

const normalizeAgentEmailBoxes = (value: unknown): RemoteDesktopDevice['agentEmailBoxes'] => {
  const boxes = Array.isArray(value)
    ? value
        .map(entry => {
          if (!entry || typeof entry !== 'object') {
            return null;
          }
          const record = entry as Record<string, unknown>;
          const agentId = normalizeString(record.agentId);
          const actualEmail = normalizeString(record.actualEmail);
          const emailAlias = normalizeString(record.emailAlias);
          if (!agentId && !actualEmail && !emailAlias) {
            return null;
          }
          return {
            ...(agentId ? { agentId } : {}),
            ...(actualEmail ? { actualEmail } : {}),
            ...(emailAlias ? { emailAlias } : {}),
          };
        })
        .filter((entry): entry is NonNullable<RemoteDesktopDevice['agentEmailBoxes']>[number] =>
          Boolean(entry)
        )
    : [];
  return boxes.length > 0 ? boxes : undefined;
};

const normalizeManagedWorkspaces = (value: unknown): RemoteDesktopDevice['managedWorkspaces'] => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const workspaces: NonNullable<RemoteDesktopDevice['managedWorkspaces']> = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const workspaceId = normalizeString(record.workspaceId);
    if (!workspaceId) {
      continue;
    }
    workspaces.push({
      workspaceId,
      ...(normalizeString(record.slug) ? { slug: normalizeString(record.slug) } : {}),
      ...(normalizeString(record.companyId)
        ? { companyId: normalizeString(record.companyId) }
        : {}),
      ...(normalizeString(record.companyName)
        ? { companyName: normalizeString(record.companyName) }
        : {}),
      ...(normalizeString(record.companyLogoUrl)
        ? { companyLogoUrl: normalizeString(record.companyLogoUrl) }
        : {}),
      ...(normalizeString(record.primaryAssistantAgentId)
        ? { primaryAssistantAgentId: normalizeString(record.primaryAssistantAgentId) }
        : {}),
      ...(normalizeString(record.primaryAssistantName)
        ? { primaryAssistantName: normalizeString(record.primaryAssistantName) }
        : {}),
      ...(normalizeString(record.primaryAssistantShortDescription)
        ? {
            primaryAssistantShortDescription: normalizeString(
              record.primaryAssistantShortDescription
            ),
          }
        : {}),
      ...(Array.isArray(record.primaryAssistantExamplePhrases)
        ? {
            primaryAssistantExamplePhrases: record.primaryAssistantExamplePhrases.filter(
              (phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0
            ),
          }
        : {}),
      ...(Array.isArray(record.remoteAccessAllowedEmailPatterns)
        ? {
            remoteAccessAllowedEmailPatterns: record.remoteAccessAllowedEmailPatterns.filter(
              (pattern): pattern is string =>
                typeof pattern === 'string' && pattern.trim().length > 0
            ),
          }
        : {}),
    });
  }
  return workspaces.length > 0 ? workspaces : undefined;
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
    agentEmailBoxes: normalizeAgentEmailBoxes(
      (device as { agentEmailBoxes?: unknown } | null | undefined)?.agentEmailBoxes
    ),
    lastDesktopFrameUrl: normalizeString(
      (device as { lastDesktopFrameUrl?: unknown } | null | undefined)?.lastDesktopFrameUrl
    ),
    lastDesktopFrameUpdatedAt: normalizeString(
      (device as { lastDesktopFrameUpdatedAt?: unknown } | null | undefined)
        ?.lastDesktopFrameUpdatedAt
    ),
    managedWorkspaces: normalizeManagedWorkspaces(
      (device as { managedWorkspaces?: unknown } | null | undefined)?.managedWorkspaces
    ),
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
      ? device.tags.filter((tag: unknown): tag is string => typeof tag === 'string')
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
  orderDemoDevicesFirst(
    devices
      .map(normalizeRemoteDesktopDevice)
      .filter((device): device is RemoteDesktopDevice => Boolean(device))
  );

export function useMobileRemoteDevices(props: any) {
  const {
    hasSession,
    publicAuthReady = true,
    remoteAuthBootstrapReady = true,
    refreshKey,
    apiBaseUrl,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    activeRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    persistRemoteSessionMap,
    applyRemoteSessionForDevice,
  } = props;

  const [remoteDevices, setRemoteDevices] = useState<RemoteDesktopDevice[]>([]);
  const [remoteDevicesLoading, setRemoteDevicesLoading] = useState(false);
  const [remoteDevicesLoaded, setRemoteDevicesLoaded] = useState(false);
  const [remoteDevicesError, setRemoteDevicesError] = useState<string | null>(null);
  const remoteDevicesRequestGenerationRef = useRef(0);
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
    const requestGeneration = ++remoteDevicesRequestGenerationRef.current;
    if (!hasSession) {
      setRemoteDevices([]);
      setRemoteDevicesLoaded(false);
      return;
    }
    if (!publicAuthReady || !remoteAuthBootstrapReady) {
      // Device inventory is user-global and requires public auth. During a
      // partial restore, preserve the scoped session selected from storage and
      // wait for the established auth repair path instead of replacing it with
      // an unauthenticated empty/error result.
      setRemoteDevicesLoading(false);
      setRemoteDevicesError(null);
      return;
    }
    setRemoteDevicesLoading(true);
    setRemoteDevicesLoaded(false);
    setRemoteDevicesError(null);
    try {
      const fetchDevices = () => {
        const authHeaders = buildAuthHeaders();
        if (__DEV__) {
          console.log('[remote-access] loading devices auth state', {
            hasCookieHeader: Boolean(authHeaders.Cookie || authHeaders.cookie),
            hasCsrfHeader: Boolean(authHeaders['X-AGLIT-CSRF'] || authHeaders['x-aglit-csrf']),
            hasAuthorizationHeader: Boolean(authHeaders.Authorization || authHeaders.authorization),
            hasPublicSessionHeader: Boolean(
              authHeaders['x-aglit-public-chat-session'] ||
              authHeaders['X-Aglit-Public-Chat-Session']
            ),
          });
        }
        return publicApiClient.invoke(LIST_REMOTE_DEVICES_ROUTE, {}, { headers: authHeaders });
      };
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
      if (!Array.isArray((payload as PublicApiDeviceListResponse | null)?.devices)) {
        throw new Error('Device inventory response is missing devices');
      }
      const fetchedDevices = normalizeRemoteDesktopDevices(payload.devices);
      if (requestGeneration !== remoteDevicesRequestGenerationRef.current) {
        console.info('[remote-access] Ignoring stale devices response');
        return;
      }
      const devices = fetchedDevices;
      const availableDeviceIds = new Set(devices.map(device => device.deviceId));
      setRemoteDevices(devices);
      setRemoteDevicesLoaded(true);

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

      const selectedDeviceId =
        useMobileRemoteSelectionStore.getState().selectedDeviceId?.trim() || null;
      if (selectedDeviceId && !availableDeviceIds.has(selectedDeviceId)) {
        useMobileRemoteSelectionStore.getState().setSelectedDeviceId(null);
      }
      const effectiveSelectedDeviceId =
        useMobileRemoteSelectionStore.getState().selectedDeviceId?.trim() || null;
      const existingActive = activeRemoteDeviceIdRef.current;
      const hasExistingActive = existingActive
        ? devices.some(device => device.deviceId === existingActive)
        : false;
      const hasSelectedDevice = effectiveSelectedDeviceId
        ? devices.some(device => device.deviceId === effectiveSelectedDeviceId)
        : false;
      const preferredDeviceId = pickPreferredRemoteDesktopDeviceId(
        devices,
        prunedSessionMap,
        effectiveSelectedDeviceId ?? null
      );
      const firstAvailableDeviceId = devices[0]?.deviceId ?? null;
      const nextActiveDeviceId = hasSelectedDevice
        ? effectiveSelectedDeviceId
        : hasExistingActive
          ? existingActive
          : (preferredDeviceId ?? firstAvailableDeviceId ?? null);
      const latestActiveDeviceId = activeRemoteDeviceIdRef.current;
      const latestActiveDeviceIsAvailable = latestActiveDeviceId
        ? availableDeviceIds.has(latestActiveDeviceId)
        : false;
      const resolvedNextActiveDeviceId =
        latestActiveDeviceIsAvailable && latestActiveDeviceId !== existingActive
          ? latestActiveDeviceId
          : nextActiveDeviceId;

      const resolvedActiveDevice = resolvedNextActiveDeviceId
        ? (devices.find(device => device.deviceId === resolvedNextActiveDeviceId) ?? null)
        : null;
      const firstManagedWorkspaceId =
        resolvedActiveDevice?.managedWorkspaces?.[0]?.workspaceId?.trim();
      const currentWorkspaceId =
        useMobileRemoteSelectionStore.getState().selectedWorkspaceId?.trim() || '';
      if (
        firstManagedWorkspaceId &&
        (!currentWorkspaceId ||
          currentWorkspaceId === DEFAULT_CHAT_LANDING_AGLIT_ID ||
          currentWorkspaceId === 'default')
      ) {
        useMobileRemoteSelectionStore.getState().setSelectedWorkspaceId(firstManagedWorkspaceId);
      }

      if (resolvedNextActiveDeviceId !== activeRemoteDeviceIdRef.current) {
        applyRemoteSessionForDevice(resolvedNextActiveDeviceId, null, { reloadWebView: false });
      }
    } catch (error) {
      if (requestGeneration !== remoteDevicesRequestGenerationRef.current) {
        console.info('[remote-access] Ignoring stale devices error');
        return;
      }
      console.warn('[remote-access] Failed to load devices:', error);
      setRemoteDevicesError('Failed to load devices');
      setRemoteDevicesLoaded(false);
      setRemoteDevices([]);
    } finally {
      if (requestGeneration === remoteDevicesRequestGenerationRef.current) {
        setRemoteDevicesLoading(false);
      }
    }
  }, [
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    buildAuthHeaders,
    apiBaseUrl,
    hasSession,
    persistRemoteSessionMap,
    publicApiClient,
    publicAuthReady,
    refreshAccessTokenSafely,
    remoteAuthBootstrapReady,
    remoteSessionByDeviceRef,
  ]);

  useEffect(() => {
    if (!hasSession) {
      setRemoteDevices([]);
      setRemoteDevicesLoaded(false);
      return;
    }
    void loadRemoteDevices();
  }, [hasSession, loadRemoteDevices, refreshKey, remoteAuthBootstrapReady]);

  return {
    remoteDevices,
    setRemoteDevices,
    remoteDevicesLoading,
    remoteDevicesLoaded,
    remoteDevicesError,
    loadRemoteDevices,
  };
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { createDeviceMetadataRefresher } from '@aglit-ai/types/device-metadata-refresh';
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
    ...(typeof record.storageFreeGb === 'number' &&
    Number.isFinite(record.storageFreeGb) &&
    record.storageFreeGb >= 0
      ? { storageFreeGb: record.storageFreeGb }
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
          const employeeId = normalizeString(record.employeeId);
          const actualEmail = normalizeString(record.actualEmail);
          const emailAlias = normalizeString(record.emailAlias);
          if (!employeeId && !actualEmail && !emailAlias) {
            return null;
          }
          return {
            ...(employeeId ? { employeeId } : {}),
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
    publicKeyFingerprint: typeof device?.publicKeyFingerprint === 'string' && /^[a-f0-9]{64}$/.test(device.publicKeyFingerprint)
      ? device.publicKeyFingerprint : undefined,
    employeeId: device && 'employeeId' in device ? normalizeString(device.employeeId) : undefined,
    ...(device?.employeeTeam &&
    typeof device.employeeTeam.id === 'string' &&
    typeof device.employeeTeam.name === 'string' &&
    (device.employeeTeam.role === 'Manager' || device.employeeTeam.role === 'IC')
      ? { employeeTeam: device.employeeTeam }
      : {}),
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
    accountId = null,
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
    onAccountSessionRejected,
  } = props;
  // Read through a ref so a new callback identity never restarts the inventory load.
  const onAccountSessionRejectedRef = useRef<(() => void) | undefined>(onAccountSessionRejected);
  onAccountSessionRejectedRef.current = onAccountSessionRejected;

  const [remoteDevices, setRemoteDevices] = useState<RemoteDesktopDevice[]>([]);
  const [usageCountry, setUsageCountry] = useState<string | null>(null);
  const [remoteDevicesLoading, setRemoteDevicesLoading] = useState(false);
  const [remoteDevicesLoaded, setRemoteDevicesLoaded] = useState(false);
  const [remoteDevicesAccountId, setRemoteDevicesAccountId] = useState<string | null>(null);
  const [remoteDevicesError, setRemoteDevicesError] = useState<string | null>(null);
  const remoteDevicesRequestGenerationRef = useRef(0);
  const verifiedInventoryRef = useRef<{ accountId: string; devices: RemoteDesktopDevice[] } | null>(null);
  const inventoryAccount = hasSession ? accountId : null;
  const canLoadInventory = Boolean(inventoryAccount && publicAuthReady && remoteAuthBootstrapReady);
  const inventoryScope = useRef({ account: inventoryAccount, ready: canLoadInventory, apiBaseUrl, refreshKey });
  if (inventoryScope.current.account !== inventoryAccount || inventoryScope.current.ready !== canLoadInventory ||
      inventoryScope.current.apiBaseUrl !== apiBaseUrl || inventoryScope.current.refreshKey !== refreshKey) {
    if (inventoryScope.current.account !== inventoryAccount || inventoryScope.current.apiBaseUrl !== apiBaseUrl) {
      verifiedInventoryRef.current = null;
    }
    inventoryScope.current = { account: inventoryAccount, ready: canLoadInventory, apiBaseUrl, refreshKey };
    ++remoteDevicesRequestGenerationRef.current;
  }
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
  const refreshRemoteDevices = useCallback(async (requireFresh: boolean) => {
    const scope = inventoryScope.current;
    if (!scope.ready || scope.account !== accountId || scope.apiBaseUrl !== apiBaseUrl) return;
    const requestGeneration = ++remoteDevicesRequestGenerationRef.current;
    const isCurrent = () => scope === inventoryScope.current && requestGeneration === remoteDevicesRequestGenerationRef.current;
    setRemoteDevicesLoading(true);
    if (!accountId || verifiedInventoryRef.current?.accountId !== accountId) {
      verifiedInventoryRef.current = null;
      setRemoteDevicesLoaded(false);
      setRemoteDevicesAccountId(null);
      setRemoteDevices([]);
    }
    setRemoteDevicesError(null);
    let authRejected = false;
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
        return publicApiClient.invoke(LIST_REMOTE_DEVICES_ROUTE, {}, {
          headers: { ...authHeaders, 'X-Aglit-Usage-Country': '1' },
        });
      };
      let payload: PublicApiDeviceListResponse;
      try {
        payload = (await fetchDevices()) as PublicApiDeviceListResponse;
      } catch (error) {
        const status = (error as { status?: unknown } | null)?.status;
        authRejected = status === 401 || status === 403;
        if (authRejected && typeof refreshAccessTokenSafely === 'function') {
          if (!isCurrent()) return;
          verifiedInventoryRef.current = null;
          setRemoteDevicesLoaded(false);
          setRemoteDevicesAccountId(null);
          setRemoteDevices([]);
          await refreshAccessTokenSafely();
          if (!isCurrent()) return;
          payload = (await fetchDevices()) as PublicApiDeviceListResponse;
        } else {
          throw error;
        }
      }
      if (!Array.isArray((payload as PublicApiDeviceListResponse | null)?.devices)) {
        throw new Error('Device inventory response is missing devices');
      }
      let fetchedDevices = normalizeRemoteDesktopDevices(payload.devices);
      // An empty roster hands the whole app over to the phone-local computer.
      // The account roster can come back empty while the team is still being
      // refreshed, so only an empty result confirmed by a second read counts.
      if (fetchedDevices.length === 0) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        if (!isCurrent()) return;
        const confirmation = (await fetchDevices()) as PublicApiDeviceListResponse;
        if (!Array.isArray((confirmation as PublicApiDeviceListResponse | null)?.devices)) {
          throw new Error('Device inventory response is missing devices');
        }
        fetchedDevices = normalizeRemoteDesktopDevices(confirmation.devices);
      }
      if (!isCurrent()) {
        console.info('[remote-access] Ignoring stale devices response');
        return;
      }
      const country = (payload as PublicApiDeviceListResponse & { usageCountry?: unknown }).usageCountry;
      setUsageCountry(typeof country === 'string' && /^[A-Z]{2}$/.test(country) && country !== 'XX' && country !== 'ZZ' ? country : null);
      const devices = fetchedDevices;
      const availableDeviceIds = new Set(devices.map(device => device.deviceId));
      verifiedInventoryRef.current = accountId ? { accountId, devices } : null;
      setRemoteDevices(devices);
      setRemoteDevicesLoaded(true);
      setRemoteDevicesAccountId(accountId);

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

      if (resolvedNextActiveDeviceId !== activeRemoteDeviceIdRef.current) {
        applyRemoteSessionForDevice(resolvedNextActiveDeviceId, null, { reloadWebView: false });
      }
      return devices;
    } catch (error) {
      if (!isCurrent()) {
        console.info('[remote-access] Ignoring stale devices error');
        return;
      }
      console.warn('[remote-access] Failed to load devices:', error);
      const status = (error as { status?: unknown } | null)?.status;
      const verified = verifiedInventoryRef.current;
      if (!authRejected && verified && verified.accountId === accountId &&
          (status === 429 || (typeof status === 'number' && status >= 500 && status < 600) ||
            (status === undefined && error instanceof TypeError && /fetch|network/i.test(error.message)))) {
        return requireFresh ? undefined : verified.devices;
      }
      verifiedInventoryRef.current = null;
      // The account session was still refused after a token refresh. Another
      // retry or device code cannot fix that: hand over to session recovery,
      // which confirms the rejection and then requires a new sign-in.
      if (authRejected && (status === 401 || status === 403)) onAccountSessionRejectedRef.current?.();
      setRemoteDevicesError('Failed to load devices');
      setRemoteDevicesLoaded(false);
      setRemoteDevicesAccountId(null);
      setRemoteDevices([]);
    } finally {
      if (isCurrent()) {
        setRemoteDevicesLoading(false);
      }
    }
  }, [
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    buildAuthHeaders,
    apiBaseUrl,
    hasSession,
    accountId,
    persistRemoteSessionMap,
    publicApiClient,
    publicAuthReady,
    refreshAccessTokenSafely,
    remoteAuthBootstrapReady,
    remoteSessionByDeviceRef,
  ]);
  const inFlightInventory = useRef<{
    scope: typeof inventoryScope.current;
    result: ReturnType<typeof refreshRemoteDevices>;
  } | null>(null);
  const loadRemoteDevices = useCallback((force = false) => {
    const scope = inventoryScope.current;
    if (!scope.ready || scope.account !== inventoryAccount || scope.apiBaseUrl !== apiBaseUrl ||
        scope.refreshKey !== refreshKey) return Promise.resolve(undefined);
    const existing = inFlightInventory.current;
    if (!force && existing?.scope === scope) return existing.result;
    const result = refreshRemoteDevices(force).finally(() => {
      if (inFlightInventory.current?.result === result) inFlightInventory.current = null;
    });
    inFlightInventory.current = { scope, result };
    return result;
  }, [apiBaseUrl, inventoryAccount, refreshKey, refreshRemoteDevices]);
  const readRemoteDevices = useCallback((account: string) => {
    const scope = inventoryScope.current;
    const verified = verifiedInventoryRef.current;
    return scope.ready && scope.account === account && verified?.accountId === account
      ? verified.devices : undefined;
  }, []);

  useEffect(() => {
    if (!hasSession) {
      verifiedInventoryRef.current = null;
      setRemoteDevices([]);
      setRemoteDevicesLoading(false);
      setRemoteDevicesLoaded(false);
      setRemoteDevicesAccountId(null);
      setRemoteDevicesError(null);
      return;
    }
    if (!canLoadInventory) {
      setRemoteDevicesLoading(false);
      return;
    }
    const refresher = createDeviceMetadataRefresher(async () => { await loadRemoteDevices(); });
    const subscription = AppState.addEventListener('change', state =>
      refresher.setActive(state === 'active')
    );
    refresher.setActive(AppState.currentState === 'active');
    return () => {
      subscription.remove();
      refresher.stop();
    };
  }, [hasSession, loadRemoteDevices, refreshKey, canLoadInventory]);

  const hasOwnedInventory = Boolean(inventoryAccount &&
    verifiedInventoryRef.current?.accountId === inventoryAccount && remoteDevicesAccountId === inventoryAccount);
  const emptyInventory = useMemo<RemoteDesktopDevice[]>(() => [], []);
  return {
    usageCountry: hasOwnedInventory ? usageCountry : null,
    remoteDevices: hasOwnedInventory ? remoteDevices : emptyInventory,
    setRemoteDevices,
    remoteDevicesLoading,
    remoteDevicesLoaded: hasOwnedInventory && remoteDevicesLoaded,
    remoteDevicesAccountId: hasOwnedInventory ? remoteDevicesAccountId : null,
    remoteDevicesError,
    loadRemoteDevices,
    readRemoteDevices,
  };
}

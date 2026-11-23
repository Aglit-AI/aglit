import { resolvePublicAccountOrigin } from '../config/publicAccountOrigin';
import { createPublicApiClient, type PublicApiDeviceListResponse } from '@aglit-ai/public-api-client';
import {
  getPublicChatAuthGeneration,
  getRemotePublicApiAuthHeaders,
  getRemoteUserEmail,
  PUBLIC_CHAT_AUTH_CHANGED_EVENT,
} from '../config/api-auth-storage';
import {
  createRemoteDeviceInventoryStore,
  DEVICE_INVENTORY_MAX_AGE_MS,
  DeviceInventorySupersededError,
  type DeviceInventoryLoader,
} from './remoteDeviceInventoryStore';

// Credentials stay private to this closure, never in Zustand state or persistence.
let authFingerprint: string | null = null;
let authEpoch = 0;
const getInventoryScope = (): string => {
  const headers = Object.entries(getRemotePublicApiAuthHeaders()).sort(
    ([a], [b]) => a.localeCompare(b)
  );
  const fingerprint = JSON.stringify([
    typeof window === 'undefined' ? '' : resolvePublicAccountOrigin(window.location.origin),
    getRemoteUserEmail(),
    getPublicChatAuthGeneration(),
    headers,
  ]);
  if (fingerprint !== authFingerprint) {
    authFingerprint = fingerprint;
    authEpoch++;
  }
  return String(authEpoch);
};
// Revision from the account stream's devices_ready/devices_changed notices. Until one
// arrives (older Public API, stream not connected) reads keep the short max age.
let deviceListRevision: number | undefined;
export const remoteDeviceInventoryStore = createRemoteDeviceInventoryStore({
  getScopeKey: getInventoryScope,
  maxAgeMs: () => (deviceListRevision === undefined ? DEVICE_INVENTORY_MAX_AGE_MS : Infinity),
});
export const invalidateRemoteDeviceInventory = () =>
  remoteDeviceInventoryStore.getState().invalidate();
/** A connect replays the current revision; any change since the last one re-reads once. */
export const noteDeviceInventoryRevision = (revision: number) => {
  if (revision === deviceListRevision) return;
  deviceListRevision = revision;
  invalidateRemoteDeviceInventory();
};
const forgetDeviceInventoryRevision = () => {
  deviceListRevision = undefined;
  invalidateRemoteDeviceInventory();
};
export const peekRemoteDeviceInventory = () =>
  remoteDeviceInventoryStore.getState().peek();

const fetchInventory: DeviceInventoryLoader = async () => {
  const client = createPublicApiClient({
    baseUrl: resolvePublicAccountOrigin(window.location.origin),
    credentials: 'include',
    resolveHeaders: getRemotePublicApiAuthHeaders,
  });
  const response = await client.invoke('/users/me/devices', {});
  if (response.success !== true || !Array.isArray(response.devices) ||
      typeof response.totalDevices !== 'number' || !Number.isFinite(response.totalDevices) ||
      !response.devices.every(device => device && typeof device === 'object' &&
        typeof device.deviceId === 'string' && typeof device.deviceName === 'string')) {
    throw new Error('Accessible devices could not be loaded');
  }
  return response as PublicApiDeviceListResponse;
};
export const loadRemoteDeviceInventory = async (
  loader: DeviceInventoryLoader = fetchInventory,
  options: { force?: boolean } = {}
) => {
  try {
    return await remoteDeviceInventoryStore.getState().load(loader, options);
  } catch (error) {
    // Session repair can rotate credentials while the request is running. Retry
    // under the new identity rather than returning a snapshot from the old scope.
    if (!(error instanceof DeviceInventorySupersededError)) throw error;
    return remoteDeviceInventoryStore.getState().load(loader, options);
  }
};
if (typeof window !== 'undefined') {
  const onStorage = (event: StorageEvent) => {
    if (
      event.key === null ||
      /^(aglit\.publicChat\.|aglit\.remoteUser\.)/.test(event.key)
    ) {
      forgetDeviceInventoryRevision();
    }
  };
  window.addEventListener(
    PUBLIC_CHAT_AUTH_CHANGED_EVENT,
    forgetDeviceInventoryRevision
  );
  window.addEventListener('storage', onStorage);
  import.meta.hot?.dispose(() => {
    window.removeEventListener(
      PUBLIC_CHAT_AUTH_CHANGED_EVENT,
      forgetDeviceInventoryRevision
    );
    window.removeEventListener('storage', onStorage);
    invalidateRemoteDeviceInventory();
  });
}

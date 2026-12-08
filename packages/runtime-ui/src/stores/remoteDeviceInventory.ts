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
let deviceListRevision: number | undefined;
const revisionListeners = new Set<() => void>();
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
    deviceListRevision = undefined;
  }
  return String(authEpoch);
};
// Push notices invalidate early; finite active-read freshness also covers missed
// notices, failed revision publication and disconnected or older account streams.
export const remoteDeviceInventoryStore = createRemoteDeviceInventoryStore({
  getScopeKey: getInventoryScope,
  maxAgeMs: () => DEVICE_INVENTORY_MAX_AGE_MS,
});
const employeeRosterStore = createRemoteDeviceInventoryStore({ getScopeKey: getInventoryScope });
export const invalidateRemoteDeviceInventory = () => {
  remoteDeviceInventoryStore.getState().invalidate();
  employeeRosterStore.getState().invalidate();
};
/** Reconnect replays the published revision; changed notices invalidate the snapshot. */
export const noteDeviceInventoryRevision = (revision: number) => {
  getInventoryScope();
  if (revision === deviceListRevision) return;
  deviceListRevision = revision;
  invalidateRemoteDeviceInventory();
  revisionListeners.forEach(listener => listener());
};
export const subscribeToDeviceInventoryRevision = (listener: () => void): (() => void) => {
  revisionListeners.add(listener);
  return () => { revisionListeners.delete(listener); };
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
/** The signed-in account's registered key fingerprint for a computer, used to anchor
 * its identity proof when it enrolls a browser without a code (team 2FA off). */
export const loadRegisteredDeviceFingerprint = async (deviceId: string): Promise<string | null> => {
  try {
    const inventory = await loadRemoteDeviceInventory();
    const device = inventory?.devices.find(entry => entry.deviceId === deviceId &&
      entry.enabled !== false && entry.localOnly !== true);
    const fingerprint = device?.publicKeyFingerprint;
    return typeof fingerprint === "string" && /^[a-f0-9]{64}$/.test(fingerprint) ? fingerprint : null;
  } catch { return null; }
};
export const loadRemoteDeviceInventory = async (
  loader: DeviceInventoryLoader = fetchInventory,
  options: { force?: boolean; view?: 'roster' } = {}
) => {
  const store = options.view === 'roster' ? employeeRosterStore : remoteDeviceInventoryStore;
  try {
    return await store.getState().load(loader, options);
  } catch (error) {
    // Session repair can rotate credentials while the request is running. Retry
    // under the new identity rather than returning a snapshot from the old scope.
    if (!(error instanceof DeviceInventorySupersededError)) throw error;
    return store.getState().load(loader, options);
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

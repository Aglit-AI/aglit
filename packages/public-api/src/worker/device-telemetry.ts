import { isDeviceDirectoryInventory, type DeviceDirectoryEntry } from '@aglit-ai/types/device-registration';
import type { KVNamespace } from '@cloudflare/workers-types';
import type { RegisteredDeviceSpecs, RegisteredDevicePlatform } from './remote-access-device-types';

export type DeviceTelemetry = {
  deviceId: string;
  platform: RegisteredDevicePlatform;
  specs: RegisteredDeviceSpecs;
  attachedDevices?: DeviceDirectoryEntry[];
  lastSeen: string;
};

export const deviceTelemetryKey = (deviceId: string): string =>
  `workspace-device:telemetry:${encodeURIComponent(deviceId)}`;

type SignedOutDeviceIdentity = { deviceId: string; ownerUserId?: string; publicKeyFingerprint?: string };
/** A computer whose Aglit account session ended can no longer send its account
 * heartbeat. It reports that with its own enrolled device key instead, so the
 * owner sees "Signed out" rather than a generic offline. The report carries
 * nothing else, and is bound to this owner and key: re-enrollment starts clean. */
const accountSignedOutKey = (device: SignedOutDeviceIdentity): string | null =>
  device.ownerUserId && device.publicKeyFingerprint
    ? `workspace-device:account-signed-out:${encodeURIComponent(device.deviceId)}:${encodeURIComponent(device.ownerUserId)}:${device.publicKeyFingerprint}`
    : null;
const ACCOUNT_SIGNED_OUT_TTL_SECONDS = 30 * 24 * 60 * 60;
export const isAccountSignedOutReport = (value: unknown): value is { accountSession: 'signed-out' } =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value as object).length === 1 && (value as { accountSession?: unknown }).accountSession === 'signed-out';

/** Signed report time only; it never refreshes lastSeen, so the computer still reads offline. */
export const recordAccountSignedOut = async (
  kv: KVNamespace, device: SignedOutDeviceIdentity, timestamp: string
): Promise<boolean> => {
  const key = accountSignedOutKey(device);
  if (!key || !Number.isFinite(Date.parse(timestamp))) return false;
  await kv.put(key, timestamp, { expirationTtl: ACCOUNT_SIGNED_OUT_TTL_SECONDS });
  return true;
};

/** The signed report time, while no later account heartbeat superseded it. */
export const loadAccountSignedOutAt = async (
  kv: KVNamespace | undefined, device: SignedOutDeviceIdentity, lastSeen: string | undefined
): Promise<string | undefined> => {
  const key = accountSignedOutKey(device);
  if (!kv || !key) return undefined;
  const at = (await kv.get(key, 'text'))?.trim();
  const reported = at ? Date.parse(at) : NaN;
  if (!at || !Number.isFinite(reported)) return undefined;
  const seen = lastSeen ? Date.parse(lastSeen) : NaN;
  return Number.isFinite(seen) && seen >= reported ? undefined : at;
};

// Status only. Never refresh lastSeen or change device authorization.
const disabledKey = (device: SignedOutDeviceIdentity) =>
  device.ownerUserId && device.publicKeyFingerprint
    ? `workspace-device:control-off:${encodeURIComponent(device.deviceId)}:${encodeURIComponent(device.ownerUserId)}:${device.publicKeyFingerprint}`
    : null;

export async function recordControlOff(kv: KVNamespace, device: SignedOutDeviceIdentity, at: string) {
  const key = disabledKey(device);
  if (!key || !Number.isFinite(Date.parse(at))) return false;
  await kv.put(key, at, { expirationTtl: 15 * 60 });
  return true;
}

export async function controlOffSince(kv: KVNamespace | undefined, device: SignedOutDeviceIdentity, lastSeen?: string) {
  const key = disabledKey(device);
  if (!kv || !key) return false;
  const at = Date.parse((await kv.get(key, 'text')) ?? '');
  return Number.isFinite(at) && at > Date.now() - 15 * 60_000 && (!lastSeen || at > Date.parse(lastSeen));
}

const stringFields = [
  'modelName',
  'model',
  'hardwareModel',
  'productName',
  'marketingName',
  'architecture',
  'osVersion',
  'cpuModel',
];
const positiveFields = ['cpuCores', 'memoryGb', 'storageGb'];
const batteryFields = ['available', 'status', 'percentage', 'charging', 'powerSource'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Strict telemetry validation precedes persistence. No identity, scope, owner or
// access settings are accepted from a device report.
export const isDeviceHeartbeat = (
  value: unknown
): value is {
  platform: RegisteredDevicePlatform;
  specs: RegisteredDeviceSpecs;
  attachedDevices?: DeviceDirectoryEntry[];
} => {
  if (!isRecord(value) || Object.keys(value).some(key => !['platform', 'specs', 'attachedDevices'].includes(key)))
    return false;
  if (!['mac', 'win', 'linux'].includes(String(value.platform)) || !isRecord(value.specs))
    return false;
  if ('attachedDevices' in value && !isDeviceDirectoryInventory(value.attachedDevices)) return false;
  const specs = value.specs;
  const allowed = [...stringFields, ...positiveFields, 'storageFreeGb', 'battery'];
  if (Object.keys(specs).some(key => !allowed.includes(key))) return false;
  for (const key of stringFields) {
    if (key in specs && (typeof specs[key] !== 'string' || (specs[key] as string).length > 256))
      return false;
  }
  for (const key of positiveFields) {
    if (
      key in specs &&
      (typeof specs[key] !== 'number' || !Number.isFinite(specs[key]) || specs[key] <= 0)
    )
      return false;
  }
  if ('cpuCores' in specs && !Number.isInteger(specs.cpuCores)) return false;
  if (
    'storageFreeGb' in specs &&
    (typeof specs.storageFreeGb !== 'number' ||
      !Number.isFinite(specs.storageFreeGb) ||
      specs.storageFreeGb < 0 ||
      (typeof specs.storageGb === 'number' && specs.storageFreeGb > specs.storageGb))
  )
    return false;
  if ('battery' in specs) {
    if (
      !isRecord(specs.battery) ||
      Object.keys(specs.battery).some(key => !batteryFields.includes(key))
    )
      return false;
    const battery = specs.battery;
    if ('available' in battery && typeof battery.available !== 'boolean') return false;
    if ('charging' in battery && typeof battery.charging !== 'boolean') return false;
    if ('status' in battery && !['unknown', 'not_supported'].includes(String(battery.status)))
      return false;
    if (
      'percentage' in battery &&
      (typeof battery.percentage !== 'number' ||
        !Number.isFinite(battery.percentage) ||
        battery.percentage < 0 ||
        battery.percentage > 100)
    )
      return false;
    if (
      'powerSource' in battery &&
      (typeof battery.powerSource !== 'string' || battery.powerSource.length > 256)
    )
      return false;
  }
  return true;
};

export const loadDeviceTelemetry = async (
  kv: KVNamespace | undefined,
  deviceId: string
): Promise<DeviceTelemetry | null> => {
  if (!kv) return null;
  const raw = await kv.get(deviceTelemetryKey(deviceId), 'text');
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (
      value.deviceId !== deviceId ||
      typeof value.lastSeen !== 'string' ||
      !Number.isFinite(Date.parse(value.lastSeen)) ||
      !isDeviceHeartbeat({ platform: value.platform, specs: value.specs, ...(value.attachedDevices !== undefined ? {attachedDevices:value.attachedDevices} : {}) })
    )
      return null;
    return value;
  } catch {
    return null;
  }
};

type DeviceMetadata = {
  platform?: RegisteredDevicePlatform;
  specs?: RegisteredDeviceSpecs;
  attachedDevices?: DeviceDirectoryEntry[];
  lastSeen?: string;
  lastUpdated?: string;
};

// Registry metadata remains the fallback. Only a newer observed runtime sample
// replaces telemetry; it never changes code-owned identity or authorization.
export const mergeDeviceTelemetry = <T extends DeviceMetadata>(
  device: T,
  samples: readonly (DeviceMetadata | null | undefined)[]
): T => {
  let result = { ...device };
  let newest = Date.parse(device.lastSeen ?? '') || 0;
  for (const sample of [...samples].sort(
    (a, b) => (Date.parse(a?.lastSeen ?? '') || 0) - (Date.parse(b?.lastSeen ?? '') || 0)
  )) {
    const timestamp = Date.parse(sample?.lastSeen ?? '') || 0;
    if (!sample || !timestamp || timestamp < newest) continue;
    result = {
      ...result,
      ...(sample.platform ? { platform: sample.platform } : {}),
      ...(sample.attachedDevices !== undefined ? {attachedDevices:sample.attachedDevices} : {}),
      ...(sample.specs
        ? {
            specs: {
              ...result.specs,
              ...sample.specs,
              // A failed free-space probe is unknown, not a fresh copy of old data.
              storageFreeGb: sample.specs.storageFreeGb,
            },
          }
        : {}),
      lastSeen: sample.lastSeen,
      lastUpdated: sample.lastUpdated ?? sample.lastSeen,
    };
    newest = timestamp;
  }
  return result;
};

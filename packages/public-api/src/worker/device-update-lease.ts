import type { KVNamespace } from '@cloudflare/workers-types';

const UPDATE_LEASE_MS = 45_000;
const MAX_ANNOUNCEMENT_AGE_MS = 10_000;
const MAX_CLOCK_SKEW_MS = 5_000;

type UpdateDeviceIdentity = {
  deviceId: string;
  ownerUserId?: string;
  publicKeyFingerprint?: string;
};

function updateKey(device: UpdateDeviceIdentity): string | null {
  if (!device.ownerUserId || !device.publicKeyFingerprint) return null;
  return `workspace-device:update:${encodeURIComponent(device.deviceId)}:${encodeURIComponent(device.ownerUserId)}:${device.publicKeyFingerprint}`;
}

/** Only a verified signed heartbeat can create a window. A replay cannot extend it. */
export async function announceDesktopUpdate(
  kv: KVNamespace,
  device: UpdateDeviceIdentity,
  timestamp: string
): Promise<boolean> {
  const key = updateKey(device);
  const signedAt = Date.parse(timestamp);
  const now = Date.now();
  if (!key || !Number.isFinite(signedAt) || signedAt < now - MAX_ANNOUNCEMENT_AGE_MS ||
      signedAt > now + MAX_CLOCK_SKEW_MS) return false;
  const expiresAt = signedAt + UPDATE_LEASE_MS;
  const existingExpiry = Number(await kv.get(key));
  if (!(existingExpiry >= expiresAt && existingExpiry <= now + UPDATE_LEASE_MS + MAX_CLOCK_SKEW_MS)) {
    await kv.put(key, String(expiresAt), { expirationTtl: 60 });
  }
  return true;
}

/** Use only after transient transport failure for an already authorized device. */
export async function desktopUpdatePending(kv: KVNamespace | undefined, device: UpdateDeviceIdentity): Promise<boolean> {
  const key = updateKey(device);
  if (!key || !kv) return false;
  const expiry = Number(await kv.get(key));
  const now = Date.now();
  return expiry > now && expiry <= now + UPDATE_LEASE_MS + MAX_CLOCK_SKEW_MS;
}

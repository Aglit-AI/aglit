// Shared cooldown for devices whose tunnel is down. Re-probing an unreachable
// device every few hundred milliseconds only loads the relay and that device's
// reconnect path; a short, growing pause gives the same answer for free.
// Only transport failures count: a 401/403 still goes through credential repair.
const MIN_COOLDOWN_MS = 3_000;
const MAX_COOLDOWN_MS = 15_000;
const UNREACHABLE = (status: number) => status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 530);

const state = new Map<string, { until: number; cooldown: number }>();
const normalize = (deviceId: string) => deviceId.trim().toLowerCase();

// Live answers from a device (an authenticated response through its tunnel, or
// media on an open stream). The account directory's lastSeen comes from signed
// heartbeats and can lag or stall while the device still answers; a live answer
// in the last LIVE_REACHABLE_MS wins over it in presence labels.
const LIVE_REACHABLE_MS = 2 * 60_000;
const LIVE_EVENT_MIN_INTERVAL_MS = 30_000;
export const DEVICE_REACHABILITY_EVENT = 'aglit:device-reachability';
const reachableAt = new Map<string, number>();
const recoveryEvents = new EventTarget();
export function subscribeToDeviceReachability(deviceId: string, callback: () => void): () => void {
  const key = normalize(deviceId);
  recoveryEvents.addEventListener(key, callback);
  return () => recoveryEvents.removeEventListener(key, callback);
}

const announce = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(DEVICE_REACHABILITY_EVENT));
};

/** Records that the device answered just now. */
export function markDeviceReachable(deviceId: string | null | undefined): void {
  if (!deviceId?.trim()) return;
  const key = normalize(deviceId);
  const now = Date.now();
  const previous = reachableAt.get(key) ?? 0;
  reachableAt.delete(key);
  reachableAt.set(key, now);
  if (reachableAt.size > 256) reachableAt.delete(reachableAt.keys().next().value!);
  const recovered = state.delete(key);
  recoveryEvents.dispatchEvent(new Event(key));
  if (recovered || now - previous >= LIVE_EVENT_MIN_INTERVAL_MS) announce();
}
export function deviceLastReachableAt(deviceId: string | null | undefined): number {
  return deviceId ? reachableAt.get(normalize(deviceId)) ?? 0 : 0;
}

/** True while the device answered within the last two minutes. */
export function isDeviceLiveReachable(deviceId: string | null | undefined): boolean {
  if (!deviceId?.trim()) return false;
  const at = reachableAt.get(normalize(deviceId));
  return at !== undefined && Date.now() - at < LIVE_REACHABLE_MS;
}

export function noteDeviceResponse(deviceId: string | null | undefined, status: number): void {
  if (!deviceId) return;
  const key = normalize(deviceId);
  if (status >= 200 && status < 500 && status !== 408) {
    if (status < 300) markDeviceReachable(deviceId);
    else state.delete(key);
    return;
  }
  if (!UNREACHABLE(status)) return;
  const previous = state.get(key);
  const cooldown = previous ? Math.min(MAX_COOLDOWN_MS, previous.cooldown * 2) : MIN_COOLDOWN_MS;
  state.set(key, { until: Date.now() + cooldown, cooldown });
  if (state.size > 256) state.delete(state.keys().next().value!);
  if (reachableAt.delete(key)) announce();
}

/** Give a recovering device up to one backoff interval to finish a slow read.
 * Successful traffic clears the entry. Old failures do not extend future reads. */
export function recentDeviceBackoffMs(deviceId: string | null | undefined): number {
  const entry = deviceId && state.get(normalize(deviceId));
  return entry && Date.now() - entry.until < 60_000 ? entry.cooldown : 0;
}

/** Milliseconds until the device should be contacted again, or 0. */
export function deviceCooldownRemaining(deviceId: string | null | undefined): number {
  if (!deviceId) return 0;
  const entry = state.get(normalize(deviceId));
  return entry ? Math.max(0, entry.until - Date.now()) : 0;
}

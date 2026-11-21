// Shared cooldown for devices whose tunnel is down. Re-probing an unreachable
// device every few hundred milliseconds only loads the relay and that device's
// reconnect path; a short, growing pause gives the same answer for free.
// Only transport failures count: a 401/403 still goes through credential repair.
const MIN_COOLDOWN_MS = 3_000;
const MAX_COOLDOWN_MS = 15_000;
const UNREACHABLE = (status: number) => status === 502 || status === 504 || (status >= 520 && status <= 530);

const state = new Map<string, { until: number; cooldown: number }>();
const normalize = (deviceId: string) => deviceId.trim().toLowerCase();

export function noteDeviceResponse(deviceId: string | null | undefined, status: number): void {
  if (!deviceId) return;
  const key = normalize(deviceId);
  if (status >= 200 && status < 500 && status !== 408) {
    state.delete(key);
    return;
  }
  if (!UNREACHABLE(status)) return;
  const previous = state.get(key);
  const cooldown = previous ? Math.min(MAX_COOLDOWN_MS, previous.cooldown * 2) : MIN_COOLDOWN_MS;
  state.set(key, { until: Date.now() + cooldown, cooldown });
  if (state.size > 256) state.delete(state.keys().next().value!);
}

/** Milliseconds until the device should be contacted again, or 0. */
export function deviceCooldownRemaining(deviceId: string | null | undefined): number {
  if (!deviceId) return 0;
  const entry = state.get(normalize(deviceId));
  return entry ? Math.max(0, entry.until - Date.now()) : 0;
}

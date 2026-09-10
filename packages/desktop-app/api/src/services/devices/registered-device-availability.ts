import type { RegisteredDeviceConnection } from '@aglit-ai/types/device-registration';

const OBSERVATION_TTL_MS = 30_000;
// Evidence is bound to a registration's exact transport, never its employee or label.
const observations = new Map<string, { connection: string; seenAt: number }>();

export function recordRegisteredDeviceActivity(deviceId: string, connection: RegisteredDeviceConnection): void {
  const now = Date.now();
  for (const [id, observation] of observations) {
    if (now - observation.seenAt >= OBSERVATION_TTL_MS) observations.delete(id);
  }
  observations.set(deviceId, { connection: JSON.stringify(connection), seenAt: now });
}

export function getObservedRegisteredDeviceAvailability(
  deviceId: string,
  connection: RegisteredDeviceConnection
): 'online' | undefined {
  const observation = observations.get(deviceId);
  if (!observation) return undefined;
  if (Date.now() - observation.seenAt >= OBSERVATION_TTL_MS ||
      observation.connection !== JSON.stringify(connection)) {
    observations.delete(deviceId);
    return undefined;
  }
  return 'online';
}

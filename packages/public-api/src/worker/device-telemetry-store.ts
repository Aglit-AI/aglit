import type { DurableObjectNamespace, KVNamespace } from '@cloudflare/workers-types';
import { enrolledComputerIdentity } from './computer-identity';
import { loadDeviceTelemetry, type DeviceTelemetry } from './device-telemetry';

export type DeviceTelemetryStoreEnv = {
  REALTIME_SESSION_STATE?: DurableObjectNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
};
const partition = async (env: DeviceTelemetryStoreEnv, deviceId: string): Promise<string> =>
  `device-telemetry:v1:${(await enrolledComputerIdentity(env, deviceId))?.ownerUserId || deviceId}`;
async function dispatch(env: DeviceTelemetryStoreEnv, partitionKey: string, path: string, body: unknown): Promise<Response | null> {
  const namespace = env.REALTIME_SESSION_STATE;
  if (!namespace) return null;
  const result = await namespace.get(namespace.idFromName(partitionKey)).fetch(`https://telemetry.internal${path}`, {
    method: path === '/telemetry/read' ? 'POST' : 'PUT', body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000) as unknown as import('@cloudflare/workers-types').AbortSignal,
  });
  if (!result.ok) throw new Error(`Device telemetry state unavailable (${result.status})`);
  return result as unknown as Response;
}

/** Input IDs come from the caller's freshly authorized device catalog. */
export async function loadCurrentDeviceTelemetries(env: DeviceTelemetryStoreEnv, deviceIds: readonly string[]): Promise<Map<string, DeviceTelemetry>> {
  const result = new Map<string, DeviceTelemetry>();
  const groups = new Map<string, string[]>();
  const uniqueIds = [...new Set(deviceIds)];
  for (let offset = 0; offset < uniqueIds.length; offset += 20) {
    const batch = uniqueIds.slice(offset, offset + 20);
    const partitions = await Promise.all(batch.map(id => partition(env, id)));
    batch.forEach((id, index) => groups.set(partitions[index], [...(groups.get(partitions[index]) ?? []), id]));
  }
  await Promise.all([...groups].map(async ([partitionKey, ids]) => {
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = ids.slice(offset, offset + 50);
      const response = await dispatch(env, partitionKey, '/telemetry/read', { deviceIds: batch });
      const snapshot = response ? await response.json() as { samples: DeviceTelemetry[]; legacyFallbackHandled?: boolean } : null;
      const samples = snapshot?.samples ?? [];
      for (const sample of samples) {
        if (!batch.includes(sample.deviceId)) throw new Error('Device telemetry scope mismatch');
        result.set(sample.deviceId, sample);
      }
      // Older state instances and unbound environments retain the legacy path.
      // A current instance already resolved missing telemetry inside its owner
      // partition, where repeated callers share the bounded lookup cache.
      if (snapshot?.legacyFallbackHandled !== true) await Promise.all(batch.filter(id => !result.has(id)).map(async id => {
        const legacy = await loadDeviceTelemetry(env.SCOPED_REMOTE_DEVICES, id);
        if (legacy) result.set(id, legacy);
      }));
    }
  }));
  return result;
}

/** The sample's device ID and timestamp are derived from verified signatures. */
export async function writeCurrentDeviceTelemetry(env: DeviceTelemetryStoreEnv, sample: DeviceTelemetry): Promise<boolean> {
  if (!env.REALTIME_SESSION_STATE) return false;
  return Boolean(await dispatch(env, await partition(env, sample.deviceId), '/telemetry/sample', sample));
}

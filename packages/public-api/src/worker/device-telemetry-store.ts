import type { DurableObjectNamespace, KVNamespace } from '@cloudflare/workers-types';
import { enrolledComputerIdentities, enrolledComputerIdentity } from './computer-identity';
import type { DeviceTelemetry } from './device-telemetry';

export type DeviceTelemetryStoreEnv = {
  REALTIME_SESSION_STATE?: DurableObjectNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
};
const partition = async (env: DeviceTelemetryStoreEnv, deviceId: string): Promise<string> =>
  `device-telemetry:v1:${(await enrolledComputerIdentity(env, deviceId))?.ownerUserId || deviceId}`;
async function dispatch(namespace: DurableObjectNamespace, partitionKey: string, path: string, body: unknown): Promise<Response> {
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
  const namespace = env.REALTIME_SESSION_STATE;
  if (!namespace) return result;
  const groups = new Map<string, string[]>();
  const uniqueIds = [...new Set(deviceIds)];
  const identities = await enrolledComputerIdentities(env, uniqueIds);
  uniqueIds.forEach((id, index) => {
    const key = `device-telemetry:v1:${identities[index]?.ownerUserId || id}`;
    groups.set(key, [...(groups.get(key) ?? []), id]);
  });
  await Promise.all([...groups].map(async ([partitionKey, ids]) => {
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = ids.slice(offset, offset + 50);
      const response = await dispatch(namespace, partitionKey, '/telemetry/read', { deviceIds: batch });
      const { samples } = await response.json() as { samples: DeviceTelemetry[] };
      for (const sample of samples) {
        if (!batch.includes(sample.deviceId)) throw new Error('Device telemetry scope mismatch');
        result.set(sample.deviceId, sample);
      }
    }
  }));
  return result;
}

/** The sample's device ID and timestamp are derived from verified signatures. */
export async function writeCurrentDeviceTelemetry(env: DeviceTelemetryStoreEnv, sample: DeviceTelemetry): Promise<boolean> {
  if (!env.REALTIME_SESSION_STATE) return false;
  await dispatch(env.REALTIME_SESSION_STATE, await partition(env, sample.deviceId), '/telemetry/sample', sample);
  return true;
}

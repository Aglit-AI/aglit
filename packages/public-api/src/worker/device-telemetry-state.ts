import type { DurableObjectState, KVNamespace } from '@cloudflare/workers-types';
import { deviceTelemetryKey, isDeviceHeartbeat, loadDeviceTelemetry, type DeviceTelemetry } from './device-telemetry';

const RETENTION_MS = 7 * 86400_000;
const LEGACY_READ_TTL_MS = 60_000;
const LEGACY_READ_LIMIT = 500;
const legacyReads = new WeakMap<DurableObjectState, Map<string, { sample: DeviceTelemetry | null; expiresAt: number }>>();

async function readLegacyTelemetry(ctx: DurableObjectState, kv: KVNamespace | undefined, deviceId: string): Promise<DeviceTelemetry | null> {
  let reads = legacyReads.get(ctx);
  if (!reads) legacyReads.set(ctx, reads = new Map());
  const existing = reads.get(deviceId);
  if (existing && existing.expiresAt > Date.now()) return existing.sample;
  reads.delete(deviceId);
  const sample = await loadDeviceTelemetry(kv, deviceId);
  // Hardware/health metadata only. Remember absent legacy samples as well as
  // present ones; signed live samples always come from the SQL ledger first.
  reads.set(deviceId, { sample, expiresAt: Date.now() + LEGACY_READ_TTL_MS });
  while (reads.size > LEGACY_READ_LIMIT) reads.delete(reads.keys().next().value!);
  return sample;
}

const stableFields = ['modelName', 'model', 'hardwareModel', 'productName', 'marketingName', 'architecture', 'osVersion', 'cpuModel', 'cpuCores', 'memoryGb', 'storageGb'] as const;
const stableSignature = (sample: DeviceTelemetry): string => JSON.stringify([
  sample.platform, ...stableFields.map(key => sample.specs[key] ?? null), sample.attachedDevices ?? null,
]);
const validId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 256;
const isSample = (value: unknown): value is DeviceTelemetry => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as DeviceTelemetry;
  return Object.keys(row).every(key => ['deviceId', 'platform', 'specs', 'attachedDevices', 'lastSeen'].includes(key)) &&
    validId(row.deviceId) && typeof row.lastSeen === 'string' && Number.isFinite(Date.parse(row.lastSeen)) &&
    isDeviceHeartbeat({ platform: row.platform, specs: row.specs, ...(row.attachedDevices !== undefined ? {attachedDevices:row.attachedDevices} : {}) });
};

/** Called only inside the realtime state's serialized private binding request. */
export async function handleDeviceTelemetryState(
  ctx: DurableObjectState,
  env: { SCOPED_REMOTE_DEVICES?: KVNamespace },
  request: Request
): Promise<Response> {
  const pathname = new URL(request.url).pathname;
  if (!((pathname === '/telemetry/read' && request.method === 'POST') ||
        (pathname === '/telemetry/sample' && request.method === 'PUT'))) return new Response(null, { status: 405 });
  let body: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 32_768) return new Response(null, { status: 413 });
    body = JSON.parse(raw);
  } catch { return new Response(null, { status: 400 }); }
  const sample = pathname === '/telemetry/sample' && isSample(body) ? body : null;
  const read = pathname === '/telemetry/read' && body && typeof body === 'object' && !Array.isArray(body)
    ? body as { deviceIds?: unknown } : null;
  const ids = read?.deviceIds;
  if (!sample && !(read && Object.keys(read).length === 1 && Array.isArray(ids) && ids.length <= 50 &&
    ids.every(validId) && new Set(ids).size === ids.length)) return new Response(null, { status: 400 });

  // Validation precedes even schema creation. The primary-key batch read avoids
  // one network invocation per device, and telemetry has no authorization columns.
  const sql = ctx.storage.sql;
  sql.exec('CREATE TABLE IF NOT EXISTS device_telemetry (device_id TEXT PRIMARY KEY, sample TEXT NOT NULL, last_seen INTEGER NOT NULL, stable_signature TEXT NOT NULL)');
  sql.exec('CREATE INDEX IF NOT EXISTS device_telemetry_age ON device_telemetry(last_seen)');
  sql.exec('DELETE FROM device_telemetry WHERE last_seen < ?', Date.now() - RETENTION_MS);
  if (!sample) {
    const deviceIds = ids as string[];
    const rows = deviceIds.length ? sql.exec(`SELECT sample FROM device_telemetry WHERE device_id IN (${deviceIds.map(() => '?').join(',')})`, ...deviceIds).toArray() : [];
    const samples = new Map<string, DeviceTelemetry>(rows.map(row => {
      const sample = JSON.parse(String(row.sample)) as DeviceTelemetry;
      return [sample.deviceId, sample];
    }));
    await Promise.all(deviceIds.filter(id => !samples.has(id)).map(async id => {
      const legacy = await readLegacyTelemetry(ctx, env.SCOPED_REMOTE_DEVICES, id);
      if (legacy) samples.set(id, legacy);
    }));
    return Response.json({ samples: [...samples.values()], legacyFallbackHandled: true });
  }

  legacyReads.get(ctx)?.delete(sample.deviceId);
  const previous = sql.exec('SELECT sample, last_seen, stable_signature FROM device_telemetry WHERE device_id=?', sample.deviceId).toArray()[0];
  // Read legacy data only for the first sample on this private ledger. Existing
  // signed timestamps survive migration, restart and overlapping requests.
  const legacy = !previous ? await loadDeviceTelemetry(env.SCOPED_REMOTE_DEVICES, sample.deviceId) : null;
  const previousTime = previous ? Number(previous.last_seen) : Date.parse(legacy?.lastSeen ?? '') || 0;
  const previousSignature = previous ? String(previous.stable_signature) : legacy ? stableSignature(legacy) : null;
  const previousSample = previous ? JSON.parse(String(previous.sample)) as DeviceTelemetry : legacy;
  const latest = Date.parse(sample.lastSeen) > previousTime
    ? {...sample, ...(sample.attachedDevices === undefined && previousSample?.attachedDevices !== undefined
        ? {attachedDevices:previousSample.attachedDevices} : {})} : legacy;
  if (!latest) return new Response(null, { status: 204 });
  const signature = stableSignature(latest);
  // Preserve durable hardware metadata, but battery/free-space/lastSeen changes
  // update the live SQL sample only. A failed KV write cannot commit its marker.
  if (signature !== previousSignature) {
    if (!env.SCOPED_REMOTE_DEVICES) return new Response(null, { status: 503 });
    await env.SCOPED_REMOTE_DEVICES.put(deviceTelemetryKey(latest.deviceId), JSON.stringify(latest), { expirationTtl: RETENTION_MS / 1000 });
  }
  sql.exec('INSERT INTO device_telemetry (device_id,sample,last_seen,stable_signature) VALUES (?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET sample=excluded.sample,last_seen=excluded.last_seen,stable_signature=excluded.stable_signature', latest.deviceId, JSON.stringify(latest), Date.parse(latest.lastSeen), signature);
  await ctx.storage.setAlarm(Date.now() + RETENTION_MS);
  return new Response(null, { status: 204 });
}

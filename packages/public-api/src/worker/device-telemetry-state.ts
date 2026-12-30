import type { DurableObjectState } from '@cloudflare/workers-types';
import { isDeviceHeartbeat, type DeviceTelemetry } from './device-telemetry';

const RETENTION_MS = 7 * 86400_000;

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
    return Response.json({ samples: rows.map(row => JSON.parse(String(row.sample))) });
  }

  const previous = sql.exec('SELECT sample, last_seen FROM device_telemetry WHERE device_id=?', sample.deviceId).toArray()[0];
  const lastSeen = Date.parse(sample.lastSeen);
  if (previous && lastSeen <= Number(previous.last_seen)) return new Response(null, { status: 204 });
  if (previous && sample.attachedDevices === undefined) {
    const prior = JSON.parse(String(previous.sample)) as DeviceTelemetry;
    if (prior.attachedDevices !== undefined) sample.attachedDevices = prior.attachedDevices;
  }
  // Existing tables require a non-null stable_signature. Leave it empty so
  // rolling back to a writer that mirrors hardware changes forces a refresh.
  sql.exec(`INSERT INTO device_telemetry (device_id,sample,last_seen,stable_signature) VALUES (?,?,?,'')
    ON CONFLICT(device_id) DO UPDATE SET sample=excluded.sample,last_seen=excluded.last_seen,stable_signature=''`,
    sample.deviceId, JSON.stringify(sample), lastSeen);
  await ctx.storage.setAlarm(Date.now() + RETENTION_MS);
  return new Response(null, { status: 204 });
}

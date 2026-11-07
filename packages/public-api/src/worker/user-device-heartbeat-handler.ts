import type { Context } from 'hono';
import type { KVNamespace } from '@cloudflare/workers-types';
import { isDeviceHeartbeat } from './device-telemetry';
import { writeCurrentDeviceTelemetry, type DeviceTelemetryStoreEnv } from './device-telemetry-store';
import type { UserTunnelRecord } from './remote-access-device-types';

type HeartbeatEnv = DeviceTelemetryStoreEnv & { USER_TUNNELS: KVNamespace };

/** Registration and access remain owned by the authenticated enable/disable routes. */
export const handleUserDeviceHeartbeat = async (c: Context): Promise<Response> => {
  const user = c.get('authenticatedUser') as { id?: string } | undefined;
  if (!user?.id) return c.json({ error: 'authentication_required' }, 401);
  let payload: unknown;
  try { payload = await c.req.json(); }
  catch { return c.json({ error: 'invalid_device_telemetry' }, 400); }
  if (!isDeviceHeartbeat(payload)) return c.json({ error: 'invalid_device_telemetry' }, 400);
  const deviceId = c.req.param('deviceId')?.trim().toLowerCase();
  if (!deviceId) return c.json({ error: 'invalid_device_id' }, 400);
  const env = c.env as HeartbeatEnv;
  // IDs grant no access. Reread the owner's current enabled registration on every
  // heartbeat; an old client cannot recreate a disabled or deleted registration.
  const record = await env.USER_TUNNELS.get<UserTunnelRecord>(user.id, {
    type: 'json', cacheTtlBypass: true,
  } as any);
  if (!record?.devices?.some(device => device.deviceId === deviceId && device.enabled === true)) {
    return c.json({ error: 'device_not_registered' }, 404);
  }
  const accepted = await writeCurrentDeviceTelemetry(env, {
    deviceId, platform: payload.platform, specs: payload.specs, ...(payload.attachedDevices !== undefined ? {attachedDevices:payload.attachedDevices} : {}), lastSeen: new Date().toISOString(),
  });
  if (!accepted) return c.json({ error: 'device_telemetry_unavailable' }, 503);
  return c.json({ success: true });
};

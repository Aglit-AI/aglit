import type { Context } from 'hono';
import type { KVNamespace } from '@cloudflare/workers-types';
import { isDeviceHeartbeat } from './device-telemetry';
import { writeCurrentDeviceTelemetry, type DeviceTelemetryStoreEnv } from './device-telemetry-store';
import type { DeviceRegistration, UserTunnelRecord } from './remote-access-device-types';
import { enrolledComputerIdentity, type ComputerIdentityEnv } from './computer-identity';
import { accountTeamDirectory } from './team-access-catalog';

type HeartbeatEnv = DeviceTelemetryStoreEnv & ComputerIdentityEnv & { USER_TUNNELS: KVNamespace };

// Registration places a computer once; deleting its team used to leave it with none. Heartbeats
// re-place a teamless computer in its enrolling account's Personal Team, checked at most every
// half hour per computer in each isolate because the team directory is one object.
const placementChecks = new Map<string, number>();
const PLACEMENT_CHECK_MS = 30 * 60_000;
async function placeTeamlessComputer(env: HeartbeatEnv, user: { id: string; email: string }, device: DeviceRegistration) {
  const key = `${user.id}\n${device.deviceId}`;
  const now = Date.now();
  if (!env.TEAM_ACCESS_STATE || now - (placementChecks.get(key) ?? 0) < PLACEMENT_CHECK_MS) return;
  if (placementChecks.size >= 4096) placementChecks.clear();
  placementChecks.set(key, now);
  try {
    const identity = await enrolledComputerIdentity(env, device.deviceId, { requireEnabled: true });
    if (identity?.ownerUserId !== user.id) return;
    const employees = new Set((device.agentEmailBoxes ?? []).map(box => box.employeeId).filter((id): id is string => !!id));
    const employeeId = device.employeeId ?? (employees.size === 1 ? [...employees][0] : undefined);
    await accountTeamDirectory(env, { action: 'place_unassigned', actor: { userId: user.id, email: user.email },
      device: { deviceId: device.deviceId, deviceName: device.deviceName || device.deviceId, ...(employeeId ? { employeeId } : {}) } });
  } catch (error) {
    placementChecks.delete(key);
    console.warn('[UserDeviceHeartbeat] Team placement check failed', { deviceId: device.deviceId, error: error instanceof Error ? error.message : String(error) });
  }
}

/** Registration and access remain owned by the authenticated enable/disable routes. */
export const handleUserDeviceHeartbeat = async (c: Context): Promise<Response> => {
  const user = c.get('authenticatedUser') as { id?: string; email?: string } | undefined;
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
  const registration = record?.devices?.find(device => device.deviceId === deviceId && device.enabled === true);
  if (!registration) {
    return c.json({ error: 'device_not_registered' }, 404);
  }
  const accepted = await writeCurrentDeviceTelemetry(env, {
    deviceId, platform: payload.platform, specs: payload.specs, ...(payload.attachedDevices !== undefined ? {attachedDevices:payload.attachedDevices} : {}), lastSeen: new Date().toISOString(),
  });
  if (!accepted) return c.json({ error: 'device_telemetry_unavailable' }, 503);
  if (user.email) await placeTeamlessComputer(env, { id: user.id, email: user.email }, registration);
  return c.json({ success: true });
};

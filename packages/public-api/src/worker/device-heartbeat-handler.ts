import type { Context } from 'hono';
import type { RemoteAccessApiVariables } from './remote-access-api-worker';
import { deviceTelemetryKey, isDeviceHeartbeat, loadDeviceTelemetry } from './device-telemetry';
import { writeCurrentDeviceTelemetry, type DeviceTelemetryStoreEnv } from './device-telemetry-store';

export const handleDeviceHeartbeat = async (
  c: Context<{
    Bindings: DeviceTelemetryStoreEnv;
    Variables: RemoteAccessApiVariables;
  }>
): Promise<Response> => {
  // Only the consolidated signature boundary can install this principal.
  const auth = c.get('managedDeviceAuth');
  if (!auth?.ok) return c.json({ error: 'device_signature_required' }, 401);
  let payload: unknown;
  try {
    payload = JSON.parse(c.get('managedDeviceRawBody') ?? '');
  } catch {
    return c.json({ error: 'invalid_device_telemetry' }, 400);
  }
  if (!isDeviceHeartbeat(payload)) return c.json({ error: 'invalid_device_telemetry' }, 400);
  const kv = c.env.SCOPED_REMOTE_DEVICES;
  if (!kv) return c.json({ error: 'device_telemetry_unavailable' }, 503);
  // Signed sample time, not arrival time: replay never refreshes lastSeen.
  const lastSeen = c.req.header('x-aglit-request-timestamp')!;
  if (await writeCurrentDeviceTelemetry(c.env, { deviceId: auth.deviceId, platform: payload.platform, specs: payload.specs, ...(payload.attachedDevices !== undefined ? {attachedDevices:payload.attachedDevices} : {}), lastSeen })) {
    return c.json({ success: true });
  }
  // Compatibility for environments without the existing private state binding.
  const existing = await loadDeviceTelemetry(kv, auth.deviceId);
  if (!existing || Date.parse(lastSeen) > Date.parse(existing.lastSeen)) {
    await kv.put(
      deviceTelemetryKey(auth.deviceId),
      JSON.stringify({
        deviceId: auth.deviceId,
        platform: payload.platform,
        specs: payload.specs,
        ...(payload.attachedDevices !== undefined ? {attachedDevices:payload.attachedDevices} : existing?.attachedDevices !== undefined ? {attachedDevices:existing.attachedDevices} : {}),
        lastSeen,
      })
    );
  }
  return c.json({ success: true });
};

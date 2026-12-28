import type { Context } from 'hono';
import type { RemoteAccessApiVariables } from './remote-access-api-worker';
import { recordControlOff, deviceTelemetryKey, isAccountSignedOutReport, isDeviceHeartbeat, loadDeviceTelemetry, recordAccountSignedOut } from './device-telemetry';
import { announceDesktopUpdate } from './device-update-lease';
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
  const kv = c.env.SCOPED_REMOTE_DEVICES;
  if (payload && typeof payload === 'object' && !Array.isArray(payload) &&
      Object.keys(payload).length === 1 && 'runtimeStatus' in payload &&
      payload.runtimeStatus === 'desktop_updating') {
    if (!kv) return c.json({ error: 'device_update_status_unavailable' }, 503);
    try {
      if (!await announceDesktopUpdate(kv, auth, c.req.header('x-aglit-request-timestamp') ?? '')) {
        return c.json({ error: 'invalid_device_update_announcement' }, 400);
      }
      return c.json({ success: true });
    } catch {
      return c.json({ error: 'device_update_status_unavailable' }, 503);
    }
  }
  if (payload && typeof payload === 'object' && !Array.isArray(payload) &&
      Object.keys(payload).length === 1 && 'runtimeStatus' in payload &&
      payload.runtimeStatus === 'remote_control_disabled') {
    if (!kv) return c.json({ error: 'device_telemetry_unavailable' }, 503);
    if (!await recordControlOff(kv, auth, c.req.header('x-aglit-request-timestamp') ?? ''))
      return c.json({ error: 'invalid_control_status' }, 400);
    return c.json({ success: true });
  }
  if (isAccountSignedOutReport(payload)) {
    if (!kv) return c.json({ error: 'device_telemetry_unavailable' }, 503);
    if (!await recordAccountSignedOut(kv, auth, c.req.header('x-aglit-request-timestamp') ?? ''))
      return c.json({ error: 'invalid_account_session_report' }, 400);
    return c.json({ success: true });
  }
  if (!isDeviceHeartbeat(payload)) return c.json({ error: 'invalid_device_telemetry' }, 400);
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

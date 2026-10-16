import fs from 'fs';

/** Development routing only; request authorization remains the normal signed boundary. */
export function resolveDevelopmentSquadRoutingDeviceId(userDataPath: string): string | null {
  if (process.env.AGLIT_RUNTIME_MODE !== 'development' || !process.env.AGLIT_DEV_SQUAD_CONFIG) return null;
  const { resolveDevManagedDeviceId } = require('../../../../scripts/dev-managed-device');
  const deviceId = resolveDevManagedDeviceId(userDataPath);
  if (!deviceId) throw new Error('Development Squad routing requires a unique installed key registry match');
  const config = JSON.parse(fs.readFileSync(process.env.AGLIT_DEV_SQUAD_CONFIG, 'utf8'));
  const matches = Array.isArray(config.devices) ? config.devices.filter((entry: { deviceId?: string }) => entry.deviceId === deviceId) : [];
  if (matches.length !== 1) throw new Error('Development Squad routing requires one matching device target');
  const origin = new URL(matches[0].origin);
  const port = Number(process.env.REMOTE_ACCESS_SERVER_PORT);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash || !Number.isInteger(port) || port < 55217 || origin.port !== String(port)) {
    throw new Error('Development Squad routing requires its isolated loopback remote listener');
  }
  return deviceId;
}

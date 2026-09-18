import type { RegisteredDeviceConnection } from '@aglit-ai/types/device-registration';

const STALE_CONNECTION_MS = 10 * 60_000;
const frames = new Map<
  string,
  { connection: string; width: number; height: number; observedAt: number }
>();

export function getRegisteredDeviceFrameSize(
  deviceId: string,
  connection: RegisteredDeviceConnection
) {
  const size = frames.get(deviceId);
  if (!size) return undefined;
  if (size.connection !== JSON.stringify(connection)) {
    frames.delete(deviceId);
    return undefined;
  }
  // Live H.264 can pause briefly during WebRTC reconnects. Expiring geometry
  // after 30s made phone taps fail while the picture was still on screen.
  return { width: size.width, height: size.height };
}

export function recordRegisteredDeviceFrameSize(
  deviceId: string,
  connection: RegisteredDeviceConnection,
  size: { width: number; height: number }
): void {
  if (
    !Number.isInteger(size.width) ||
    !Number.isInteger(size.height) ||
    size.width < 1 ||
    size.height < 1 ||
    size.width > 8192 ||
    size.height > 8192
  ) {
    throw new Error('Invalid registered device geometry');
  }
  const now = Date.now();
  for (const [id, frame] of frames) {
    if (now - frame.observedAt >= STALE_CONNECTION_MS) frames.delete(id);
  }
  frames.set(deviceId, { connection: JSON.stringify(connection), ...size, observedAt: now });
}

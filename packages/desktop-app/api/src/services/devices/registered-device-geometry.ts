import type { RegisteredDeviceConnection } from '@aglit-ai/types/device-registration';

const MAX_AGE_MS = 30_000;
const frames = new Map<string, { connection: string; width: number; height: number; observedAt: number }>();

export function getRegisteredDeviceFrameSize(deviceId: string, connection: RegisteredDeviceConnection) {
  const size = frames.get(deviceId);
  if (!size) return undefined;
  if (Date.now() - size.observedAt >= MAX_AGE_MS || size.connection !== JSON.stringify(connection)) {
    frames.delete(deviceId);
    return undefined;
  }
  return { width: size.width, height: size.height };
}

export function recordRegisteredDeviceFrameSize(
  deviceId: string, connection: RegisteredDeviceConnection, size: { width: number; height: number }
): void {
  if (!Number.isInteger(size.width) || !Number.isInteger(size.height) ||
      size.width < 1 || size.height < 1 || size.width > 8192 || size.height > 8192) {
    throw new Error('Invalid registered device geometry');
  }
  const now = Date.now();
  for (const [id, frame] of frames) {
    if (now - frame.observedAt >= MAX_AGE_MS) frames.delete(id);
  }
  frames.set(deviceId, { connection: JSON.stringify(connection), ...size, observedAt: now });
}

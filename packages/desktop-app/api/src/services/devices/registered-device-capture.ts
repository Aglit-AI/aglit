import type { RegisteredDeviceConnection } from '../../../../../public-api/src/worker/registered-device-catalog';
import { IphoneTool } from '../tool/first-party-providers/iphone/tools/iphone-tool';
import { AndroidTool } from '../tool/first-party-providers/android/tools/android-tool';

// Coalesce concurrent viewers of the same exact native registration. Do not keep
// a polling process or capture a second frame while native capture is in flight.
const pendingFrames = new Map<string, Promise<Buffer>>();
const frameSizes = new Map<string, { width: number; height: number }>();
export const getRegisteredDeviceFrameSize = (deviceId: string, connection: RegisteredDeviceConnection) =>
  frameSizes.get(JSON.stringify([deviceId, connection]));

export function captureRegisteredDeviceScreen(
  deviceId: string,
  connection: RegisteredDeviceConnection
): Promise<Buffer> {
  const key = JSON.stringify([deviceId, connection]);
  const pending = pendingFrames.get(key);
  if (pending) return pending;
  const capture = async (): Promise<Buffer> => {
    if (connection.transport === 'ios_bridge') {
      return new IphoneTool().captureRegisteredScreen(connection);
    }
    if (connection.transport === 'adb') {
      return new AndroidTool().captureRegisteredScreen(connection);
    }
    throw new Error('Laptop capture uses the existing desktop publisher');
  };
  const promise = capture().then(frame => {
    if (frame.length < 24) throw new Error('Registered frame is incomplete');
    const width = frame.readUInt32BE(16);
    const height = frame.readUInt32BE(20);
    if (!width || !height) throw new Error('Registered frame has no dimensions');
    frameSizes.set(key, { width, height });
    return frame;
  }).finally(() => {
    if (pendingFrames.get(key) === promise) pendingFrames.delete(key);
  });
  pendingFrames.set(key, promise);
  return promise;
}

import type { RegisteredDeviceConnection } from '@aglit-ai/types/device-registration';
import { RegisteredIphoneAdapter } from '../tool/first-party-providers/iphone/tools/registered-iphone-adapter';
import { AndroidTool } from '../tool/first-party-providers/android/tools/android-tool';
import { recordRegisteredDeviceActivity } from './registered-device-availability';
import { nativeDeviceIdentity, withNativeDeviceCaptureCustody } from './registered-device-custody';

// Coalesce concurrent viewers of the same exact native registration. Do not keep
// a polling process or capture a second frame while native capture is in flight.
const pendingFrames = new Map<string, Promise<Buffer>>();
export { getRegisteredDeviceFrameSize, recordRegisteredDeviceFrameSize } from './registered-device-geometry';
import { recordRegisteredDeviceFrameSize } from './registered-device-geometry';

export async function captureRegisteredDeviceScreen(
  deviceId: string,
  connection: RegisteredDeviceConnection,
  assertCurrent: () => Promise<void>
): Promise<Buffer> {
  await assertCurrent();
  const key = JSON.stringify([deviceId, connection]);
  const pending = pendingFrames.get(key);
  if (pending) {
    const frame = await pending;
    await assertCurrent();
    return frame;
  }
  const capture = async (): Promise<Buffer> => {
    if (connection.transport === 'ios_bridge') {
      return new RegisteredIphoneAdapter().captureRegisteredScreen(connection);
    }
    if (connection.transport === 'adb') {
      return new AndroidTool().captureRegisteredScreen(connection);
    }
    throw new Error('Laptop capture uses the existing desktop publisher');
  };
  const promise = withNativeDeviceCaptureCustody(nativeDeviceIdentity(connection), capture, assertCurrent).then(frame => {
    if (frame.length < 24) throw new Error('Registered frame is incomplete');
    const width = frame.readUInt32BE(16);
    const height = frame.readUInt32BE(20);
    if (!width || !height) throw new Error('Registered frame has no dimensions');
    recordRegisteredDeviceFrameSize(deviceId, connection, { width, height });
    recordRegisteredDeviceActivity(deviceId, connection);
    return frame;
  }).finally(() => {
    if (pendingFrames.get(key) === promise) pendingFrames.delete(key);
  });
  pendingFrames.set(key, promise);
  return promise;
}

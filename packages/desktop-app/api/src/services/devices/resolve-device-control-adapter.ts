import type { RegisteredDeviceConnection } from '@aglit-ai/types/device-registration';
import { NativeDeviceControlAdapter, type DeviceControlAdapter } from './device-control-adapter';
import { LocalhostDeviceControlAdapter } from './localhost-device-control-adapter';

/** Must follow current workspace, host, assignment and capability admission. */
export function resolveDeviceControlAdapter(connection: RegisteredDeviceConnection): DeviceControlAdapter {
  if (connection.transport === 'local_adapter') return new LocalhostDeviceControlAdapter(connection);
  if (connection.transport === 'ios_bridge' || connection.transport === 'adb') return new NativeDeviceControlAdapter(connection);
  throw Error('Desktop control uses the existing desktop publisher');
}

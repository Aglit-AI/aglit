import type { PrivateNativeRuntimeBridge } from '../../../host-setup-shared/src/contracts/private-native-runtime';
import { mobileNativeRuntimeDeviceId, nativeBridgeResponse } from './private-native-runtime';

/**
 * This phone's own employee, reached from the Console document as one more
 * device. The native app installs `window.aglitLocalDevice` and publishes the
 * device id it answers for; requests addressed to that id skip the relay and
 * are answered by the on-device runtime. Every other device is unaffected.
 */
type LocalDeviceBridge = Pick<PrivateNativeRuntimeBridge, 'getConnectionState' | 'request' | 'openStream' | 'onInvalidated'> & {
  version: 1; kind: 'local-device'; readonly deviceId: string | null;
};

export function localDeviceBridge(): LocalDeviceBridge | null {
  const bridge = typeof window === 'undefined' ? null :
    (window as unknown as { aglitLocalDevice?: LocalDeviceBridge }).aglitLocalDevice;
  return bridge?.version === 1 && bridge.kind === 'local-device' &&
    (['getConnectionState', 'request', 'openStream', 'onInvalidated'] as const).every(key => typeof bridge[key] === 'function') ? bridge : null;
}

/** The device id the open phone employee answers for, or null while it is closed. */
export function localDeviceId(): string | null {
  const id = localDeviceBridge()?.deviceId;
  return typeof id === 'string' && id && id.length <= 256 ? id : null;
}

// The private Mini Computer and the Console use different local transports.
export const notificationLocalDeviceId = () => mobileNativeRuntimeDeviceId() ?? localDeviceId();

/** The request's own device selector wins; a request without one targets the selected device. */
export function localDeviceRequestTarget(path: string, selectedDeviceId: string | null | undefined): string | null {
  const local = localDeviceId();
  if (!local) return null;
  let requested: string[];
  try { requested = new URL(path, 'https://local-device.invalid').searchParams.getAll('deviceId'); } catch { return null; }
  if (requested.length && (requested.length !== 1 || !requested[0].trim())) {
    throw Error('One explicit device is required');
  }
  return (requested[0]?.trim() || selectedDeviceId?.trim() || null) === local ? local : null;
}

export async function localDeviceResponse(deviceId: string, method: string, path: string, body: unknown,
  options: { signal?: AbortSignal; stream?: boolean } = {}): Promise<Response> {
  const bridge = localDeviceBridge();
  if (!bridge || bridge.deviceId !== deviceId) throw Error('Phone employee is not open');
  return nativeBridgeResponse(bridge, () => {
    if (localDeviceBridge() !== bridge || bridge.deviceId !== deviceId) throw Error('Phone employee changed');
  }, listener => bridge.onInvalidated(listener), method, path, body, options);
}

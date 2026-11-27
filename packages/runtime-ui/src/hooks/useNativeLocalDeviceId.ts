import { useEffect, useState } from 'react';
import { p1_systemTools } from '../generated/tool-client';
import { isElectronDesktopContext } from '../config/app-execution-context';
import { getRemoteRuntime } from '../config/remote-runtime';
import { isCustomerHostGuestView } from '../api/customer-host-transport';

let localDeviceId: string | null = null;
let pending: Promise<string | null> | undefined;

/** Read the original native device, never the currently selected remote computer. */
export function readNativeLocalDeviceId(): Promise<string | null> {
  if (localDeviceId) return Promise.resolve(localDeviceId);
  if (!isCustomerHostGuestView() &&
      (!isElectronDesktopContext() || getRemoteRuntime().enabled)) return Promise.resolve(null);
  pending ??= p1_systemTools.system({ action: 'get_device_metadata' },
    'Identify this device', { persistExecution: false }
  ).then(result => {
    const identity = result.data as { deviceId?: unknown } | undefined;
    if (result.success && !result.isError && typeof identity?.deviceId === 'string' && identity.deviceId.trim()) {
      localDeviceId = identity.deviceId.trim();
    }
    return localDeviceId;
  }).catch(() => null).finally(() => { pending = undefined; });
  return pending;
}

export function useNativeLocalDeviceId(): string | null {
  const [deviceId, setDeviceId] = useState(localDeviceId);
  useEffect(() => {
    let current = true;
    void readNativeLocalDeviceId().then(value => { if (current) setDeviceId(value); });
    return () => { current = false; };
  }, []);
  return deviceId;
}

export function nativeDeviceLabel(name: string, deviceId: string | null | undefined, localId: string | null): string {
  return localId && deviceId === localId ? `${name} (This Device)` : name;
}

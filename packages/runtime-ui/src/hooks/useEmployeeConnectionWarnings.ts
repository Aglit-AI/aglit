import { useEffect, useMemo, useState } from 'react';
import { requiresRemoteDevicePairing } from '@aglit-ai/public-api-client/browser-device-identity';
import { getNativeRemoteDeviceId, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { isDeviceOffline } from '../components/aglit/RemoteEmployeeSelector.model';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { DISCONNECTED_COMPUTER_WARNING, TEAM_PAIRING_REQUIRED_WARNING } from '../utils/employeeConnectionError';
import { DEVICE_REACHABILITY_EVENT } from '../utils/deviceReachability';

export const employeeConnectionWarnings = {
  disconnected: DISCONNECTED_COMPUTER_WARNING,
  pairing: TEAM_PAIRING_REQUIRED_WARNING,
};

function browserNeedsPairing(deviceId: string, account: string) {
  try { return requiresRemoteDevicePairing(deviceId, account); }
  catch { return false; }
}

export function useEmployeeConnectionWarnings(devices?: readonly RemoteHeaderDeviceOption[]) {
  const roster = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const update = () => setRevision(value => value + 1);
    window.addEventListener('storage', update);
    window.addEventListener('aglit:team-device-verified', update);
    window.addEventListener(DEVICE_REACHABILITY_EVENT, update);
    return () => {
      window.removeEventListener(DEVICE_REACHABILITY_EVENT, update);
      window.removeEventListener('storage', update);
      window.removeEventListener('aglit:team-device-verified', update);
    };
  }, []);
  return useMemo(() => {
    const warnings = new Map<string, string>();
    const native = isNativeRemoteSessionContext();
    const nativeDevice = getNativeRemoteDeviceId();
    for (const device of devices ?? roster) {
      if (device.deviceId === nativeDevice) continue;
      if (isDeviceOffline(device)) {
        warnings.set(device.deviceId, employeeConnectionWarnings.disconnected);
      } else if (!native && account && device.employeeTeam && browserNeedsPairing(device.deviceId, account)) {
        warnings.set(device.deviceId, employeeConnectionWarnings.pairing);
      }
    }
    return warnings;
  }, [devices, roster, account, revision]);
}

import { useEffect, useMemo, useState } from 'react';
import { requiresRemoteDevicePairing } from '@aglit-ai/public-api-client/browser-device-identity';
import { getNativeRemoteDeviceId, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { getRemoteUserEmail } from '../config/api-auth-storage';
import { isDeviceOffline } from '../components/aglit/RemoteEmployeeSelector.model';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { isEmployeeConnectionError } from '../utils/employeeConnectionError';
import { isRemoteDeviceEnrollmentRequired } from '../utils/remoteBootstrapFailurePolicy';

export const employeeConnectionWarnings = {
  disconnected: 'This computer is disconnected.',
  pairing: 'Pair this team in Teams to connect to this computer.',
};

function browserNeedsPairing(deviceId: string, account: string) {
  try { return requiresRemoteDevicePairing(deviceId, account); }
  catch { return false; }
}

export function useEmployeeConnectionWarnings(devices?: readonly RemoteHeaderDeviceOption[]) {
  const roster = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const selected = useRemoteBootstrapStore(state => state.remoteHeaderSelectedDeviceId);
  const ready = useRemoteBootstrapStore(state => state.remoteRuntimeAuthReady);
  const status = useRemoteBootstrapStore(state => state.status);
  const error = useRemoteBootstrapStore(state => state.error);
  const account = getRemoteUserEmail();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const update = () => setRevision(value => value + 1);
    window.addEventListener('storage', update);
    window.addEventListener('aglit:team-device-verified', update);
    return () => {
      window.removeEventListener('storage', update);
      window.removeEventListener('aglit:team-device-verified', update);
    };
  }, []);
  return useMemo(() => {
    const warnings = new Map<string, string>();
    const native = isNativeRemoteSessionContext();
    const nativeDevice = getNativeRemoteDeviceId();
    for (const device of devices ?? roster) {
      if (device.deviceId === nativeDevice && device.deviceId !== selected) continue;
      const isSelected = device.deviceId === selected;
      if (isSelected && (status === 'needs_2fa' || isRemoteDeviceEnrollmentRequired(error))) {
        warnings.set(device.deviceId, employeeConnectionWarnings.pairing);
      } else if (isDeviceOffline(device) || (isSelected && isEmployeeConnectionError(error))) {
        warnings.set(device.deviceId, employeeConnectionWarnings.disconnected);
      } else if (!(isSelected && ready) && !native && account && device.employeeTeam &&
        browserNeedsPairing(device.deviceId, account)) {
        warnings.set(device.deviceId, employeeConnectionWarnings.pairing);
      }
    }
    return warnings;
  }, [devices, roster, selected, ready, status, error, account, revision]);
}

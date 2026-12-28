import { useEffect, useMemo, useState } from 'react';
import { requiresRemoteDevicePairing } from '@aglit-ai/public-api-client/browser-device-identity';
import { getNativeRemoteDeviceId, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { isDeviceOffline, toDeviceMetaLine } from '../components/aglit/RemoteEmployeeSelector.model';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { DISCONNECTED_COMPUTER_WARNING, TEAM_PAIRING_REQUIRED_WARNING } from '../utils/employeeConnectionError';
import { DEVICE_REACHABILITY_EVENT } from '../utils/deviceReachability';
import { pairWithoutCode } from '../api/scoped-remote-request';
import { getRemoteDeviceId } from '../config/api';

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
  // Computers that answered the background pairing with "needs a code" (or could not answer).
  const [unpaired, setUnpaired] = useState<ReadonlySet<string>>(() => new Set());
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
  const { warnings, pairingCandidates } = useMemo(() => {
    const warnings = new Map<string, string>();
    const candidates: string[] = [];
    const native = isNativeRemoteSessionContext();
    const nativeDevice = getNativeRemoteDeviceId();
    const selectedDevice = getRemoteDeviceId();
    for (const device of devices ?? roster) {
      if (device.deviceId === nativeDevice) continue;
      if (device.enabled === false || (device.accountSignedOutAt && isDeviceOffline(device))) {
        warnings.set(device.deviceId, toDeviceMetaLine(device));
      } else if (isDeviceOffline(device)) {
        warnings.set(device.deviceId, employeeConnectionWarnings.disconnected);
      } else if (!native && account && device.employeeTeam && browserNeedsPairing(device.deviceId, account)) {
        // The open computer pairs through the page's own connection. For the others, pair with
        // this browser's key first and warn only when the computer wants a code.
        const selected = device.deviceId === selectedDevice;
        if (!selected) candidates.push(device.deviceId);
        if (selected || unpaired.has(`${account}:${device.deviceId}`)) warnings.set(device.deviceId, employeeConnectionWarnings.pairing);
      }
    }
    return { warnings, pairingCandidates: candidates.join('|') };
  }, [devices, roster, account, revision, unpaired]);
  useEffect(() => {
    if (!account || !pairingCandidates) return;
    let active = true;
    for (const deviceId of pairingCandidates.split('|')) {
      void pairWithoutCode(deviceId).then(paired => {
        if (!active) return;
        if (paired) setRevision(value => value + 1);
        else setUnpaired(current => current.has(`${account}:${deviceId}`) ? current
          : new Set(current).add(`${account}:${deviceId}`));
      });
    }
    return () => { active = false; };
  }, [account, pairingCandidates]);
  return warnings;
}

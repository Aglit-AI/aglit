import { useEffect, useMemo, useState } from 'react';
import { requiresRemoteDevicePairing } from '@aglit-ai/public-api-client/browser-device-identity';
import { getNativeRemoteDeviceId, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { getRemoteUserEmail } from '../config/api-auth-storage';
import { isDeviceOffline } from '../components/aglit/RemoteEmployeeSelector.model';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { DISCONNECTED_COMPUTER_WARNING, isEmployeeConnectionError } from '../utils/employeeConnectionError';
import { isRemoteDeviceEnrollmentRequired } from '../utils/remoteBootstrapFailurePolicy';
import { executeTool } from './useToolsAPI';

type ComputerSetup = {
  permissions?: { supported?: boolean; screenRecording?: string; accessibility?: string };
  browser?: { installed?: boolean; enabled?: boolean; connected?: boolean; detectionAvailable?: boolean };
};

function setupWarning(setup?: ComputerSetup): string | undefined {
  const missing: string[] = [];
  const permissions = setup?.permissions;
  if (permissions?.supported) {
    if (permissions.screenRecording && permissions.screenRecording !== 'granted') missing.push('Screen Recording permission');
    if (permissions.accessibility && permissions.accessibility !== 'granted') missing.push('Accessibility permission');
  }
  const browser = setup?.browser;
  if (browser) {
    if (browser.detectionAvailable === false) missing.push('Chrome extension detection');
    else if (browser.installed === false) missing.push('Chrome extension installation');
    else if (browser.enabled === false) missing.push('Chrome extension enabled');
    else if (browser.connected === false) missing.push('Chrome extension connection');
  }
  return missing.length ? `Complete setup on this computer: ${missing.join(', ')}. Run aglit init on that computer to continue.` : undefined;
}

// All mounted warning surfaces share one bounded read for the selected computer.
let setupRead: { key: string; expires: number; result: Promise<string | undefined> } | undefined;
function readSetupWarning(deviceId: string, account: string | null) {
  const key = JSON.stringify([account, deviceId]);
  if (setupRead?.key === key && setupRead.expires > Date.now()) return setupRead.result;
  const result = executeTool({ toolName: 'p1_employee', deviceId, args: { action: 'list_devices' },
    persistExecution: false, x_aglit_ai_tool_reason: 'Check computer setup', x_aglit_ai_risk_score: 0,
  }).then(result => result.success && !result.isError && !result.deferred
    ? setupWarning((result.data as { employees?: Array<{ device_id?: string; setup?: ComputerSetup }> } | undefined)?.employees?.find(employee => employee.device_id === deviceId)?.setup) : undefined).catch(() => undefined);
  const read = setupRead = { key, expires: Infinity, result };
  void result.then(() => { read.expires = Date.now() + 30_000; });
  return result;
}

export const employeeConnectionWarnings = {
  disconnected: DISCONNECTED_COMPUTER_WARNING,
  pairing: 'Pair this team in Teams to connect to this computer.',
};

function browserNeedsPairing(deviceId: string, account: string) {
  try { return requiresRemoteDevicePairing(deviceId, account); }
  catch { return false; }
}

export function useEmployeeConnectionWarnings(devices?: readonly RemoteHeaderDeviceOption[], { includeSetup = true } = {}) {
  const roster = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const selected = useRemoteBootstrapStore(state => state.remoteHeaderSelectedDeviceId);
  const ready = useRemoteBootstrapStore(state => state.remoteRuntimeAuthReady);
  const status = useRemoteBootstrapStore(state => state.status);
  const error = useRemoteBootstrapStore(state => state.error);
  const account = getRemoteUserEmail();
  const [revision, setRevision] = useState(0);
  const [setup, setSetup] = useState<{ deviceId: string; account: typeof account; message?: string }>();
  useEffect(() => {
    if (!includeSetup || !account || !selected || status === 'needs_2fa') return;
    let active = true;
    const refresh = () => void readSetupWarning(selected, account).then(message => {
      if (active) setSetup({ deviceId: selected, account, message });
    });
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [includeSetup, status, selected, account]);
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
      } else if (includeSetup && isSelected && setup?.deviceId === selected && setup.account === account && setup.message) {
        warnings.set(device.deviceId, setup.message);
      }
    }
    return warnings;
  }, [devices, roster, selected, ready, status, error, account, revision, includeSetup, setup]);
}

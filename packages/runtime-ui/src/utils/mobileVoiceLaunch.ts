import type { ProviderModelSettings } from '@aglit-ai/types';
import { getRemoteDeviceId, getRemoteUserEmail, isRemoteAccessAuthReady } from '../config/api';

type Scope = { deviceId: string; account: string; employeeId: string };
type Launch = Scope & {
  sessionId: string;
  expiresAt: number;
  settings: ProviderModelSettings | undefined;
};

let pendingLaunch: Launch | undefined;

export function getMobileVoiceLaunchScope(employeeId: string): Scope | undefined {
  if (typeof window === 'undefined' ||
      typeof window.__AGLIT_NATIVE_REALTIME_VOICE__?.start !== 'function' ||
      !isRemoteAccessAuthReady()) return;
  const deviceId = getRemoteDeviceId();
  const account = getRemoteUserEmail()?.trim().toLowerCase();
  if (deviceId && account && employeeId) return { deviceId, account, employeeId };
}

export function rememberMobileVoiceLaunch(
  scope: Scope, sessionId: string, settings: ProviderModelSettings | undefined
) {
  const current = getMobileVoiceLaunchScope(scope.employeeId);
  if (!current || current.deviceId !== scope.deviceId || current.account !== scope.account) return;
  pendingLaunch = { ...scope, sessionId, settings, expiresAt: Date.now() + 30_000 };
}

export function readMobileVoiceLaunch(scope: Scope | undefined, sessionId: string | null | undefined) {
  const launch = pendingLaunch;
  if (scope && launch && launch.sessionId === sessionId && launch.employeeId === scope.employeeId &&
      launch.deviceId === scope.deviceId && launch.account === scope.account && launch.expiresAt > Date.now()) {
    return launch;
  }
}

export function consumeMobileVoiceLaunch(launch: Launch) {
  if (pendingLaunch === launch) pendingLaunch = undefined;
}

import { codexVoiceTransportPreset } from './codexVoiceTransport';
import { selectProviderRealtimeVoice, type ProviderModelSettings, type RealtimeVoiceEvent } from '@aglit-ai/types';
import { getRemoteDeviceId, getRemoteUserEmail, isRemoteAccessAuthReady } from '../config/api';
import { MobileNativeRealtimeVoice } from './mobileNativeRealtimeVoice';
import { reportDevVoice } from './devVoiceDiagnostics';

export type PreparedMobileVoice = {
  call: MobileNativeRealtimeVoice;
  voice: string;
  started: Promise<void>;
  attach: (receive: (event: RealtimeVoiceEvent) => void) => void;
};

type Scope = { deviceId: string; account: string; employeeId: string };
type Launch = Scope & {
  sessionId: string;
  expiresAt: number;
  settings: ProviderModelSettings | undefined;
  prepared?: PreparedMobileVoice;
  release: () => void;
};

let pendingLaunch: Launch | undefined;
const handoffTimeoutMs = 25_000;

export function getMobileVoiceLaunchScope(employeeId: string): Scope | undefined {
  if (typeof window === 'undefined' ||
      typeof window.__AGLIT_NATIVE_REALTIME_VOICE__?.start !== 'function' ||
      !isRemoteAccessAuthReady()) return;
  const deviceId = getRemoteDeviceId();
  const account = getRemoteUserEmail()?.trim().toLowerCase();
  if (deviceId && account && employeeId) return { deviceId, account, employeeId };
}

export function rememberMobileVoiceLaunch(
  scope: Scope, sessionId: string, settings: ProviderModelSettings | undefined, title?: string
) {
  const current = getMobileVoiceLaunchScope(scope.employeeId);
  if (!current || current.deviceId !== scope.deviceId || current.account !== scope.account) return;
  if (pendingLaunch) {
    pendingLaunch.release();
    pendingLaunch.prepared?.call.stop();
  }
  const bridge = window.__AGLIT_NATIVE_REALTIME_VOICE__!;
  const cancel = () => {
    if (pendingLaunch !== launch) return;
    consumeMobileVoiceLaunch(launch)?.call.stop();
  };
  const timer = setTimeout(() => {
    if (pendingLaunch === launch) reportDevVoice('new-chat-native-unclaimed');
    cancel();
  }, handoffTimeoutMs);
  const launch: Launch = {
    ...scope, sessionId, settings, expiresAt: Date.now() + handoffTimeoutMs,
    release: () => {
      clearTimeout(timer);
      window.removeEventListener('pagehide', cancel);
    },
  };
  pendingLaunch = launch;
  window.addEventListener('pagehide', cancel, { once: true });
  if (typeof bridge.stop !== 'function') return;
  let voice: string;
  try { voice = selectProviderRealtimeVoice(settings).voice; }
  catch { return; } // The regular chat start will report invalid preferences.
  let receive: ((event: RealtimeVoiceEvent) => void) | undefined;
  const buffered = new Map<RealtimeVoiceEvent['type'], RealtimeVoiceEvent>();
  const call = new MobileNativeRealtimeVoice(event => {
    if (receive) receive(event);
    else buffered.set(event.type, event);
  }, bridge);
  reportDevVoice('new-chat-native-start');
  const started = call.start({ employeeId: scope.employeeId, deviceId: scope.deviceId, sessionId, voice: codexVoiceTransportPreset(voice), title });
  void started.catch(() => {}); // The adopting chat reports the original failure.
  launch.prepared = {
    call, voice, started,
    attach(listener) {
      receive = listener;
      for (const event of buffered.values()) listener(event);
      buffered.clear();
    },
  };
}

export function readMobileVoiceLaunch(scope: Scope | undefined, sessionId: string | null | undefined) {
  const launch = pendingLaunch;
  if (scope && launch && launch.sessionId === sessionId && launch.employeeId === scope.employeeId &&
      launch.deviceId === scope.deviceId && launch.account === scope.account && launch.expiresAt > Date.now()) {
    return launch;
  }
}

export function consumeMobileVoiceLaunch(launch: Launch) {
  if (pendingLaunch !== launch) return;
  pendingLaunch = undefined;
  launch.release();
  return launch.prepared;
}

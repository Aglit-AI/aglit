import {
  consumeMobileVoiceLaunch,
  getMobileVoiceLaunchScope,
  readMobileVoiceLaunch,
  rememberMobileVoiceLaunch,
} from './mobileVoiceLaunch';
import { getRemoteUserEmail } from '../config/api';

jest.mock('@aglit-ai/types', () => ({ selectProviderRealtimeVoice: () => ({ voice: 'maple' }) }));
jest.mock('./devVoiceDiagnostics', () => ({ reportDevVoice: jest.fn() }));
jest.mock('../stores/voiceSessionStore', () => ({
  useVoiceSessionStore: { getState: () => ({ requestVoiceStop: jest.fn() }) },
}));
jest.mock('../config/api', () => ({
  getRemoteDeviceId: () => 'device',
  getRemoteUserEmail: jest.fn(() => 'dev@example.com'),
  isRemoteAccessAuthReady: () => true,
}));

beforeEach(() => {
  Object.defineProperty(window.crypto, 'randomUUID', {
    configurable: true,
    value: () => '6f646ebe-9379-46f2-a1d6-d5654189b643',
  });
});
afterEach(() => { Reflect.deleteProperty(window.crypto, 'randomUUID'); });

it('starts once before the new chat mounts and hands over its buffered readiness', async () => {
  const start = jest.fn(async (ownerId: string, _scope: { sessionId: string }) => {
    window.dispatchEvent(new CustomEvent('aglitNativeRealtimeVoiceEvent', {
      detail: { ownerId, event: { type: 'ready' } },
    }));
  });
  const stop = jest.fn();
  Object.defineProperty(window, '__AGLIT_NATIVE_REALTIME_VOICE__', {
    configurable: true,
    value: { start, stop },
  });
  try {
    const originalScope = getMobileVoiceLaunchScope('employee')!;
    rememberMobileVoiceLaunch(originalScope, 'new-chat', undefined);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0][1]).toMatchObject({ sessionId: 'new-chat', employeeId: 'employee', deviceId: 'device' });

    expect(readMobileVoiceLaunch(originalScope, 'different-chat')).toBeUndefined();
    expect(readMobileVoiceLaunch(getMobileVoiceLaunchScope('other-employee'), 'new-chat')).toBeUndefined();
    jest.mocked(getRemoteUserEmail).mockReturnValueOnce('other@example.com');
    expect(readMobileVoiceLaunch(getMobileVoiceLaunchScope('employee'), 'new-chat')).toBeUndefined();

    const launch = readMobileVoiceLaunch(getMobileVoiceLaunchScope('employee'), 'new-chat');
    expect(launch?.sessionId).toBe('new-chat');
    const prepared = consumeMobileVoiceLaunch(launch!)!;
    const receive = jest.fn();
    prepared.attach(receive);
    await prepared.started;
    expect(receive).toHaveBeenCalledWith({ type: 'ready' });
    expect(start).toHaveBeenCalledTimes(1);
    expect(readMobileVoiceLaunch(originalScope, 'new-chat')).toBeUndefined();
    prepared.call.stop();
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    Reflect.deleteProperty(window, '__AGLIT_NATIVE_REALTIME_VOICE__');
  }
});

it('releases an unclaimed microphone when its document leaves', () => {
  const stop = jest.fn();
  Object.defineProperty(window, '__AGLIT_NATIVE_REALTIME_VOICE__', {
    configurable: true,
    value: { start: jest.fn(async () => {}), stop },
  });
  try {
    const scope = getMobileVoiceLaunchScope('employee')!;
    rememberMobileVoiceLaunch(scope, 'abandoned-chat', undefined);
    window.dispatchEvent(new Event('pagehide'));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(readMobileVoiceLaunch(scope, 'abandoned-chat')).toBeUndefined();
  } finally {
    Reflect.deleteProperty(window, '__AGLIT_NATIVE_REALTIME_VOICE__');
  }
});

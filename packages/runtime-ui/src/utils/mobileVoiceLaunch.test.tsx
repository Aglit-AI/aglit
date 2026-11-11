import {
  consumeMobileVoiceLaunch,
  getMobileVoiceLaunchScope,
  readMobileVoiceLaunch,
  rememberMobileVoiceLaunch,
} from './mobileVoiceLaunch';
import { getRemoteUserEmail } from '../config/api';

jest.mock('../config/api', () => ({
  getRemoteDeviceId: () => 'device',
  getRemoteUserEmail: jest.fn(() => 'dev@example.com'),
  isRemoteAccessAuthReady: () => true,
}));

it('hands off an explicit mobile Voice launch once to the new chat in its original scope', () => {
  Object.defineProperty(window, '__AGLIT_NATIVE_REALTIME_VOICE__', {
    configurable: true,
    value: { start: jest.fn() },
  });
  try {
    const originalScope = getMobileVoiceLaunchScope('employee')!;
    rememberMobileVoiceLaunch(originalScope, 'new-chat', undefined);

    expect(readMobileVoiceLaunch(originalScope, 'different-chat')).toBeUndefined();
    expect(readMobileVoiceLaunch(getMobileVoiceLaunchScope('other-employee'), 'new-chat')).toBeUndefined();
    jest.mocked(getRemoteUserEmail).mockReturnValueOnce('other@example.com');
    expect(readMobileVoiceLaunch(getMobileVoiceLaunchScope('employee'), 'new-chat')).toBeUndefined();

    const launch = readMobileVoiceLaunch(getMobileVoiceLaunchScope('employee'), 'new-chat');
    expect(launch?.sessionId).toBe('new-chat');
    consumeMobileVoiceLaunch(launch!);
    expect(readMobileVoiceLaunch(originalScope, 'new-chat')).toBeUndefined();
  } finally {
    Reflect.deleteProperty(window, '__AGLIT_NATIVE_REALTIME_VOICE__');
  }
});

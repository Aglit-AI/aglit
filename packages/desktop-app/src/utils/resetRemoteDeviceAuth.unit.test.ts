jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ enabled: false }),
  isUserRemoteRuntime: () => false,
}));
import {
  getPublicChatAuthSessionId,
  getRemoteSessionId,
  getRemoteSessionToken,
  setPublicChatAuthSessionId,
  setRemoteSessionId,
  setRemoteSessionToken,
} from '../config/api-auth-storage';
import { resetRemoteDeviceAuth } from './resetRemoteDeviceAuth';

describe('selected device authentication repair', () => {
  afterEach(() => localStorage.clear());
  it('clears invalid device credentials while preserving the signed-in public account', () => {
    setPublicChatAuthSessionId('account-session');
    setRemoteSessionId('mike-device-session');
    setRemoteSessionToken('mike-device-token');
    resetRemoteDeviceAuth();
    expect(getRemoteSessionId()).toBeNull();
    expect(getRemoteSessionToken()).toBeNull();
    expect(getPublicChatAuthSessionId()).toBe('account-session');
    resetRemoteDeviceAuth();
    expect(getPublicChatAuthSessionId()).toBe('account-session');
  });
});

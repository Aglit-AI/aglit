/// <reference types="jest" />
/** @jest-environment node */

import { LocalMacGuestController, validateLocalMacGuestOptions } from './local-mac-guest';
import { getRemoteInfraConfig, resetRemoteInfraConfigCache } from '../api/src/config/remote-config';

const settings = {
  vmId: 'customer-mac',
  sshUser: 'customer',
  sshIdentityFile: '/tmp/customer-key',
  sshKnownHostsFile: '/tmp/customer-known-hosts',
};

describe('local Mac guest security boundaries', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetRemoteInfraConfigCache();
  });

  it('rejects unknown fields, unsafe VM names and non-absolute SSH trust paths', () => {
    expect(() => validateLocalMacGuestOptions({ ...settings, remotePublishing: true })).toThrow(
      'Unknown'
    );
    expect(() => validateLocalMacGuestOptions({ ...settings, vmId: '../managed' })).toThrow(
      'Invalid'
    );
    expect(() =>
      validateLocalMacGuestOptions({ ...settings, sshKnownHostsFile: 'known_hosts' })
    ).toThrow('absolute');
    expect(() => validateLocalMacGuestOptions({ ...settings, guestApiPort: 0 })).toThrow('port');
    expect(validateLocalMacGuestOptions(settings)).toEqual({ ...settings, guestApiPort: 49117 });
  });

  it('rejects a managed host before touching Tart', async () => {
    process.env.AGLIT_MANAGED_DEVICE = '1';
    await expect(new LocalMacGuestController().start(settings)).rejects.toThrow('unmanaged macOS');
  });

  it('keeps customer guests unpublished even when legacy remote flags are enabled', () => {
    process.env.AGLIT_LOCAL_GUEST = '1';
    process.env.AGLIT_REMOTE_ACCESS_ENABLED = '1';
    process.env.AGLIT_REMOTE_TUNNELS_ENABLED = '1';
    expect(getRemoteInfraConfig().features.remoteAccessEnabled).toBe(false);
    expect(getRemoteInfraConfig().features.tunnelsEnabled).toBe(false);
    process.env.AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED = '1';
    resetRemoteInfraConfigCache();
    expect(getRemoteInfraConfig().features.remoteAccessEnabled).toBe(true);
  });
});

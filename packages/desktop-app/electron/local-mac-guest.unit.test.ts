/// <reference types="jest" />
/** @jest-environment node */

import {
  LocalMacGuestController,
  assertGuestPublishingPreflight,
  canControlLocalMacGuest,
  isLocalMacGuestHostRendererUrl,
  isTartVmRunning,
  parseGuestRuntimeEnv,
  validateLocalMacGuestOptions,
} from './local-mac-guest';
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

  it('uses the existing Tart get Running field and rejects ambiguous VM status', () => {
    expect(isTartVmRunning({ Running: true })).toBe(true);
    expect(isTartVmRunning({ Running: false })).toBe(false);
    expect(() => isTartVmRunning({ State: 'running' })).toThrow('Invalid Tart VM status');
    expect(() => isTartVmRunning([])).toThrow('Invalid Tart VM status');
  });

  it('accepts only local host renderer origins for guest lifecycle control', () => {
    expect(isLocalMacGuestHostRendererUrl('http://localhost:49117/', 49117)).toBe(true);
    expect(isLocalMacGuestHostRendererUrl('http://127.0.0.1:5174/', 49117, 5174)).toBe(true);
    expect(isLocalMacGuestHostRendererUrl('https://console.aglit.app/', 49117)).toBe(false);
    expect(isLocalMacGuestHostRendererUrl('http://localhost:5174/', 49117)).toBe(false);
    expect(isLocalMacGuestHostRendererUrl('http://example.com:49117/', 49117)).toBe(false);
    expect(isLocalMacGuestHostRendererUrl('not-a-url', 49117)).toBe(false);
    const trusted = {
      senderIsMainWindow: true,
      frameIsMainFrame: true,
      frameUrl: 'http://localhost:49117/',
      currentUrl: 'http://localhost:49117/',
      apiPort: 49117,
    };
    expect(canControlLocalMacGuest(trusted)).toBe(true);
    expect(canControlLocalMacGuest({ ...trusted, frameIsMainFrame: false })).toBe(false);
    expect(canControlLocalMacGuest({ ...trusted, frameUrl: '' })).toBe(false);
    expect(
      canControlLocalMacGuest({ ...trusted, currentUrl: 'http://localhost:49117/other' })
    ).toBe(false);
    expect(canControlLocalMacGuest({ ...trusted, senderIsMainWindow: false })).toBe(false);
    expect(canControlLocalMacGuest({ ...trusted, currentUrl: 'https://console.aglit.app/' })).toBe(
      false
    );
    expect(canControlLocalMacGuest({ ...trusted, frameUrl: 'https://console.aglit.app/' })).toBe(
      false
    );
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

  it('denies unverified guest activation before filesystem, Tart or SSH side effects', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const filesystem = require('fs');
    const childProcess = require('child_process');
    const stat = jest.spyOn(filesystem, 'statSync');
    const spawn = jest.spyOn(childProcess, 'spawn');
    const spawnSync = jest.spyOn(childProcess, 'spawnSync');
    const onStatus = jest.fn();
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
      delete process.env.AGLIT_MANAGED_DEVICE;
      delete process.env.AGLIT_MANAGED_RUNTIME;
      const controller = new LocalMacGuestController(onStatus);
      await expect(controller.start(settings)).rejects.toThrow('preboot provisioning');
      expect(stat).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
      expect(spawnSync).not.toHaveBeenCalled();
      expect(onStatus).not.toHaveBeenCalled();
      expect(controller.getStatus()).toEqual({ mode: 'local', state: 'stopped' });
    } finally {
      Object.defineProperty(process, 'platform', platform);
      stat.mockRestore();
      spawn.mockRestore();
      spawnSync.mockRestore();
    }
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

  it('rejects guest env that is unpublished-unsafe before opening the tunnel', () => {
    const safe = parseGuestRuntimeEnv(
      [
        'AGLIT_LOCAL_GUEST=1',
        'AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED=',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID=',
        'AGLIT_MANAGED_DEVICE=',
        'AGLIT_MANAGED_RUNTIME=',
      ].join('\n')
    );
    expect(safe).toEqual({
      AGLIT_LOCAL_GUEST: '1',
      AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED: '',
      AGLIT_REMOTE_ACCESS_DEVICE_ID: '',
      AGLIT_MANAGED_DEVICE: '',
      AGLIT_MANAGED_RUNTIME: '',
    });
    expect(() => assertGuestPublishingPreflight(safe)).not.toThrow();
    expect(() => assertGuestPublishingPreflight({ AGLIT_LOCAL_GUEST: '0' })).toThrow('isolated');
    expect(() =>
      assertGuestPublishingPreflight({
        AGLIT_LOCAL_GUEST: '1',
        AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED: 'true',
      })
    ).toThrow('publishing');
    expect(() =>
      assertGuestPublishingPreflight({
        AGLIT_LOCAL_GUEST: '1',
        AGLIT_REMOTE_ACCESS_DEVICE_ID: 'dev-1',
      })
    ).toThrow('device identity');
    expect(() =>
      assertGuestPublishingPreflight({ AGLIT_LOCAL_GUEST: '1', AGLIT_MANAGED_RUNTIME: 'yes' })
    ).toThrow('managed');
    expect(() =>
      assertGuestPublishingPreflight({
        AGLIT_LOCAL_GUEST: '1',
        AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED: 'on',
      })
    ).toThrow('publishing');
    expect(() =>
      assertGuestPublishingPreflight({
        AGLIT_LOCAL_GUEST: '1',
        AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED: 'unknown',
      })
    ).toThrow('publishing');
    expect(() =>
      assertGuestPublishingPreflight({
        AGLIT_LOCAL_GUEST: '1',
        AGLIT_MANAGED_DEVICE_ID: 'managed-id',
      })
    ).toThrow('device identity');
  });

  it('defaults a fresh unmanaged physical host off without changing managed defaults', () => {
    delete process.env.AGLIT_LOCAL_GUEST;
    delete process.env.AGLIT_REMOTE_ACCESS_ENABLED;
    delete process.env.AGLIT_MANAGED_DEVICE;
    delete process.env.AGLIT_MANAGED_RUNTIME;
    expect(getRemoteInfraConfig().features).toMatchObject({
      remoteAccessEnabled: false,
      tunnelsEnabled: false,
      publicChatEnabled: false,
      userChatEnabled: false,
      remoteMcpEnabled: false,
    });
    process.env.AGLIT_MANAGED_DEVICE = '1';
    resetRemoteInfraConfigCache();
    expect(getRemoteInfraConfig().features.remoteAccessEnabled).toBe(true);
    process.env.AGLIT_MANAGED_DEVICE = '0';
    process.env.AGLIT_REMOTE_ACCESS_ENABLED = '1';
    resetRemoteInfraConfigCache();
    expect(getRemoteInfraConfig().features.remoteAccessEnabled).toBe(true);
  });
});

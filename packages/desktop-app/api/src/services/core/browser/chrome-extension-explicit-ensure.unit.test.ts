import 'reflect-metadata';
import { ChromeExtensionService } from './chrome-extension-service';

describe('explicit extension setup', () => {
  const setup = (connected: boolean) => {
    const service = Object.create(ChromeExtensionService.prototype) as any;
    service.refreshAvailability = jest.fn();
    service.ensureNativeHostInstalled = jest.fn().mockResolvedValue(undefined);
    service.isExtensionAvailable = jest
      .fn()
      .mockResolvedValueOnce(connected)
      .mockResolvedValue(true);
    service.recoverAvailabilityFromConnectedNativeHost = jest.fn().mockResolvedValue(false);
    service.bootstrapChromeWindowForExtension = jest.fn().mockResolvedValue(true);
    return service;
  };
  it('opens the installed profile when a running Chrome profile picker has no connection', async () => {
    const service = setup(false);
    expect(await service.ensureExtensionConnected()).toBe(true);
    expect(service.bootstrapChromeWindowForExtension).toHaveBeenCalledWith(
      'explicit-extension-ensure',
      'about:blank'
    );
  });
  it('does not open a window when the extension is already connected', async () => {
    const service = setup(true);
    expect(await service.ensureExtensionConnected()).toBe(true);
    expect(service.bootstrapChromeWindowForExtension).not.toHaveBeenCalled();
  });
  it('preserves the requested destination', async () => {
    const service = setup(false);
    expect(await service.ensureExtensionConnected('https://console.aglit.ai/')).toBe(true);
    expect(service.bootstrapChromeWindowForExtension).toHaveBeenCalledWith(
      'explicit-extension-ensure',
      'https://console.aglit.ai/'
    );
  });
});

describe('prepared extension profile selection', () => {
  it('selects an unpacked profile instead of a different profile with only a legacy store install', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-profile-'));
    const oldDirectory = process.env.AGLIT_CHROME_PROFILE_DIRECTORY;
    delete process.env.AGLIT_CHROME_PROFILE_DIRECTORY;
    try {
      const profiles = ['Default', 'Profile 1'].map(profile => ({
        root,
        profile,
        path: path.join(root, profile),
      }));
      for (const profile of profiles) fs.mkdirSync(profile.path);
      fs.writeFileSync(
        path.join(profiles[0].path, 'Secure Preferences'),
        JSON.stringify({
          extensions: { settings: { prepared: { location: 4, path: '/managed/unpacked' } } },
        })
      );
      fs.writeFileSync(
        path.join(profiles[1].path, 'Secure Preferences'),
        JSON.stringify({ extensions: { settings: { legacy: { location: 7 } } } })
      );
      const service = Object.create(ChromeExtensionService.prototype) as any;
      service.getManagedExtensionIds = () => [];
      service.findInstalledExtensionIds = () => ['legacy'];
      service.findExtensionIdsFromExtensionDirs = () => ['legacy'];
      service.getChromeProfiles = () => profiles;
      service.getPreparedBundleIdentity = () => ({
        extensionId: 'prepared',
        version: '1.2.60.114',
      });
      service.selectPreferredChromeProfile = (matches: any[]) => matches[0];
      expect(service.resolvePreferredProfileDirectoryForExtension()).toBe('Default');
      process.env.AGLIT_CHROME_PROFILE_DIRECTORY = 'Profile 1';
      expect(service.resolvePreferredProfileDirectoryForExtension()).toBeNull();
    } finally {
      if (oldDirectory === undefined) delete process.env.AGLIT_CHROME_PROFILE_DIRECTORY;
      else process.env.AGLIT_CHROME_PROFILE_DIRECTORY = oldDirectory;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

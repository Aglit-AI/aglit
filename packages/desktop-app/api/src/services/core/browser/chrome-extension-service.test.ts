/// <reference types="jest" />
import 'reflect-metadata';
import * as fs from 'fs';
import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';
import {
  buildDarwinNativeHostWrapper,
  ChromeExtensionService,
  isUsableLinuxChromeExecutable,
} from './chrome-extension-service';

interface NativeHostProbeResultShape {
  ok: boolean;
  userDataPath?: string | null;
  runtimeNodePath?: string | null;
}

type PrivateChromeExtensionService = any;

const normalizePath = (candidate: string): string =>
  path.normalize(candidate).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

describe('buildDarwinNativeHostWrapper', () => {
  it('selects the newest valid managed generation at process start', () => {
    const wrapper = buildDarwinNativeHostWrapper({
      fallbackNodePath: "/tmp/old generation/node's runtime",
      hostScriptPath: '/tmp/chrome-native-host.js',
      userDataPath: '/tmp/Aglit AI',
      mode: 'prod',
    });

    expect(wrapper).toContain('current/*.app-path');
    expect(wrapper).toContain('marker_mtime');
    expect(wrapper).toContain('/generations/*/Aglit\\ AI.app');
    expect(wrapper).toContain("fallback_node='/tmp/old generation/node'\"'\"'s runtime'");
    expect(wrapper).toContain('exec "$runtime_node" "$host_script"');
  });

  it('keeps dev wrappers pinned to the dev runtime', () => {
    const wrapper = buildDarwinNativeHostWrapper({
      fallbackNodePath: '/tmp/dev/runtime/node',
      hostScriptPath: '/tmp/chrome-native-host.js',
      userDataPath: '/tmp/Aglit AI (Dev)',
      mode: 'dev',
    });

    expect(wrapper).not.toContain('current/*.app-path');
    expect(wrapper).toContain("fallback_node='/tmp/dev/runtime/node'");
  });
});

describe('ChromeExtensionService cross-install native host fallback', () => {
  let tempRoot: string;
  let originalUserDataPath: string | undefined;
  let originalSmokeManifestRefresh: string | undefined;
  let originalDarwinChromeBootstrap: string | undefined;
  let originalPreferredChromeProfileEmail: string | undefined;
  let originalPreferredChromeProfileDirectory: string | undefined;
  let originalCrossInstallNativeHost: string | undefined;
  let originalNativeHostOwner: string | undefined;
  let originalManagedDevice: string | undefined;
  let originalManagedDeviceId: string | undefined;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chrome-host-fallback-'));
    originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    originalSmokeManifestRefresh = process.env.AGLIT_SMOKE_ALLOW_NATIVE_HOST_MANIFEST_REFRESH;
    originalDarwinChromeBootstrap = process.env.AGLIT_ALLOW_DARWIN_CHROME_BOOTSTRAP;
    originalPreferredChromeProfileEmail = process.env.AGLIT_PREFERRED_CHROME_PROFILE_EMAIL;
    originalPreferredChromeProfileDirectory = process.env.AGLIT_CHROME_PROFILE_DIRECTORY;
    originalCrossInstallNativeHost = process.env.AGLIT_ALLOW_CROSS_INSTALL_NATIVE_HOST;
    originalNativeHostOwner = process.env.AGLIT_NATIVE_HOST_OWNER;
    originalManagedDevice = process.env.AGLIT_MANAGED_DEVICE;
    originalManagedDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'Aglit AI');
    delete process.env.AGLIT_SMOKE_ALLOW_NATIVE_HOST_MANIFEST_REFRESH;
    delete process.env.AGLIT_ALLOW_DARWIN_CHROME_BOOTSTRAP;
    delete process.env.AGLIT_PREFERRED_CHROME_PROFILE_EMAIL;
    delete process.env.AGLIT_CHROME_PROFILE_DIRECTORY;
    delete process.env.AGLIT_ALLOW_CROSS_INSTALL_NATIVE_HOST;
    delete process.env.AGLIT_NATIVE_HOST_OWNER;
    delete process.env.AGLIT_MANAGED_DEVICE;
    delete process.env.AGLIT_MANAGED_DEVICE_ID;
  });

  afterEach(() => {
    if (originalUserDataPath === undefined) {
      delete process.env.AGLIT_USER_DATA_PATH;
    } else {
      process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
    }
    if (originalSmokeManifestRefresh === undefined) {
      delete process.env.AGLIT_SMOKE_ALLOW_NATIVE_HOST_MANIFEST_REFRESH;
    } else {
      process.env.AGLIT_SMOKE_ALLOW_NATIVE_HOST_MANIFEST_REFRESH = originalSmokeManifestRefresh;
    }
    if (originalDarwinChromeBootstrap === undefined) {
      delete process.env.AGLIT_ALLOW_DARWIN_CHROME_BOOTSTRAP;
    } else {
      process.env.AGLIT_ALLOW_DARWIN_CHROME_BOOTSTRAP = originalDarwinChromeBootstrap;
    }
    if (originalPreferredChromeProfileEmail === undefined) {
      delete process.env.AGLIT_PREFERRED_CHROME_PROFILE_EMAIL;
    } else {
      process.env.AGLIT_PREFERRED_CHROME_PROFILE_EMAIL = originalPreferredChromeProfileEmail;
    }
    if (originalPreferredChromeProfileDirectory === undefined) {
      delete process.env.AGLIT_CHROME_PROFILE_DIRECTORY;
    } else {
      process.env.AGLIT_CHROME_PROFILE_DIRECTORY = originalPreferredChromeProfileDirectory;
    }
    if (originalCrossInstallNativeHost === undefined) {
      delete process.env.AGLIT_ALLOW_CROSS_INSTALL_NATIVE_HOST;
    } else {
      process.env.AGLIT_ALLOW_CROSS_INSTALL_NATIVE_HOST = originalCrossInstallNativeHost;
    }
    if (originalNativeHostOwner === undefined) {
      delete process.env.AGLIT_NATIVE_HOST_OWNER;
    } else {
      process.env.AGLIT_NATIVE_HOST_OWNER = originalNativeHostOwner;
    }
    if (originalManagedDevice === undefined) {
      delete process.env.AGLIT_MANAGED_DEVICE;
    } else {
      process.env.AGLIT_MANAGED_DEVICE = originalManagedDevice;
    }
    if (originalManagedDeviceId === undefined) {
      delete process.env.AGLIT_MANAGED_DEVICE_ID;
    } else {
      process.env.AGLIT_MANAGED_DEVICE_ID = originalManagedDeviceId;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('reinstalls, bootstraps, and polls for a connected native host before failing', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    jest.spyOn(service, 'refreshAvailability').mockImplementation(() => undefined);
    jest.spyOn(service, 'clearNativeHostPortFile').mockImplementation(() => undefined);
    const installSpy = jest
      .spyOn(service, 'ensureNativeHostInstalled')
      .mockResolvedValue(undefined);
    const connectedSpy = jest
      .spyOn(service, 'discoverConnectedNativeHostPort')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(49305);
    const bootstrapSpy = jest
      .spyOn(service, 'bootstrapChromeWindowForExtension')
      .mockResolvedValue(true);
    jest.spyOn(service, 'sleep').mockResolvedValue(undefined);
    const fallbackDiscoverySpy = jest
      .spyOn(service, 'discoverNativeHostPort')
      .mockResolvedValue(null);

    const recoveredPort = await service.recoverNativeHostPort('unit-test', {
      type: 'listTabs',
    });

    expect(recoveredPort).toBe(49305);
    expect(installSpy).toHaveBeenCalledWith('unit-test');
    expect(bootstrapSpy).toHaveBeenCalledWith('unit-test', undefined);
    expect(connectedSpy).toHaveBeenCalledTimes(2);
    expect(fallbackDiscoverySpy).not.toHaveBeenCalled();
  });

  it('discovers a trusted cross-install native host in legacy range when preferred range is empty', async () => {
    process.env.AGLIT_ALLOW_CROSS_INSTALL_NATIVE_HOST = '1';
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const expectedUserDataPath = path.join(tempRoot, 'Aglit AI');
    const trustedForeignPath = path.join(tempRoot, 'Aglit AI (Dev)');

    const findHealthySpy = jest
      .spyOn(service, 'findHealthyNativeHostPorts')
      .mockImplementation(async (startPort, _endPort) => {
        if (startPort === 49305) {
          return [];
        }
        return [
          {
            port: 49300,
            probe: {
              ok: true,
              userDataPath: trustedForeignPath,
              runtimeNodePath: '/tmp/dev-runtime/node',
            },
          },
        ];
      });

    jest.spyOn(service, 'getNativeHostPortRange').mockReturnValue({ start: 49305, end: 49310 });
    jest
      .spyOn(service, 'getExpectedUserDataPathForHost')
      .mockReturnValue(normalizePath(expectedUserDataPath));
    jest
      .spyOn(service, 'getExpectedRuntimeNodePathForHost')
      .mockReturnValue('/tmp/prod-runtime/node');

    const resolvedPort = await service.discoverNativeHostPort();

    expect(resolvedPort).toBe(49300);
    expect(findHealthySpy).toHaveBeenCalledWith(49305, 49310);
    expect(findHealthySpy).toHaveBeenCalledWith(49300, 49310);
  });

  it('keeps an in-range trusted cross-install port from port file instead of rejecting it', async () => {
    process.env.AGLIT_ALLOW_CROSS_INSTALL_NATIVE_HOST = '1';
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const expectedUserDataPath = path.join(tempRoot, 'Aglit AI');
    const trustedForeignPath = path.join(tempRoot, 'Aglit AI (Dev)');
    const portFilePath = path.join(tempRoot, 'chrome-native-host.port');
    fs.writeFileSync(portFilePath, '49305', 'utf8');

    jest.spyOn(service, 'getNativeHostPortFilePath').mockReturnValue(portFilePath);
    jest.spyOn(service, 'getNativeHostPortRange').mockReturnValue({ start: 49305, end: 49310 });
    jest
      .spyOn(service, 'getExpectedUserDataPathForHost')
      .mockReturnValue(normalizePath(expectedUserDataPath));
    jest
      .spyOn(service, 'getExpectedRuntimeNodePathForHost')
      .mockReturnValue('/tmp/prod-runtime/node');
    jest.spyOn(service, 'probeNativeHostPortDetailed').mockResolvedValue({
      ok: true,
      userDataPath: trustedForeignPath,
      runtimeNodePath: '/tmp/dev-runtime/node',
    });
    const discoverSpy = jest.spyOn(service, 'discoverNativeHostPort');

    const resolvedPort = await service.resolveNativeHostPort();

    expect(resolvedPort).toBe(49305);
    expect(discoverSpy).not.toHaveBeenCalled();
  });

  it('uses a trusted connected packaged host from dev discovery', async () => {
    process.env.AGLIT_ALLOW_CROSS_INSTALL_NATIVE_HOST = '1';
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'Aglit AI (Dev)');
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const expectedUserDataPath = path.join(tempRoot, 'Aglit AI (Dev)');
    const trustedForeignPath = path.join(tempRoot, 'Aglit AI');

    const findHealthySpy = jest
      .spyOn(service, 'findHealthyNativeHostPorts')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          port: 49305,
          probe: {
            ok: true,
            userDataPath: trustedForeignPath,
            runtimeNodePath: '/tmp/prod-runtime/node',
          },
        },
      ]);

    jest.spyOn(service, 'getNativeHostPortRange').mockReturnValue({ start: 49300, end: 49304 });
    jest
      .spyOn(service, 'getExpectedUserDataPathForHost')
      .mockReturnValue(normalizePath(expectedUserDataPath));
    jest
      .spyOn(service, 'getExpectedRuntimeNodePathForHost')
      .mockReturnValue('/tmp/dev-runtime/node');

    const resolvedPort = await service.discoverNativeHostPort();

    expect(resolvedPort).toBe(49305);
    expect(findHealthySpy).toHaveBeenCalledWith(49300, 49304);
    expect(findHealthySpy).toHaveBeenCalledWith(49300, 49310);
  });

  it('rejects a foreign packaged host port file in dev by default', async () => {
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'Aglit AI (Dev)');
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const expectedUserDataPath = path.join(tempRoot, 'Aglit AI (Dev)');
    const trustedForeignPath = path.join(tempRoot, 'Aglit AI');
    const portFilePath = path.join(tempRoot, 'chrome-native-host.port');
    fs.writeFileSync(portFilePath, '49305', 'utf8');

    jest.spyOn(service, 'getNativeHostPortFilePath').mockReturnValue(portFilePath);
    jest.spyOn(service, 'getNativeHostPortRange').mockReturnValue({ start: 49300, end: 49304 });
    jest
      .spyOn(service, 'getExpectedUserDataPathForHost')
      .mockReturnValue(normalizePath(expectedUserDataPath));
    jest
      .spyOn(service, 'getExpectedRuntimeNodePathForHost')
      .mockReturnValue('/tmp/dev-runtime/node');
    jest.spyOn(service, 'probeNativeHostPortDetailed').mockResolvedValue({
      ok: true,
      userDataPath: trustedForeignPath,
      runtimeNodePath: '/tmp/prod-runtime/node',
    });
    const discoverSpy = jest.spyOn(service, 'discoverNativeHostPort').mockResolvedValue(null);

    const resolvedPort = await service.resolveNativeHostPort();

    expect(resolvedPort).toBeNull();
    expect(discoverSpy).toHaveBeenCalled();
  });

  it('installs only dev-owned native host names in dev mode', async () => {
    process.env.AGLIT_NATIVE_HOST_OWNER = 'dev';
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'Aglit AI (Dev)');
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    expect(service.getNativeHostNamesForInstall()).toEqual(['com.aglit.ai.chrome_bridge.dev']);
  });

  it('installs only prod-owned native host names in prod mode', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    expect(service.getNativeHostNamesForInstall()).toEqual(['com.aglit.ai.chrome_bridge.prod']);
  });

  it('uses the production host secret when dev shares the signed Chrome extension', () => {
    const devUserDataPath = path.join(tempRoot, 'Aglit AI (Dev)');
    const prodUserDataPath = path.join(tempRoot, 'Aglit AI');
    fs.mkdirSync(devUserDataPath, { recursive: true });
    fs.mkdirSync(prodUserDataPath, { recursive: true });
    fs.writeFileSync(path.join(devUserDataPath, '.extension-secret'), 'dev-secret', 'utf8');
    fs.writeFileSync(path.join(prodUserDataPath, '.extension-secret'), 'prod-secret', 'utf8');
    process.env.AGLIT_USER_DATA_PATH = devUserDataPath;

    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    expect(service.getNativeHostOwnerMode()).toBe('prod');
    expect(service.getSecretFilePath()).toBe(path.join(prodUserDataPath, '.extension-secret'));
    expect(service.getSharedSecret()).toBe('prod-secret');
  });

  it('keeps the dev secret when unpacked extension development owns the native host', () => {
    const devUserDataPath = path.join(tempRoot, 'Aglit AI (Dev)');
    const prodUserDataPath = path.join(tempRoot, 'Aglit AI');
    fs.mkdirSync(devUserDataPath, { recursive: true });
    fs.mkdirSync(prodUserDataPath, { recursive: true });
    fs.writeFileSync(path.join(devUserDataPath, '.extension-secret'), 'dev-secret', 'utf8');
    fs.writeFileSync(path.join(prodUserDataPath, '.extension-secret'), 'prod-secret', 'utf8');
    process.env.AGLIT_USER_DATA_PATH = devUserDataPath;
    process.env.AGLIT_NATIVE_HOST_OWNER = 'dev';

    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    expect(service.getSecretFilePath()).toBe(path.join(devUserDataPath, '.extension-secret'));
    expect(service.getSharedSecret()).toBe('dev-secret');
  });

  it('matches the stable managed unpacked extension id when selecting a Chrome profile', () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const profileRoot = path.join(tempRoot, 'Chrome');
    const defaultProfile = path.join(profileRoot, 'Default');
    const managedExtensionPath = path.join(
      defaultProfile,
      'Extensions',
      'iofbnhmcehcinljmjnjgmneadmpjchag'
    );
    fs.mkdirSync(managedExtensionPath, { recursive: true });

    jest.spyOn(service, 'getChromeProfileRoots').mockReturnValue([profileRoot]);
    jest.spyOn(service, 'findInstalledExtensionIds').mockReturnValue([]);
    jest.spyOn(service, 'findExtensionIdsFromExtensionDirs').mockReturnValue([]);

    expect(service.resolvePreferredProfileDirectoryForExtension()).toBe('Default');
  });

  it('prefers the signed-in allen profile over an unsigned default profile when both have the extension', () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const profileRoot = path.join(tempRoot, 'Chrome');
    const defaultProfile = path.join(profileRoot, 'Default');
    const allenProfile = path.join(profileRoot, 'Profile 1');
    const extensionId = 'iofbnhmcehcinljmjnjgmneadmpjchag';
    fs.mkdirSync(path.join(defaultProfile, 'Extensions', extensionId), { recursive: true });
    fs.mkdirSync(path.join(allenProfile, 'Extensions', extensionId), { recursive: true });
    fs.writeFileSync(
      path.join(profileRoot, 'Local State'),
      JSON.stringify({
        profile: {
          info_cache: {
            Default: { name: 'Your Chrome', user_name: '' },
            'Profile 1': { name: 'aglit.ai', user_name: 'allen@aglit.ai' },
          },
        },
      }),
      'utf8'
    );

    jest.spyOn(service, 'getChromeProfileRoots').mockReturnValue([profileRoot]);
    jest.spyOn(service, 'findInstalledExtensionIds').mockReturnValue([]);
    jest.spyOn(service, 'findExtensionIdsFromExtensionDirs').mockReturnValue([]);

    expect(service.resolvePreferredProfileDirectoryForExtension()).toBe('Profile 1');
  });

  it('uses configured preferred Chrome profile email when selecting among signed-in profiles', () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const profileRoot = path.join(tempRoot, 'Chrome');
    const allenProfile = path.join(profileRoot, 'Profile 1');
    const qaProfile = path.join(profileRoot, 'Profile 2');
    const extensionId = 'iofbnhmcehcinljmjnjgmneadmpjchag';
    fs.mkdirSync(path.join(allenProfile, 'Extensions', extensionId), { recursive: true });
    fs.mkdirSync(path.join(qaProfile, 'Extensions', extensionId), { recursive: true });
    fs.writeFileSync(
      path.join(profileRoot, 'Local State'),
      JSON.stringify({
        profile: {
          info_cache: {
            'Profile 1': { name: 'aglit.ai', user_name: 'allen@aglit.ai' },
            'Profile 2': { name: 'QA', user_name: 'qa@aglit.ai' },
          },
        },
      }),
      'utf8'
    );
    process.env.AGLIT_PREFERRED_CHROME_PROFILE_EMAIL = 'qa@aglit.ai';

    jest.spyOn(service, 'getChromeProfileRoots').mockReturnValue([profileRoot]);
    jest.spyOn(service, 'findInstalledExtensionIds').mockReturnValue([]);
    jest.spyOn(service, 'findExtensionIdsFromExtensionDirs').mockReturnValue([]);

    expect(service.resolvePreferredProfileDirectoryForExtension()).toBe('Profile 2');
    delete process.env.AGLIT_PREFERRED_CHROME_PROFILE_EMAIL;
  });

  it('uses the configured canonical Chrome profile directory without email ambiguity', () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const profileRoot = path.join(tempRoot, 'Chrome');
    const extensionId = 'iofbnhmcehcinljmjnjgmneadmpjchag';
    fs.mkdirSync(path.join(profileRoot, 'Profile 1', 'Extensions', extensionId), {
      recursive: true,
    });
    fs.mkdirSync(path.join(profileRoot, 'Profile 2', 'Extensions', extensionId), {
      recursive: true,
    });
    process.env.AGLIT_CHROME_PROFILE_DIRECTORY = 'Profile 1';
    process.env.AGLIT_PREFERRED_CHROME_PROFILE_EMAIL = 'qa@aglit.ai';
    jest.spyOn(service, 'getChromeProfileRoots').mockReturnValue([profileRoot]);
    jest.spyOn(service, 'findInstalledExtensionIds').mockReturnValue([]);
    jest.spyOn(service, 'findExtensionIdsFromExtensionDirs').mockReturnValue([]);

    expect(service.resolvePreferredProfileDirectoryForExtension()).toBe('Profile 1');
  });

  it('does not select a managed Profile 1 that lacks the Aglit extension', () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const profileRoot = path.join(tempRoot, 'Chrome');
    const extensionId = 'iofbnhmcehcinljmjnjgmneadmpjchag';
    fs.mkdirSync(path.join(profileRoot, 'Profile 1'), { recursive: true });
    fs.mkdirSync(path.join(profileRoot, 'Profile 2', 'Extensions', extensionId), {
      recursive: true,
    });
    process.env.AGLIT_MANAGED_DEVICE = '1';
    jest.spyOn(service, 'getChromeProfileRoots').mockReturnValue([profileRoot]);
    jest.spyOn(service, 'findInstalledExtensionIds').mockReturnValue([]);
    jest.spyOn(service, 'findExtensionIdsFromExtensionDirs').mockReturnValue([]);

    expect(service.resolvePreferredProfileDirectoryForExtension()).toBe('Profile 2');
  });

  it('fails closed when the configured Chrome profile lacks the Aglit extension', () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const profileRoot = path.join(tempRoot, 'Chrome');
    const extensionId = 'iofbnhmcehcinljmjnjgmneadmpjchag';
    fs.mkdirSync(path.join(profileRoot, 'Profile 1'), { recursive: true });
    fs.mkdirSync(path.join(profileRoot, 'Profile 2', 'Extensions', extensionId), {
      recursive: true,
    });
    process.env.AGLIT_CHROME_PROFILE_DIRECTORY = 'Profile 1';
    jest.spyOn(service, 'getChromeProfileRoots').mockReturnValue([profileRoot]);
    jest.spyOn(service, 'findInstalledExtensionIds').mockReturnValue([]);
    jest.spyOn(service, 'findExtensionIdsFromExtensionDirs').mockReturnValue([]);

    expect(service.resolvePreferredProfileDirectoryForExtension()).toBeNull();
  });

  it('includes the stable managed unpacked extension id in native host allowed origins', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const nativeHostScriptPath = path.join(tempRoot, 'chrome-native-host.js');
    fs.writeFileSync(nativeHostScriptPath, 'process.exit(0);\n', 'utf8');
    jest.spyOn(service, 'resolveNativeHostScriptPath').mockReturnValue(nativeHostScriptPath);
    jest.spyOn(service, 'getChromeProfileRoots').mockReturnValue([path.join(tempRoot, 'Chrome')]);
    jest.spyOn(service, 'findInstalledExtensionIds').mockReturnValue([]);
    jest.spyOn(service, 'findExtensionIdsFromExtensionDirs').mockReturnValue([]);

    const result = await service.installNativeMessagingHost();

    expect(result.success).toBe(true);
    const manifestPath = path.join(
      tempRoot,
      'Chrome',
      'NativeMessagingHosts',
      'com.aglit.ai.chrome_bridge.prod.json'
    );
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      allowed_origins: string[];
    };
    expect(manifest.allowed_origins).toEqual(
      expect.arrayContaining([
        'chrome-extension://bbobmchijgohbkajmidhccpdgmdfinno/',
        'chrome-extension://eachkimkigjndnpfnaonddkfhpmahpkf/',
        'chrome-extension://iofbnhmcehcinljmjnjgmneadmpjchag/',
      ])
    );
  });

  it('discovers a connected legacy host when preferred-range host is healthy but disconnected', async () => {
    process.env.AGLIT_ALLOW_CROSS_INSTALL_NATIVE_HOST = '1';
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const expectedUserDataPath = path.join(tempRoot, 'Aglit AI');
    const trustedForeignPath = path.join(tempRoot, 'Aglit AI (Dev)');
    const portFilePath = path.join(tempRoot, 'logs', 'chrome-native-host.port');

    jest.spyOn(service, 'buildNativeHostCandidatePorts').mockReturnValue([49305, 49300]);
    jest
      .spyOn(service, 'getExpectedUserDataPathForHost')
      .mockReturnValue(normalizePath(expectedUserDataPath));
    jest
      .spyOn(service, 'getExpectedRuntimeNodePathForHost')
      .mockReturnValue('/tmp/prod-runtime/node');
    jest.spyOn(service, 'getNativeHostPortFilePath').mockReturnValue(portFilePath);
    const persistSpy = jest
      .spyOn(service, 'persistNativeHostPort')
      .mockImplementation(() => undefined);

    jest.spyOn(service, 'probeNativeHostPortDetailed').mockImplementation(async port => {
      if (port === 49305) {
        return {
          ok: true,
          userDataPath: expectedUserDataPath,
          runtimeNodePath: '/tmp/prod-runtime/node',
        };
      }
      if (port === 49300) {
        return {
          ok: true,
          userDataPath: trustedForeignPath,
          runtimeNodePath: '/tmp/dev-runtime/node',
        };
      }
      return { ok: false };
    });

    jest.spyOn(service, 'isNativeHostPortConnected').mockImplementation(async port => {
      if (port === 49305) {
        return false;
      }
      if (port === 49300) {
        return true;
      }
      return false;
    });

    const resolvedPort = await service.discoverConnectedNativeHostPort();

    expect(resolvedPort).toBe(49300);
    expect(persistSpy).toHaveBeenCalledWith(portFilePath, 49300);
  });

  it('selects a connected trusted packaged host in dev when no exact host exists', async () => {
    process.env.AGLIT_ALLOW_CROSS_INSTALL_NATIVE_HOST = '1';
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'Aglit AI (Dev)');
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const expectedUserDataPath = path.join(tempRoot, 'Aglit AI (Dev)');
    const trustedForeignPath = path.join(tempRoot, 'Aglit AI');
    const portFilePath = path.join(tempRoot, 'logs', 'chrome-native-host.port');

    jest.spyOn(service, 'buildNativeHostCandidatePorts').mockReturnValue([49305]);
    jest
      .spyOn(service, 'getExpectedUserDataPathForHost')
      .mockReturnValue(normalizePath(expectedUserDataPath));
    jest
      .spyOn(service, 'getExpectedRuntimeNodePathForHost')
      .mockReturnValue('/tmp/dev-runtime/node');
    const persistSpy = jest
      .spyOn(service, 'persistNativeHostPort')
      .mockImplementation(() => undefined);
    jest.spyOn(service, 'getNativeHostPortFilePath').mockReturnValue(portFilePath);

    jest.spyOn(service, 'probeNativeHostPortDetailed').mockResolvedValue({
      ok: true,
      userDataPath: trustedForeignPath,
      runtimeNodePath: '/tmp/prod-runtime/node',
    });
    jest.spyOn(service, 'isNativeHostPortConnected').mockResolvedValue(true);

    const resolvedPort = await service.discoverConnectedNativeHostPort();

    expect(resolvedPort).toBe(49305);
    expect(persistSpy).toHaveBeenCalledWith(portFilePath, 49305);
  });

  it('skips manifest refresh in smoke userData mode to avoid cross-install conflicts', async () => {
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'aglit-smoke-canary-userdata-test');
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const installSpy = jest
      .spyOn(service, 'installNativeMessagingHost')
      .mockResolvedValue({ success: true });

    await service.ensureNativeHostInstalled('test-smoke-skip');

    expect(installSpy).not.toHaveBeenCalled();
  });

  it('no-ops direct native host install in smoke userData mode', async () => {
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'aglit-smoke-release-userdata-test');
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const resolveHostSpy = jest.spyOn(service, 'resolveNativeHostScriptPath');

    const result = await service.installNativeMessagingHost();

    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
    expect(resolveHostSpy).not.toHaveBeenCalled();
  });

  it('normalizes and forwards allowed origins when setting a tab policy', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValue({ ok: true, allowedOrigins: ['https://example.com/*'] });

    const result = await service.setTabNetworkPolicy(123, {
      allowedOrigins: [
        'https://example.com/*',
        '  https://example.com/*  ',
        '',
        'https://example.com/*',
      ],
    });

    expect(result).toEqual({
      success: true,
      tabId: 123,
      allowedOrigins: ['https://example.com/*'],
      active: false,
    });
    expect(sendNativeMessageSpy).toHaveBeenCalledWith(
      {
        type: 'setNetworkPolicy',
        tabId: 123,
        allowedOrigins: ['https://example.com/*'],
      },
      5000
    );
  });

  it('clears tab network policy by sending an empty allowlist', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValue({ ok: true, allowedOrigins: [] });

    const result = await service.clearTabNetworkPolicy(456);

    expect(result).toEqual({ success: true });
    expect(sendNativeMessageSpy).toHaveBeenCalledWith(
      {
        type: 'setNetworkPolicy',
        tabId: 456,
        allowedOrigins: [],
      },
      5000
    );
  });

  it('returns a clear error when extension is unavailable', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(false);
    const sendNativeMessageSpy = jest.spyOn(service, 'sendNativeMessage');

    const result = await service.setTabNetworkPolicy(42, {
      allowedOrigins: ['https://example.com/*'],
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('Chrome extension not available');
    expect(sendNativeMessageSpy).not.toHaveBeenCalled();
  });

  it('marks client-request-id messages as safe to retry and auto-generates missing ids', () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    expect(
      service.isSafeNativeMessageRetry({
        type: 'openTab',
        clientRequestId: 'req-123',
      })
    ).toBe(true);

    const withIdentity = service.ensureNativeMessageRequestIdentity({ type: 'openTab' });
    expect(typeof withIdentity.clientRequestId).toBe('string');
    expect(withIdentity.clientRequestId.length).toBeGreaterThan(0);

    expect(
      service.isSafeNativeMessageRetry({
        type: 'executeScript',
        timeoutMs: ChromeExtensionService.PROBE_EXECUTE_JAVASCRIPT_TIMEOUT_MS,
        code: 'document.title',
      })
    ).toBe(false);
    expect(
      service.isSafeNativeMessageRetry({
        type: 'executeScript',
        timeoutMs: ChromeExtensionService.DEFAULT_EXECUTE_JAVASCRIPT_TIMEOUT_MS,
        code: 'document.title',
      })
    ).toBe(false);
    expect(service.isSafeNativeMessageRetry({ type: 'captureScreenshot' })).toBe(false);
    expect(service.isSafeNativeMessageRetry({ type: 'dispatchMouseClick' })).toBe(false);
  });

  it('opens the Chrome profile that already owns the extension', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: 'darwin',
    });
    const isChromeInstalledSpy = jest.spyOn(service, 'isChromeInstalled').mockResolvedValue(true);
    jest
      .spyOn(service, 'resolvePreferredProfileDirectoryForExtension')
      .mockReturnValue('Profile 1');
    const spawnSpy = jest.spyOn(service, 'spawnOwnedChrome').mockReturnValue({
      unref: jest.fn(),
    });

    let result: boolean;
    try {
      result = await service.bootstrapChromeWindowForExtension(
        'native-connection-closed',
        'https://console.aglit.ai/'
      );
    } finally {
      if (originalPlatformDescriptor) {
        Object.defineProperty(process, 'platform', originalPlatformDescriptor);
      }
    }

    expect(result).toBe(true);
    expect(isChromeInstalledSpy).toHaveBeenCalled();
    expect(spawnSpy).toHaveBeenCalledWith(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ['--profile-directory=Profile 1', 'https://console.aglit.ai/'],
      expect.any(Object)
    );
  });

  it('uses the installed-extension profile without requiring a prepared unpacked bundle', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: 'darwin',
    });
    jest.spyOn(service, 'isChromeInstalled').mockResolvedValue(true);
    jest.spyOn(service, 'resolvePreferredProfileDirectoryForExtension').mockReturnValue('Default');
    const spawnSpy = jest.spyOn(service, 'spawnOwnedChrome').mockReturnValue({
      unref: jest.fn(),
    });

    let result: boolean;
    try {
      result = await service.bootstrapChromeWindowForExtension(
        'native-connection-closed',
        'https://console.aglit.ai/'
      );
    } finally {
      if (originalPlatformDescriptor) {
        Object.defineProperty(process, 'platform', originalPlatformDescriptor);
      }
    }

    expect(result).toBe(true);
    expect(spawnSpy).toHaveBeenCalledWith(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ['--profile-directory=Default', 'https://console.aglit.ai/'],
      expect.any(Object)
    );
  });

  it('fails closed when no installed-extension profile can be resolved', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    jest.spyOn(service, 'isChromeInstalled').mockResolvedValue(true);
    jest.spyOn(service, 'resolvePreferredProfileDirectoryForExtension').mockReturnValue(null);
    const spawnSpy = jest.spyOn(service, 'spawnOwnedChrome');

    const result = await service.bootstrapChromeWindowForExtension(
      'open-tab-unavailable',
      'https://example.com/'
    );

    expect(result).toBe(false);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('rejects Playwright-managed Chromium symlink targets as Linux Chrome candidates', () => {
    const candidatePath = path.join(tempRoot, 'google-chrome');
    const playwrightChromePath = path.join(
      tempRoot,
      '.cache',
      'ms-playwright',
      'chromium-1217',
      'chrome-linux',
      'chrome'
    );
    fs.mkdirSync(path.dirname(playwrightChromePath), { recursive: true });
    fs.writeFileSync(playwrightChromePath, '#!/bin/sh\necho Chromium 147.0.7727.0\n');
    fs.chmodSync(playwrightChromePath, 0o755);
    fs.symlinkSync(playwrightChromePath, candidatePath);

    expect(isUsableLinuxChromeExecutable(candidatePath)).toBe(false);
  });

  it('bootstraps Chrome before opening a tab when skip availability hides a disconnected extension', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const bootstrapSpy = jest
      .spyOn(service, 'bootstrapChromeWindowForExtension')
      .mockResolvedValue(true);
    jest.spyOn(service, 'discoverConnectedNativeHostPort').mockResolvedValue(null);
    const refreshSpy = jest.spyOn(service, 'refreshAvailability');
    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValue({ ok: true, tabId: 123 });

    const result = await service.openTab('https://accounts.google.com/', {
      skipAvailabilityCheck: true,
      active: true,
    });

    expect(result).toEqual({ success: true, tabId: 123 });
    expect(bootstrapSpy).toHaveBeenCalledWith(
      'open-tab-unavailable',
      'https://accounts.google.com/'
    );
    expect(refreshSpy).toHaveBeenCalled();
    expect(sendNativeMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'openTab',
        url: 'https://accounts.google.com/',
        active: true,
      }),
      expect.any(Number)
    );
  });

  it('managed native discovery excludes a healthy lower-port host with the wrong extension', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    jest.spyOn(service, 'getExpectedManagedExtensionId').mockReturnValue('expected-id');
    jest.spyOn(service, 'probeNativeHostPortDetailed').mockResolvedValue({ ok: true });
    jest
      .spyOn(service, 'isNativeHostPortConnected')
      .mockImplementation(async (port: number) => port === 49326);
    expect(await service.findHealthyNativeHostPorts(49325, 49326)).toEqual([
      { port: 49326, probe: { ok: true } },
    ]);
  });

  it('managed native discovery replaces a persisted wrong-extension port before use', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const portFile = path.join(tempRoot, 'managed-native.port');
    fs.writeFileSync(portFile, '49325');
    jest.spyOn(service, 'getNativeHostPortFilePath').mockReturnValue(portFile);
    jest.spyOn(service, 'getExpectedManagedExtensionId').mockReturnValue('expected-id');
    jest.spyOn(service, 'probeNativeHostPortDetailed').mockResolvedValue({ ok: true });
    jest.spyOn(service, 'isNativeHostPortConnected').mockResolvedValue(false);
    const clear = jest.spyOn(service, 'clearNativeHostPortFile').mockImplementation(() => {});
    jest.spyOn(service, 'discoverNativeHostPort').mockResolvedValue(49326);
    expect(await service.resolveNativeHostPort()).toBe(49326);
    expect(clear).toHaveBeenCalled();
  });

  it('managed native status probe authenticates and requires the expected live identity', async () => {
    const http = require('node:http');
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    jest.spyOn(service, 'getExpectedManagedExtensionId').mockReturnValue('expected-id');
    jest.spyOn(service, 'ensureSharedSecret').mockReturnValue('fixture-authorization');
    let returnedId: string | undefined = 'wrong-id';
    let returnedVersion: string | undefined;
    const requests: Array<{ type: string; authenticated: boolean }> = [];
    const server = http.createServer((req: any, res: any) => {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        requests.push({
          type: JSON.parse(body).type,
          authenticated: Object.values(req.headers).includes('fixture-authorization'),
        });
        res.end(
          JSON.stringify({
            ok: true,
            message: 'pong',
            extensionId: returnedId,
            extensionVersion: returnedVersion,
          })
        );
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = server.address().port;
      expect(await service.isNativeHostPortConnected(port)).toBe(false);
      returnedId = undefined;
      expect(await service.isNativeHostPortConnected(port)).toBe(false);
      returnedVersion = '1.2.34';
      expect(await service.isNativeHostPortConnected(port)).toBe(false);
      returnedVersion = undefined;
      returnedId = 'expected-id';
      expect(await service.isNativeHostPortConnected(port)).toBe(true);
      expect(requests).toEqual(Array(4).fill({ type: 'status', authenticated: true }));
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('falls back to the live extension bridge when owned Chrome debugging is unavailable', async () => {
    const http = require('node:http');
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    jest.spyOn(service, 'isOwnedChromeCdpAvailable').mockResolvedValue(false);
    jest.spyOn(service, 'ensureSharedSecret').mockReturnValue('fixture-authorization');
    const requests: Array<{ type: string; active: boolean }> = [];
    const server = http.createServer((req: any, res: any) => {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        const message = JSON.parse(body);
        requests.push({ type: message.type, active: message.active });
        res.end(JSON.stringify({ ok: true, tabId: 73, windowId: 19 }));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = server.address().port;
      jest.spyOn(service, 'resolveNativeHostPort').mockResolvedValue(port);
      await expect(
        service.sendNativeMessage(
          { type: 'openTab', url: 'https://example.com/', active: false },
          5000
        )
      ).resolves.toMatchObject({ ok: true, tabId: 73, windowId: 19 });
      expect(requests).toEqual([{ type: 'openTab', active: false }]);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('reloads the exact prepared extension and waits for its live target version', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const key = Buffer.from('extension-key-fixture').toString('base64');
    const expectedId = Array.from(
      crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest().subarray(0, 16)
    )
      .map(byte => 'abcdefghijklmnop'[byte >> 4] + 'abcdefghijklmnop'[byte & 15])
      .join('');
    fs.writeFileSync(
      path.join(service.getExtensionInstallPath(), 'manifest.json'),
      JSON.stringify({ key, version: '1.2.49' })
    );
    jest
      .spyOn(service, 'getExtensionStatus')
      .mockResolvedValueOnce({ extensionId: expectedId, extensionVersion: '1.2.48' })
      .mockResolvedValueOnce({ extensionId: expectedId, extensionVersion: '1.2.49' });
    const reload = jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValue({ ok: true, extensionId: expectedId });
    jest.spyOn(service, 'sleep').mockResolvedValue(undefined);
    expect(await service.ensureInstalledBundleCurrent()).toBe(true);
    expect(reload).toHaveBeenCalledWith(
      { type: 'reloadExtension', expectedExtensionId: expectedId, expectedVersion: '1.2.49' },
      10000
    );
  });

  it('uses the matching managed CRX metadata identity for freshness', async () => {
    process.env.AGLIT_MANAGED_DEVICE = '1';
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const expectedId = Array.from(
      crypto.createHash('sha256').update(Buffer.from('a2V5', 'base64')).digest().subarray(0, 16)
    )
      .map(byte => 'abcdefghijklmnop'[byte >> 4] + 'abcdefghijklmnop'[byte & 15])
      .join('');
    const metadataRoot = path.join(
      process.env.AGLIT_USER_DATA_PATH!,
      'deploy',
      'chrome-extension-managed'
    );
    fs.mkdirSync(metadataRoot, { recursive: true });
    fs.writeFileSync(
      path.join(metadataRoot, 'metadata.json'),
      JSON.stringify({ extensionId: expectedId, version: '1.2.49' })
    );
    fs.mkdirSync(service.getExtensionInstallPath(), { recursive: true });
    fs.writeFileSync(
      path.join(service.getExtensionInstallPath(), 'manifest.json'),
      JSON.stringify({ key: 'a2V5', version: '1.2.49' })
    );
    jest
      .spyOn(service, 'getExtensionStatus')
      .mockResolvedValueOnce({ extensionId: expectedId, extensionVersion: '1.2.48' })
      .mockResolvedValueOnce({ extensionId: expectedId, extensionVersion: '1.2.49' });
    const reload = jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValue({ ok: true, extensionId: expectedId });
    jest.spyOn(service, 'sleep').mockResolvedValue(undefined);
    expect(await service.ensureInstalledBundleCurrent()).toBe(true);
    expect(reload).toHaveBeenCalledWith(
      { type: 'reloadExtension', expectedExtensionId: expectedId, expectedVersion: '1.2.49' },
      10000
    );
  });

  it('rejects a source-key unpacked bundle when managed metadata expects another identity', async () => {
    process.env.AGLIT_MANAGED_DEVICE = '1';
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const metadataRoot = path.join(
      process.env.AGLIT_USER_DATA_PATH!,
      'deploy',
      'chrome-extension-managed'
    );
    fs.mkdirSync(metadataRoot, { recursive: true });
    fs.writeFileSync(
      path.join(metadataRoot, 'metadata.json'),
      JSON.stringify({ extensionId: 'a'.repeat(32), version: '1.2.49' })
    );
    fs.mkdirSync(service.getExtensionInstallPath(), { recursive: true });
    fs.writeFileSync(
      path.join(service.getExtensionInstallPath(), 'manifest.json'),
      JSON.stringify({ key: 'a2V5', version: '1.2.49' })
    );
    const status = jest.spyOn(service, 'getExtensionStatus');
    expect(await service.ensureInstalledBundleCurrent()).toBe(false);
    expect(status).not.toHaveBeenCalled();
  });

  it('updates an installed legacy worker through its private page and closes only its own tab', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const key = Buffer.from('extension-key-fixture').toString('base64');
    const expectedId = Array.from(
      crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest().subarray(0, 16)
    )
      .map(byte => 'abcdefghijklmnop'[byte >> 4] + 'abcdefghijklmnop'[byte & 15])
      .join('');
    fs.writeFileSync(
      path.join(service.getExtensionInstallPath(), 'manifest.json'),
      JSON.stringify({ key, version: '1.2.49' })
    );
    jest
      .spyOn(service, 'getExtensionStatus')
      .mockResolvedValueOnce({ extensionVersion: '1.2.34' })
      .mockResolvedValue({ extensionId: expectedId, extensionVersion: '1.2.49' });
    jest.spyOn(service, 'sleep').mockResolvedValue(undefined);
    const open = jest
      .spyOn(service as any, 'openTab')
      .mockResolvedValue({ success: true, tabId: 123 });
    const close = jest.spyOn(service as any, 'closeTab').mockResolvedValue({ success: true });
    expect(await service.ensureInstalledBundleCurrent()).toBe(true);
    expect(open).toHaveBeenCalledWith(
      expect.stringContaining('chrome-extension://' + expectedId + '/managed-update.html'),
      expect.objectContaining({ active: false, allowWindowBootstrap: false })
    );
    expect(close).toHaveBeenCalledWith(123);
  });

  it('does not reload a different store extension to satisfy unpacked freshness', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    fs.writeFileSync(
      path.join(service.getExtensionInstallPath(), 'manifest.json'),
      JSON.stringify({ key: 'a2V5', version: '1.2.49' })
    );
    jest
      .spyOn(service, 'getExtensionStatus')
      .mockResolvedValue({ extensionId: 'other-store-id', extensionVersion: '1.2.49' });
    const reload = jest.spyOn(service, 'sendNativeMessage');
    jest.spyOn(service as any, 'openTab').mockResolvedValue({ success: false });
    expect(await service.ensureInstalledBundleCurrent()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not treat a reload acknowledgement as live version proof', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const key = Buffer.from('extension-key-fixture').toString('base64');
    const expectedId = Array.from(
      crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest().subarray(0, 16)
    )
      .map(byte => 'abcdefghijklmnop'[byte >> 4] + 'abcdefghijklmnop'[byte & 15])
      .join('');
    fs.writeFileSync(
      path.join(service.getExtensionInstallPath(), 'manifest.json'),
      JSON.stringify({ key, version: '1.2.49' })
    );
    jest
      .spyOn(service, 'getExtensionStatus')
      .mockResolvedValue({ extensionId: expectedId, extensionVersion: '1.2.48' });
    jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValue({ ok: true, extensionId: expectedId });
    jest.spyOn(service, 'sleep').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'openTab').mockResolvedValue({ success: false });
    let now = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => (now += 4000));
    expect(await service.ensureInstalledBundleCurrent()).toBe(false);
  });

  it('explicitly ensures the extension connection by launching Chrome when disconnected', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    jest.spyOn(service, 'ensureNativeHostInstalled').mockResolvedValue(undefined);
    const availabilitySpy = jest
      .spyOn(service, 'isExtensionAvailable')
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const bootstrapSpy = jest
      .spyOn(service, 'bootstrapChromeWindowForExtension')
      .mockResolvedValue(true);
    const refreshSpy = jest.spyOn(service, 'refreshAvailability');

    const connected = await service.ensureExtensionConnected('https://accounts.google.com/');

    expect(connected).toBe(true);
    expect(availabilitySpy).toHaveBeenCalledTimes(2);
    expect(bootstrapSpy).toHaveBeenCalledWith(
      'explicit-extension-ensure',
      'https://accounts.google.com/'
    );
    expect(refreshSpy).toHaveBeenCalled();
  });

  it('does not restart Chrome when extension ensure fails after bootstrap', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    jest.spyOn(service, 'ensureNativeHostInstalled').mockResolvedValue(undefined);
    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(false);
    jest.spyOn(service, 'bootstrapChromeWindowForExtension').mockResolvedValue(true);
    let now = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => {
      now += 10000;
      return now;
    });

    const connected = await service.ensureExtensionConnected('https://accounts.google.com/');

    expect(connected).toBe(false);
  });

  it('does not fall back to active tab when executeJavaScript receives a stale tabId', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValue({ ok: false, error: 'No tab with id: 123' });

    const result = await service.executeJavaScript('1 + 1', { tabId: 123 });

    expect(result.success).toBe(false);
    expect(result.error).toContain('No tab with id: 123');
    expect(sendNativeMessageSpy).toHaveBeenCalledTimes(1);
    expect(sendNativeMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'executeScript',
        tabId: 123,
      }),
      ChromeExtensionService.DEFAULT_EXECUTE_JAVASCRIPT_TIMEOUT_MS + 2500
    );
  });

  it('does not fall back to active tab when navigateTab receives a stale tabId', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValue({ ok: false, error: 'No tab with id: 321' });

    const result = await service.navigateTab('https://example.com/', { tabId: 321 });

    expect(result.success).toBe(false);
    expect(result.error).toContain('No tab with id: 321');
    expect(sendNativeMessageSpy).toHaveBeenCalledTimes(1);
    expect(sendNativeMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'navigateTab',
        tabId: 321,
        waitForLoad: true,
      }),
      expect.any(Number)
    );
  });

  it('does not fall back to active tab when setFileInputFiles receives a stale tabId', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValue({ ok: false, error: 'No tab with id: 777' });

    const result = await service.setFileInputFiles({
      tabId: 777,
      selector: 'input[type="file"]',
      filePaths: ['/tmp/a.txt'],
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('No tab with id: 777');
    expect(sendNativeMessageSpy).toHaveBeenCalledTimes(1);
    expect(sendNativeMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'setFileInputFiles',
        tabId: 777,
      }),
      expect.any(Number)
    );
  });

  it('serializes debugger-backed operations on the same tab', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    let resolveFirst!: (value: unknown) => void;
    const firstResponse = new Promise(resolve => {
      resolveFirst = resolve;
    });
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockImplementationOnce(() => firstResponse)
      .mockResolvedValueOnce({ ok: true, dataUrl: 'data:image/png;base64,abc123' });

    const firstPromise = service.executeJavaScript('1 + 1', { tabId: 42 });
    const secondPromise = service.captureScreenshot({ tabId: 42 });

    await new Promise(resolve => setImmediate(resolve));
    expect(sendNativeMessageSpy).toHaveBeenCalledTimes(1);

    resolveFirst({ ok: true, result: 2, tabId: 42 });

    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);

    expect(sendNativeMessageSpy).toHaveBeenCalledTimes(2);
    expect(sendNativeMessageSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: 'captureScreenshot',
        tabId: 42,
        allowFocus: false,
        timeoutMs: 10000,
      }),
      12000
    );
    expect(firstResult).toEqual(
      expect.objectContaining({
        success: true,
        result: 2,
        tabId: 42,
      })
    );
    expect(secondResult).toEqual(
      expect.objectContaining({
        success: true,
        dataUrl: 'data:image/png;base64,abc123',
      })
    );
  });

  it('allows debugger-backed operations on different tabs to proceed independently', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    const firstResponse = new Promise(resolve => {
      resolveFirst = resolve;
    });
    const secondResponse = new Promise(resolve => {
      resolveSecond = resolve;
    });
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockImplementationOnce(() => firstResponse)
      .mockImplementationOnce(() => secondResponse);

    const firstPromise = service.executeJavaScript('1 + 1', { tabId: 101 });
    const secondPromise = service.captureScreenshot({ tabId: 202 });

    await new Promise(resolve => setImmediate(resolve));
    expect(sendNativeMessageSpy).toHaveBeenCalledTimes(2);

    resolveFirst({ ok: true, result: 2, tabId: 101 });
    resolveSecond({ ok: true, dataUrl: 'data:image/png;base64,def456' });

    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);

    expect(firstResult).toEqual(
      expect.objectContaining({
        success: true,
        result: 2,
        tabId: 101,
      })
    );
    expect(secondResult).toEqual(
      expect.objectContaining({
        success: true,
        dataUrl: 'data:image/png;base64,def456',
      })
    );
  });

  it('releases the same-tab queue after a failed debugger-backed operation', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    let resolveFirst!: (value: unknown) => void;
    const firstResponse = new Promise(resolve => {
      resolveFirst = resolve;
    });
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockImplementationOnce(() => firstResponse)
      .mockResolvedValueOnce({ ok: true, dataUrl: 'data:image/png;base64,after-failure' });

    const firstPromise = service.executeJavaScript('1 + 1', { tabId: 77 });
    const secondPromise = service.captureScreenshot({ tabId: 77 });

    await new Promise(resolve => setImmediate(resolve));
    expect(sendNativeMessageSpy).toHaveBeenCalledTimes(1);

    resolveFirst({ ok: false, error: 'Native message "executeScript" timed out' });

    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);

    expect(firstResult).toEqual(
      expect.objectContaining({
        success: false,
        error: 'Native message "executeScript" timed out',
      })
    );
    expect(secondResult).toEqual(
      expect.objectContaining({
        success: true,
        dataUrl: 'data:image/png;base64,after-failure',
      })
    );
    expect(sendNativeMessageSpy).toHaveBeenCalledTimes(2);
    expect(sendNativeMessageSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: 'captureScreenshot',
        tabId: 77,
        allowFocus: false,
        timeoutMs: 10000,
      }),
      12000
    );
  });

  it('allows insertText to use the debugger fallback without deadlocking the same tab', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValueOnce({ ok: false, error: 'Unknown message type: insertText' })
      .mockResolvedValueOnce({ ok: true, result: null, tabId: 88 });

    const result = await service.insertText({
      tabId: 88,
      text: 'hello world',
    });

    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        tabId: 88,
      })
    );
    expect(sendNativeMessageSpy).toHaveBeenCalledTimes(2);
    expect(sendNativeMessageSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'insertText',
        tabId: 88,
        text: 'hello world',
      }),
      10000
    );
    expect(sendNativeMessageSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: 'sendDebuggerCommand',
        tabId: 88,
        method: 'Input.insertText',
        params: { text: 'hello world' },
      }),
      10000
    );
  });
});

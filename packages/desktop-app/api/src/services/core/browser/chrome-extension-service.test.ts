/// <reference types="jest" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ChromeExtensionService } from './chrome-extension-service';

interface NativeHostProbeResultShape {
  ok: boolean;
  userDataPath?: string | null;
  runtimeNodePath?: string | null;
}

type PrivateChromeExtensionService = any;

const normalizePath = (candidate: string): string =>
  path.normalize(candidate).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

describe('ChromeExtensionService cross-install native host fallback', () => {
  let tempRoot: string;
  let originalUserDataPath: string | undefined;
  let originalSmokeManifestRefresh: string | undefined;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chrome-host-fallback-'));
    originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    originalSmokeManifestRefresh = process.env.AGLIT_SMOKE_ALLOW_NATIVE_HOST_MANIFEST_REFRESH;
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'Aglit AI');
    delete process.env.AGLIT_SMOKE_ALLOW_NATIVE_HOST_MANIFEST_REFRESH;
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
    fs.rmSync(tempRoot, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('discovers a trusted cross-install native host in legacy range when preferred range is empty', async () => {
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

  it('rejects a trusted cross-install native host in dev discovery', async () => {
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'Aglit AI (Dev)');
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    const expectedUserDataPath = path.join(tempRoot, 'Aglit AI (Dev)');
    const trustedForeignPath = path.join(tempRoot, 'Aglit AI');

    const findHealthySpy = jest
      .spyOn(service, 'findHealthyNativeHostPorts')
      .mockImplementation(async (startPort, _endPort) => {
        if (startPort === 49300) {
          return [];
        }
        return [
          {
            port: 49305,
            probe: {
              ok: true,
              userDataPath: trustedForeignPath,
              runtimeNodePath: '/tmp/prod-runtime/node',
            },
          },
        ];
      });

    jest.spyOn(service, 'getNativeHostPortRange').mockReturnValue({ start: 49300, end: 49304 });
    jest
      .spyOn(service, 'getExpectedUserDataPathForHost')
      .mockReturnValue(normalizePath(expectedUserDataPath));
    jest
      .spyOn(service, 'getExpectedRuntimeNodePathForHost')
      .mockReturnValue('/tmp/dev-runtime/node');

    const resolvedPort = await service.discoverNativeHostPort();

    expect(resolvedPort).toBeNull();
    expect(findHealthySpy).toHaveBeenCalledWith(49300, 49304);
    expect(findHealthySpy).toHaveBeenCalledWith(49300, 49310);
  });

  it('rejects a trusted cross-install port file in dev and re-discovers', async () => {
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

  it('installs prod, legacy, and dev native host names in dev mode', async () => {
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'Aglit AI (Dev)');
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    expect(service.getNativeHostNamesForInstall()).toEqual([
      'com.aglit.ai.chrome_bridge.dev',
      'com.aglit.ai.chrome_bridge',
      'com.aglit.ai.chrome_bridge.prod',
    ]);
  });

  it('discovers a connected legacy host when preferred-range host is healthy but disconnected', async () => {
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

  it('does not select a connected trusted cross-install host in dev when no exact host exists', async () => {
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

    expect(resolvedPort).toBeNull();
    expect(persistSpy).not.toHaveBeenCalled();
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
        'HTTPS://EXAMPLE.COM/*',
        '  https://example.com/*  ',
        '',
        'HTTPS://EXAMPLE.COM/*',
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
      10000
    );
  });

  it('does not fall back to active tab when navigateTab receives a stale tabId', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;

    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(true);
    const sendNativeMessageSpy = jest
      .spyOn(service, 'sendNativeMessage')
      .mockResolvedValue({ ok: false, error: 'No tab with id: 321' });

    const result = await service.navigateTab('https://example.com', { tabId: 321 });

    expect(result.success).toBe(false);
    expect(result.error).toContain('No tab with id: 321');
    expect(sendNativeMessageSpy).toHaveBeenCalledTimes(1);
    expect(sendNativeMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'navigateTab',
        tabId: 321,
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
});

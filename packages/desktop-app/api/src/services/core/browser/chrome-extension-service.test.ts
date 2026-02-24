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

interface PrivateChromeExtensionService extends ChromeExtensionService {
  discoverNativeHostPort(): Promise<number | null>;
  discoverConnectedNativeHostPort(): Promise<number | null>;
  ensureNativeHostInstalled(reason: string): Promise<void>;
  resolveNativeHostPort(): Promise<number | null>;
  buildNativeHostCandidatePorts(): number[];
  isNativeHostPortConnected(port: number): Promise<boolean>;
  findHealthyNativeHostPorts(
    startPort: number,
    endPort: number
  ): Promise<Array<{ port: number; probe: NativeHostProbeResultShape }>>;
  getNativeHostPortRange(): { start: number; end: number };
  getExpectedUserDataPathForHost(): string;
  getExpectedRuntimeNodePathForHost(): string | null;
  getNativeHostPortFilePath(): string;
  persistNativeHostPort(portFile: string, port: number): void;
  probeNativeHostPortDetailed(port: number): Promise<NativeHostProbeResultShape>;
  resolveNativeHostScriptPath(): string | null;
  installNativeMessagingHost(): Promise<{ success: boolean; path?: string; error?: string }>;
}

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
});

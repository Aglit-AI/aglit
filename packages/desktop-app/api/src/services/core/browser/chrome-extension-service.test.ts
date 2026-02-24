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
  resolveNativeHostPort(): Promise<number | null>;
  findHealthyNativeHostPorts(
    startPort: number,
    endPort: number
  ): Promise<Array<{ port: number; probe: NativeHostProbeResultShape }>>;
  getNativeHostPortRange(): { start: number; end: number };
  getExpectedUserDataPathForHost(): string;
  getExpectedRuntimeNodePathForHost(): string | null;
  getNativeHostPortFilePath(): string;
  probeNativeHostPortDetailed(port: number): Promise<NativeHostProbeResultShape>;
}

const normalizePath = (candidate: string): string =>
  path.normalize(candidate).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

describe('ChromeExtensionService cross-install native host fallback', () => {
  let tempRoot: string;
  let originalUserDataPath: string | undefined;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chrome-host-fallback-'));
    originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    process.env.AGLIT_USER_DATA_PATH = path.join(tempRoot, 'Aglit AI');
  });

  afterEach(() => {
    if (originalUserDataPath === undefined) {
      delete process.env.AGLIT_USER_DATA_PATH;
    } else {
      process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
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
});

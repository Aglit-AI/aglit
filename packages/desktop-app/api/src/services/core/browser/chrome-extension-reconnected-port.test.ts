/// <reference types="jest" />
import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ChromeExtensionService } from './chrome-extension-service';

type PrivateChromeExtensionService = any;

describe('ChromeExtensionService reconnected native host recovery', () => {
  let tempRoot: string;
  let originalUserDataPath: string | undefined;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chrome-reconnected-host-'));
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

  it('reuses an authenticated reconnected host before attempting Chrome bootstrap', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    jest.spyOn(service, 'ensureNativeHostInstalled').mockResolvedValue(undefined);
    jest.spyOn(service, 'isExtensionAvailable').mockResolvedValue(false);
    jest.spyOn(service, 'discoverConnectedNativeHostPort').mockResolvedValue(49305);
    const bootstrap = jest
      .spyOn(service, 'bootstrapChromeWindowForExtension')
      .mockResolvedValue(true);

    await expect(service.ensureExtensionConnected('https://console.aglit.app/')).resolves.toBe(
      true
    );
    expect(bootstrap).not.toHaveBeenCalled();
    expect(service.extensionAvailable).toBe(true);
  });

  it('opens a background tab and views only its explicit tab id through the reconnected host', async () => {
    const service = new ChromeExtensionService() as unknown as PrivateChromeExtensionService;
    jest.spyOn(service, 'ensureAvailable').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    jest.spyOn(service, 'discoverConnectedNativeHostPort').mockResolvedValue(49305);
    const bootstrap = jest
      .spyOn(service, 'bootstrapChromeWindowForExtension')
      .mockResolvedValue(true);
    const sendNativeMessage = jest
      .spyOn(service, 'sendNativeMessage')
      .mockImplementation(async (...args: unknown[]) => {
        const message = args[0] as Record<string, unknown>;
        if (message.type === 'openTab') {
          return { ok: true, tabId: 73, windowId: 19 };
        }
        if (message.type === 'captureScreenshot') {
          return { ok: true, dataUrl: 'data:image/png;base64,proof' };
        }
        return { ok: false, error: 'Unexpected message' };
      });

    const opened = await service.openTab('https://console.aglit.app/', {
      active: false,
      newWindow: false,
      allowWindowBootstrap: true,
    });
    expect(opened).toEqual({ success: true, tabId: 73 });
    await expect(
      service.captureScreenshot({ tabId: opened.tabId, allowFocus: false })
    ).resolves.toEqual({ success: true, dataUrl: 'data:image/png;base64,proof' });

    expect(bootstrap).not.toHaveBeenCalled();
    expect(sendNativeMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'openTab',
        active: false,
        newWindow: false,
      }),
      expect.any(Number)
    );
    expect(sendNativeMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: 'captureScreenshot',
        tabId: 73,
        allowFocus: false,
      }),
      6000
    );
  });
});

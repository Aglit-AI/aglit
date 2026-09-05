/// <reference types="jest" />

require('reflect-metadata');

jest.mock('../../../../../core/desktop/windows-webrtc-input-worker', () => ({
  dispatchWinWebRtcInput: jest.fn(async () => undefined),
}));

const {
  dispatchWinWebRtcInput,
} = require('../../../../../core/desktop/windows-webrtc-input-worker');
const { WindowsDesktopAutomation } = require('./WindowsDesktopAutomation');

const originalPlatform = process.platform;
const originalManaged = process.env.AGLIT_MANAGED_DEVICE;

const setProcessPlatform = (platform: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  });
};

describe('WindowsDesktopAutomation native input helper routing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setProcessPlatform('win32');
    process.env.AGLIT_MANAGED_DEVICE = '1';
  });

  afterAll(() => {
    setProcessPlatform(originalPlatform);
    if (originalManaged == null) {
      delete process.env.AGLIT_MANAGED_DEVICE;
    } else {
      process.env.AGLIT_MANAGED_DEVICE = originalManaged;
    }
  });

  it('routes clicks through the native input helper', async () => {
    const automation = new WindowsDesktopAutomation();

    await automation.click(12.4, 33.6, 'left');

    expect(dispatchWinWebRtcInput).toHaveBeenCalledWith(
      { type: 'click', x: 12, y: 34, clickType: 'left', holdMs: 8 },
      undefined,
      undefined
    );
    expect(automation.getAutomationMethod()).toBe('windows_input_helper');
  });

  it('routes typing through the native input helper', async () => {
    const automation = new WindowsDesktopAutomation();

    await automation.type('hello');

    expect(dispatchWinWebRtcInput).toHaveBeenCalledWith(
      { type: 'type', text: 'hello' },
      undefined,
      undefined
    );
  });

  it('routes cursor moves fire-and-forget through the native input helper', async () => {
    const automation = new WindowsDesktopAutomation();

    await automation.moveCursor(40.2, 55.7);

    expect(dispatchWinWebRtcInput).toHaveBeenCalledWith({ type: 'move', x: 40, y: 56 }, undefined, {
      waitForResponse: false,
    });
  });

  it('falls back to PowerShell when the native helper is unavailable', async () => {
    jest.mocked(dispatchWinWebRtcInput).mockRejectedValueOnce(new Error('helper missing'));
    const automation = new WindowsDesktopAutomation();
    const runner = jest.spyOn(automation, 'runPersistentInputScript').mockResolvedValue(true);

    await automation.type('hello');

    expect(runner).toHaveBeenCalled();
    expect(String(runner.mock.calls[0]?.[0])).toContain('SendUnicodeText');
  });
});

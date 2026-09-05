/// <reference types="jest" />

require('reflect-metadata');

jest.mock('../../../../../core/desktop/windows-webrtc-input-worker', () => ({
  dispatchWinWebRtcInput: jest.fn(async () => {
    throw new Error('native helper disabled in hotpath tests');
  }),
}));

const { WindowsDesktopAutomation } = require('./WindowsDesktopAutomation');
const { PersistentPowerShellInputBridge } = require('./PersistentPowerShellInputBridge');

describe('WindowsDesktopAutomation managed input hot path', () => {
  const originalManaged = process.env.AGLIT_MANAGED_DEVICE;
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');

  beforeAll(() => {
    process.env.AGLIT_MANAGED_DEVICE = '1';
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });
  });

  afterAll(() => {
    if (originalManaged == null) {
      delete process.env.AGLIT_MANAGED_DEVICE;
    } else {
      process.env.AGLIT_MANAGED_DEVICE = originalManaged;
    }
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform);
    }
  });

  it('types through SendInput unicode instead of SendKeys', async () => {
    const automation = new WindowsDesktopAutomation();
    const runner = jest.spyOn(automation, 'runPersistentInputScript').mockResolvedValue(true);

    await automation.type('hello');

    const script = String(runner.mock.calls[0]?.[0]);
    expect(script).toContain('SendUnicodeText');
    expect(script).toContain('hello');
    expect(script).not.toContain('SendWait');
    expect(script).not.toContain('SendKeys');
  });

  it('coalesces cursor moves without waiting for PowerShell', async () => {
    const automation = new WindowsDesktopAutomation();
    const enqueue = jest.fn();
    automation.persistentInputBridge.enqueueCoalesced = enqueue;

    const started = Date.now();
    await automation.moveCursor(12, 34);
    await automation.moveCursor(56, 78);
    expect(Date.now() - started).toBeLessThan(50);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(String(enqueue.mock.calls[1]?.[0])).toContain('56');
    expect(String(enqueue.mock.calls[1]?.[0])).toContain('78');
  });
});

describe('PersistentPowerShellInputBridge cursor coalescing', () => {
  it('keeps only the latest queued script while one command is in flight', async () => {
    const bridge = new PersistentPowerShellInputBridge('powershell.exe', '', 1000);
    let resolveFirst: (() => void) | undefined;
    const firstRun = new Promise<void>(resolve => {
      resolveFirst = resolve;
    });
    const run = jest
      .spyOn(bridge, 'run')
      .mockImplementationOnce(() => firstRun)
      .mockResolvedValue(undefined);

    bridge.enqueueCoalesced('move-1');
    bridge.enqueueCoalesced('move-2');
    bridge.enqueueCoalesced('move-3');

    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toBe('move-1');

    resolveFirst?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(run.mock.calls.map(call => call[0])).toEqual(['move-1', 'move-3']);
  });
});

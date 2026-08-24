/// <reference types="jest" />

require('reflect-metadata');

const { WindowsDesktopAutomation } = require('./WindowsDesktopAutomation');

describe('WindowsDesktopAutomation exact-window background input', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');

  beforeAll(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });
  });

  afterAll(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform);
    }
  });

  it('fails closed when background typing has no exact HWND', async () => {
    const automation = new WindowsDesktopAutomation();
    const runner = jest.spyOn(automation as any, 'runPowerShellJson');

    await expect(automation.typeToProcess(4242, 'hello')).resolves.toEqual({
      success: false,
      error: 'Windows background typing requires an exact window handle.',
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it('targets the requested HWND, verifies ownership, and checks PostMessage results', async () => {
    const automation = new WindowsDesktopAutomation();
    const runner = jest
      .spyOn(automation as any, 'runPowerShellJson')
      .mockResolvedValue({ success: true });

    await expect(
      automation.typeToProcess(4242, 'hello', { windowNumber: 991, pressEnter: true })
    ).resolves.toEqual({ success: true });

    const script = String(runner.mock.calls[0]?.[0]);
    expect(script).toContain('$handle = [IntPtr]991');
    expect(script).toContain('GetWindowThreadProcessId($handle, [ref]$ownerPid)');
    expect(script).toContain('$ownerPid -ne 4242');
    expect(script).not.toContain('MainWindowHandle');
    expect(script).toContain('if (-not [NativeAutomation.User32]::PostMessage');
    expect(script).toContain('rejected background text input');
    expect(script).toContain('rejected Enter key down');
  });

  it('requires the same exact HWND for background key input', async () => {
    const automation = new WindowsDesktopAutomation();
    const runner = jest
      .spyOn(automation as any, 'runPowerShellJson')
      .mockResolvedValue({ success: true });

    await expect(automation.sendKeyToProcess(4242, 36)).resolves.toEqual({
      success: false,
      error: 'Windows background key input requires an exact window handle.',
    });
    expect(runner).not.toHaveBeenCalled();

    await expect(automation.sendKeyToProcess(4242, 36, { windowNumber: 991 })).resolves.toEqual({
      success: true,
    });
    const script = String(runner.mock.calls[0]?.[0]);
    expect(script).toContain('$handle = [IntPtr]991');
    expect(script).toContain('$ownerPid -ne 4242');
    expect(script).not.toContain('MainWindowHandle');
    expect(script).toContain('rejected key down');
    expect(script).toContain('rejected key up');
  });
});

/// <reference types="jest" />

const { MoveCursorTool } = require('./move-cursor');

describe('MoveCursorTool process isolation', () => {
  it('uses process-scoped movement for a macOS app window', async () => {
    if (process.platform !== 'darwin') return;
    const desktopService = {
      checkPlatformSupported: jest.fn(),
      getWindowById: jest.fn().mockResolvedValue({
        id: 1305,
        ownerProcessId: 4804,
        bounds: { x: 120, y: 120, width: 600, height: 400 },
      }),
      validateCoordinates: jest.fn().mockResolvedValue({ valid: true }),
      moveCursorInProcess: jest.fn().mockResolvedValue({ success: true }),
      moveCursor: jest.fn(),
      getAutomationMethod: jest.fn().mockReturnValue('macos_input_helper'),
    };
    const tool = new MoveCursorTool(desktopService);

    const result = await tool.execute({
      appId: 'com.apple.TextEdit',
      windowId: '1305',
      x: 280,
      y: 180,
    });

    expect(result.isError).toBe(false);
    expect(desktopService.moveCursorInProcess).toHaveBeenCalledWith(4804, 400, 300);
    expect(desktopService.moveCursor).not.toHaveBeenCalled();
  });
});

/// <reference types="jest" />

const { DesktopKeyTool } = require('./key');

describe('DesktopKeyTool background chords', () => {
  it('separates modifier keys from the process-scoped key press', async () => {
    const desktopService = {
      getWindowById: jest.fn().mockResolvedValue({
        id: 1305,
        title: 'Untitled 2',
        appId: 'com.apple.TextEdit',
        ownerName: 'TextEdit',
        ownerProcessId: 4804,
        bounds: { x: 120, y: 120, width: 600, height: 400 },
      }),
      sendKeyToProcess: jest.fn().mockResolvedValue({ success: true }),
      sendKeyAction: jest.fn().mockResolvedValue(undefined),
      getAutomationMethod: jest.fn().mockReturnValue('macos_input_helper'),
    };
    const tool = new DesktopKeyTool(desktopService);
    tool.getAppNameFromBundleId = jest.fn().mockResolvedValue('TextEdit');
    tool.captureAppFrameAfterAction = jest.fn().mockResolvedValue(undefined);

    const result = await tool.execute(
      {
        action: 'key',
        appId: 'com.apple.TextEdit',
        windowId: '1305',
        keys: ['CMD', 'Z'],
        __userInitiated: true,
      },
      { agentId: 'agent', sessionId: 'session' }
    );

    expect(result.isError).toBe(false);
    expect(desktopService.sendKeyToProcess).toHaveBeenCalledWith(4804, 6, { command: true });
    expect(desktopService.sendKeyAction).not.toHaveBeenCalled();
  });
});

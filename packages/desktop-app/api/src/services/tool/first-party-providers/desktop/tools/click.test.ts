/// <reference types="jest" />

const { DesktopClickTool } = require('./click');

const makeWindow = (overrides = {}) => ({
  id: 2085,
  title: 'Untitled',
  appId: 'com.meridian.desktop',
  ownerName: 'Meridian',
  ownerProcessId: 1234,
  bounds: { x: 0, y: 34, width: 1052, height: 989 },
  isFrontmost: true,
  ...overrides,
});

describe('DesktopClickTool', () => {
  const buildTool = () => {
    const desktopService = {
      getWindowById: jest.fn().mockResolvedValue(makeWindow()),
      validateCoordinates: jest.fn().mockResolvedValue({ valid: true }),
      clickInProcess: jest.fn().mockResolvedValue({ success: true }),
      click: jest.fn().mockResolvedValue(undefined),
      getAutomationMethod: jest.fn().mockReturnValue('applescript'),
    };

    const tool = new DesktopClickTool(desktopService);
    tool.getAppNameFromBundleId = jest.fn().mockResolvedValue('Meridian');
    tool.captureAppFrameAfterAction = jest.fn().mockResolvedValue(undefined);
    tool.buildClickAnnotation = jest.fn().mockResolvedValue(null);

    return { tool, desktopService };
  };

  it('does not implicitly scale window-relative coordinates from prior screenshot metadata', async () => {
    const { tool, desktopService } = buildTool();
    tool.getLatestScreenshotMetadataForWindow = jest.fn().mockResolvedValue({
      appBundleId: 'com.meridian.desktop',
      windowId: '2085',
      screenshotPath: '/tmp/meridian.webp',
      imageWidth: 2104,
      imageHeight: 1978,
    });

    const result = await tool.execute(
      {
        action: 'click',
        appId: 'com.meridian.desktop',
        windowId: '2085',
        x: 1008,
        y: 931,
        __userInitiated: true,
      },
      { agentId: 'agent', sessionId: 'session' }
    );

    expect(result.isError).toBe(false);
    expect(tool.getLatestScreenshotMetadataForWindow).not.toHaveBeenCalled();
    expect(desktopService.clickInProcess).toHaveBeenCalledWith(1234, 1008, 965, 'left');
    expect(desktopService.click).not.toHaveBeenCalled();
    expect(result._meta.windowCoordinates).toEqual({ x: 1008, y: 931 });
    expect(result._meta.screenCoordinates).toEqual({ x: 1008, y: 965 });
  });

  it('scales coordinates only when screenshot dimensions are explicitly provided', async () => {
    const { tool, desktopService } = buildTool();

    const result = await tool.execute(
      {
        action: 'click',
        appId: 'com.meridian.desktop',
        windowId: '2085',
        x: 1008,
        y: 931,
        screenshotWidth: 2104,
        screenshotHeight: 1978,
        __userInitiated: true,
      },
      { agentId: 'agent', sessionId: 'session' }
    );

    expect(result.isError).toBe(false);
    expect(desktopService.clickInProcess).toHaveBeenCalledWith(1234, 504, 500, 'left');
    expect(desktopService.click).not.toHaveBeenCalled();
    expect(result._meta.windowCoordinates).toEqual({ x: 504, y: 466 });
    expect(result._meta.screenCoordinates).toEqual({ x: 504, y: 500 });
  });

  it('does not fall back to global input when a user-initiated macOS app click fails', async () => {
    if (process.platform !== 'darwin') {
      return;
    }

    const { tool, desktopService } = buildTool();
    desktopService.clickInProcess.mockResolvedValue({
      success: false,
      error: 'scoped input unavailable',
    });

    const result = await tool.execute(
      {
        action: 'click',
        appId: 'com.meridian.desktop',
        windowId: '2085',
        x: 100,
        y: 100,
        __userInitiated: true,
      },
      { agentId: 'agent', sessionId: 'session' }
    );

    expect(result.isError).toBe(true);
    expect(desktopService.click).not.toHaveBeenCalled();
  });
});

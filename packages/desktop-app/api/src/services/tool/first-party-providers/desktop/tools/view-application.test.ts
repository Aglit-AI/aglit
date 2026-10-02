const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');

export {};

if (!global.ReadableStream) {
  global.ReadableStream = ReadableStream;
}
if (!global.MessagePort) {
  global.MessagePort = MessagePort;
}
if (!global.MessageChannel) {
  global.MessageChannel = MessageChannel;
}

const { DesktopViewTool } = require('./view-application');

const makeWindow = (overrides = {}) => ({
  id: 1,
  title: 'Window',
  appId: 'com.meridian.desktop',
  ownerName: 'Meridian',
  bounds: { x: 0, y: 0, width: 1200, height: 800 },
  isFrontmost: false,
  ...overrides,
});

describe('DesktopViewTool', () => {
  it('routes an explicit display to whole-screen capture without resolving an app window', async () => {
    const service = { checkPlatformSupported: jest.fn(), getWindows: jest.fn() };
    const tool = new DesktopViewTool(service);
    tool.executeDesktopView = jest.fn().mockResolvedValue({ content: [] });
    await tool.execute({ action: 'view', display: 1 }, { agentId: 'agent', sessionId: 'session' });
    expect(tool.executeDesktopView).toHaveBeenCalledWith(
      { action: 'view', display: 1 }, expect.objectContaining({ agentId: 'agent', sessionId: 'session' })
    );
    expect(service.getWindows).not.toHaveBeenCalled();
  });

  it('captures only the requested display and rejects a missing display', async () => {
    const tool = new DesktopViewTool({ getDisplays: jest.fn().mockResolvedValue([{ id: '1' }, { id: '2' }]) });
    await expect(tool.getRequestedDisplays(2)).resolves.toEqual([{ id: '2' }]);
    await expect(tool.getRequestedDisplays(3)).rejects.toThrow('Display 3 not found');
  });

  it.each([false, true])('returns whole-display image resources for fresh and reused frames (reused=%s)', async reused => {
    const { container } = require('tsyringe');
    const resolve = jest.spyOn(container, 'resolve').mockReturnValue({
      publishDesktopFrame: jest.fn().mockResolvedValue(undefined),
      annotateStreamAction: jest.fn().mockResolvedValue(undefined),
      touchStreamActivity: jest.fn(),
    });
    try {
      const bounds = { x: 0, y: 0, width: 1440, height: 900 };
      const screenshotPath = '/Users/test/Library/Application Support/Aglit AI/agents/agent/sessions/session/desktop/frame.webp';
      const uri = '/session-assets/agent/session/desktop/frame.webp';
      const tool = new DesktopViewTool({ getDisplays: jest.fn().mockResolvedValue([{ id: '1', primary: true, bounds }]) });
      tool.collectLiveStreamFrames = jest.fn().mockResolvedValue(reused ? [{
        displayId: 1, screenshotPath, bounds,
      }] : []);
      tool.captureDisplayScreenshot = jest.fn().mockResolvedValue({
        filename: 'frame.webp', format: 'webp', screenshotPath, screenshotSessionAssetUri: uri,
      });
      const result = await tool.executeDesktopView({ fast: reused }, { agentId: 'agent', sessionId: 'session' });
      expect(result.isError).toBe(false);
      expect(result.content).toContainEqual(expect.objectContaining({
        type: 'resource_link', uri,
        _meta: expect.objectContaining({ 'x-type-subtype': 'image', appId: 'desktop', displayBounds: bounds }),
      }));
      expect(tool.captureDisplayScreenshot).toHaveBeenCalledTimes(reused ? 0 : 1);
      expect(tool.collectLiveStreamFrames).toHaveBeenCalledTimes(reused ? 1 : 0);
    } finally {
      resolve.mockRestore();
    }
  });

  it('requests display-sized pixels so native screenshots do not introduce letterbox padding', async () => {
    const captureDisplayScreenshot = jest.fn().mockResolvedValue(undefined);
    const tool = new DesktopViewTool({ desktopCapturerService: { captureDisplayScreenshot }, publishDesktopFrame: jest.fn().mockResolvedValue(undefined) });
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-display-geometry-'));
    tool.resolveSessionDirectories = jest.fn().mockReturnValue({ sessionPath: dir });
    tool.persistScreenshotAsset = jest.fn().mockResolvedValue(path.join(dir, 'screen.webp'));
    tool.recordScreenshotIndexEntry = jest.fn().mockResolvedValue(undefined);
    try {
      await tool.captureDisplayScreenshot({ id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 } },
        { agentId: 'agent', sessionId: 'session' });
      expect(captureDisplayScreenshot).toHaveBeenCalledWith('1', expect.any(String), expect.objectContaining({ width: 1440, height: 900 }));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('maps global and agent-scoped screenshots to remotely renderable session asset URIs', () => {
    const tool = new DesktopViewTool({});

    expect(
      tool.toSessionAssetUri(
        '/Users/test/Library/Application Support/Aglit AI/sessions/session-1/apps/app/frame.webp'
      )
    ).toBe('/session-assets/sessions/session-1/apps/app/frame.webp');
    expect(
      tool.toSessionAssetUri(
        '/Users/test/Library/Application Support/Aglit AI/agents/agent-1/sessions/session-2/apps/app/frame.webp'
      )
    ).toBe('/session-assets/agent-1/session-2/apps/app/frame.webp');
  });

  it('fails fast on the prioritized window instead of cascading across all app windows', async () => {
    const desktopService = {
      checkPlatformSupported: jest.fn(),
      getWindows: jest
        .fn()
        .mockResolvedValue([
          makeWindow({ id: 101, title: 'Frontmost', isFrontmost: true }),
          makeWindow({ id: 202, title: 'Second', isFrontmost: false }),
          makeWindow({ id: 303, title: 'Third', isFrontmost: false }),
        ]),
    };

    const tool = new DesktopViewTool(desktopService);
    tool.getAppNameFromBundleId = jest.fn().mockResolvedValue('Meridian');
    tool.resolveIncludeFlag = jest.fn().mockReturnValue(false);
    tool.prepareWindowForCapture = jest.fn().mockResolvedValue(undefined);
    tool.tryReuseLiveStreamWindowCapture = jest.fn().mockResolvedValue(null);
    tool.captureWindowScreenshot = jest.fn().mockRejectedValue(new Error('capture failed'));
    tool.markAppStreamError = jest.fn().mockResolvedValue(undefined);

    const result = await tool.execute(
      { action: 'view', appId: 'com.meridian.desktop' },
      { agentId: 'agent', sessionId: 'session' }
    );

    expect(result.isError).toBe(true);
    expect(tool.captureWindowScreenshot).toHaveBeenCalledTimes(1);
    expect(tool.captureWindowScreenshot.mock.calls[0][0].id).toBe(101);

    const errorMeta = result._meta?.error;
    expect(errorMeta.failures).toHaveLength(1);
    expect(errorMeta.failures[0].windowId).toBe(101);
  });

  it('returns the primary app screenshot as an image preview resource', async () => {
    const desktopService = {
      checkPlatformSupported: jest.fn(),
      getWindows: jest.fn().mockResolvedValue([makeWindow({ id: 101, isFrontmost: true })]),
    };
    const screenshotPath =
      '/Users/test/Library/Application Support/Aglit AI/sessions/session/apps/app/frame.webp';
    const screenshotUri = '/session-assets/sessions/session/apps/app/frame.webp';
    const tool = new DesktopViewTool(desktopService);
    tool.getAppNameFromBundleId = jest.fn().mockResolvedValue('Meridian');
    tool.resolveIncludeFlag = jest.fn().mockReturnValue(false);
    tool.prepareWindowForCapture = jest.fn().mockResolvedValue(undefined);
    tool.tryReuseLiveStreamWindowCapture = jest.fn().mockResolvedValue(null);
    tool.captureWindowScreenshot = jest.fn().mockResolvedValue({
      windowId: 101,
      windowTitle: 'Window',
      appName: 'Meridian',
      appId: 'com.meridian.desktop',
      isFrontmost: true,
      bounds: { x: 0, y: 0, width: 1200, height: 800 },
      screenshotPath,
      screenshotSessionAssetUri: screenshotUri,
    });
    tool.captureAppFrameAfterAction = jest.fn().mockResolvedValue(undefined);
    tool.annotateLiveStreams = jest.fn().mockResolvedValue(undefined);

    const result = await tool.execute(
      { action: 'view', appId: 'com.meridian.desktop', fast: true },
      { agentId: 'agent', sessionId: 'session' }
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContainEqual(
      expect.objectContaining({
        type: 'resource_link',
        uri: screenshotUri,
        _meta: expect.objectContaining({
          'x-type-subtype': 'image',
          sessionAssetUri: screenshotUri,
          screenshotPath,
        }),
      })
    );
  });
});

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

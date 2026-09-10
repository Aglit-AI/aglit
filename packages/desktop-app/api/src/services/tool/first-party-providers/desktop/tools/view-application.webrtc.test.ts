const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');

if (!(global as any).ReadableStream) {
  (global as any).ReadableStream = ReadableStream;
}
if (!(global as any).MessagePort) {
  (global as any).MessagePort = MessagePort;
}
if (!(global as any).MessageChannel) {
  (global as any).MessageChannel = MessageChannel;
}

jest.mock('tsyringe', () => {
  const actual = jest.requireActual('tsyringe');
  return {
    ...actual,
    container: {
      resolve: jest.fn(),
      isRegistered: jest.fn(() => false),
      register: jest.fn(),
    },
  };
});

const { container } = require('tsyringe');
const { DesktopViewTool } = require('./view-application');

describe('DesktopViewTool streamTransport', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('uses low-latency interactive stream path for desktop view when streamTransport=webrtc', async () => {
    const desktopService = {
      getDisplays: jest.fn().mockResolvedValue([
        {
          id: 1,
          primary: true,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        },
      ]),
      ensureDesktopStreamStarted: jest.fn().mockResolvedValue(undefined),
      startInteractiveCapture: jest.fn().mockResolvedValue({ success: true }),
      checkPlatformSupported: jest.fn().mockReturnValue(true),
    } as any;

    (container.resolve as jest.Mock).mockReturnValue(desktopService);

    const tool = new DesktopViewTool(desktopService);
    const captureDisplayScreenshotSpy = jest.spyOn(tool as any, 'captureDisplayScreenshot');

    const result = await tool.execute(
      {
        appId: 'desktop',
        action: 'view',
        streamTransport: 'webrtc',
        visionMode: 'skip',
        fast: true,
      },
      {
        agentId: 'agent-test',
        sessionId: 'session-test',
      }
    );

    expect(result.isError).toBe(false);
    expect(desktopService.ensureDesktopStreamStarted).toHaveBeenCalledTimes(1);
    expect(desktopService.startInteractiveCapture).toHaveBeenCalledTimes(1);
    expect(desktopService.startInteractiveCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-test',
        sessionId: 'session-test',
        streamId: 'display-1',
        streamType: 'desktop',
        intervalMs: 66,
      })
    );
    expect(captureDisplayScreenshotSpy).toHaveBeenCalled();
    expect((result as any)?._meta?.streamTransportRequested).toBe('webrtc');
    expect((result as any)?._meta?.streamTransportActive).toBe('low_latency');
  });

  it('captures Windows displays through the shared recorder and preserves scoped proof', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { BaseDesktopTool } = require('../base-desktop-tool');
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-display-proof-'));
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const screenshotPath = '/session-assets/agent-test/session-test/desktop/screens/display-1/proof.webp';
    const captureDisplayScreenshot = jest.fn().mockResolvedValue(undefined);
    const tool = Object.create(BaseDesktopTool.prototype);
    Object.assign(tool, {
      desktopService: { desktopCapturerService: { captureDisplayScreenshot } },
      persistScreenshotAsset: jest.fn().mockResolvedValue(screenshotPath),
      recordScreenshotIndexEntry: jest.fn().mockResolvedValue(undefined),
      publishScreenshotFrame: jest.fn().mockResolvedValue(undefined),
    });
    Object.defineProperty(tool, 'id', { value: 'p1_desktop' });
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const context = { agentId: 'agent-test', sessionId: 'session-test' };
      const result = await tool.captureDisplayScreenshot(
        { id: '1', bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
        context,
        { sessionDirs: { sessionPath }, filename: 'proof.webp' }
      );
      expect(captureDisplayScreenshot).toHaveBeenCalledWith(
        '1',
        expect.stringContaining('proof.webp'),
        { format: 'webp', quality: 85 }
      );
      expect(result.screenshotPath).toBe(screenshotPath);
      expect(tool.publishScreenshotFrame).toHaveBeenCalledWith(
        expect.objectContaining({ context, displayId: '1', hostPath: screenshotPath })
      );
    } finally {
      Object.defineProperty(process, 'platform', platform);
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });
});

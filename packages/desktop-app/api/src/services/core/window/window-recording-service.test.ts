describe('WindowRecordingService constructor environment detection', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');

  const setPlatform = (platform: NodeJS.Platform): void => {
    Object.defineProperty(process, 'platform', {
      value: platform,
    });
  };

  afterEach(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform);
    }
    jest.resetModules();
    jest.clearAllMocks();
  });

  it('treats string-valued electron module as non-Electron context', async () => {
    jest.resetModules();
    jest.doMock('electron', () => 'C:\\Program Files\\Electron\\electron.exe');

    const { WindowRecordingService } = await import('./window-recording-service');
    jest
      .spyOn(WindowRecordingService.prototype as any, 'warmScreenshotWorker')
      .mockImplementation(() => undefined);
    jest
      .spyOn(WindowRecordingService.prototype as any, 'requestAccessibilityPermissions')
      .mockImplementation(() => undefined);
    const service = new WindowRecordingService();

    expect((service as any).isElectronContext).toBe(false);
    expect((service as any).desktopCapturer).toBeNull();
  });

  it('enables Electron context when desktopCapturer.getSources is available', async () => {
    jest.resetModules();
    const getSources = jest.fn();
    jest.doMock('electron', () => ({
      desktopCapturer: { getSources },
      systemPreferences: null,
      shell: null,
      screen: null,
    }));

    const { WindowRecordingService } = await import('./window-recording-service');
    jest
      .spyOn(WindowRecordingService.prototype as any, 'warmScreenshotWorker')
      .mockImplementation(() => undefined);
    jest
      .spyOn(WindowRecordingService.prototype as any, 'requestAccessibilityPermissions')
      .mockImplementation(() => undefined);
    const service = new WindowRecordingService();

    expect((service as any).isElectronContext).toBe(true);
    expect((service as any).desktopCapturer).toBeDefined();
    expect(typeof (service as any).desktopCapturer.getSources).toBe('function');
  });

  it('captures non-macOS display screenshots through Electron desktopCapturer', async () => {
    jest.resetModules();
    setPlatform('linux');
    const pngBuffer = Buffer.from('png');
    const thumbnail = {
      isEmpty: jest.fn(() => false),
      toPNG: jest.fn(() => pngBuffer),
      toJPEG: jest.fn(() => Buffer.from('jpeg')),
    };
    const getSources = jest.fn(async () => [
      {
        id: 'screen:1',
        name: 'Display 1',
        display_id: '1',
        thumbnail,
      },
    ]);
    jest.doMock('electron', () => ({
      desktopCapturer: { getSources },
      systemPreferences: {
        getMediaAccessStatus: jest.fn(() => 'granted'),
      },
      shell: null,
      screen: null,
    }));

    const { WindowRecordingService } = await import('./window-recording-service');
    jest
      .spyOn(WindowRecordingService.prototype as any, 'warmScreenshotWorker')
      .mockImplementation(() => undefined);
    jest
      .spyOn(WindowRecordingService.prototype as any, 'requestAccessibilityPermissions')
      .mockImplementation(() => undefined);
    const service = new WindowRecordingService();

    const result = await service.captureDisplayScreenshotBuffer('1', {
      format: 'png',
      width: 640,
      height: 360,
    });

    expect(result).toBe(pngBuffer);
    expect(getSources).toHaveBeenCalledWith({
      types: ['screen'],
      thumbnailSize: { width: 640, height: 360 },
      fetchWindowIcons: false,
    });
    expect(thumbnail.toPNG).toHaveBeenCalledTimes(1);
  });

  it('prefers ScreenCaptureKit for macOS display screenshots', async () => {
    jest.resetModules();
    setPlatform('darwin');
    const pngBuffer = Buffer.from('sck-png');
    const capture = jest.fn(async () => ({
      buffer: pngBuffer,
      width: 640,
      height: 360,
      format: 'png',
      windowStatus: null,
    }));
    const getSources = jest.fn(async () => {
      throw new Error('desktopCapturer should not be used');
    });
    jest.doMock('../screen-capture-kit-worker', () => ({
      ScreenCaptureKitWorker: jest.fn().mockImplementation(() => ({
        capture,
        warm: jest.fn(async () => undefined),
        restart: jest.fn(async () => undefined),
      })),
    }));
    jest.doMock('electron', () => ({
      desktopCapturer: { getSources },
      systemPreferences: {
        getMediaAccessStatus: jest.fn(() => 'granted'),
      },
      shell: null,
      screen: null,
    }));

    const { WindowRecordingService } = await import('./window-recording-service');
    jest
      .spyOn(WindowRecordingService.prototype as any, 'requestAccessibilityPermissions')
      .mockImplementation(() => undefined);
    const service = new WindowRecordingService();

    const result = await service.captureDisplayScreenshotBuffer('1', {
      format: 'png',
      width: 640,
      height: 360,
    });

    expect(result).toBe(pngBuffer);
    expect(capture).toHaveBeenCalledWith({
      target: 'display',
      displayId: 1,
      width: 640,
      height: 360,
      timeoutMs: 15000,
      sessionKey: 'display:1',
      keepAlive: true,
    });
    expect(getSources).not.toHaveBeenCalled();
  });

  it('does not fall back to Electron desktopCapturer when macOS ScreenCaptureKit display capture fails', async () => {
    jest.resetModules();
    setPlatform('darwin');
    const captureError = new Error('ScreenCaptureKit timed out');
    const capture = jest.fn(async () => {
      throw captureError;
    });
    const getSources = jest.fn(async () => {
      throw new Error('desktopCapturer should not be used');
    });
    jest.doMock('../screen-capture-kit-worker', () => ({
      ScreenCaptureKitWorker: jest.fn().mockImplementation(() => ({
        capture,
        warm: jest.fn(async () => undefined),
        restart: jest.fn(async () => undefined),
      })),
    }));
    jest.doMock('electron', () => ({
      desktopCapturer: { getSources },
      systemPreferences: {
        getMediaAccessStatus: jest.fn(() => 'granted'),
      },
      shell: null,
      screen: null,
    }));

    const { WindowRecordingService } = await import('./window-recording-service');
    jest
      .spyOn(WindowRecordingService.prototype as any, 'requestAccessibilityPermissions')
      .mockImplementation(() => undefined);
    const service = new WindowRecordingService();

    await expect(
      service.captureDisplayScreenshotBuffer('1', {
        format: 'png',
        width: 640,
        height: 360,
      })
    ).rejects.toThrow('ScreenCaptureKit timed out');

    expect(capture).toHaveBeenCalledWith({
      target: 'display',
      displayId: 1,
      width: 640,
      height: 360,
      timeoutMs: 15000,
      sessionKey: 'display:1',
      keepAlive: true,
    });
    expect(getSources).not.toHaveBeenCalled();
  });
});

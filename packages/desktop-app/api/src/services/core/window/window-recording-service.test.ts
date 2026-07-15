import 'reflect-metadata';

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

  it('does not open interactive Screen Recording permission UI on managed macOS', async () => {
    jest.resetModules();
    setPlatform('darwin');
    const previousManagedDevice = process.env.AGLIT_MANAGED_DEVICE;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    const askForMediaAccess = jest.fn(async () => false);
    const openExternal = jest.fn(async () => undefined);
    jest.doMock('electron', () => ({
      desktopCapturer: { getSources: jest.fn() },
      systemPreferences: {
        getMediaAccessStatus: jest.fn(() => 'denied'),
        askForMediaAccess,
      },
      shell: { openExternal },
      screen: null,
    }));

    try {
      const { WindowRecordingService } = await import('./window-recording-service');
      jest
        .spyOn(WindowRecordingService.prototype as any, 'requestAccessibilityPermissions')
        .mockImplementation(() => undefined);
      const service = new WindowRecordingService();

      await (service as any).requestScreenRecordingPermission({ forceOpenSettings: true });

      expect(askForMediaAccess).not.toHaveBeenCalled();
      expect(openExternal).not.toHaveBeenCalled();
    } finally {
      if (previousManagedDevice === undefined) {
        delete process.env.AGLIT_MANAGED_DEVICE;
      } else {
        process.env.AGLIT_MANAGED_DEVICE = previousManagedDevice;
      }
    }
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
      sessionKey: expect.stringMatching(/^display:1:\d+$/),
      keepAlive: false,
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
      sessionKey: expect.stringMatching(/^display:1:\d+$/),
      keepAlive: false,
    });
    expect(getSources).not.toHaveBeenCalled();
  });

  it('verifies macOS screen capture readiness with a display frame instead of window listing', async () => {
    jest.resetModules();
    setPlatform('darwin');
    const release = jest.fn(async () => undefined);
    const verifyReady = jest.fn(async () => {
      throw new Error('list windows should not gate display readiness');
    });
    const capture = jest.fn(async () => ({
      buffer: Buffer.from('ready-png'),
      width: 320,
      height: 200,
      format: 'png',
      windowStatus: null,
    }));
    jest.doMock('../screen-capture-kit-worker', () => ({
      ScreenCaptureKitWorker: jest.fn().mockImplementation(() => ({
        capture,
        release,
        restart: jest.fn(async () => undefined),
        verifyReady,
        warm: jest.fn(async () => undefined),
      })),
    }));
    jest.doMock('electron', () => ({
      desktopCapturer: { getSources: jest.fn() },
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

    await service.verifyScreenCaptureHelperReady(8000);

    expect(verifyReady).not.toHaveBeenCalled();
    expect(capture).toHaveBeenCalledWith({
      target: 'display',
      displayId: 1,
      width: 320,
      height: 200,
      timeoutMs: expect.any(Number),
      sessionKey: expect.stringMatching(/^readiness:\d+$/),
      keepAlive: true,
    });
    const captureArgs = (capture.mock.calls as unknown as Array<[{ timeoutMs: number }]>)[0]?.[0];
    expect(captureArgs?.timeoutMs).toBeGreaterThanOrEqual(6900);
    expect(captureArgs?.timeoutMs).toBeLessThanOrEqual(7000);
    expect(release).toHaveBeenCalledWith(expect.stringMatching(/^readiness:\d+$/));
  });

  it('does not restart the ScreenCaptureKit helper when readiness fails because TCC denied capture', async () => {
    jest.resetModules();
    setPlatform('darwin');
    const release = jest.fn(async () => undefined);
    const restart = jest.fn(async () => undefined);
    const capture = jest.fn(async () => {
      throw new Error('The user declined TCCs for application, window, display capture');
    });
    jest.doMock('../screen-capture-kit-worker', () => ({
      ScreenCaptureKitWorker: jest.fn().mockImplementation(() => ({
        capture,
        release,
        restart,
        verifyReady: jest.fn(async () => undefined),
        warm: jest.fn(async () => undefined),
      })),
    }));
    jest.doMock('electron', () => ({
      desktopCapturer: { getSources: jest.fn() },
      systemPreferences: {
        getMediaAccessStatus: jest.fn(() => 'denied'),
      },
      shell: null,
      screen: null,
    }));

    const { WindowRecordingService } = await import('./window-recording-service');
    jest
      .spyOn(WindowRecordingService.prototype as any, 'requestAccessibilityPermissions')
      .mockImplementation(() => undefined);
    const service = new WindowRecordingService();

    await expect(service.verifyScreenCaptureHelperReady(8000)).rejects.toThrow(
      /not recoverable by restarting the helper/
    );

    expect(capture).toHaveBeenCalledTimes(1);
    expect(restart).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(expect.stringMatching(/^readiness:\d+$/));
  });

  it('restarts and retries once when readiness hits a transient helper failure', async () => {
    jest.resetModules();
    setPlatform('darwin');
    const release = jest.fn(async () => undefined);
    const restart = jest.fn(async () => undefined);
    const capture = jest
      .fn()
      .mockRejectedValueOnce(new Error('Screen capture helper disposed'))
      .mockResolvedValueOnce({ buffer: Buffer.from('frame') });
    jest.doMock('../screen-capture-kit-worker', () => ({
      ScreenCaptureKitWorker: jest.fn().mockImplementation(() => ({
        capture,
        release,
        restart,
        verifyReady: jest.fn(async () => undefined),
        warm: jest.fn(async () => undefined),
      })),
    }));
    jest.doMock('electron', () => ({
      desktopCapturer: { getSources: jest.fn() },
      systemPreferences: { getMediaAccessStatus: jest.fn(() => 'granted') },
      shell: null,
      screen: null,
    }));

    const { WindowRecordingService } = await import('./window-recording-service');
    jest
      .spyOn(WindowRecordingService.prototype as any, 'requestAccessibilityPermissions')
      .mockImplementation(() => undefined);
    const service = new WindowRecordingService();

    await service.verifyScreenCaptureHelperReady(8000);

    expect(restart).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledWith(expect.stringMatching(/^readiness:\d+$/));
  });
});

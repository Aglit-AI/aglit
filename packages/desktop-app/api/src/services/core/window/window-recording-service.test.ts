describe('WindowRecordingService constructor environment detection', () => {
  afterEach(() => {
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

  it('captures display screenshots through Electron desktopCapturer', async () => {
    jest.resetModules();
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
});

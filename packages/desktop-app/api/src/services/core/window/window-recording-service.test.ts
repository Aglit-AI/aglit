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
});

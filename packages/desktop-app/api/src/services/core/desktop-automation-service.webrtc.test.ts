describe('DesktopService WebRTC streams', () => {
  it('does not start screenshot capture when starting an interactive WebRTC desktop stream', async () => {
    const { ReadableStream, TransformStream } = await import('node:stream/web');
    const { MessageChannel, MessagePort } = await import('node:worker_threads');
    Object.assign(globalThis, { ReadableStream, TransformStream, MessageChannel, MessagePort });
    const { DesktopService } = await import('./desktop-automation-service');

    const liveStreamController = {
      publishEvent: jest.fn().mockResolvedValue(undefined),
      persistStreamSnapshot: jest.fn().mockResolvedValue(undefined),
      setInteractiveMode: jest.fn(),
    };
    const desktopCapturerService = {
      captureDisplayScreenshotBuffer: jest.fn().mockResolvedValue(Buffer.from('png')),
    };
    const storageManager = {
      userDataPath: '/tmp/aglit-desktop-service-webrtc-test',
      getFullFilePath: jest.fn(() => '/tmp/aglit-desktop-service-webrtc-test/file'),
    };

    const service = new DesktopService(
      storageManager as any,
      liveStreamController as any,
      desktopCapturerService as any,
      {} as any,
      {} as any
    );

    const result = await service.startInteractiveCapture({
      agentId: 'root-agent',
      sessionId: 'session-webrtc-test',
      streamId: 'display-1',
      streamType: 'desktop',
      captureTarget: { type: 'display', displayId: 1 },
      streamTransport: 'webrtc',
      label: 'Desktop #1',
      intervalMs: 66,
    });

    await new Promise(resolve => setTimeout(resolve, 20));

    expect(result).toEqual({ success: true });
    expect(liveStreamController.publishEvent).toHaveBeenCalledWith(
      'root-agent',
      'session-webrtc-test',
      expect.objectContaining({
        streamId: 'display-1',
        appId: 'desktop',
        status: 'running',
      })
    );
    expect(liveStreamController.setInteractiveMode).toHaveBeenCalledWith(
      'root-agent',
      'session-webrtc-test',
      'display-1',
      true
    );
    expect(desktopCapturerService.captureDisplayScreenshotBuffer).not.toHaveBeenCalled();
  });
});

import {
  capturePersistentDesktopWithRetry,
  hasLivePersistentDesktopCapture,
  isRetryablePersistentDesktopCaptureError,
  replacePersistentDesktopCapture,
} from './persistent-desktop-publisher-capture';

describe('persistent capture recovery', () => {
  const stream = (readyState: 'live' | 'ended') => {
    const track = { readyState, stop: jest.fn() };
    return { track, capture: {
      getVideoTracks: () => [track], getTracks: () => [track],
    } as unknown as MediaStream };
  };

  it('replaces an ended track without closing viewer peers', async () => {
    const previous = stream('ended');
    const next = stream('live');
    const replace = jest.fn(async () => {
      expect(previous.track.stop).not.toHaveBeenCalled();
    });
    expect(hasLivePersistentDesktopCapture(previous.capture)).toBe(false);
    await expect(replacePersistentDesktopCapture(previous.capture, async () => next.capture, replace))
      .resolves.toBe(next.capture);
    expect(replace).toHaveBeenCalledWith(next.capture);
    expect(previous.track.stop).toHaveBeenCalledTimes(1);
    expect(next.track.stop).not.toHaveBeenCalled();
  });

  it('cleans up a replacement rejected by the existing sender', async () => {
    const previous = stream('live');
    const next = stream('live');
    await expect(replacePersistentDesktopCapture(previous.capture, async () => next.capture,
      async () => { throw new Error('sender unavailable'); })).rejects.toThrow('sender unavailable');
    expect(previous.track.stop).not.toHaveBeenCalled();
    expect(next.track.stop).toHaveBeenCalledTimes(1);
  });

  it('rejects an already-ended replacement before publishing it', async () => {
    const next = stream('ended');
    const replace = jest.fn();
    await expect(replacePersistentDesktopCapture(null, async () => next.capture, replace))
      .rejects.toThrow('no live video track');
    expect(replace).not.toHaveBeenCalled();
    expect(next.track.stop).toHaveBeenCalledTimes(1);
    expect(hasLivePersistentDesktopCapture(null)).toBe(false);
  });
});

describe('persistent desktop publisher capture retry', () => {
  it('retries one transient native capture failure', async () => {
    const capture = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(new Error('Error starting capture'))
      .mockResolvedValueOnce('capture');
    const onRetry = jest.fn();
    const wait = jest.fn().mockResolvedValue(undefined);

    await expect(
      capturePersistentDesktopWithRetry(capture, { delayMs: 250, onRetry, wait })
    ).resolves.toBe('capture');
    expect(capture).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(wait).toHaveBeenCalledWith(250);
  });

  it('does not retry permission or security failures', async () => {
    for (const name of ['NotAllowedError', 'SecurityError', 'TypeError']) {
      const error = new DOMException('capture denied', name);
      const capture = jest.fn<Promise<string>, []>().mockRejectedValue(error);

      await expect(
        capturePersistentDesktopWithRetry(capture, {
          delayMs: 250,
          wait: jest.fn().mockResolvedValue(undefined),
        })
      ).rejects.toBe(error);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(isRetryablePersistentDesktopCaptureError(error)).toBe(false);
    }
  });

  it('surfaces a second transient failure without looping', async () => {
    const error = new Error('Error starting capture');
    const capture = jest.fn<Promise<string>, []>().mockRejectedValue(error);

    await expect(
      capturePersistentDesktopWithRetry(capture, {
        delayMs: 250,
        wait: jest.fn().mockResolvedValue(undefined),
      })
    ).rejects.toBe(error);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it('does not retry permission errors serialized across Electron IPC', () => {
    expect(isRetryablePersistentDesktopCaptureError({ name: 'NotAllowedError', message: 'Screen Recording permission required' })).toBe(false);
  });
});

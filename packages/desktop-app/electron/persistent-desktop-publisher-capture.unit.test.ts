import {
  capturePersistentDesktopWithRetry,
  isRetryablePersistentDesktopCaptureError,
} from './persistent-desktop-publisher-capture';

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
});

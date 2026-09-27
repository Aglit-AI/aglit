const NON_RETRYABLE_CAPTURE_ERROR_NAMES = new Set([
  'NotAllowedError',
  'SecurityError',
  'TypeError',
]);

export const hasLivePersistentDesktopCapture = (capture: MediaStream | null): boolean =>
  capture?.getVideoTracks().some(track => track.readyState === 'live') === true;

export const replacePersistentDesktopCapture = async (
  previous: MediaStream | null,
  acquire: () => Promise<MediaStream>,
  replace: (next: MediaStream) => Promise<void>
): Promise<MediaStream> => {
  const next = await acquire();
  try {
    if (!hasLivePersistentDesktopCapture(next)) {
      throw new Error('Replacement desktop capture has no live video track');
    }
    await replace(next);
  } catch (error) {
    next.getTracks().forEach(track => track.stop());
    throw error;
  }
  previous?.getTracks().forEach(track => track.stop());
  return next;
};

export const isRetryablePersistentDesktopCaptureError = (error: unknown): boolean =>
  !(error && typeof error === 'object' && 'name' in error &&
    typeof error.name === 'string' && NON_RETRYABLE_CAPTURE_ERROR_NAMES.has(error.name));

export const capturePersistentDesktopWithRetry = async <T>(
  capture: () => Promise<T>,
  options: {
    delayMs: number;
    onRetry?: (error: unknown) => void;
    wait?: (delayMs: number) => Promise<void>;
  }
): Promise<T> => {
  try {
    return await capture();
  } catch (error) {
    if (!isRetryablePersistentDesktopCaptureError(error)) throw error;
    options.onRetry?.(error);
    const wait =
      options.wait ??
      (delayMs => new Promise<void>(resolve => window.setTimeout(resolve, delayMs)));
    await wait(options.delayMs);
    return capture();
  }
};

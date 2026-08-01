const NON_RETRYABLE_CAPTURE_ERROR_NAMES = new Set([
  'NotAllowedError',
  'SecurityError',
  'TypeError',
]);

export const isRetryablePersistentDesktopCaptureError = (error: unknown): boolean =>
  !(error instanceof DOMException && NON_RETRYABLE_CAPTURE_ERROR_NAMES.has(error.name));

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

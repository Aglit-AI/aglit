export const TASK_PROGRESS_REVIEW_TIMEOUT_MS = 20_000;

export const withTaskProgressReviewTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs = TASK_PROGRESS_REVIEW_TIMEOUT_MS
): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error('Live task review timed out')),
          Math.max(1, timeoutMs)
        );
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
};

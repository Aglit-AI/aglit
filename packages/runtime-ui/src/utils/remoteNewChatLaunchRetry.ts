const REMOTE_NEW_CHAT_LAUNCH_RETRY_DELAYS_MS = [500, 1_500, 5_000] as const;

export const getRemoteNewChatLaunchRetryDelay = (
  failedAttemptCount: number
): number | null => {
  if (!Number.isFinite(failedAttemptCount) || failedAttemptCount <= 0) {
    return REMOTE_NEW_CHAT_LAUNCH_RETRY_DELAYS_MS[0];
  }
  const retryIndex = Math.trunc(failedAttemptCount) - 1;
  return REMOTE_NEW_CHAT_LAUNCH_RETRY_DELAYS_MS[retryIndex] ?? null;
};
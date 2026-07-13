const REMOTE_AUTH_CHECK_RETRY_REASONS = new Set(['invalid_session', 'missing_session']);

type RemoteSurfaceAuthRetryPayload = {
  message?: unknown;
  reason?: unknown;
};

export const shouldRetryRemoteAuthCheckWithoutSession = (
  payload: RemoteSurfaceAuthRetryPayload | null | undefined
): boolean => {
  const message =
    typeof payload?.message === 'string' ? payload.message.trim().toLowerCase() : null;
  const reason = typeof payload?.reason === 'string' ? payload.reason.trim().toLowerCase() : null;

  return (
    message === 'authentication required' ||
    message === 'remote session is required to decrypt payload.' ||
    (reason !== null && REMOTE_AUTH_CHECK_RETRY_REASONS.has(reason))
  );
};
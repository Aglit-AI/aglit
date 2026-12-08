const REMOTE_AUTH_CHECK_RETRY_REASONS = new Set([
  'invalid_session',
  // A stale token or a session another client replaced: re-bootstrap once, silently.
  'invalid_signature',
  'revoked',
  'missing_session',
  'missing_signing_key',
  'signing_key_missing',
  'key_bound_session_required',
  'encrypted_session_required',
]);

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

/** Old auth-state replies may carry keys without the proof required to accept them.
 * Re-enroll once through authenticated POST; never accept or pin those old keys. */
export const shouldEnrollMissingRemoteIdentityProof = (
  payload: { authenticated?: unknown; deviceIdentityProof?: unknown; sessionId?: unknown;
    remoteSessionId?: unknown; serverEncryptionPublicKey?: unknown } | null | undefined
): boolean => Boolean(
  payload?.authenticated === true && payload.deviceIdentityProof == null &&
  (typeof payload.sessionId === 'string' || typeof payload.remoteSessionId === 'string') &&
  typeof payload.serverEncryptionPublicKey === 'string'
);

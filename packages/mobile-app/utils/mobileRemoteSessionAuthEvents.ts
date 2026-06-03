export const REMOTE_SESSION_E2E_MISMATCH_REASONS = new Set([
  'no_encryption_key',
  'client_key_mismatch',
  'e2e_decrypt_failed',
]);

export const isRemoteSurfaceChatTarget = (target: unknown): boolean => {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const surface = (target as { surface?: unknown }).surface;
  return surface === 'computer' || surface === 'terminal';
};

export const shouldIgnoreRemoteSessionAuthEventForChat = ({
  reason,
  isRemoteSurface,
  mountedChatTarget,
}: {
  reason: string;
  isRemoteSurface: boolean;
  mountedChatTarget: unknown;
}): boolean => {
  if (!REMOTE_SESSION_E2E_MISMATCH_REASONS.has(reason)) {
    return false;
  }
  if (isRemoteSurface) {
    return false;
  }
  return !isRemoteSurfaceChatTarget(mountedChatTarget);
};

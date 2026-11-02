import type { FileStorageManager } from '../core/file-storage-manager';
export const normalizeRequestScopedAccessToken = (
  value: string | null | undefined
): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.replace(/^Bearer\s+/i, '');
};

/** Compatibility for authenticated account-status reads, never inference.
 * No worker-secret minting, cached process bearer, or model routing fallback. */
export async function resolveAglitPublicModelProxyAccessToken(storage: FileStorageManager) {
  const { UserOAuthRouter } = await import('../../routers/user-oauth-router');
  const token = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(storage);
  return {token,source:token?'desktop-oauth':null};
}

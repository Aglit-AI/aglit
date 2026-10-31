const normalizeHostname = (hostname: string): string =>
  hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

/**
 * Private-network hosts may be opted into local app routing by the caller. Unknown public hosts
 * remain production-authenticated, and all scoped API requests still pass through backend auth.
 */
export const isLocalDevelopmentHostname = (
  hostname: string,
  allowPrivateNetworkHost: boolean
): boolean => {
  const normalized = normalizeHostname(hostname);
  if (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '0.0.0.0' ||
    normalized.endsWith('.localhost') ||
    normalized === 'aglit.test' ||
    normalized.endsWith('.aglit.test') ||
    normalized === 'aglit.app' ||
    normalized.endsWith('.aglit.app')
  ) {
    return true;
  }
  if (!allowPrivateNetworkHost) {
    return false;
  }
  return /^f[cd][0-9a-f]{2}:/.test(normalized);
};

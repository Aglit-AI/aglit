const isLoopbackWebHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '0.0.0.0' ||
    normalized === '::1' ||
    normalized.endsWith('.localhost') ||
    normalized === 'aglit.test' ||
    normalized.endsWith('.aglit.test') ||
    normalized === 'aglit.app' ||
    normalized.endsWith('.aglit.app')
  );
};

const isAppLikeWebHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'console.aglit.ai' ||
    normalized.startsWith('console.') ||
    isLoopbackWebHostname(normalized)
  );
};

export const resolveAppHostUnknownRouteRecoveryPath = (
  hostname: string,
  pathname: string
): string | null => {
  if (!isAppLikeWebHostname(hostname)) {
    return null;
  }
  return pathname === '/' ? null : '/';
};

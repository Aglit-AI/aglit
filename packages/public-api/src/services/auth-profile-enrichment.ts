/** Routes that render the signed-in name/photo and therefore need USER_REGISTRY. */
const AUTH_PROFILE_PATHS = new Set([
  '/me',
  '/api/users/me',
  '/me/session-transfer',
  '/api/users/me/session-transfer',
  '/remote-access/api/session/sync',
]);

export const shouldLoadOptionalAuthUserProfile = (pathname: string): boolean => {
  if (AUTH_PROFILE_PATHS.has(pathname)) return true;
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return AUTH_PROFILE_PATHS.has(pathname.slice(0, -1));
  }
  return false;
};

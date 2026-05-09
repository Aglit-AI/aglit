const CANONICAL_DEVICE_SURFACE_PATH_PATTERN =
  /^\/devices\/[^/]+(?:\/workspaces\/[^/]+)?\/(computer|terminal)\/?$/;

export const isCanonicalRemoteDeviceSurfacePath = (
  pathname: string | null | undefined
): boolean => {
  if (typeof pathname !== 'string') {
    return false;
  }
  return CANONICAL_DEVICE_SURFACE_PATH_PATTERN.test(pathname);
};

export const isCanonicalRemoteDeviceSurfaceLocation = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  return isCanonicalRemoteDeviceSurfacePath(window.location?.pathname ?? null);
};

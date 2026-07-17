const normalizeDeviceId = (value: string | null | undefined): string | null => {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized || null;
};

/**
 * The canonical URL identifies the device currently being viewed. Header selection is only a
 * fallback while an unscoped route is bootstrapping; it can lag behind after navigation.
 */
export const resolveRemoteSidebarDeviceId = (
  routeDeviceId: string | null | undefined,
  headerSelectedDeviceId: string | null | undefined
): string | null => normalizeDeviceId(routeDeviceId) ?? normalizeDeviceId(headerSelectedDeviceId);

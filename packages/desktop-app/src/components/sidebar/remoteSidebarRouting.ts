import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';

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

/** A global recent-chat entry belongs to its persisted source, not the selected sidebar. */
export const resolveRecentChatSourceScope = (
  context: unknown
): { deviceId?: string; workspaceId?: string } => {
  const record = context && typeof context === 'object' ? (context as Record<string, unknown>) : {};
  const deviceId = typeof record.deviceId === 'string' ? record.deviceId.trim() : '';
  const workspaceId = typeof record.workspaceId === 'string' ? record.workspaceId.trim() : '';
  return { ...(deviceId ? { deviceId } : {}), ...(workspaceId ? { workspaceId } : {}) };
};

export const buildRecentChatSourceHref = (summary: {
  id: string;
  sessionContext?: unknown;
}): string | undefined => {
  const { deviceId, workspaceId } = resolveRecentChatSourceScope(summary.sessionContext);
  const sessionId = summary.id?.trim();
  if (!deviceId || !sessionId) return undefined;
  const path = buildRemoteBrowserRoutePath('deviceChatSession', {
    employeeId: deviceId,
    sessionId,
  });
  return workspaceId ? `${path}?${new URLSearchParams({ workspaceId })}` : path;
};

import type { Hono } from 'hono';

export const REMOTE_DESKTOP_REALTIME_BASE_PATH =
  '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime';
export const REMOTE_DESKTOP_REALTIME_SESSIONS_PATH = `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/sessions`;
export const REMOTE_DESKTOP_REALTIME_SESSION_PATH = `${REMOTE_DESKTOP_REALTIME_SESSIONS_PATH}/:realtimeSessionId`;

const MANAGED_DEVICE_REALTIME_SCOPE_PATTERN =
  /^\/remote-access\/api\/devices\/([^/]+)\/workspaces\/[^/]+\/chats\/[^/]+\/remote-desktop\/realtime/;

export const matchManagedDeviceRealtimeAuthRoute = (
  method: string,
  pathname: string
): { deviceId: string } | null => {
  const scopeMatch = MANAGED_DEVICE_REALTIME_SCOPE_PATTERN.exec(pathname);
  if (!scopeMatch) return null;

  const suffix = pathname.slice(scopeMatch[0].length);
  const normalizedMethod = method.trim().toUpperCase();
  const methodMatches =
    (normalizedMethod === 'POST' && suffix === '/sessions') ||
    (normalizedMethod === 'DELETE' && /^\/sessions\/[^/]+$/.test(suffix)) ||
    (normalizedMethod === 'GET' && /^\/agents\/[^/]+\/orchestration$/.test(suffix)) ||
    (normalizedMethod === 'POST' &&
      /^\/sessions\/[^/]+\/(tracks|datachannels|datachannels\/establish)$/.test(suffix)) ||
    (normalizedMethod === 'PUT' &&
      /^\/sessions\/[^/]+\/(renegotiate|tracks\/close|datachannels\/close)$/.test(suffix));
  if (!methodMatches) return null;

  try {
    return { deviceId: decodeURIComponent(scopeMatch[1]) };
  } catch {
    return null;
  }
};

export type RemoteDesktopRealtimeHandlers = {
  createSession: any;
  closeSession: any;
  addTracks: any;
  renegotiateSession: any;
  closeTracks: any;
  establishDataChannel: any;
  addDataChannels: any;
  closeDataChannels: any;
  getViewerSource: any;
  getOrchestration: any;
};

export const registerRemoteDesktopRealtimeRoutes = (
  app: Hono<any>,
  handlers: RemoteDesktopRealtimeHandlers
): void => {
  app.post(REMOTE_DESKTOP_REALTIME_SESSIONS_PATH, handlers.createSession);
  app.delete(REMOTE_DESKTOP_REALTIME_SESSION_PATH, handlers.closeSession);
  app.post(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/tracks`, handlers.addTracks);
  app.put(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/renegotiate`, handlers.renegotiateSession);
  app.put(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/tracks/close`, handlers.closeTracks);
  app.post(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/establish`,
    handlers.establishDataChannel
  );
  app.post(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels`, handlers.addDataChannels);
  app.put(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/close`, handlers.closeDataChannels);
  app.get(
    `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/agents/:agentId/viewer-source`,
    handlers.getViewerSource
  );
  app.get(
    `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/agents/:agentId/orchestration`,
    handlers.getOrchestration
  );
};

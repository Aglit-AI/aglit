import type { Context, Hono } from 'hono';

export const REMOTE_DESKTOP_REALTIME_BASE_PATH =
  '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime';
export const REMOTE_DESKTOP_REALTIME_SESSIONS_PATH = `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/sessions`;
export const REMOTE_DESKTOP_REALTIME_SESSION_PATH = `${REMOTE_DESKTOP_REALTIME_SESSIONS_PATH}/:realtimeSessionId`;

const REALTIME_SCOPE_PREFIX = ['remote-access', 'api', 'devices'] as const;

type RealtimeHandler = (context: Context) => Response | Promise<Response>;

export const matchManagedDeviceRealtimeAuthRoute = (
  method: string,
  pathname: string
): { deviceId: string } | null => {
  const segments = pathname.split('/').filter(Boolean);
  if (
    segments.length < 10 ||
    !REALTIME_SCOPE_PREFIX.every((segment, index) => segments[index] === segment) ||
    segments[4] !== 'workspaces' ||
    segments[6] !== 'chats' ||
    segments[8] !== 'remote-desktop' ||
    segments[9] !== 'realtime'
  ) {
    return null;
  }
  const deviceId = segments[3];
  const suffix = segments.slice(10);
  const normalizedMethod = method.trim().toUpperCase();
  const methodMatches =
    (normalizedMethod === 'POST' && suffix.length === 1 && suffix[0] === 'sessions') ||
    (normalizedMethod === 'DELETE' &&
      suffix.length === 2 &&
      suffix[0] === 'sessions' &&
      Boolean(suffix[1])) ||
    (normalizedMethod === 'GET' &&
      suffix.length === 3 &&
      suffix[0] === 'agents' &&
      Boolean(suffix[1]) &&
      suffix[2] === 'orchestration') ||
    (normalizedMethod === 'POST' &&
      suffix[0] === 'sessions' &&
      Boolean(suffix[1]) &&
      ((suffix.length === 3 && (suffix[2] === 'tracks' || suffix[2] === 'datachannels')) ||
        (suffix.length === 4 && suffix[2] === 'datachannels' && suffix[3] === 'establish'))) ||
    (normalizedMethod === 'PUT' &&
      suffix[0] === 'sessions' &&
      Boolean(suffix[1]) &&
      ((suffix.length === 3 && suffix[2] === 'renegotiate') ||
        (suffix.length === 4 &&
          (suffix[2] === 'tracks' || suffix[2] === 'datachannels') &&
          (suffix[3] === 'close' || suffix[3] === 'update'))));
  const publisherHeartbeatMatches =
    normalizedMethod === 'PUT' &&
    suffix.length === 3 &&
    suffix[0] === 'sessions' &&
    Boolean(suffix[1]) &&
    suffix[2] === 'publisher-heartbeat';
  if (!methodMatches && !publisherHeartbeatMatches) return null;

  try {
    return { deviceId: decodeURIComponent(deviceId) };
  } catch {
    return null;
  }
};

export type RemoteDesktopRealtimeHandlers = {
  createSession: RealtimeHandler;
  closeSession: RealtimeHandler;
  addTracks: RealtimeHandler;
  heartbeatPublisher: RealtimeHandler;
  renegotiateSession: RealtimeHandler;
  closeTracks: RealtimeHandler;
  establishDataChannel: RealtimeHandler;
  addDataChannels: RealtimeHandler;
  updateDataChannels: RealtimeHandler;
  closeDataChannels: RealtimeHandler;
  getViewerSource: RealtimeHandler;
  getOrchestration: RealtimeHandler;
};

export const registerRemoteDesktopRealtimeRoutes = (
  app: Hono,
  handlers: RemoteDesktopRealtimeHandlers
): void => {
  app.post(REMOTE_DESKTOP_REALTIME_SESSIONS_PATH, handlers.createSession);
  app.delete(REMOTE_DESKTOP_REALTIME_SESSION_PATH, handlers.closeSession);
  app.post(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/tracks`, handlers.addTracks);
  app.put(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/publisher-heartbeat`,
    handlers.heartbeatPublisher
  );
  app.put(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/renegotiate`, handlers.renegotiateSession);
  app.put(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/tracks/close`, handlers.closeTracks);
  app.post(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/establish`,
    handlers.establishDataChannel
  );
  app.post(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels`, handlers.addDataChannels);
  app.put(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/update`,
    handlers.updateDataChannels
  );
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

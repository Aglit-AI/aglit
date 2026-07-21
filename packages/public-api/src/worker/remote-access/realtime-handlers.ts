import type { Hono } from 'hono';

export const REMOTE_DESKTOP_REALTIME_BASE_PATH =
  '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime';
export const REMOTE_DESKTOP_REALTIME_SESSIONS_PATH = `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/sessions`;
export const REMOTE_DESKTOP_REALTIME_SESSION_PATH =
  `${REMOTE_DESKTOP_REALTIME_SESSIONS_PATH}/:realtimeSessionId`;

export type RemoteDesktopRealtimeHandlers = {
  createSession: any;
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
  app.post(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/tracks`, handlers.addTracks);
  app.put(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/renegotiate`, handlers.renegotiateSession);
  app.put(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/tracks/close`, handlers.closeTracks);
  app.post(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/establish`,
    handlers.establishDataChannel
  );
  app.post(`${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels`, handlers.addDataChannels);
  app.put(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/close`,
    handlers.closeDataChannels
  );
  app.get(`${REMOTE_DESKTOP_REALTIME_BASE_PATH}/agents/:agentId/viewer-source`, handlers.getViewerSource);
  app.get(
    `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/agents/:agentId/orchestration`,
    handlers.getOrchestration
  );
};

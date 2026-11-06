import type { Context, Hono } from "hono";

export const REMOTE_DESKTOP_REALTIME_BASE_PATH =
  "/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime";
export const REMOTE_DESKTOP_REALTIME_SESSIONS_PATH = `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/sessions`;
export const REMOTE_DESKTOP_REALTIME_SESSION_PATH = `${REMOTE_DESKTOP_REALTIME_SESSIONS_PATH}/:realtimeSessionId`;

type RealtimeHandler = (context: Context) => Response | Promise<Response>;

export type RemoteDesktopRealtimeHandlers = {
  createSession: RealtimeHandler;
  closeSession: RealtimeHandler;
  addTracks: RealtimeHandler;
  renegotiateSession: RealtimeHandler;
  closeTracks: RealtimeHandler;
  establishDataChannel: RealtimeHandler;
  addDataChannels: RealtimeHandler;
  updateDataChannels: RealtimeHandler;
  closeDataChannels: RealtimeHandler;
  getOrchestration: RealtimeHandler;
};

const routes: ReadonlyArray<{
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  handler: keyof RemoteDesktopRealtimeHandlers;
}> = [
  {
    method: "POST",
    path: REMOTE_DESKTOP_REALTIME_SESSIONS_PATH,
    handler: "createSession",
  },
  {
    method: "DELETE",
    path: REMOTE_DESKTOP_REALTIME_SESSION_PATH,
    handler: "closeSession",
  },
  {
    method: "POST",
    path: `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/tracks`,
    handler: "addTracks",
  },
  {
    method: "PUT",
    path: `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/renegotiate`,
    handler: "renegotiateSession",
  },
  {
    method: "PUT",
    path: `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/tracks/close`,
    handler: "closeTracks",
  },
  {
    method: "POST",
    path: `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/establish`,
    handler: "establishDataChannel",
  },
  {
    method: "POST",
    path: `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels`,
    handler: "addDataChannels",
  },
  {
    method: "PUT",
    path: `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/update`,
    handler: "updateDataChannels",
  },
  {
    method: "PUT",
    path: `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/close`,
    handler: "closeDataChannels",
  },
  {
    method: "GET",
    path: `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/agents/:employeeId/orchestration`,
    handler: "getOrchestration",
  },
];
const matchers = routes.map((route) => ({
  ...route,
  pattern: new RegExp("^" + route.path.replace(/:[^/]+/g, "([^/]+)") + "$"),
}));
/** Registration and publisher capability matching have one exact route table. */
export const matchManagedDeviceRealtimeAuthRoute = (
  method: string,
  pathname: string,
): { deviceId: string; sessionId: string; employeeId: string | null } | null => {
  for (const route of matchers) {
    if (route.method !== method.toUpperCase()) continue;
    const match = route.pattern.exec(pathname);
    if (!match) continue;
    try {
      const deviceId = decodeURIComponent(match[1]);
      return deviceId && !/[\\/\x00-\x20]/.test(deviceId)
        ? {
            deviceId,
            sessionId: decodeURIComponent(match[2]),
            employeeId:
              route.handler === "getOrchestration"
                ? decodeURIComponent(match[3])
                : null,
          }
        : null;
    } catch {
      return null;
    }
  }
  return null;
};
export const registerRemoteDesktopRealtimeRoutes = (
  app: Hono,
  handlers: RemoteDesktopRealtimeHandlers,
): void => {
  for (const route of routes)
    app.on(route.method, route.path, handlers[route.handler]);
};

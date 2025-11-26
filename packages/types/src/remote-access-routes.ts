// Centralized definitions for remote access route prefixes and key endpoints.
// Keep these in sync between the desktop remote-access server and the public API proxy.

export const REMOTE_ACCESS_BASE_PATH = '/remote-access';

export const REMOTE_ACCESS_USER_PREFIX = `${REMOTE_ACCESS_BASE_PATH}/user`;
export const REMOTE_ACCESS_PUBLIC_PREFIX = `${REMOTE_ACCESS_BASE_PATH}/public`;

export const REMOTE_ACCESS_USER_API_PREFIX = `${REMOTE_ACCESS_USER_PREFIX}/api`;
export const REMOTE_ACCESS_PUBLIC_API_PREFIX = `${REMOTE_ACCESS_PUBLIC_PREFIX}/api`;

export const REMOTE_ACCESS_ROUTES = {
  public: {
    apiPrefix: REMOTE_ACCESS_PUBLIC_API_PREFIX,
    sessionSync: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/session/sync`,
    sessionHistory: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/sessions/:sessionId/history`,
    sessionSummaries: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/sessions/summaries`,
    activeSessionsStream: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/provider-invocations/active/stream`,
  },
  user: {
    apiPrefix: REMOTE_ACCESS_USER_API_PREFIX,
    sessionSync: `${REMOTE_ACCESS_USER_API_PREFIX}/session/sync`,
    sessionHistory: `${REMOTE_ACCESS_USER_API_PREFIX}/sessions/:sessionId/history`,
    sessionSummaries: `${REMOTE_ACCESS_USER_API_PREFIX}/sessions/summaries`,
    sessionQueue: `${REMOTE_ACCESS_USER_API_PREFIX}/provider-invocations/sessions/:sessionId/queue`,
    activeSessionsStream: `${REMOTE_ACCESS_USER_API_PREFIX}/provider-invocations/active/stream`,
  },
} as const;

export type RemoteAccessRouteConfig = typeof REMOTE_ACCESS_ROUTES;

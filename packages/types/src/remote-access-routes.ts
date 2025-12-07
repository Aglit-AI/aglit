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
    chatHistory: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/:sessionId`,
    chats: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats`,
    activeChatsStream: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/active/stream`,
  },
  user: {
    apiPrefix: REMOTE_ACCESS_USER_API_PREFIX,
    sessionSync: `${REMOTE_ACCESS_USER_API_PREFIX}/session/sync`,
    chatHistory: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/:sessionId`,
    agents: `${REMOTE_ACCESS_USER_API_PREFIX}/agents`,
    chats: `${REMOTE_ACCESS_USER_API_PREFIX}/chats`,
    chatQueue: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/:sessionId/queue`,
    chatTodos: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/:sessionId/todos`,
    activeChatsStream: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/active/stream`,
    stopChat: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/:sessionId/stop`,
    toolExecute: `${REMOTE_ACCESS_USER_API_PREFIX}/agents/:agentId/tools/execute`,
  },
} as const;

export type RemoteAccessRouteConfig = typeof REMOTE_ACCESS_ROUTES;

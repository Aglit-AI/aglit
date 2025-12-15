// Centralized definitions for remote access route prefixes and key endpoints.
// Keep these in sync between the desktop remote-access server and the public API proxy.

export const REMOTE_ACCESS_BASE_PATH = '/remote-access';

export const REMOTE_ACCESS_USER_PREFIX = `${REMOTE_ACCESS_BASE_PATH}/user`;
export const REMOTE_ACCESS_PUBLIC_PREFIX = `${REMOTE_ACCESS_BASE_PATH}/public`;

export const REMOTE_ACCESS_USER_API_PREFIX = `${REMOTE_ACCESS_USER_PREFIX}/api`;
export const REMOTE_ACCESS_PUBLIC_API_PREFIX = `${REMOTE_ACCESS_PUBLIC_PREFIX}/api`;

// ============================================================================
// Chat API Endpoints - Exhaustive list of all endpoints
// ============================================================================

/**
 * All possible chat API endpoints. Using const enum for better tree-shaking
 * and compile-time checking.
 */
export const ChatEndpoint = {
  // Session lifecycle
  INIT_SESSION: 'initSession',
  STOP_CHAT: 'stopChat',

  // Chat CRUD
  GET_CHAT: 'getChat',
  LIST_CHATS: 'listChats',
  SEARCH_CHATS: 'searchChats',
  DELETE_CHAT: 'deleteChat',
  UPDATE_CHAT_TITLE: 'updateChatTitle',

  // Messaging
  SEND_MESSAGE: 'sendMessage',

  // Queue
  GET_QUEUE: 'getQueue',
  GET_TODOS: 'getTodos',

  // SSE Streams
  ACTIVE_CHATS_STREAM: 'activeChatsStream',
  SESSION_EVENTS_STREAM: 'sessionEventsStream',
  PROVIDER_STREAM: 'providerStream',

  // Auth
  CHECK_AUTH: 'checkAuth',
  AUTH_WITH_API_KEY: 'authWithApiKey',

  // Session assets
  GET_LIVE_STREAM_STATE: 'getLiveStreamState',
  GET_SESSION_ASSET: 'getSessionAsset',

  // Session sync (remote only)
  SESSION_SYNC: 'sessionSync',

  // Tool execution (user-remote only)
  TOOL_EXECUTE: 'toolExecute',
} as const;

export type ChatEndpointType = (typeof ChatEndpoint)[keyof typeof ChatEndpoint];

/**
 * Route patterns for each context. Desktop and user-remote share the same patterns
 * (transport differs: IPC vs HTTP). Public-remote may have different patterns for security.
 *
 * Patterns use :param syntax for path parameters.
 */
export const CHAT_ROUTE_PATTERNS = {
  // Desktop routes - direct to main server
  desktop: {
    [ChatEndpoint.INIT_SESSION]: '/agents/:agentId/sessions/init', // Direct to agent router
    [ChatEndpoint.STOP_CHAT]: '/chats/:sessionId/stop',
    [ChatEndpoint.GET_CHAT]: '/chats/:sessionId',
    [ChatEndpoint.LIST_CHATS]: '/chats',
    [ChatEndpoint.SEARCH_CHATS]: '/chats/search',
    [ChatEndpoint.DELETE_CHAT]: '/chats/:sessionId',
    [ChatEndpoint.UPDATE_CHAT_TITLE]: '/chats/:sessionId/title',
    [ChatEndpoint.SEND_MESSAGE]: '/agents/:agentId/send',
    [ChatEndpoint.GET_QUEUE]: '/chats/:sessionId/queue',
    [ChatEndpoint.GET_TODOS]: '/chats/:sessionId/todos',
    [ChatEndpoint.ACTIVE_CHATS_STREAM]: '/chats/active/stream',
    [ChatEndpoint.SESSION_EVENTS_STREAM]: '/chats/:sessionId/events/stream',
    [ChatEndpoint.PROVIDER_STREAM]: '/chats/:agentId/stream',
    [ChatEndpoint.CHECK_AUTH]: '/chats/auth',
    [ChatEndpoint.AUTH_WITH_API_KEY]: '/chats/auth',
    [ChatEndpoint.GET_LIVE_STREAM_STATE]:
      '/session-assets/:agentId/:sessionId/live-streams/state.json',
    [ChatEndpoint.GET_SESSION_ASSET]: '/session-assets/:agentId/:sessionId/:assetPath',
    [ChatEndpoint.SESSION_SYNC]: '/session/sync',
    [ChatEndpoint.TOOL_EXECUTE]: '/agents/:agentId/tools/execute',
  },
  // User-remote routes - through remote access proxy
  standard: {
    [ChatEndpoint.INIT_SESSION]: '/chats/init', // Proxied to /agents/:agentId/sessions/init
    [ChatEndpoint.STOP_CHAT]: '/chats/:sessionId/stop',
    [ChatEndpoint.GET_CHAT]: '/chats/:sessionId',
    [ChatEndpoint.LIST_CHATS]: '/chats',
    [ChatEndpoint.SEARCH_CHATS]: '/chats/search',
    [ChatEndpoint.DELETE_CHAT]: '/chats/:sessionId',
    [ChatEndpoint.UPDATE_CHAT_TITLE]: '/chats/:sessionId/title',
    [ChatEndpoint.SEND_MESSAGE]: '/agents/:agentId/send',
    [ChatEndpoint.GET_QUEUE]: '/chats/:sessionId/queue',
    [ChatEndpoint.GET_TODOS]: '/chats/:sessionId/todos',
    [ChatEndpoint.ACTIVE_CHATS_STREAM]: '/chats/active/stream',
    [ChatEndpoint.SESSION_EVENTS_STREAM]: '/chats/:sessionId/events/stream',
    [ChatEndpoint.PROVIDER_STREAM]: '/chats/:agentId/stream',
    [ChatEndpoint.CHECK_AUTH]: '/chats/auth',
    [ChatEndpoint.AUTH_WITH_API_KEY]: '/chats/auth',
    [ChatEndpoint.GET_LIVE_STREAM_STATE]:
      '/session-assets/:agentId/:sessionId/live-streams/state.json',
    [ChatEndpoint.GET_SESSION_ASSET]: '/session-assets/:agentId/:sessionId/:assetPath',
    [ChatEndpoint.SESSION_SYNC]: '/session/sync',
    [ChatEndpoint.TOOL_EXECUTE]: '/agents/:agentId/tools/execute',
  },
  // Public-remote patterns (some may differ for security/simplicity)
  public: {
    [ChatEndpoint.INIT_SESSION]: '/chats/init',
    [ChatEndpoint.STOP_CHAT]: '/chats/:sessionId/stop',
    [ChatEndpoint.GET_CHAT]: '/chats/:sessionId',
    [ChatEndpoint.LIST_CHATS]: '/chats',
    [ChatEndpoint.SEARCH_CHATS]: null, // Not available for public chat - user-only feature
    [ChatEndpoint.DELETE_CHAT]: '/chats/:sessionId',
    [ChatEndpoint.UPDATE_CHAT_TITLE]: '/chats/:sessionId/title',
    [ChatEndpoint.SEND_MESSAGE]: '/chats/send', // Simplified - agentId from subdomain
    [ChatEndpoint.GET_QUEUE]: null, // Queue is for user-remote only
    [ChatEndpoint.GET_TODOS]: '/chats/:sessionId/todos',
    [ChatEndpoint.ACTIVE_CHATS_STREAM]: '/chats/active/stream',
    [ChatEndpoint.SESSION_EVENTS_STREAM]: '/chats/:sessionId/events/stream',
    [ChatEndpoint.PROVIDER_STREAM]: '/chats/current/stream', // Simplified - agentId from subdomain
    [ChatEndpoint.CHECK_AUTH]: '/chats/auth',
    [ChatEndpoint.AUTH_WITH_API_KEY]: '/chats/auth',
    [ChatEndpoint.GET_LIVE_STREAM_STATE]:
      '/session-assets/:agentId/:sessionId/live-streams/state.json',
    [ChatEndpoint.GET_SESSION_ASSET]: '/session-assets/:agentId/:sessionId/:assetPath',
    [ChatEndpoint.SESSION_SYNC]: '/session/sync',
    [ChatEndpoint.TOOL_EXECUTE]: null, // Not available for public chat
  },
} as const;

/**
 * Helper to get the route pattern for an endpoint and context.
 * Returns null if the endpoint is not available for the context.
 */
export function getChatRoutePattern(
  endpoint: ChatEndpointType,
  context: 'desktop' | 'user-remote' | 'public-remote'
): string | null {
  if (context === 'desktop') {
    return CHAT_ROUTE_PATTERNS.desktop[endpoint] ?? null;
  }
  if (context === 'public-remote') {
    return CHAT_ROUTE_PATTERNS.public[endpoint] ?? null;
  }
  // User-remote uses standard patterns
  return CHAT_ROUTE_PATTERNS.standard[endpoint] ?? null;
}

/**
 * Helper to build a full path with prefix for remote contexts.
 */
export function buildChatRoutePath(
  endpoint: ChatEndpointType,
  context: 'desktop' | 'user-remote' | 'public-remote',
  params?: Record<string, string>
): string | null {
  const pattern = getChatRoutePattern(endpoint, context);
  if (!pattern) {
    return null;
  }

  // Substitute path parameters
  let path = pattern;
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      path = path.replace(`:${key}`, encodeURIComponent(value));
    }
  }

  // Add prefix for remote contexts
  if (context === 'user-remote') {
    return `${REMOTE_ACCESS_USER_API_PREFIX}${path}`;
  }
  if (context === 'public-remote') {
    return `${REMOTE_ACCESS_PUBLIC_API_PREFIX}${path}`;
  }

  // Desktop: no prefix
  return path;
}

// ============================================================================
// Legacy route definitions (for backward compatibility)
// ============================================================================

export const REMOTE_ACCESS_ROUTES = {
  public: {
    apiPrefix: REMOTE_ACCESS_PUBLIC_API_PREFIX,
    sessionSync: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/session/sync`,
    chatHistory: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/:sessionId`,
    chats: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats`,
    chatInit: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/init`,
    chatQueue: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/:sessionId/queue`,
    chatTodos: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/:sessionId/todos`,
    activeChatsStream: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/active/stream`,
    sessionEventsStream: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/:sessionId/events/stream`,
    providerStream: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/current/stream`,
    stopChat: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/:sessionId/stop`,
    chatAuth: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/auth`,
    chatSend: `${REMOTE_ACCESS_PUBLIC_API_PREFIX}/chats/send`,
  },
  user: {
    apiPrefix: REMOTE_ACCESS_USER_API_PREFIX,
    sessionSync: `${REMOTE_ACCESS_USER_API_PREFIX}/session/sync`,
    chatHistory: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/:sessionId`,
    agents: `${REMOTE_ACCESS_USER_API_PREFIX}/agents`,
    chats: `${REMOTE_ACCESS_USER_API_PREFIX}/chats`,
    chatInit: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/init`,
    chatQueue: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/:sessionId/queue`,
    chatTodos: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/:sessionId/todos`,
    activeChatsStream: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/active/stream`,
    sessionEventsStream: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/:sessionId/events/stream`,
    providerStream: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/:agentId/stream`,
    stopChat: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/:sessionId/stop`,
    chatAuth: `${REMOTE_ACCESS_USER_API_PREFIX}/chats/auth`,
    toolExecute: `${REMOTE_ACCESS_USER_API_PREFIX}/agents/:agentId/tools/execute`,
  },
  // Desktop uses the same patterns as user, just without prefix (IPC handles transport)
  desktop: {
    chatInit: '/chats/init',
    chatHistory: '/chats/:sessionId',
    chats: '/chats',
    chatQueue: '/chats/:sessionId/queue',
    chatTodos: '/chats/:sessionId/todos',
    activeChatsStream: '/chats/active/stream',
    sessionEventsStream: '/chats/:sessionId/events/stream',
    providerStream: '/chats/:agentId/stream',
    stopChat: '/chats/:sessionId/stop',
    chatAuth: '/chats/auth',
    sendMessage: '/agents/:agentId/send',
    toolExecute: '/agents/:agentId/tools/execute',
  },
} as const;

export type RemoteAccessRouteConfig = typeof REMOTE_ACCESS_ROUTES;

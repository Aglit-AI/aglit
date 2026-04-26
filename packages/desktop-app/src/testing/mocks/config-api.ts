type StoredValues = {
  publicRuntimeApiKey: string | null;
  publicChatAuthSessionId: string | null;
  publicChatOwnerTokens: Record<string, string>;
  remoteWorkspaceDeviceId: string | null;
  remoteSessionToken: string | null;
  remoteSessionId: string | null;
  remoteSessionClientId: string | null;
  desktopDirectUrl: string | null;
  apiBaseUrl: string;
  apiPort: string;
  apiHost: string;
};

const stored: StoredValues = {
  publicRuntimeApiKey: null,
  publicChatAuthSessionId: null,
  publicChatOwnerTokens: {},
  remoteWorkspaceDeviceId: null,
  remoteSessionToken: null,
  remoteSessionId: null,
  remoteSessionClientId: null,
  desktopDirectUrl: null,
  apiBaseUrl: 'http://localhost:49117',
  apiPort: '49117',
  apiHost: 'localhost',
};

const ensureLeadingSlash = (value: string): string => (value.startsWith('/') ? value : `/${value}`);

export const ensureRemoteAgentContext = (value: string): string => value;

export const getApiBaseUrl = (): string => stored.apiBaseUrl;

export const API_CONFIG = {
  get BASE_URL(): string {
    return stored.apiBaseUrl;
  },
  HOST: stored.apiHost,
  get PORT(): string {
    return stored.apiPort;
  },
} as const;

export const getApiUrl = (path: string = ''): string => {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const normalized = path ? ensureLeadingSlash(path) : '';
  return `${stored.apiBaseUrl.replace(/\/$/, '')}${normalized}`;
};

export const setPublicRuntimeApiKey = (apiKey: string | null | undefined): void => {
  stored.publicRuntimeApiKey = apiKey?.trim() || null;
};

export const getPublicRuntimeApiKey = (): string | null => stored.publicRuntimeApiKey;

export const clearPublicRuntimeApiKey = (): void => {
  stored.publicRuntimeApiKey = null;
};

export const setPublicChatAuthSessionId = (sessionId: string | null | undefined): void => {
  stored.publicChatAuthSessionId = sessionId?.trim() || null;
};

export const getPublicChatAuthSessionId = (): string | null => stored.publicChatAuthSessionId;

export const clearPublicChatAuthSessionId = (): void => {
  stored.publicChatAuthSessionId = null;
};

export const setPublicChatSessionOwnerToken = (
  sessionId: string,
  ownerToken: string | null | undefined
): void => {
  const trimmedSessionId = sessionId?.trim();
  if (!trimmedSessionId) {
    return;
  }
  if (ownerToken?.trim()) {
    stored.publicChatOwnerTokens[trimmedSessionId] = ownerToken.trim();
    return;
  }
  delete stored.publicChatOwnerTokens[trimmedSessionId];
};

export const getPublicChatSessionOwnerToken = (sessionId: string): string | null => {
  const trimmedSessionId = sessionId?.trim();
  if (!trimmedSessionId) {
    return null;
  }
  return stored.publicChatOwnerTokens[trimmedSessionId] ?? null;
};

export const clearPublicChatSessionOwnerToken = (sessionId: string): void => {
  const trimmedSessionId = sessionId?.trim();
  if (!trimmedSessionId) {
    return;
  }
  delete stored.publicChatOwnerTokens[trimmedSessionId];
};

export const setStoredRemoteWorkspaceDeviceId = (deviceId: string | null | undefined): void => {
  stored.remoteWorkspaceDeviceId = deviceId?.trim() || null;
};

export const getStoredRemoteWorkspaceDeviceId = (): string | null => stored.remoteWorkspaceDeviceId;

export const getRemoteUserAuthHeaders = (): Record<string, string> => {
  return {};
};

export const setRemoteSessionToken = (token: string | null | undefined): void => {
  stored.remoteSessionToken = token?.trim() || null;
};

export const getRemoteSessionToken = (): string | null => stored.remoteSessionToken;

export const clearRemoteSessionToken = (): void => {
  stored.remoteSessionToken = null;
};

export const setRemoteSessionId = (sessionId: string | null | undefined): void => {
  stored.remoteSessionId = sessionId?.trim() || null;
};

export const getRemoteSessionId = (): string | null => stored.remoteSessionId;

export const clearRemoteSessionId = (): void => {
  stored.remoteSessionId = null;
};

export const getRemoteSessionClientId = (): string => {
  if (!stored.remoteSessionClientId) {
    stored.remoteSessionClientId = `remote-client-${Math.random().toString(36).slice(2, 12)}`;
  }
  return stored.remoteSessionClientId;
};

export const isRemoteWorkspacePagePath = (pathname: string): boolean =>
  pathname.includes('/remote-access/workspaces') ||
  pathname.startsWith('/workspaces') ||
  /^\/devices\/[^/]+\/workspaces\/[^/]+(?:\/.*)?$/.test(pathname);

export const isRemotePublicChatPagePath = (pathname: string): boolean =>
  pathname.includes('/remote-access/chats');

export const getRemoteWorkspaceIdFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const fromQuery = new URLSearchParams(window.location.search).get('workspaceId');
  if (fromQuery) {
    return fromQuery;
  }
  const match = window.location.pathname.match(/^\/devices\/[^/]+\/workspaces\/([^/]+)(?:\/.*)?$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
};

export const getRemoteDeviceId = (): string | null => {
  if (typeof window === 'undefined') {
    return stored.remoteWorkspaceDeviceId;
  }
  const fromQuery = new URLSearchParams(window.location.search).get('deviceId');
  if (fromQuery?.trim()) {
    return fromQuery.trim();
  }
  return stored.remoteWorkspaceDeviceId;
};

export const isRemoteUserChat = (): boolean => false;

export const setDesktopDirectUrl = (url: string | null | undefined): void => {
  stored.desktopDirectUrl = url?.trim() || null;
};

export const getDesktopDirectUrl = (): string | null => stored.desktopDirectUrl;

export const getAccessTokenFromCookie = (): string | null => null;

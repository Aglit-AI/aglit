const BEARER_PREFIX = 'Bearer ';
const PUBLIC_CHAT_STORAGE_KEY = 'aglit.publicChat.apiKey';
const PUBLIC_CHAT_STORAGE_KEY_PREFIX = 'aglit.publicChat.apiKey.';
const PUBLIC_CHAT_OWNER_TOKEN_PREFIX = 'aglit.publicChat.ownerToken.';
const PUBLIC_CHAT_AUTH_SESSION_KEY = 'aglit.publicChat.authSessionId';
const PUBLIC_CHAT_AUTH_SESSION_KEY_PREFIX = 'aglit.publicChat.authSessionId.';
const REMOTE_WORKSPACE_DEVICE_ID_STORAGE_KEY_PREFIX = 'aglit.remoteWorkspace.deviceId.';
const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit.remoteSession.token';
const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit.remoteSession.sessionId';
const REMOTE_SESSION_CLIENT_ID_STORAGE_KEY = 'aglit.remoteSession.clientId';
const REMOTE_USER_EMAIL_STORAGE_KEY = 'aglit.remoteUser.email';
const SPOOF_TARGET_EMAIL_COOKIE = 'aglit_spoof_target_email';
const ACCESS_TOKEN_COOKIE = 'aglit_access_token';
const REMOTE_WORKSPACES_PATH_PREFIX = '/workspaces';
const REMOTE_WORKSPACE_DEVICES_PATH_PREFIX = '/devices';
const REMOTE_PUBLIC_CHATS_PATH_PREFIX = '/chats';

const extractRemoteWorkspaceIdFromPathname = (pathname: string): string | null => {
  const scopedMatch = pathname.match(/^\/devices\/[^/]+\/workspaces\/([^/]+)(?:\/.*)?$/);
  if (scopedMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(scopedMatch[1]).trim();
      if (decoded.length > 0) {
        return decoded;
      }
    } catch {
      const trimmed = scopedMatch[1].trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }

  if (
    pathname !== REMOTE_WORKSPACES_PATH_PREFIX &&
    !pathname.startsWith(`${REMOTE_WORKSPACES_PATH_PREFIX}/`)
  ) {
    return null;
  }

  const suffix = pathname.slice(REMOTE_WORKSPACES_PATH_PREFIX.length).replace(/^\/+/, '');
  if (!suffix) {
    return null;
  }
  const workspaceId = suffix.split('/')[0]?.trim() || '';
  return workspaceId.length > 0 ? decodeURIComponent(workspaceId) : null;
};

const sanitizeToken = (token: unknown): string | null => {
  if (typeof token !== 'string') {
    return null;
  }
  const trimmed = token.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const readCookieValue = (name: string): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }

  try {
    const cookies = document.cookie.split(';');
    for (const cookie of cookies) {
      const [cookieName, ...valueParts] = cookie.trim().split('=');
      if (cookieName !== name) {
        continue;
      }
      const value = decodeURIComponent(valueParts.join('='));
      return sanitizeToken(value);
    }
  } catch (error) {
    console.warn(`⚠️ Failed to read cookie ${name}:`, error);
  }

  return null;
};

const isRemoteWorkspacePagePath = (pathname: string): boolean =>
  pathname === REMOTE_WORKSPACES_PATH_PREFIX ||
  pathname.startsWith(`${REMOTE_WORKSPACES_PATH_PREFIX}/`) ||
  pathname === REMOTE_WORKSPACE_DEVICES_PATH_PREFIX ||
  pathname.startsWith(`${REMOTE_WORKSPACE_DEVICES_PATH_PREFIX}/`) ||
  (() => {
    if (typeof window === 'undefined') {
      return false;
    }
    const normalizedPath =
      typeof pathname === 'string' ? pathname : window.location?.pathname || '';
    if (normalizedPath !== '/' && normalizedPath !== '') {
      return false;
    }
    const scope = (window as any).__REMOTE_CHAT_SCOPE__;
    const mode = (window as any).__CHAT_MODE__;
    if (scope !== 'workspace' && mode !== 'workspace') {
      return false;
    }
    const injectedBase =
      (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ ||
      (window as any).__REMOTE_CHAT_API_BASE_PATH__ ||
      (window as any).__API_BASE_URL__;
    return typeof injectedBase === 'string' && injectedBase.includes('/remote-access/workspaces');
  })();

const isRemotePublicChatPagePath = (pathname: string): boolean =>
  pathname === REMOTE_PUBLIC_CHATS_PATH_PREFIX ||
  pathname.startsWith(`${REMOTE_PUBLIC_CHATS_PATH_PREFIX}/`);

const isWorkspaceScopedRemoteContext = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  return (
    isRemoteWorkspacePagePath(window.location?.pathname || '') ||
    (window as any).__REMOTE_CHAT_SCOPE__ === 'workspace'
  );
};

export const shouldIgnoreLocationPublicChatSessionId = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  try {
    if (!isWorkspaceScopedRemoteContext()) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
};

export interface ResolvedPublicAuthContext {
  publicChatSessionId: string | null;
  sessionOwnerToken: string | null;
  auditToken: string | null;
}

const isSyntheticWorkspacePublicChatSessionId = (value: string | null | undefined): boolean => {
  const normalized = sanitizeToken(value);
  return Boolean(normalized && normalized.startsWith('workspace:'));
};

const shouldIgnoreSyntheticWorkspacePublicChatSessionId = (
  sessionId: string | null | undefined
): boolean => {
  if (!isSyntheticWorkspacePublicChatSessionId(sessionId) || typeof window === 'undefined') {
    return false;
  }

  try {
    if (!isRemoteWorkspacePagePath(window.location.pathname)) {
      return false;
    }
    const params = new URLSearchParams(window.location.search);
    const activeSessionId = sanitizeToken(params.get('sessionId'));
    return Boolean(activeSessionId);
  } catch {
    return false;
  }
};

export const getLocationPublicChatSessionId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    if (shouldIgnoreLocationPublicChatSessionId()) {
      return null;
    }
    const params = new URLSearchParams(window.location.search);
    const sessionId =
      sanitizeToken(params.get('publicChatSessionId')) ??
      sanitizeToken(params.get('public_chat_session_id'));
    return shouldIgnoreSyntheticWorkspacePublicChatSessionId(sessionId) ? null : sessionId;
  } catch {
    return null;
  }
};

export const getLocationSessionOwnerToken = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    return sanitizeToken(new URLSearchParams(window.location.search).get('sessionOwnerToken'));
  } catch {
    return null;
  }
};

export const getLocationAuditToken = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    return sanitizeToken(new URLSearchParams(window.location.search).get('auditToken'));
  } catch {
    return null;
  }
};

export const readMetaContent = (name: string): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }
  const element = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!element) {
    return null;
  }
  const content = element.getAttribute('content');
  if (!content) {
    return null;
  }
  const trimmed = content.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const getPublicChatStorageScope = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    const injectedWorkspaceId = sanitizeToken((window as any).__AGLIT_ACCESS__?.workspaceId);
    if (injectedWorkspaceId) {
      return `workspace:${injectedWorkspaceId}`;
    }
    const params = new URLSearchParams(window.location.search);
    const workspaceId = sanitizeToken(params.get('workspaceId'));
    if (workspaceId) {
      return `workspace:${workspaceId}`;
    }
    const pathWorkspaceId = extractRemoteWorkspaceIdFromPathname(window.location.pathname || '');
    if (pathWorkspaceId) {
      return `workspace:${pathWorkspaceId}`;
    }
    const agentId =
      sanitizeToken(params.get('agentId')) ??
      sanitizeToken((window as any).__AGENT_ID__) ??
      sanitizeToken(readMetaContent('aglit-remote-agent-id'));
    if (agentId) {
      return `agent:${agentId}`;
    }
  } catch {
    /* ignore */
  }

  return null;
};

const getScopedPublicChatStorageKey = (scope?: string | null): string | null => {
  const normalizedScope =
    typeof scope === 'string' && scope.trim().length > 0
      ? scope.trim()
      : getPublicChatStorageScope();
  if (!normalizedScope) {
    return null;
  }
  return `${PUBLIC_CHAT_STORAGE_KEY_PREFIX}${normalizedScope}`;
};

const getScopedPublicChatAuthSessionStorageKey = (scope?: string | null): string | null => {
  const normalizedScope =
    typeof scope === 'string' && scope.trim().length > 0
      ? scope.trim()
      : getPublicChatStorageScope();
  if (!normalizedScope) {
    return null;
  }
  return `${PUBLIC_CHAT_AUTH_SESSION_KEY_PREFIX}${normalizedScope}`;
};

const normalizePublicChatAuthSessionForScope = (
  sessionId: string | null | undefined
): string | null => {
  const normalizedSessionId = sanitizeToken(sessionId);
  if (!normalizedSessionId) {
    return null;
  }

  return normalizedSessionId;
};

const getRemoteWorkspaceDeviceStorageScope = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    const injectedWorkspaceId = sanitizeToken((window as any).__AGLIT_ACCESS__?.workspaceId);
    if (injectedWorkspaceId) {
      return `workspace:${injectedWorkspaceId}`;
    }

    const params = new URLSearchParams(window.location.search);
    const workspaceId = sanitizeToken(params.get('workspaceId'));
    if (workspaceId) {
      return `workspace:${workspaceId}`;
    }

    const pathWorkspaceId = extractRemoteWorkspaceIdFromPathname(window.location.pathname || '');
    if (pathWorkspaceId) {
      return `workspace:${pathWorkspaceId}`;
    }
  } catch {
    /* ignore */
  }

  const fallbackScope = getPublicChatStorageScope();
  if (!fallbackScope || !fallbackScope.startsWith('workspace:')) {
    return null;
  }
  return fallbackScope;
};

const getScopedRemoteWorkspaceDeviceStorageKey = (): string | null => {
  const scope = getRemoteWorkspaceDeviceStorageScope();
  if (!scope) {
    return null;
  }
  return `${REMOTE_WORKSPACE_DEVICE_ID_STORAGE_KEY_PREFIX}${scope}`;
};

const getPublicRuntimeApiKeyMap = (): Record<string, string> => {
  const existing = (window as any).__PUBLIC_RUNTIME_API_KEYS__;
  if (existing && typeof existing === 'object') {
    return existing as Record<string, string>;
  }
  const map: Record<string, string> = {};
  (window as any).__PUBLIC_RUNTIME_API_KEYS__ = map;
  return map;
};

export const setPublicRuntimeApiKey = (apiKey: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }
  if (isWorkspaceScopedRemoteContext()) {
    clearPublicRuntimeApiKey();
    return;
  }

  if (typeof apiKey === 'string' && apiKey.trim().length > 0) {
    const trimmed = apiKey.trim();
    const scopedStorageKey = getScopedPublicChatStorageKey();
    if (scopedStorageKey) {
      getPublicRuntimeApiKeyMap()[scopedStorageKey] = trimmed;
    } else {
      (window as any).__PUBLIC_RUNTIME_API_KEY__ = trimmed;
    }
    try {
      if (scopedStorageKey) {
        window.localStorage.setItem(scopedStorageKey, trimmed);
      } else {
        window.localStorage.setItem(PUBLIC_CHAT_STORAGE_KEY, trimmed);
      }
    } catch (error) {
      console.warn('⚠️ Failed to persist public chat API key:', error);
    }
  } else {
    clearPublicRuntimeApiKey();
  }
};

export const getPublicRuntimeApiKey = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  if (isWorkspaceScopedRemoteContext()) {
    clearPublicRuntimeApiKey();
    return null;
  }

  const scopedStorageKey = getScopedPublicChatStorageKey();
  if (scopedStorageKey) {
    const fromScopedWindow = sanitizeToken(getPublicRuntimeApiKeyMap()[scopedStorageKey]);
    if (fromScopedWindow) {
      return fromScopedWindow;
    }
  } else {
    const fromWindow = sanitizeToken((window as any).__PUBLIC_RUNTIME_API_KEY__);
    if (fromWindow) {
      return fromWindow;
    }
  }

  try {
    if (scopedStorageKey) {
      const scopedValue = window.localStorage.getItem(scopedStorageKey);
      if (scopedValue && scopedValue.trim()) {
        getPublicRuntimeApiKeyMap()[scopedStorageKey] = scopedValue.trim();
        return scopedValue.trim();
      }
      // Ignore the legacy global key when a scoped public identity is present.
      // A stale key from a different workspace/agent should not bleed into this page.
    } else {
      const stored = window.localStorage.getItem(PUBLIC_CHAT_STORAGE_KEY);
      if (stored && stored.trim()) {
        (window as any).__PUBLIC_RUNTIME_API_KEY__ = stored.trim();
        return stored.trim();
      }
    }
  } catch (error) {
    console.warn('⚠️ Failed to read public chat API key from storage:', error);
  }

  try {
    const params = new URLSearchParams(window.location.search);
    const queryApiKey = sanitizeToken(params.get('apiKey')) ?? sanitizeToken(params.get('api_key'));
    if (queryApiKey) {
      if (scopedStorageKey) {
        getPublicRuntimeApiKeyMap()[scopedStorageKey] = queryApiKey;
      } else {
        (window as any).__PUBLIC_RUNTIME_API_KEY__ = queryApiKey;
      }
      try {
        if (scopedStorageKey) {
          window.localStorage.setItem(scopedStorageKey, queryApiKey);
        } else {
          window.localStorage.setItem(PUBLIC_CHAT_STORAGE_KEY, queryApiKey);
        }
      } catch (storageError) {
        console.warn('⚠️ Failed to persist public chat API key from URL:', storageError);
      }
      return queryApiKey;
    }
  } catch {
    // Ignore URL parsing failures.
  }

  return null;
};

export const clearPublicRuntimeApiKey = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const scopedStorageKey = getScopedPublicChatStorageKey();
  if (scopedStorageKey) {
    delete getPublicRuntimeApiKeyMap()[scopedStorageKey];
  } else {
    delete (window as any).__PUBLIC_RUNTIME_API_KEY__;
  }
  try {
    if (scopedStorageKey) {
      window.localStorage.removeItem(scopedStorageKey);
    } else {
      window.localStorage.removeItem(PUBLIC_CHAT_STORAGE_KEY);
    }
  } catch (error) {
    console.warn('⚠️ Failed to clear public chat API key from storage:', error);
  }
};

export const setPublicChatAuthSessionId = (sessionId: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const isWorkspaceScopedRemote =
    (window as any).__REMOTE_CHAT_SCOPE__ === 'workspace' ||
    isRemoteWorkspacePagePath(window.location?.pathname || '');

  const syncLocationSessionId = (nextSessionId: string | null): void => {
    try {
      const pathname =
        typeof window.location?.pathname === 'string' ? window.location.pathname : '';
      if (pathname.startsWith('/remote-access/')) {
        const url = new URL(window.location.href);
        let mutated = false;
        for (const key of ['publicChatSessionId', 'public_chat_session_id', 'sessionOwnerToken']) {
          if (url.searchParams.has(key)) {
            url.searchParams.delete(key);
            mutated = true;
          }
        }
        if (mutated) {
          window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
        }
        return;
      }

      if (!isRemotePublicChatPagePath(pathname)) {
        return;
      }

      const url = new URL(window.location.href);
      const currentSessionId =
        sanitizeToken(url.searchParams.get('publicChatSessionId')) ??
        sanitizeToken(url.searchParams.get('public_chat_session_id'));

      if (nextSessionId) {
        if (currentSessionId === nextSessionId) {
          return;
        }
        url.searchParams.set('publicChatSessionId', nextSessionId);
        url.searchParams.delete('public_chat_session_id');
      } else if (currentSessionId) {
        url.searchParams.delete('publicChatSessionId');
        url.searchParams.delete('public_chat_session_id');
      } else {
        return;
      }

      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // Ignore URL sync failures and preserve auth state in storage.
    }
  };

  const scopedStorageKey = getScopedPublicChatAuthSessionStorageKey();
  const normalizedSessionId = normalizePublicChatAuthSessionForScope(sessionId);
  if (isWorkspaceScopedRemote) {
    syncLocationSessionId(null);
    if (normalizedSessionId) {
      if (scopedStorageKey) {
        const sessionMap = ((window as any).__PUBLIC_CHAT_AUTH_SESSION_IDS__ ??= {}) as Record<
          string,
          string
        >;
        sessionMap[scopedStorageKey] = normalizedSessionId;
      } else {
        (window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__ = normalizedSessionId;
      }
      try {
        if (scopedStorageKey) {
          window.localStorage.setItem(scopedStorageKey, normalizedSessionId);
        } else {
          window.localStorage.setItem(PUBLIC_CHAT_AUTH_SESSION_KEY, normalizedSessionId);
        }
      } catch (error) {
        console.warn('⚠️ Failed to persist workspace auth session ID:', error);
      }
      return;
    }
    clearPublicChatAuthSessionId();
    return;
  }
  if (normalizedSessionId) {
    if (scopedStorageKey) {
      const sessionMap = ((window as any).__PUBLIC_CHAT_AUTH_SESSION_IDS__ ??= {}) as Record<
        string,
        string
      >;
      sessionMap[scopedStorageKey] = normalizedSessionId;
    } else {
      (window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__ = normalizedSessionId;
    }
    try {
      if (scopedStorageKey) {
        window.localStorage.setItem(scopedStorageKey, normalizedSessionId);
      } else {
        window.localStorage.setItem(PUBLIC_CHAT_AUTH_SESSION_KEY, normalizedSessionId);
      }
    } catch (error) {
      console.warn('⚠️ Failed to persist public chat auth session ID:', error);
    }
    syncLocationSessionId(normalizedSessionId);
    return;
  }

  syncLocationSessionId(null);
  clearPublicChatAuthSessionId();
};

export const getPublicChatAuthSessionId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const cookieSessionId = readCookieValue('aglit_public_chat_session');
  if (cookieSessionId) {
    setPublicChatAuthSessionId(cookieSessionId);
    return cookieSessionId;
  }

  const scopedStorageKey = getScopedPublicChatAuthSessionStorageKey();
  if (scopedStorageKey) {
    const sessionMap = ((window as any).__PUBLIC_CHAT_AUTH_SESSION_IDS__ ??= {}) as Record<
      string,
      string
    >;
    const cachedScoped = sanitizeToken(sessionMap[scopedStorageKey]);
    if (cachedScoped && !shouldIgnoreSyntheticWorkspacePublicChatSessionId(cachedScoped)) {
      return cachedScoped;
    }
  } else {
    const cached = sanitizeToken((window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__);
    if (cached && !shouldIgnoreSyntheticWorkspacePublicChatSessionId(cached)) {
      return cached;
    }
  }

  try {
    if (scopedStorageKey) {
      const storedScoped = window.localStorage.getItem(scopedStorageKey);
      if (storedScoped && storedScoped.trim()) {
        const trimmed = storedScoped.trim();
        if (shouldIgnoreSyntheticWorkspacePublicChatSessionId(trimmed)) {
          window.localStorage.removeItem(scopedStorageKey);
          return null;
        }
        const sessionMap = ((window as any).__PUBLIC_CHAT_AUTH_SESSION_IDS__ ??= {}) as Record<
          string,
          string
        >;
        sessionMap[scopedStorageKey] = trimmed;
        return trimmed;
      }
    } else {
      const stored = window.localStorage.getItem(PUBLIC_CHAT_AUTH_SESSION_KEY);
      if (stored && stored.trim()) {
        if (shouldIgnoreSyntheticWorkspacePublicChatSessionId(stored.trim())) {
          window.localStorage.removeItem(PUBLIC_CHAT_AUTH_SESSION_KEY);
          return null;
        }
        (window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__ = stored.trim();
        return stored.trim();
      }
    }
  } catch (error) {
    console.warn('⚠️ Failed to read public chat auth session ID from storage:', error);
  }

  const querySessionId = getLocationPublicChatSessionId();
  if (querySessionId) {
    const normalizedQuerySessionId = normalizePublicChatAuthSessionForScope(querySessionId);
    setPublicChatAuthSessionId(normalizedQuerySessionId);
    return normalizedQuerySessionId;
  }

  return null;
};

export const clearPublicChatAuthSessionId = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const scopedStorageKey = getScopedPublicChatAuthSessionStorageKey();
  if (scopedStorageKey) {
    const sessionMap = ((window as any).__PUBLIC_CHAT_AUTH_SESSION_IDS__ ??= {}) as Record<
      string,
      string
    >;
    delete sessionMap[scopedStorageKey];
  } else {
    delete (window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__;
  }
  try {
    if (scopedStorageKey) {
      window.localStorage.removeItem(scopedStorageKey);
    } else {
      window.localStorage.removeItem(PUBLIC_CHAT_AUTH_SESSION_KEY);
    }
  } catch (error) {
    console.warn('⚠️ Failed to clear public chat auth session ID:', error);
  }
};

const getRemoteWorkspaceDeviceIdMap = (): Record<string, string> => {
  const existing = (window as any).__REMOTE_WORKSPACE_DEVICE_IDS__;
  if (existing && typeof existing === 'object') {
    return existing as Record<string, string>;
  }
  const map: Record<string, string> = {};
  (window as any).__REMOTE_WORKSPACE_DEVICE_IDS__ = map;
  return map;
};

export const setStoredRemoteWorkspaceDeviceId = (deviceId: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const scopedStorageKey = getScopedRemoteWorkspaceDeviceStorageKey();
  if (!scopedStorageKey) {
    return;
  }

  const normalizedDeviceId = sanitizeToken(deviceId);
  const deviceMap = getRemoteWorkspaceDeviceIdMap();
  if (normalizedDeviceId) {
    deviceMap[scopedStorageKey] = normalizedDeviceId;
    try {
      window.localStorage.setItem(scopedStorageKey, normalizedDeviceId);
    } catch (error) {
      console.warn('⚠️ Failed to persist remote workspace device ID:', error);
    }
    return;
  }

  delete deviceMap[scopedStorageKey];
  try {
    window.localStorage.removeItem(scopedStorageKey);
  } catch (error) {
    console.warn('⚠️ Failed to clear remote workspace device ID:', error);
  }
};

export const getStoredRemoteWorkspaceDeviceId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const scopedStorageKey = getScopedRemoteWorkspaceDeviceStorageKey();
  if (!scopedStorageKey) {
    return null;
  }

  const deviceMap = getRemoteWorkspaceDeviceIdMap();
  const cached = sanitizeToken(deviceMap[scopedStorageKey]);
  if (cached) {
    return cached;
  }

  try {
    const stored = sanitizeToken(window.localStorage.getItem(scopedStorageKey));
    if (stored) {
      deviceMap[scopedStorageKey] = stored;
      return stored;
    }
  } catch (error) {
    console.warn('⚠️ Failed to read remote workspace device ID from storage:', error);
  }

  return null;
};

const getOwnerTokenMap = (): Record<string, string> => {
  const existing = (window as any).__PUBLIC_CHAT_OWNER_TOKENS__;
  if (existing && typeof existing === 'object') {
    return existing as Record<string, string>;
  }
  const map: Record<string, string> = {};
  (window as any).__PUBLIC_CHAT_OWNER_TOKENS__ = map;
  return map;
};

export const setPublicChatSessionOwnerToken = (
  sessionId: string,
  ownerToken: string | null | undefined
): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId) {
    return;
  }

  if (typeof ownerToken === 'string' && ownerToken.trim().length > 0) {
    const trimmedToken = ownerToken.trim();
    const map = getOwnerTokenMap();
    map[trimmedSessionId] = trimmedToken;
    try {
      window.localStorage.setItem(
        `${PUBLIC_CHAT_OWNER_TOKEN_PREFIX}${trimmedSessionId}`,
        trimmedToken
      );
    } catch (error) {
      console.warn('⚠️ Failed to persist public chat owner token:', error);
    }
    return;
  }

  clearPublicChatSessionOwnerToken(trimmedSessionId);
};

export const getPublicChatSessionOwnerToken = (sessionId: string): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId) {
    return null;
  }

  const map = getOwnerTokenMap();
  const cached = sanitizeToken(map[trimmedSessionId]);
  if (cached) {
    return cached;
  }

  try {
    const stored = window.localStorage.getItem(
      `${PUBLIC_CHAT_OWNER_TOKEN_PREFIX}${trimmedSessionId}`
    );
    if (stored && stored.trim()) {
      map[trimmedSessionId] = stored.trim();
      return stored.trim();
    }
  } catch (error) {
    console.warn('⚠️ Failed to read public chat owner token from storage:', error);
  }

  const queryToken = getLocationSessionOwnerToken();
  if (queryToken) {
    setPublicChatSessionOwnerToken(trimmedSessionId, queryToken);
    return queryToken;
  }

  return null;
};

export const getResolvedPublicAuthContext = (
  requestedSessionId?: string | null
): ResolvedPublicAuthContext => {
  const normalizedRequestedSessionId = sanitizeToken(requestedSessionId);
  const resolvedSessionId =
    normalizedRequestedSessionId ||
    (typeof window !== 'undefined'
      ? sanitizeToken(new URLSearchParams(window.location.search).get('sessionId'))
      : null);
  const workspaceScoped = isWorkspaceScopedRemoteContext();

  return {
    publicChatSessionId: workspaceScoped
      ? null
      : getPublicChatAuthSessionId() || getLocationPublicChatSessionId(),
    sessionOwnerToken:
      getLocationSessionOwnerToken() ||
      (resolvedSessionId ? getPublicChatSessionOwnerToken(resolvedSessionId) : null),
    auditToken: getLocationAuditToken(),
  };
};

export const clearPublicChatSessionOwnerToken = (sessionId: string): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId) {
    return;
  }

  const map = getOwnerTokenMap();
  delete map[trimmedSessionId];
  try {
    window.localStorage.removeItem(`${PUBLIC_CHAT_OWNER_TOKEN_PREFIX}${trimmedSessionId}`);
  } catch (error) {
    console.warn('⚠️ Failed to clear public chat owner token:', error);
  }
};

/**
 * Get the OAuth access token for remote user authentication.
 * This is the same token used for Authorization headers, but returned as a raw string
 * for use cases like WebSocket query parameters where headers can't be set.
 */
export const getRemoteUserToken = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const token = sanitizeToken(
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ ??
      readMetaContent('aglit-remote-user-token') ??
      readCookieValue(ACCESS_TOKEN_COOKIE)
  );

  return token || null;
};

export const getRemoteUserAuthHeaders = (): Record<string, string> => {
  if (typeof window === 'undefined') {
    return {};
  }

  const mode = (window as any).__CHAT_MODE__;
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  const isUserRemoteSurface =
    mode === 'user' ||
    mode === 'two-factor' ||
    pathname === '/remote-access/user' ||
    pathname.startsWith('/remote-access/user/');
  const isWorkspaceOrPublicRemoteSurface =
    mode === 'public' ||
    mode === 'workspace' ||
    isRemotePublicChatPagePath(pathname) ||
    isRemoteWorkspacePagePath(pathname);

  const token = sanitizeToken(
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ ??
      readMetaContent('aglit-remote-user-token') ??
      readCookieValue(ACCESS_TOKEN_COOKIE)
  );

  const headers: Record<string, string> = {};

  if (token) {
    const bearerToken = token.startsWith(BEARER_PREFIX) ? token : `${BEARER_PREFIX}${token}`;
    headers.Authorization = bearerToken;
    headers['X-Aglit-Authorization'] = bearerToken;
  }

  const resolveRemoteUserEmail = (): string | null => {
    const explicit = sanitizeToken(
      (window as any).__AGLIT_REMOTE_USER_EMAIL__ ??
        readMetaContent('aglit-remote-user-email') ??
        (() => {
          try {
            return window.localStorage.getItem(REMOTE_USER_EMAIL_STORAGE_KEY);
          } catch {
            return null;
          }
        })()
    );

    if (explicit) {
      return explicit.toLowerCase();
    }

    const spoofTargetEmail = readCookieValue(SPOOF_TARGET_EMAIL_COOKIE);
    if (spoofTargetEmail) {
      return spoofTargetEmail.toLowerCase();
    }

    try {
      const params = new URLSearchParams(window.location.search);
      const paramEmail =
        params.get('userEmail')?.trim() ||
        params.get('email')?.trim() ||
        params.get('remoteUserEmail')?.trim();
      if (paramEmail) {
        return paramEmail.toLowerCase();
      }
    } catch {
      // Ignore URL parsing errors
    }

    return null;
  };

  const email = resolveRemoteUserEmail();
  if (email && (isUserRemoteSurface || isWorkspaceOrPublicRemoteSurface || Boolean(token))) {
    headers['X-Aglit-User-Email'] = email;
  }

  return headers;
};

export const setRemoteUserEmail = (email: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const normalized = sanitizeToken(email)?.toLowerCase() ?? null;
  try {
    if (normalized) {
      window.localStorage.setItem(REMOTE_USER_EMAIL_STORAGE_KEY, normalized);
      (window as any).__AGLIT_REMOTE_USER_EMAIL__ = normalized;
      return;
    }
    window.localStorage.removeItem(REMOTE_USER_EMAIL_STORAGE_KEY);
    delete (window as any).__AGLIT_REMOTE_USER_EMAIL__;
  } catch {
    // Ignore storage failures.
  }
};

export const clearRemoteUserEmail = (): void => {
  setRemoteUserEmail(null);
};

export const isRemoteUserChat = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const mode = (window as any).__CHAT_MODE__;
  return mode === 'user' || mode === 'two-factor';
};

const generateClientInstanceId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `remote-client-${Math.random().toString(36).slice(2, 12)}`;
};

export const setRemoteSessionToken = (token: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (typeof token === 'string' && token.trim().length > 0) {
    const trimmed = token.trim();
    (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = trimmed;
    try {
      window.localStorage.setItem(REMOTE_SESSION_TOKEN_STORAGE_KEY, trimmed);
    } catch (error) {
      console.warn('⚠️ Failed to persist remote session token:', error);
    }
    // Notify React Native WebView of the session token for native fetch calls
    try {
      const rn = (window as any).ReactNativeWebView;
      if (rn && typeof rn.postMessage === 'function') {
        rn.postMessage(JSON.stringify({ type: 'remoteSessionToken', token: trimmed }));
      }
    } catch {
      // Ignore - not in React Native WebView
    }
    return;
  }

  clearRemoteSessionToken();
};

export const getRemoteSessionToken = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const cached = sanitizeToken((window as any).__AGLIT_REMOTE_SESSION_TOKEN__);
  if (cached) {
    return cached;
  }

  try {
    const stored = window.localStorage.getItem(REMOTE_SESSION_TOKEN_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = trimmed;
      return trimmed;
    }
  } catch (error) {
    console.warn('⚠️ Failed to read remote session token from storage:', error);
  }

  // Fallback: check the aglit_remote_session cookie (set by server after 2FA)
  // This handles cases where localStorage wasn't populated but cookie exists
  if (typeof document !== 'undefined') {
    try {
      const cookies = document.cookie.split(';');
      for (const cookie of cookies) {
        const [name, ...valueParts] = cookie.trim().split('=');
        if (name === 'aglit_remote_session') {
          const value = decodeURIComponent(valueParts.join('='));
          if (value && value.trim()) {
            const trimmed = value.trim();
            (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = trimmed;
            return trimmed;
          }
        }
      }
    } catch (error) {
      console.warn('⚠️ Failed to read remote session token from cookie:', error);
    }
  }

  return null;
};

/**
 * Get the OAuth access token from cookies (for WebSocket auth which can't send cookies).
 * Mobile injects this as 'aglit_access_token' cookie.
 */
export const getAccessTokenFromCookie = (): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }

  try {
    const cookies = document.cookie.split(';');
    for (const cookie of cookies) {
      const [name, ...valueParts] = cookie.trim().split('=');
      if (name === 'aglit_access_token') {
        const value = valueParts.join('=');
        return decodeURIComponent(value) || null;
      }
    }
  } catch (error) {
    console.warn('⚠️ Failed to read access token from cookie:', error);
  }

  return null;
};

export const clearRemoteSessionToken = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  delete (window as any).__AGLIT_REMOTE_SESSION_TOKEN__;
  try {
    window.localStorage.removeItem(REMOTE_SESSION_TOKEN_STORAGE_KEY);
  } catch (error) {
    console.warn('⚠️ Failed to clear remote session token:', error);
  }
};

export const setRemoteSessionId = (sessionId: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (typeof sessionId === 'string' && sessionId.trim().length > 0) {
    const trimmed = sessionId.trim();
    (window as any).__AGLIT_REMOTE_SESSION_ID__ = trimmed;
    try {
      window.localStorage.setItem(REMOTE_SESSION_ID_STORAGE_KEY, trimmed);
    } catch (error) {
      console.warn('⚠️ Failed to persist remote session ID:', error);
    }
    return;
  }

  clearRemoteSessionId();
};

export const getRemoteSessionId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const cached = sanitizeToken((window as any).__AGLIT_REMOTE_SESSION_ID__);
  if (cached) {
    return cached;
  }

  try {
    const stored = window.localStorage.getItem(REMOTE_SESSION_ID_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      (window as any).__AGLIT_REMOTE_SESSION_ID__ = trimmed;
      return trimmed;
    }
  } catch (error) {
    console.warn('⚠️ Failed to read remote session ID from storage:', error);
  }

  return null;
};

export const clearRemoteSessionId = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  delete (window as any).__AGLIT_REMOTE_SESSION_ID__;
  try {
    window.localStorage.removeItem(REMOTE_SESSION_ID_STORAGE_KEY);
  } catch (error) {
    console.warn('⚠️ Failed to clear remote session ID:', error);
  }
};

export const getRemoteSessionClientId = (): string => {
  if (typeof window === 'undefined') {
    return generateClientInstanceId();
  }

  const cached = sanitizeToken((window as any).__AGLIT_REMOTE_CLIENT_ID__);
  if (cached) {
    return cached;
  }

  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(REMOTE_SESSION_CLIENT_ID_STORAGE_KEY);
  } catch (error) {
    console.warn('⚠️ Failed to read remote session client ID from storage:', error);
  }

  const normalized =
    typeof stored === 'string' && stored.trim().length > 0
      ? stored.trim()
      : generateClientInstanceId();

  (window as any).__AGLIT_REMOTE_CLIENT_ID__ = normalized;

  try {
    window.localStorage.setItem(REMOTE_SESSION_CLIENT_ID_STORAGE_KEY, normalized);
  } catch (error) {
    console.warn('⚠️ Failed to persist remote session client ID:', error);
  }

  return normalized;
};

/**
 * Store the desktop's direct URL (from x-aglit-proxied-origin header).
 * Used for WebSocket connections that can't go through the proxy worker.
 */
export const setDesktopDirectUrl = (url: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (typeof url === 'string' && url.trim().length > 0) {
    const trimmed = url.trim();
    (window as any).__AGLIT_DESKTOP_DIRECT_URL__ = trimmed;
    return;
  }

  delete (window as any).__AGLIT_DESKTOP_DIRECT_URL__;
};

/**
 * Get the desktop's direct URL for WebSocket connections.
 * This URL bypasses the Cloudflare worker proxy.
 */
export const getDesktopDirectUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const cached = (window as any).__AGLIT_DESKTOP_DIRECT_URL__;
  if (typeof cached === 'string' && cached.trim().length > 0) {
    return cached.trim();
  }

  return null;
};

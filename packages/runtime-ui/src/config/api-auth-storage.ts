import {browserAccountServerOrigin,browserAccountServerHeaders} from './browserAccountServer';
import { isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { readRemoteEnrollmentClientId } from '@aglit-ai/public-api-client/browser-device-identity';
import { getRemoteDeviceId } from './api';
export const PUBLIC_CHAT_AUTH_CHANGED_EVENT = 'aglit:public-chat-auth-changed';
let publicChatAuthGeneration = 0;
const publicAuthValues = new Map<string, string | null>();
export const getPublicChatAuthGeneration = () => publicChatAuthGeneration;
const notifyPublicChatAuthChanged = (scope: string | null, value: string | null) => {
  const key = scope ?? '';
  if ((publicAuthValues.get(key) ?? null) === value) return;
  publicAuthValues.set(key, value);
  while (publicAuthValues.size > 64) publicAuthValues.delete(publicAuthValues.keys().next().value!);
  publicChatAuthGeneration++;
  window.dispatchEvent(new Event(PUBLIC_CHAT_AUTH_CHANGED_EVENT));
};
/* eslint-disable max-lines */
import {
  isRemoteBrowserRoutePath,
  isRemoteChatRoutePath,
  matchRemoteRoute,
} from './remote-route-paths';

const BEARER_PREFIX = 'Bearer ';
const REMOTE_AUTH_SESSION_COOKIE = 'aglit_public_chat_session';
const REMOTE_AUTH_SESSION_QUERY_PARAM = 'session';
const REMOTE_PUBLIC_AUTH_SESSION_HEADER = 'x-aglit-public-chat-session';
const HOST_CSRF_COOKIE_NAME = 'aglit_csrf_token';
const LEGACY_CSRF_COOKIE_NAME = '_csrf';
const PUBLIC_CHAT_STORAGE_KEY = 'aglit.publicChat.apiKey';
const PUBLIC_CHAT_STORAGE_KEY_PREFIX = 'aglit.publicChat.apiKey.';
const PUBLIC_CHAT_OWNER_TOKEN_PREFIX = 'aglit.publicChat.ownerToken.';
const PUBLIC_CHAT_AUTH_SESSION_KEY = 'aglit.publicChat.authSessionId';
const PUBLIC_CHAT_AUTH_SESSION_KEY_PREFIX = 'aglit.publicChat.authSessionId.';
export const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit.remoteSession.token';
export const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit.remoteSession.sessionId';
export const REMOTE_SESSION_CLIENT_ID_STORAGE_KEY = 'aglit.remoteSession.clientId';
export const REMOTE_SESSION_BINDING_STORAGE_KEY = 'aglit.remoteSession.binding.v1';
export const REMOTE_USER_EMAIL_STORAGE_KEY = 'aglit.remoteUser.email';
const ACCESS_TOKEN_COOKIE = 'aglit_access_token';

// Browser credentials belong to one account/client/device. An origin-wide slot
// lets another tab replace a token while this tab retains the first device's keys.
const browserRemoteSessionScope = (): string | null => {
  if (typeof window === 'undefined' || isNativeRemoteSessionContext()) return null;
  const account = getRemoteUserEmail()?.trim().toLowerCase();
  const deviceId = getRemoteDeviceId();
  return account && deviceId
    ? JSON.stringify([account, deviceId, getRemoteSessionClientId()]) : null;
};
const browserRemoteSessionStorageKey = (name: string, scope: string) =>
  `${name}.scope.v2.${encodeURIComponent(scope)}`;
const remoteSessionStorageKey = (name: string): string | null => {
  if (isNativeRemoteSessionContext()) return name;
  const scope = browserRemoteSessionScope();
  return scope ? browserRemoteSessionStorageKey(name, scope) : null;
};
const readBrowserSessionCredential = (name: string, field: string): string | null => {
  const scope = browserRemoteSessionScope();
  if (!scope) return null;
  const target = window as any;
  const hasCachedScope = target[field + '_STORAGE_SCOPE'] === scope;
  let cached = hasCachedScope ? sanitizeToken(target[field]) : null;
  try {
    const raw = window.localStorage.getItem(browserRemoteSessionStorageKey(name, scope));
    if (raw !== null) {
      const stored = sanitizeToken(raw);
      target[field] = stored;
      target[field + '_STORAGE_SCOPE'] = scope;
      if (cached !== stored) notifyRemoteSessionCredentialsChanged(name);
      cached = stored;
      if (stored) return stored;
    }
  } catch { /* The current document can retain its exact scoped handoff. */ }
  if (cached) return cached;
  // A local clear is not a server revocation. An exact legacy binding may still
  // be presented for protected revalidation; revoked grants or removed keys fail.
  // The old binding is only a candidate for the protected, signed auth check.
  // Its existing account/device keys and server proof still gate publication.
  const legacy = readLegacyRemoteSessionCandidate();
  return name === REMOTE_SESSION_TOKEN_STORAGE_KEY ? legacy?.sessionToken ?? null : legacy?.sessionId ?? null;
};
const writeBrowserSessionCredential = (name: string, field: string, value: string | null): void => {
  const scope = browserRemoteSessionScope();
  if (!scope) return;
  const target = window as any;
  target[field] = value;
  target[field + '_STORAGE_SCOPE'] = scope;
  try {
    const key = browserRemoteSessionStorageKey(name, scope);
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.setItem(key, '');
  } catch { /* Storage denial does not move credentials to another scope. */ }
};

export const REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT = 'aglit:remote-session-credentials-changed';

export interface RemoteSessionBinding {
  version: 1;
  deviceId: string;
  /** Legacy metadata; team scope is resolved by the server. */
  clientInstanceId: string;
  sessionId: string;
  sessionToken: string;
}

const readRequiredBindingString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

let lastLegacyCandidateDebug = '';
const readLegacyRemoteSessionCandidate = (): RemoteSessionBinding | null => {
  if (typeof window === 'undefined' || isNativeRemoteSessionContext()) return null;
  try {
    const account = getRemoteUserEmail()?.trim().toLowerCase();
    if (!account || window.localStorage.getItem(REMOTE_USER_EMAIL_STORAGE_KEY)?.trim().toLowerCase() !== account)
      return null;
    const raw = window.localStorage.getItem(REMOTE_SESSION_BINDING_STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<RemoteSessionBinding>;
    const sessionId = readRequiredBindingString(value.sessionId);
    const sessionToken = readRequiredBindingString(value.sessionToken);
    if (import.meta.env.DEV) {
      const state = JSON.stringify({ versionValid: value.version === 1, deviceMatches: value.deviceId === getRemoteDeviceId(),
        clientMatches: value.clientInstanceId === getRemoteSessionClientId(), hasSessionId: Boolean(sessionId), hasSessionToken: Boolean(sessionToken) });
      if (state !== lastLegacyCandidateDebug) { lastLegacyCandidateDebug = state; console.info('[RemoteSessionRestore] legacy candidate ' + state); }
    }
    if (value.version !== 1 || value.deviceId !== getRemoteDeviceId() ||
        value.clientInstanceId !== getRemoteSessionClientId() || !sessionId || !sessionToken) return null;
    return { version: 1, deviceId: value.deviceId, clientInstanceId: value.clientInstanceId, sessionId, sessionToken };
  } catch { return null; }
};

export const getRemoteSessionBinding = (): RemoteSessionBinding | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const key = remoteSessionStorageKey(REMOTE_SESSION_BINDING_STORAGE_KEY);
    const raw = key ? window.localStorage.getItem(key) : null;
    if (!raw && !isNativeRemoteSessionContext()) return readLegacyRemoteSessionCandidate();
    if (!raw) {
      return null;
    }
    const candidate = JSON.parse(raw) as Partial<RemoteSessionBinding>;
    const deviceId = readRequiredBindingString(candidate.deviceId);
    const clientInstanceId = readRequiredBindingString(candidate.clientInstanceId);
    const sessionId = readRequiredBindingString(candidate.sessionId);
    const sessionToken = readRequiredBindingString(candidate.sessionToken);
    if (
      candidate.version !== 1 ||
      !deviceId ||
      !clientInstanceId ||
      !sessionId ||
      !sessionToken
    ) {
      return null;
    }
    if (!isNativeRemoteSessionContext() &&
        (deviceId !== getRemoteDeviceId() || clientInstanceId !== getRemoteSessionClientId())) return null;
    return { version: 1, deviceId, clientInstanceId, sessionId, sessionToken };
  } catch {
    return null;
  }
};

export const setRemoteSessionBinding = (binding: RemoteSessionBinding | null): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const key = remoteSessionStorageKey(REMOTE_SESSION_BINDING_STORAGE_KEY);
    if (!key) return;
    if (binding && !isNativeRemoteSessionContext() &&
        (binding.deviceId !== getRemoteDeviceId() || binding.clientInstanceId !== getRemoteSessionClientId())) return;
    if (!binding) {
      if (isNativeRemoteSessionContext()) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, '');
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(binding));
  } catch (error) {
    console.warn('⚠️ Failed to persist remote session binding:', error);
  }
};

/** Carry a verified rotation from a background connection to the same saved browser session.
 * Capture before sending its bootstrap so a concurrent replacement or sign-out wins.
 */
export function prepareSavedBrowserSessionRotation(
  account: string,
  deviceId: string,
  clientInstanceId: string
): ((sessionId: string, token: string) => void) | undefined {
  if (typeof window === 'undefined' || isNativeRemoteSessionContext() ||
      getRemoteUserEmail()?.trim().toLowerCase() !== account) return;
  const scope = JSON.stringify([account, deviceId, clientInstanceId]);
  const authOrigin = browserAccountServerOrigin();
  const authGeneration = getPublicChatAuthGeneration();
  const bindingKey = browserRemoteSessionStorageKey(REMOTE_SESSION_BINDING_STORAGE_KEY, scope);
  const tokenKey = browserRemoteSessionStorageKey(REMOTE_SESSION_TOKEN_STORAGE_KEY, scope);
  const idKey = browserRemoteSessionStorageKey(REMOTE_SESSION_ID_STORAGE_KEY, scope);
  try {
    const storage = window.localStorage;
    const raw = storage.getItem(bindingKey);
    if (!raw) return;
    const saved = JSON.parse(raw) as Partial<RemoteSessionBinding>;
    if (saved.version !== 1 || saved.deviceId !== deviceId || saved.clientInstanceId !== clientInstanceId ||
        !saved.sessionId || !saved.sessionToken || storage.getItem(idKey) !== saved.sessionId ||
        storage.getItem(tokenKey) !== saved.sessionToken) return;
    return (sessionId, token) => {
      if (sessionId !== saved.sessionId || !token || token === saved.sessionToken ||
          authOrigin !== browserAccountServerOrigin() || authGeneration !== getPublicChatAuthGeneration() ||
          getRemoteUserEmail()?.trim().toLowerCase() !== account) return;
      try {
        if (storage.getItem(bindingKey) !== raw || storage.getItem(idKey) !== sessionId ||
            storage.getItem(tokenKey) !== saved.sessionToken) return;
        storage.setItem(tokenKey, token);
        storage.setItem(bindingKey, JSON.stringify({ ...saved, sessionToken: token }));
      } catch {
        // The scoped caller still owns the verified channel if browser storage is unavailable.
      }
    };
  } catch {
    return undefined;
  }
}

const notifyRemoteSessionCredentialsChanged = (key: string): void => {
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, {
      detail: { key },
    })
  );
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

const isRemoteAccessPagePath = (pathname: string): boolean =>
  isRemoteBrowserRoutePath(pathname) ||
  (() => {
    if (typeof window === 'undefined') {
      return false;
    }
    const normalizedPath =
      typeof pathname === 'string' ? pathname : window.location?.pathname || '';
    if (normalizedPath !== '/' && normalizedPath !== '') {
      return false;
    }
    if (!hasRemoteWorkspaceContext()) {
      return false;
    }
    const runtime = getRemoteRuntime();
    return (
      typeof runtime.apiBasePath === 'string' && runtime.apiBasePath.includes('/remote-access/api')
    );
  })();

const isRemoteAccessContext = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  return isRemoteAccessPagePath(window.location?.pathname || '');
};

export const shouldIgnoreLocationPublicChatSessionId = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  try {
    if (!isRemoteAccessContext()) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
};

export interface ResolvedPublicAuthContext {
  sessionId: string | null;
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
    if (!isRemoteAccessPagePath(window.location.pathname)) {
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
    const sessionId = sanitizeToken(params.get(REMOTE_AUTH_SESSION_QUERY_PARAM));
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
    const route = matchRemoteRoute(window.location.pathname);
    const deviceId = sanitizeToken(route.employeeId ? getRemoteDeviceId() : route.deviceId);
    if (deviceId) {
      return `device:${deviceId}`;
    }
    const employeeId = sanitizeToken(readMetaContent('aglit-remote-employee-id'));
    if (employeeId) {
      return `agent:${employeeId}`;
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

const getPublicRuntimeApiKeyMap = (): Record<string, string> => {
  const existing = (window as any).__PUBLIC_RUNTIME_API_KEYS__;
  if (existing && typeof existing === 'object') {
    return existing as Record<string, string>;
  }
  const map: Record<string, string> = {};
  (window as any).__PUBLIC_RUNTIME_API_KEYS__ = map;
  return map;
};

/** Agent API keys are retired; this only scrubs keys that older builds stored. */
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

const notifyRemoteUrlChanged = (): void => {
  window.dispatchEvent(
    new CustomEvent('aglit:remote-url-changed', {
      detail: {
        href: window.location.href,
        replace: true,
      },
    })
  );
};

export const setPublicChatAuthSessionId = (sessionId: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const syncLocationSessionId = (nextSessionId: string | null): void => {
    try {
      const pathname =
        typeof window.location?.pathname === 'string' ? window.location.pathname : '';
      if (isRemoteAccessPagePath(pathname)) {
        const url = new URL(window.location.href);
        let mutated = false;
        for (const key of [REMOTE_AUTH_SESSION_QUERY_PARAM, 'sessionOwnerToken']) {
          if (url.searchParams.has(key)) {
            url.searchParams.delete(key);
            mutated = true;
          }
        }
        if (mutated) {
          window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
          notifyRemoteUrlChanged();
        }
        return;
      }

      if (!isRemoteChatRoutePath(pathname)) {
        return;
      }

      const url = new URL(window.location.href);
      const currentSessionId = sanitizeToken(url.searchParams.get(REMOTE_AUTH_SESSION_QUERY_PARAM));

      if (nextSessionId) {
        if (currentSessionId === nextSessionId) {
          return;
        }
        url.searchParams.set(REMOTE_AUTH_SESSION_QUERY_PARAM, nextSessionId);
      } else if (currentSessionId) {
        url.searchParams.delete(REMOTE_AUTH_SESSION_QUERY_PARAM);
      } else {
        return;
      }

      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      notifyRemoteUrlChanged();
    } catch {
      // Ignore URL sync failures and preserve auth state in storage.
    }
  };

  const scopedStorageKey = getScopedPublicChatAuthSessionStorageKey();
  const normalizedSessionId = normalizePublicChatAuthSessionForScope(sessionId);
  if (normalizedSessionId) {
    notifyPublicChatAuthChanged(scopedStorageKey, normalizedSessionId);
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
    try {
      const reactNativeBridge = (
        window as Window & { ReactNativeWebView?: { postMessage?: (value: string) => void } }
      ).ReactNativeWebView;
      reactNativeBridge?.postMessage?.(
        JSON.stringify({ type: 'publicAuthSessionId', sessionId: normalizedSessionId })
      );
    } catch {
      // The browser runtime has no React Native bridge outside the mobile embed.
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

  const cookieSessionId = readCookieValue(REMOTE_AUTH_SESSION_COOKIE);
  if (cookieSessionId) {
    setPublicChatAuthSessionId(cookieSessionId);
    return cookieSessionId;
  }

  const scopedStorageKey = getScopedPublicChatAuthSessionStorageKey();
  let storageReadSucceeded = false;
  try {
    if (scopedStorageKey) {
      const storedScoped = window.localStorage.getItem(scopedStorageKey);
      storageReadSucceeded = true;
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
      const sessionMap = ((window as any).__PUBLIC_CHAT_AUTH_SESSION_IDS__ ??= {}) as Record<
        string,
        string
      >;
      delete sessionMap[scopedStorageKey];
    } else {
      const stored = window.localStorage.getItem(PUBLIC_CHAT_AUTH_SESSION_KEY);
      storageReadSucceeded = true;
      if (stored && stored.trim()) {
        if (shouldIgnoreSyntheticWorkspacePublicChatSessionId(stored.trim())) {
          window.localStorage.removeItem(PUBLIC_CHAT_AUTH_SESSION_KEY);
          return null;
        }
        (window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__ = stored.trim();
        return stored.trim();
      }
      delete (window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__;
    }
  } catch (error) {
    console.warn('⚠️ Failed to read public chat auth session ID from storage:', error);
  }

  if (!storageReadSucceeded) {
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
  notifyPublicChatAuthChanged(scopedStorageKey, null);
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

export const setAuthSessionId = setPublicChatAuthSessionId;
export const getAuthSessionId = getPublicChatAuthSessionId;
export const clearAuthSessionId = clearPublicChatAuthSessionId;
export const setRemoteAuthSessionId = setPublicChatAuthSessionId;
export const getRemoteAuthSessionId = getPublicChatAuthSessionId;
export const clearRemoteAuthSessionId = clearPublicChatAuthSessionId;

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

export const setRemoteSessionOwnerToken = setPublicChatSessionOwnerToken;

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

export const getRemoteSessionOwnerToken = getPublicChatSessionOwnerToken;

export const getResolvedPublicAuthContext = (
  requestedSessionId?: string | null
): ResolvedPublicAuthContext => {
  if (typeof window !== 'undefined' && isRemoteAccessContext()) {
    return {
      sessionId: null,
      sessionOwnerToken: null,
      auditToken: null,
    };
  }

  const normalizedRequestedSessionId = sanitizeToken(requestedSessionId);
  const resolvedSessionId =
    normalizedRequestedSessionId ||
    (typeof window !== 'undefined'
      ? sanitizeToken(new URLSearchParams(window.location.search).get('sessionId'))
      : null);
  const authSessionId = getPublicChatAuthSessionId() || getLocationPublicChatSessionId();
  return {
    sessionId: authSessionId,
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

export const clearRemoteSessionOwnerToken = clearPublicChatSessionOwnerToken;

/**
 * Get the OAuth access token for remote user authentication.
 * This is the same token used for Authorization headers, but returned as a raw string
 * for use cases like WebSocket credential subprotocols where headers can't be set.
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

export const getRemoteUserEmail = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(window, '__AGLIT_REMOTE_USER_EMAIL__')) {
    return sanitizeToken((window as any).__AGLIT_REMOTE_USER_EMAIL__)?.toLowerCase() ?? null;
  }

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

  return null;
};

export const getRemoteUserAuthHeaders = (): Record<string, string> => {
  if (typeof window === 'undefined') {
    return {};
  }

  const runtime = getRemoteRuntime();
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  const isUserRemoteSurface =
    isUserRemoteRuntime(runtime) ||
    pathname === '/remote-access' ||
    pathname.startsWith('/remote-access/');
  const isWorkspaceOrPublicRemoteSurface =
    runtime.enabled || isRemoteChatRoutePath(pathname) || isRemoteAccessPagePath(pathname);

  const token = sanitizeToken(
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ ??
      readMetaContent('aglit-remote-user-token') ??
      readCookieValue(ACCESS_TOKEN_COOKIE)
  );

  const headers: Record<string, string> = {};

  if (token) {
    const bearerToken = token.startsWith(BEARER_PREFIX) ? token : `${BEARER_PREFIX}${token}`;
    headers.Authorization = bearerToken;
  }

  const email = getRemoteUserEmail();
  if (email && (isUserRemoteSurface || isWorkspaceOrPublicRemoteSurface || Boolean(token))) {
    headers['X-Aglit-User-Email'] = email;
  }

  return headers;
};

export const getRemotePublicApiAuthHeaders = (): Record<string, string> => {
  const companyOrigin = browserAccountServerOrigin();
  if (companyOrigin) return browserAccountServerHeaders(companyOrigin);

  const headers: Record<string, string> = {
    ...getRemoteUserAuthHeaders(),
  };

  const publicSessionId = getPublicChatAuthSessionId();
  if (publicSessionId) {
    headers[REMOTE_PUBLIC_AUTH_SESSION_HEADER] = publicSessionId;
  }

  const csrfToken =
    readCookieValue(HOST_CSRF_COOKIE_NAME) ?? readCookieValue(LEGACY_CSRF_COOKIE_NAME);
  if (csrfToken) {
    headers['X-AGLIT-CSRF'] = csrfToken;
  }

  return headers;
};

export interface RemoteOwnerSessionContext {
  authSessionId: string | null;
  sessionOwnerToken: string | null;
  userHeaders: Record<string, string>;
  hasAuthenticatedOwner: boolean;
}

export const getRemoteOwnerSessionContext = (
  requestedSessionId?: string | null
): RemoteOwnerSessionContext => {
  const companyOrigin = browserAccountServerOrigin();
  if (companyOrigin) {
    const userHeaders = browserAccountServerHeaders(companyOrigin);
    const authSessionId = userHeaders[REMOTE_PUBLIC_AUTH_SESSION_HEADER] ?? null;
    return {authSessionId,sessionOwnerToken:null,userHeaders,hasAuthenticatedOwner:Boolean(authSessionId)};
  }

  const normalizedRequestedSessionId = sanitizeToken(requestedSessionId);
  const authSessionId = getPublicChatAuthSessionId() || getLocationPublicChatSessionId();
  const userHeaders = getRemoteUserAuthHeaders();
  const hasUserHeaders = Object.keys(userHeaders).length > 0;
  const sessionOwnerToken =
    getLocationSessionOwnerToken() ||
    (normalizedRequestedSessionId
      ? getPublicChatSessionOwnerToken(normalizedRequestedSessionId)
      : null);

  return {
    authSessionId,
    sessionOwnerToken,
    userHeaders,
    hasAuthenticatedOwner: Boolean(authSessionId && hasUserHeaders),
  };
};

export const setRemoteUserEmail = (email: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const previous = getRemoteUserEmail();
  const normalized = sanitizeToken(email)?.toLowerCase() ?? null;
  if (normalized) (window as any).__AGLIT_REMOTE_USER_EMAIL__ = normalized;
  else (window as any).__AGLIT_REMOTE_USER_EMAIL__ = null;
  if (previous !== normalized) notifyRemoteSessionCredentialsChanged(REMOTE_USER_EMAIL_STORAGE_KEY);
  try {
    if (normalized) {
      window.localStorage.setItem(REMOTE_USER_EMAIL_STORAGE_KEY, normalized);
      return;
    }
    window.localStorage.removeItem(REMOTE_USER_EMAIL_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
};

// Explicit browser logout covers every device used by this client. Empty
// scoped values tell other open tabs to discard their in-memory copies.
export function clearSignedOutBrowserSessions(account: string, clientInstanceId: string): void {
  if (typeof window === 'undefined' || isNativeRemoteSessionContext()) return;
  const storage = window.localStorage;
  const names = [REMOTE_SESSION_TOKEN_STORAGE_KEY, REMOTE_SESSION_ID_STORAGE_KEY,
    REMOTE_SESSION_BINDING_STORAGE_KEY];
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (!key) continue;
    const name = names.find(candidate => key.startsWith(candidate + '.scope.v2.'));
    if (!name) continue;
    let scope: unknown;
    try { scope = JSON.parse(decodeURIComponent(key.slice((name + '.scope.v2.').length))); }
    catch { continue; }
    if (Array.isArray(scope) && scope.length === 3 && scope[0] === account &&
        scope[2] === clientInstanceId) storage.setItem(key, '');
  }

  if (readDesktopWebClient()?.clientInstanceId === clientInstanceId) {
    window.sessionStorage.removeItem('aglit.desktopWeb.client.v1');
  }
  const storedAccount = storage.getItem(REMOTE_USER_EMAIL_STORAGE_KEY)?.trim().toLowerCase();
  const storedClient = storage.getItem(REMOTE_SESSION_CLIENT_ID_STORAGE_KEY);
  if (storedAccount === account) {
    let legacyClient: unknown;
    try { legacyClient = JSON.parse(storage.getItem(REMOTE_SESSION_BINDING_STORAGE_KEY) || 'null')?.clientInstanceId; }
    catch { /* Ignore malformed legacy records. */ }
    if (legacyClient === clientInstanceId) storage.removeItem(REMOTE_SESSION_BINDING_STORAGE_KEY);
    if (storedClient === clientInstanceId) {
      storage.removeItem(REMOTE_SESSION_TOKEN_STORAGE_KEY);
      storage.removeItem(REMOTE_SESSION_ID_STORAGE_KEY);
      storage.removeItem(REMOTE_SESSION_CLIENT_ID_STORAGE_KEY);
    }
    if (!storedClient || storedClient === clientInstanceId) storage.removeItem(REMOTE_USER_EMAIL_STORAGE_KEY);
  }
  const target = window as any;
  if (getRemoteUserEmail() && getRemoteUserEmail() !== account) return;
  if (target.__AGLIT_REMOTE_CLIENT_ID__ === clientInstanceId) delete target.__AGLIT_REMOTE_CLIENT_ID__;
  delete target.__AGLIT_REMOTE_SESSION_TOKEN__;
  delete target.__AGLIT_REMOTE_SESSION_ID__;
  target.__AGLIT_REMOTE_USER_EMAIL__ = null;
  notifyRemoteSessionCredentialsChanged(REMOTE_USER_EMAIL_STORAGE_KEY);
}

export const clearRemoteUserEmail = (): void => {
  setRemoteUserEmail(null);
};

export const isRemoteUserChat = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const runtime = getRemoteRuntime();
  return runtime.enabled && runtime.authReady;
};

export const isRemoteSessionRuntime = isRemoteUserChat;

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
  if (!isNativeRemoteSessionContext()) {
    writeBrowserSessionCredential(REMOTE_SESSION_TOKEN_STORAGE_KEY, '__AGLIT_REMOTE_SESSION_TOKEN__', sanitizeToken(token));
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
  if (!isNativeRemoteSessionContext()) return readBrowserSessionCredential(REMOTE_SESSION_TOKEN_STORAGE_KEY, '__AGLIT_REMOTE_SESSION_TOKEN__');

  const cached = sanitizeToken((window as any).__AGLIT_REMOTE_SESSION_TOKEN__);
  try {
    const stored = window.localStorage.getItem(REMOTE_SESSION_TOKEN_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      // Publish the adopted value before notifying synchronous readers. A listener
      // can read credentials again while refreshing its authenticated requests.
      (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = trimmed;
      if (cached !== trimmed) {
        notifyRemoteSessionCredentialsChanged(REMOTE_SESSION_TOKEN_STORAGE_KEY);
      }
      return trimmed;
    }
  } catch (error) {
    console.warn('⚠️ Failed to read remote session token from storage:', error);
  }

  // Mobile bootstrap may inject the credential before its bridge persists it.
  // Preserve that valid in-memory handoff when shared storage is still empty.
  if (cached) {
    return cached;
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
            setRemoteSessionToken(trimmed);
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
  if (!isNativeRemoteSessionContext()) {
    writeBrowserSessionCredential(REMOTE_SESSION_TOKEN_STORAGE_KEY, '__AGLIT_REMOTE_SESSION_TOKEN__', null);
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
  if (!isNativeRemoteSessionContext()) {
    writeBrowserSessionCredential(REMOTE_SESSION_ID_STORAGE_KEY, '__AGLIT_REMOTE_SESSION_ID__', sanitizeToken(sessionId));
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
    try {
      const rn = (window as any).ReactNativeWebView;
      if (rn && typeof rn.postMessage === 'function') {
        rn.postMessage(JSON.stringify({ type: 'remoteSessionId', sessionId: trimmed }));
      }
    } catch {
      // Ignore - not in React Native WebView
    }
    return;
  }

  clearRemoteSessionId();
};

export const getRemoteSessionId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  if (!isNativeRemoteSessionContext()) return readBrowserSessionCredential(REMOTE_SESSION_ID_STORAGE_KEY, '__AGLIT_REMOTE_SESSION_ID__');

  const cached = sanitizeToken((window as any).__AGLIT_REMOTE_SESSION_ID__);
  try {
    const stored = window.localStorage.getItem(REMOTE_SESSION_ID_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      (window as any).__AGLIT_REMOTE_SESSION_ID__ = trimmed;
      if (cached !== trimmed) {
        notifyRemoteSessionCredentialsChanged(REMOTE_SESSION_ID_STORAGE_KEY);
      }
      return trimmed;
    }
  } catch (error) {
    console.warn('⚠️ Failed to read remote session ID from storage:', error);
  }

  if (cached) {
    return cached;
  }

  return null;
};

export const clearRemoteSessionId = (): void => {
  if (typeof window === 'undefined') {
    return;
  }
  if (!isNativeRemoteSessionContext()) {
    writeBrowserSessionCredential(REMOTE_SESSION_ID_STORAGE_KEY, '__AGLIT_REMOTE_SESSION_ID__', null);
    return;
  }

  delete (window as any).__AGLIT_REMOTE_SESSION_ID__;
  try {
    window.localStorage.removeItem(REMOTE_SESSION_ID_STORAGE_KEY);
  } catch (error) {
    console.warn('⚠️ Failed to clear remote session ID:', error);
  }
};

// Tab-local desktop handoff. The source ID is only a display hint. It must
// never select a destination, establish trust, or authorize a connection.
export function readDesktopWebClient(): { clientInstanceId: string; previewSourceDeviceId?: string } | null {
  if (typeof window === 'undefined' || isNativeRemoteSessionContext()) return null;
  try {
    const record = JSON.parse(window.sessionStorage.getItem('aglit.desktopWeb.client.v1') || 'null');
    if (record && record.account === getRemoteUserEmail()?.trim().toLowerCase() &&
        typeof record.clientInstanceId === 'string' && /^[a-f0-9-]{36}$/.test(record.clientInstanceId))
      return record;
  } catch { /* Ordinary browser enrollment remains the fallback. */ }
  return null;
}

export const getRemoteSessionClientId = (): string => {
  if (typeof window === 'undefined') {
    return generateClientInstanceId();
  }

  // Keep an already approved tab on its exact identity. Other tabs recover that
  // account's persisted browser enrollment below, rather than pairing again.
  const handoff = readDesktopWebClient();
  if (handoff) return handoff.clientInstanceId;
  const cached = sanitizeToken((window as any).__AGLIT_REMOTE_CLIENT_ID__);
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(REMOTE_SESSION_CLIENT_ID_STORAGE_KEY);
  } catch (error) {
    console.warn('⚠️ Failed to read remote session client ID from storage:', error);
  }

  // Native owns the client identity used by its keys, challenge and session.
  // Shared WebView storage can still contain an earlier browser client ID.
  const normalized = isNativeRemoteSessionContext()
    ? cached ?? sanitizeToken(stored) ?? generateClientInstanceId()
    : readRemoteEnrollmentClientId(getRemoteUserEmail(), sanitizeToken(stored) ?? cached)
      ?? sanitizeToken(stored) ?? cached ?? generateClientInstanceId();

  (window as any).__AGLIT_REMOTE_CLIENT_ID__ = normalized;
  if (cached && cached !== normalized) {
    notifyRemoteSessionCredentialsChanged(REMOTE_SESSION_CLIENT_ID_STORAGE_KEY);
  }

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
import { getRemoteRuntime, hasRemoteWorkspaceContext, isUserRemoteRuntime } from './remote-runtime';

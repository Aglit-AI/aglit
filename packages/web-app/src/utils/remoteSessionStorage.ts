import { isNativeRemoteSessionContext, getNativeRemoteDeviceId } from '@aglit-ai/public-api-client';
const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit.remoteSession.sessionId';
const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit.remoteSession.token';
const REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY = 'aglit.remoteSession.pinnedDeviceId';
const REMOTE_USER_EMAIL_STORAGE_KEY = 'aglit.remoteSession.userEmail';
const PUBLIC_CHAT_AUTH_SESSION_STORAGE_KEY = 'aglit.publicChat.sessionId';
const PUBLIC_CHAT_SESSION_OWNER_TOKEN_PREFIX = 'aglit.publicChat.ownerToken.';

export const normalizeRemoteDeviceId = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || /^agent:/i.test(trimmed) || /^workspace:/i.test(trimmed)) {
    return null;
  }
  return trimmed;
};

const readStoredValue = (
  storageKey: string,
  globalKey: string,
  source: string
): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const cached = (window as any)[globalKey] as string | undefined;
  if (typeof cached === 'string' && cached.trim().length > 0) {
    return cached.trim();
  }
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      (window as any)[globalKey] = trimmed;
      return trimmed;
    }
  } catch (error) {
    console.warn(`[RemoteSession] Failed to read ${source}:`, error);
  }
  return null;
};

const writeStoredValue = (
  storageKey: string,
  globalKey: string,
  value: string,
  source: string
): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return;
  }
  try {
    window.localStorage.setItem(storageKey, trimmed);
    (window as any)[globalKey] = trimmed;
  } catch (error) {
    console.warn(`[RemoteSession] Failed to store ${source}:`, error);
  }
};

const clearStoredValue = (storageKey: string, globalKey: string, source: string): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(storageKey);
  } catch (error) {
    console.warn(`[RemoteSession] Failed to clear ${source}:`, error);
  }
  (window as any)[globalKey] = undefined;
};

export const getRemoteSessionId = (): string | null =>
  readStoredValue(REMOTE_SESSION_ID_STORAGE_KEY, '__AGLIT_REMOTE_SESSION_ID__', 'session id');

export const getRemoteSessionToken = (): string | null =>
  readStoredValue(REMOTE_SESSION_TOKEN_STORAGE_KEY, '__AGLIT_REMOTE_SESSION_TOKEN__', 'session token');

export const setRemoteSessionId = (value: string): void =>
  writeStoredValue(REMOTE_SESSION_ID_STORAGE_KEY, '__AGLIT_REMOTE_SESSION_ID__', value, 'session id');

export const setRemoteSessionToken = (value: string): void =>
  writeStoredValue(
    REMOTE_SESSION_TOKEN_STORAGE_KEY,
    '__AGLIT_REMOTE_SESSION_TOKEN__',
    value,
    'session token'
  );

export const clearRemoteSession = (): void => {
  clearStoredValue(REMOTE_SESSION_ID_STORAGE_KEY, '__AGLIT_REMOTE_SESSION_ID__', 'session id');
  clearStoredValue(
    REMOTE_SESSION_TOKEN_STORAGE_KEY,
    '__AGLIT_REMOTE_SESSION_TOKEN__',
    'session token'
  );
  clearPinnedRemoteDeviceId();
};

export const getPinnedRemoteDeviceId = (): string | null =>
  isNativeRemoteSessionContext() ? getNativeRemoteDeviceId() : normalizeRemoteDeviceId(
    readStoredValue(
      REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY,
      '__AGLIT_REMOTE_PINNED_DEVICE_ID__',
      'pinned device id'
    )
  ) ??
  (() => {
    clearPinnedRemoteDeviceId();
    return null;
  })();

export const setPinnedRemoteDeviceId = (value: string): void => {
  const normalized = normalizeRemoteDeviceId(value);
  if (isNativeRemoteSessionContext() && normalized !== getNativeRemoteDeviceId()) {
    throw new Error('Native device selection must change through the native session scope');
  }
  if (!normalized) {
    clearPinnedRemoteDeviceId();
    return;
  }
  writeStoredValue(
    REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY,
    '__AGLIT_REMOTE_PINNED_DEVICE_ID__',
    normalized,
    'pinned device id'
  );
};

export const clearPinnedRemoteDeviceId = (): void =>
  clearStoredValue(
    REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY,
    '__AGLIT_REMOTE_PINNED_DEVICE_ID__',
    'pinned device id'
  );

export const setRemoteUserEmail = (value: string): void =>
  writeStoredValue(REMOTE_USER_EMAIL_STORAGE_KEY, '__AGLIT_REMOTE_USER_EMAIL__', value, 'user email');

export const setPublicChatAuthSessionId = (value: string): void => {
  if (typeof window === 'undefined' || !value.trim()) {
    return;
  }
  writeStoredValue(
    PUBLIC_CHAT_AUTH_SESSION_STORAGE_KEY,
    '__AGLIT_PUBLIC_CHAT_AUTH_SESSION_ID__',
    value,
    'public chat session id'
  );
  // Remote bootstrap prefers this cookie over aglit_session_id. Replace the
  // native restore snapshot when a new login establishes a signed session.
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `aglit_public_chat_session=${encodeURIComponent(value.trim())}; path=/; SameSite=Lax${secure}`;
  try {
    const bridge = (window as Window & {
      ReactNativeWebView?: { postMessage?: (message: string) => void };
    }).ReactNativeWebView;
    bridge?.postMessage?.(JSON.stringify({ type: 'publicAuthSessionId', sessionId: value.trim() }));
  } catch {
    // Browser login remains usable if the native bridge is unavailable.
  }
};

export const clearPublicChatAuthSessionId = (): void => {
  clearStoredValue(
    PUBLIC_CHAT_AUTH_SESSION_STORAGE_KEY,
    '__AGLIT_PUBLIC_CHAT_AUTH_SESSION_ID__',
    'public chat session id'
  );
  if (typeof document !== 'undefined') {
    document.cookie = 'aglit_public_chat_session=; path=/; Max-Age=0; SameSite=Lax';
  }
};

export const setPublicChatSessionOwnerToken = (sessionId: string, token: string): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const trimmedSessionId = sessionId.trim();
  const trimmedToken = token.trim();
  if (!trimmedSessionId || !trimmedToken) {
    return;
  }
  try {
    window.localStorage.setItem(
      `${PUBLIC_CHAT_SESSION_OWNER_TOKEN_PREFIX}${trimmedSessionId}`,
      trimmedToken
    );
  } catch (error) {
    console.warn('[RemoteSession] Failed to store public chat owner token:', error);
  }
};

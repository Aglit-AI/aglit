import { APP_CHAT_BASE_URL } from '../config';
import { getSigningHeaders } from './requestSigning';
import {
  decryptPayload,
  encryptPayload,
  isEncryptedEnvelope,
  type EncryptedPayloadEnvelope,
} from './requestEncryption';

const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit.remoteSession.sessionId';
const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit.remoteSession.token';
const REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY = 'aglit.remoteSession.pinnedDeviceId';
const REMOTE_SPOOF_EMAIL_QUERY_PARAM = 'spoofEmail';
const REMOTE_SPOOF_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REMOTE_SESSION_SETUP_REASONS = new Set([
  'challenge_required',
  'signing_key_missing',
  'signature_required',
  'invalid_session',
  'missing_session',
  'no_encryption_key',
  'encryption_required',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const hasHeader = (headers: Record<string, string>, name: string): boolean => {
  const target = name.toLowerCase();
  return Object.keys(headers).some(headerName => headerName.toLowerCase() === target);
};

export const getRemoteSessionId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const cached = (window as any).__AGLIT_REMOTE_SESSION_ID__ as string | undefined;
  if (typeof cached === 'string' && cached.trim().length > 0) {
    return cached.trim();
  }
  try {
    const stored = window.localStorage.getItem(REMOTE_SESSION_ID_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      (window as any).__AGLIT_REMOTE_SESSION_ID__ = trimmed;
      return trimmed;
    }
  } catch (error) {
    console.warn('[RemoteSession] Failed to read session id:', error);
  }
  return null;
};

export const getRemoteSessionToken = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const cached = (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ as string | undefined;
  if (typeof cached === 'string' && cached.trim().length > 0) {
    return cached.trim();
  }
  try {
    const stored = window.localStorage.getItem(REMOTE_SESSION_TOKEN_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = trimmed;
      return trimmed;
    }
  } catch (error) {
    console.warn('[RemoteSession] Failed to read session token:', error);
  }
  return null;
};

export const setRemoteSessionId = (value: string): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return;
  }
  try {
    window.localStorage.setItem(REMOTE_SESSION_ID_STORAGE_KEY, trimmed);
    (window as any).__AGLIT_REMOTE_SESSION_ID__ = trimmed;
  } catch (error) {
    console.warn('[RemoteSession] Failed to store session id:', error);
  }
};

export const setRemoteSessionToken = (value: string): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return;
  }
  try {
    window.localStorage.setItem(REMOTE_SESSION_TOKEN_STORAGE_KEY, trimmed);
    (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = trimmed;
  } catch (error) {
    console.warn('[RemoteSession] Failed to store session token:', error);
  }
};

export const clearRemoteSession = (): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(REMOTE_SESSION_ID_STORAGE_KEY);
    window.localStorage.removeItem(REMOTE_SESSION_TOKEN_STORAGE_KEY);
    window.localStorage.removeItem(REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY);
  } catch (error) {
    console.warn('[RemoteSession] Failed to clear session storage:', error);
  }
  (window as any).__AGLIT_REMOTE_SESSION_ID__ = undefined;
  (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = undefined;
  (window as any).__AGLIT_REMOTE_PINNED_DEVICE_ID__ = undefined;
};

export const getPinnedRemoteDeviceId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const cached = (window as any).__AGLIT_REMOTE_PINNED_DEVICE_ID__ as string | undefined;
  if (typeof cached === 'string' && cached.trim().length > 0) {
    return cached.trim();
  }
  try {
    const stored = window.localStorage.getItem(REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      (window as any).__AGLIT_REMOTE_PINNED_DEVICE_ID__ = trimmed;
      return trimmed;
    }
  } catch (error) {
    console.warn('[RemoteSession] Failed to read pinned device id:', error);
  }
  return null;
};

export const setPinnedRemoteDeviceId = (value: string): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return;
  }
  try {
    window.localStorage.setItem(REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY, trimmed);
    (window as any).__AGLIT_REMOTE_PINNED_DEVICE_ID__ = trimmed;
  } catch (error) {
    console.warn('[RemoteSession] Failed to store pinned device id:', error);
  }
};

export const clearPinnedRemoteDeviceId = (): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY);
  } catch (error) {
    console.warn('[RemoteSession] Failed to clear pinned device id:', error);
  }
  (window as any).__AGLIT_REMOTE_PINNED_DEVICE_ID__ = undefined;
};

const appendDeviceIdToPath = (path: string, deviceId: string | null): string => {
  if (!deviceId || !path) {
    return path;
  }
  if (!path.startsWith('/remote-access/user/')) {
    return path;
  }
  if (path.includes('deviceId=')) {
    return path;
  }
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}deviceId=${encodeURIComponent(deviceId)}`;
};

export const getRemoteSpoofEmail = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const value = new URLSearchParams(window.location.search).get(REMOTE_SPOOF_EMAIL_QUERY_PARAM);
    if (!value) {
      return null;
    }
    const normalized = value.trim().toLowerCase();
    if (!normalized || !REMOTE_SPOOF_EMAIL_RE.test(normalized)) {
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
};

export const appendSpoofEmailToPath = (path: string): string => {
  const spoofEmail = getRemoteSpoofEmail();
  if (!spoofEmail || !path.startsWith('/remote-access/user/')) {
    return path;
  }

  try {
    const parsed = new URL(path, 'https://app.aglit.ai');
    if (!parsed.searchParams.has(REMOTE_SPOOF_EMAIL_QUERY_PARAM)) {
      parsed.searchParams.set(REMOTE_SPOOF_EMAIL_QUERY_PARAM, spoofEmail);
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    const separator = path.includes('?') ? '&' : '?';
    return `${path}${separator}${REMOTE_SPOOF_EMAIL_QUERY_PARAM}=${encodeURIComponent(spoofEmail)}`;
  }
};

const buildRemoteSessionError = (
  message: string,
  status: number,
  code: string
): Error & { status: number; code: string; body?: { reason: string } } => {
  const error = new Error(message) as Error & {
    status: number;
    code: string;
    body?: { reason: string };
  };
  error.status = status;
  error.code = code;
  error.body = { reason: code };
  return error;
};

export const isRemoteSessionSetupRequiredError = (error: unknown): boolean => {
  const reason =
    (error as any)?.code ||
    (error as any)?.body?.reason ||
    (error as any)?.body?.error ||
    (error as any)?.body?.message;
  if (typeof reason === 'string' && REMOTE_SESSION_SETUP_REASONS.has(reason)) {
    return true;
  }
  const status = (error as any)?.status;
  return status === 401;
};

type RemoteSessionRequestOptions<TBody> = {
  method?: string;
  body?: TBody;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

export async function fetchRemoteSessionJson<TResponse = unknown, TBody = unknown>(
  path: string,
  options: RemoteSessionRequestOptions<TBody> = {}
): Promise<TResponse> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };
  const remoteSessionToken = getRemoteSessionToken();

  if (remoteSessionToken && !hasHeader(headers, 'x-aglit-remote-session')) {
    headers['X-Aglit-Remote-Session'] = remoteSessionToken;
  }

  const isMutating =
    method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && method !== 'TRACE';
  const shouldDefaultBody = isMutating && (options.body === undefined || options.body === null);
  const canonicalBody: unknown = shouldDefaultBody ? {} : options.body;
  let payloadToSend: unknown = canonicalBody;

  // Try to encrypt payload if we have one - encryptPayload uses the device key
  if (payloadToSend !== undefined) {
    try {
      payloadToSend = await encryptPayload(payloadToSend);
    } catch (error) {
      // Encryption is required for remote sessions - trigger re-auth if it fails
      // Don't clear the session here - let the handler decide whether to clear or attempt repair
      console.warn('[RemoteSession] Encryption failed, triggering re-auth:', error);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('remoteSessionAuthRequired', {
            detail: { source: 'remote-session-api', reason: 'no_encryption_key' },
          })
        );
      }
      throw buildRemoteSessionError(
        'Encryption key missing for this device. Complete 2FA to continue.',
        401,
        'no_encryption_key'
      );
    }
  }

  if (
    payloadToSend &&
    typeof payloadToSend === 'object' &&
    (payloadToSend as Partial<EncryptedPayloadEnvelope>)._aglitEncrypted === true
  ) {
    headers['X-Aglit-Encrypted'] = '1';
  }

  // Always try to add signing headers (one key per device)
  const signingTarget =
    payloadToSend !== undefined ? payloadToSend : canonicalBody !== undefined ? canonicalBody : {};
  const signingHeaders = await getSigningHeaders(signingTarget ?? {});
  if (signingHeaders) {
    headers['x-aglit-request-nonce'] = signingHeaders['x-aglit-request-nonce'];
    headers['x-aglit-request-signature'] = signingHeaders['x-aglit-request-signature'];
  }

  let body: string | undefined;
  if (payloadToSend !== undefined && method !== 'GET' && method !== 'HEAD') {
    if (!hasHeader(headers, 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
    body = JSON.stringify(payloadToSend);
  }

  const pinnedDeviceId = getPinnedRemoteDeviceId();
  const resolvedPath = appendDeviceIdToPath(path, pinnedDeviceId);
  const resolvedPathWithSpoof = appendSpoofEmailToPath(resolvedPath);

  const response = await fetch(`${APP_CHAT_BASE_URL}${resolvedPathWithSpoof}`, {
    method,
    headers,
    body,
    credentials: 'include',
    signal: options.signal,
  });

  // NOTE: We intentionally do NOT update the server encryption public key from API responses.
  // The key is only set during 2FA completion to avoid race conditions where old in-flight
  // responses could overwrite the new key with a stale value.

  const contentType = response.headers.get('content-type') || '';
  const isJsonResponse = contentType.includes('application/json');
  const isEncryptedResponse = response.headers.get('x-aglit-encrypted') === '1';
  const responseText = await response.text();

  let parsedBody: unknown = null;
  if (isJsonResponse) {
    if (responseText.trim().length > 0) {
      let jsonPayload: unknown;
      try {
        jsonPayload = JSON.parse(responseText);
      } catch (parseError) {
        throw new Error('Invalid JSON response received from server');
      }

      if (isEncryptedResponse) {
        if (!isEncryptedEnvelope(jsonPayload)) {
          throw new Error('Encrypted response payload was malformed');
        }
        try {
          // Device-based encryption
          parsedBody = await decryptPayload(jsonPayload as EncryptedPayloadEnvelope);
        } catch (error) {
          // Don't clear the session here - let the handler decide whether to clear or attempt repair
          console.warn('[RemoteSession] Failed to decrypt response payload:', error);
          // Dispatch event to trigger re-auth flow
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('remoteSessionAuthRequired', {
                detail: { source: 'remote-session-api', reason: 'no_encryption_key' },
              })
            );
          }
          throw buildRemoteSessionError(
            'Encryption key missing for this device. Complete 2FA to continue.',
            401,
            'no_encryption_key'
          );
        }
      } else {
        parsedBody = jsonPayload;
      }
    }
  } else {
    parsedBody = responseText;
  }

  if (!response.ok) {
    let errorMessage = `REST API error: ${response.status} ${response.statusText}`;
    if (isRecord(parsedBody)) {
      const errorSection = isRecord(parsedBody.error) ? parsedBody.error : undefined;
      errorMessage =
        (errorSection?.message as string | undefined) ||
        (parsedBody.error as string | undefined) ||
        (parsedBody.message as string | undefined) ||
        errorMessage;
    } else if (typeof parsedBody === 'string' && parsedBody.trim().length > 0) {
      errorMessage = parsedBody.trim();
    }
    const error = new Error(errorMessage);
    (error as any).status = response.status;
    (error as any).body = parsedBody;
    throw error;
  }

  return parsedBody as TResponse;
}

import { API_BASE_URL } from '../config';
import { getSigningHeaders } from './requestSigning';
import {
  decryptPayloadForSession,
  encryptPayloadForSession,
  isEncryptedEnvelope,
  type EncryptedPayloadEnvelope,
  setServerEncryptionPublicKey,
} from './requestEncryption';

const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit.remoteSession.sessionId';
const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit.remoteSession.token';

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
  const remoteSessionId = getRemoteSessionId();
  const remoteSessionToken = getRemoteSessionToken();

  if (remoteSessionToken && !hasHeader(headers, 'x-aglit-remote-session')) {
    headers['X-Aglit-Remote-Session'] = remoteSessionToken;
  }

  const isMutating =
    method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && method !== 'TRACE';
  const shouldDefaultBody =
    isMutating && remoteSessionId && (options.body === undefined || options.body === null);
  const canonicalBody: unknown = shouldDefaultBody ? {} : options.body;
  let payloadToSend: unknown = canonicalBody;

  if (remoteSessionId && payloadToSend !== undefined) {
    payloadToSend = await encryptPayloadForSession(remoteSessionId, payloadToSend);
  }

  if (
    payloadToSend &&
    typeof payloadToSend === 'object' &&
    (payloadToSend as Partial<EncryptedPayloadEnvelope>)._aglitEncrypted === true
  ) {
    headers['X-Aglit-Encrypted'] = '1';
  }

  if (remoteSessionId) {
    const signingTarget =
      payloadToSend !== undefined
        ? payloadToSend
        : canonicalBody !== undefined
          ? canonicalBody
          : {};
    const signingHeaders = await getSigningHeaders(remoteSessionId, signingTarget ?? {});
    if (signingHeaders) {
      headers['x-aglit-request-nonce'] = signingHeaders['x-aglit-request-nonce'];
      headers['x-aglit-request-signature'] = signingHeaders['x-aglit-request-signature'];
    }
  }

  let body: string | undefined;
  if (payloadToSend !== undefined && method !== 'GET' && method !== 'HEAD') {
    if (!hasHeader(headers, 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
    body = JSON.stringify(payloadToSend);
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    body,
    credentials: 'include',
    signal: options.signal,
  });

  if (remoteSessionId) {
    const serverEncryptionKey = response.headers.get('x-aglit-server-encryption-key');
    if (serverEncryptionKey) {
      void setServerEncryptionPublicKey(remoteSessionId, serverEncryptionKey).catch(error => {
        console.warn(
          `[RemoteSession] Failed to persist server encryption key for session ${remoteSessionId}:`,
          error
        );
      });
    }
  }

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
        if (!remoteSessionId) {
          throw new Error('Encrypted response received without an active remote session');
        }
        if (!isEncryptedEnvelope(jsonPayload)) {
          throw new Error('Encrypted response payload was malformed');
        }
        parsedBody = await decryptPayloadForSession(
          remoteSessionId,
          jsonPayload as EncryptedPayloadEnvelope
        );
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

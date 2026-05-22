import {
  appendQueryParamIfMissing,
  buildRemoteSessionHeaders,
  isRemoteSessionSetupRequiredError as isRemoteSessionSetupRequiredErrorShared,
  withRemoteSessionDecryption,
  withRemoteSessionEncryption,
} from '@aglit-ai/public-api-client';
import {
  createRuntimeApiClient,
  type RuntimeApiEndpointType,
  type RuntimeApi,
  getLocalAppPublicOrigin,
  isLocalAppHostname,
  isLoopbackHostname,
} from '@aglit-ai/types';
import { APP_CHAT_BASE_URL } from '../config';
import { getSigningHeaders } from './requestSigning';
import {
  decryptPayload,
  encryptPayload,
  isEncryptedEnvelope,
  type EncryptedPayloadEnvelope,
} from '@aglit-ai/public-api-client';

const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit.remoteSession.sessionId';
const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit.remoteSession.token';
const REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY = 'aglit.remoteSession.pinnedDeviceId';
export const webRemoteRuntimeClient = createRuntimeApiClient({
  context: 'remote',
  async transport(preparedRequest) {
    return fetchRemoteSessionJson(preparedRequest.path, {
      method: preparedRequest.method,
      body: preparedRequest.body,
    });
  },
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const isRemoteSessionSetupRequiredError = (error: unknown): boolean =>
  isRemoteSessionSetupRequiredErrorShared(error);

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

const isRemoteWorkspaceHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (isLocalAppHostname(normalized) || isLoopbackHostname(normalized)) {
    return false;
  }
  return normalized.endsWith('.localhost') || normalized.endsWith('.aglit.ai');
};

export const resolveRemoteSessionBaseUrl = (deviceId?: string | null): string => {
  const normalizedDeviceId =
    typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : null;

  if (typeof window === 'undefined') {
    return APP_CHAT_BASE_URL;
  }

  const currentHostname = (window.location.hostname || '').trim().toLowerCase();
  if (isRemoteWorkspaceHostname(currentHostname)) {
    return window.location.origin;
  }

  if (normalizedDeviceId) {
    if (isLocalAppHostname(currentHostname) || isLoopbackHostname(currentHostname)) {
      return getLocalAppPublicOrigin(`${normalizedDeviceId}.localhost`);
    }
    return `https://${normalizedDeviceId}.aglit.ai`;
  }

  return APP_CHAT_BASE_URL;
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
  const remoteSessionToken = getRemoteSessionToken();

  const isMutating =
    method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && method !== 'TRACE';
  const shouldDefaultBody = isMutating && (options.body === undefined || options.body === null);
  const canonicalBody: unknown = shouldDefaultBody ? {} : options.body;
  let payloadToSend: unknown = canonicalBody;

  // Try to encrypt payload if we have one - encryptPayload uses the device key
  if (payloadToSend !== undefined) {
    payloadToSend = await withRemoteSessionEncryption({
      payload: payloadToSend,
      encrypt: encryptPayload,
      source: 'remote-session-api',
    });
  }

  // Always try to add signing headers (one key per device)
  const signingTarget =
    payloadToSend !== undefined ? payloadToSend : canonicalBody !== undefined ? canonicalBody : {};
  const signingHeaders = await getSigningHeaders(signingTarget ?? {});
  const headers = buildRemoteSessionHeaders({
    headers: {
      ...(options.headers || {}),
    },
    remoteSessionToken,
    signingHeaders,
    payload: payloadToSend,
  });

  let body: string | undefined;
  if (payloadToSend !== undefined && method !== 'GET' && method !== 'HEAD') {
    if (!Object.keys(headers).some(headerName => headerName.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
    body = JSON.stringify(payloadToSend);
  }

  const pinnedDeviceId = getPinnedRemoteDeviceId();
  const resolvedPath = appendQueryParamIfMissing(path, 'deviceId', pinnedDeviceId, {
    pathPrefix: '/remote-access/',
  });
  const remoteBaseUrl = resolveRemoteSessionBaseUrl(pinnedDeviceId);

  const response = await fetch(`${remoteBaseUrl}${resolvedPath}`, {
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
        parsedBody = await withRemoteSessionDecryption({
          payload: jsonPayload as EncryptedPayloadEnvelope,
          decrypt: decryptPayload,
          source: 'remote-session-api',
        });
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

export async function invokeRemoteRuntime<
  TEndpoint extends RuntimeApiEndpointType,
  TResponse = RuntimeApi.RuntimeApiOutput<TEndpoint>,
>(
  endpoint: TEndpoint,
  options: {
    input: RuntimeApi.RuntimeApiInput<TEndpoint>;
    query?: RuntimeApi.RuntimeApiQueryParams;
  }
): Promise<TResponse> {
  return webRemoteRuntimeClient.execute(endpoint, options.input, {
    query: options.query,
  }) as Promise<TResponse>;
}

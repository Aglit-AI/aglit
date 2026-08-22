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
import { webPublicApiSecurity } from '../lib/publicApiClient';
import { getSigningHeaders } from './requestSigning';
import { type EncryptedPayloadEnvelope } from '@aglit-ai/public-api-client';
export {
  clearPinnedRemoteDeviceId,
  clearRemoteSession,
  getPinnedRemoteDeviceId,
  getRemoteSessionId,
  getRemoteSessionToken,
  setPinnedRemoteDeviceId,
  setRemoteSessionId,
  setRemoteSessionToken,
} from './remoteSessionStorage';
import { getPinnedRemoteDeviceId, getRemoteSessionToken } from './remoteSessionStorage';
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

const isRemoteWorkspaceHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (isLocalAppHostname(normalized) || isLoopbackHostname(normalized)) {
    return false;
  }
  return (
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.aglit.test') ||
    normalized.endsWith('.aglit.dev') ||
    normalized.endsWith('.aglit.ai')
  );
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
      return getLocalAppPublicOrigin();
    }
    return APP_CHAT_BASE_URL;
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
      encrypt: webPublicApiSecurity.encryptPayload,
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
        if (!webPublicApiSecurity.isEncryptedEnvelope(jsonPayload)) {
          throw new Error('Encrypted response payload was malformed');
        }
        parsedBody = await withRemoteSessionDecryption({
          payload: jsonPayload as EncryptedPayloadEnvelope,
          decrypt: webPublicApiSecurity.decryptPayload,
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

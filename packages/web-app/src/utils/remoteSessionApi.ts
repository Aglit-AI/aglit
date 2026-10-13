import {
  buildRemoteSessionHeaders,
  isRemoteSessionSetupRequiredError as isRemoteSessionSetupRequiredErrorShared,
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
import { webPublicApiSecurity, getWebRemoteAuthenticationScope } from '../lib/publicApiClient';
import { getSigningHeaders } from './requestSigning';
import { decodeRemoteHttpResponse } from '@aglit-ai/crypto/remote-http-channel';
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
    normalized.endsWith('.aglit.app') ||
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

/** One transport adapter: all policy and reply validation live in the shared channel. */
export async function fetchRemoteSessionResponse<TBody = unknown>(
  path: string,
  options: RemoteSessionRequestOptions<TBody> = {}
): Promise<Response> {
  const method = (options.method ?? 'GET').toUpperCase();
  const authenticationScope = getWebRemoteAuthenticationScope();
  const remoteSessionToken = getRemoteSessionToken();
  const deviceId = getPinnedRemoteDeviceId();
  if (!remoteSessionToken || !deviceId) throw new Error('Verified remote session required');
  const baseUrl = resolveRemoteSessionBaseUrl(deviceId);
  const target = new URL(path, baseUrl);
  if (
    target.origin !== new URL(baseUrl).origin ||
    !target.pathname.startsWith('/remote-access/api/')
  )
    throw new Error('Protected remote API path required');
  target.searchParams.set('deviceId', deviceId);
  const key = await webPublicApiSecurity.getDerivedAesKeyBase64();
  if (!key) throw new Error('Verified remote encryption key required');
  const hasBody = !['GET', 'HEAD', 'OPTIONS', 'TRACE'].includes(method);
  const payload = hasBody
    ? await webPublicApiSecurity.encryptPayload(options.body ?? {})
    : undefined;
  const signingHeaders = await getSigningHeaders(payload ?? {}, {
    method,
    path: target.toString(),
    sessionToken: remoteSessionToken,
  });
  const requestNonce = signingHeaders?.['x-aglit-request-nonce'];
  if (!requestNonce) throw new Error('Authenticated request proof required');
  const assertCurrentScope = () => {
    if (
      authenticationScope !== getWebRemoteAuthenticationScope() ||
      deviceId !== getPinnedRemoteDeviceId() ||
      remoteSessionToken !== getRemoteSessionToken()
    )
      throw new Error('Remote session changed before dispatch or response delivery');
  };
  assertCurrentScope();
  const headers = buildRemoteSessionHeaders({
    headers: options.headers,
    remoteSessionToken,
    signingHeaders,
    payload,
  });
  const response = await fetch(target, {
    method,
    headers,
    ...(hasBody ? { body: JSON.stringify(payload) } : {}),
    credentials: 'include',
    signal: options.signal,
    redirect: 'error',
  });
  assertCurrentScope();
  return decodeRemoteHttpResponse(response, {
    requestNonce,
    isEnvelope: webPublicApiSecurity.isEncryptedEnvelope,
    decrypt: async (envelope) => {
      assertCurrentScope();
      const payload = await webPublicApiSecurity.decryptPayloadWithAesKeyBase64(envelope, key);
      assertCurrentScope();
      return payload;
    },
  });
}

export async function fetchRemoteSessionJson<TResponse = unknown, TBody = unknown>(
  path: string,
  options: RemoteSessionRequestOptions<TBody> = {}
): Promise<TResponse> {
  const response = await fetchRemoteSessionResponse(path, options);
  const parsed: unknown = await response.json();
  if (!response.ok) {
    const error = new Error(`Remote API request failed (${response.status})`);
    Object.assign(error, { status: response.status, body: parsed });
    throw error;
  }
  return parsed as TResponse;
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

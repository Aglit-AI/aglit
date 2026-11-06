import { RuntimeApiEndpoint, type RuntimeApiEndpointType } from '@aglit-ai/types';
import { remoteSessionBytesToBase64 } from '@aglit-ai/crypto/remote-session-crypto';

import { runtimeAPI } from '../api/runtime-api';
import {
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemotePublicApiAuthHeaders,
} from '../config/api';
import { buildRemoteDeviceAuthQuery } from './remoteWorkspaceAuthParams';

export type RemoteSurfaceAuthPayload = {
  authenticated?: boolean;
  requiresTwoFactor?: boolean;
  requiresEmail?: boolean;
  challenge?: unknown;
  pairing?: unknown;
  reason?: unknown;
  error?: unknown;
  message?: unknown;
  sessionToken?: unknown;
  sessionId?: unknown;
  remoteSessionId?: unknown;
  authenticatedEmail?: unknown;
  serverEncryptionPublicKey?: unknown;
  [key: string]: unknown;
};

export type RemoteSurfaceAuthResult = {
  ok: boolean;
  status: number;
  payload: RemoteSurfaceAuthPayload | null;
};

type RemoteSurfaceAuthRequestOptions = {
  deviceId?: string | null;
  timeoutMs?: number;
  pairDevice?: boolean;
  resetChallenge?: boolean;
  includeRemoteSessionToken?: boolean;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
  bootstrapNonce?: string;
};

const REMOTE_SURFACE_AUTH_TIMEOUT_MS = 30_000;

const createRemoteSurfaceAuthSignal = (timeoutMs = REMOTE_SURFACE_AUTH_TIMEOUT_MS): {
  signal: AbortSignal | undefined;
  cleanup: () => void;
} => {
  if (typeof AbortController === 'undefined') {
    return { signal: undefined, cleanup: () => {} };
  }
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(
    () =>
      controller.abort(
        new DOMException(
          `Remote authentication timed out after ${timeoutMs}ms.`,
          'TimeoutError'
        )
      ),
    timeoutMs
  );
  return {
    signal: controller.signal,
    cleanup: () => globalThis.clearTimeout(timeoutId),
  };
};

export const buildRemoteSurfaceAuthHeaders = (
  options: Pick<RemoteSurfaceAuthRequestOptions, 'includeRemoteSessionToken' | 'headers' | 'bootstrapNonce'> = {}
): Record<string, string> => {
  const explicitHeaders = options.headers ?? {};
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...getRemotePublicApiAuthHeaders(),
    'X-Requested-With': 'XMLHttpRequest',
    ...explicitHeaders,
  };
  const hasExplicitUserEmailHeader =
    Object.prototype.hasOwnProperty.call(explicitHeaders, 'X-Aglit-User-Email') ||
    Object.prototype.hasOwnProperty.call(explicitHeaders, 'x-aglit-user-email');
  const hasPublicAuthMaterial = Boolean(
    headers['x-aglit-public-chat-session'] ||
    headers['X-Aglit-Public-Chat-Session'] ||
    headers.Authorization
  );
  if (!hasPublicAuthMaterial && !hasExplicitUserEmailHeader) {
    delete headers['X-Aglit-User-Email'];
    delete headers['x-aglit-user-email'];
  }

  const clientInstanceId = getRemoteSessionClientId();
  if (clientInstanceId && !headers['X-Aglit-Client-Instance']) {
    headers['X-Aglit-Client-Instance'] = clientInstanceId;
  }

  if (options.includeRemoteSessionToken !== false) {
    const existingRemoteSessionToken = getRemoteSessionToken();
    if (existingRemoteSessionToken && !headers['X-Aglit-Remote-Session']) {
      headers['X-Aglit-Remote-Session'] = existingRemoteSessionToken;
    }
  } else if (!headers['X-Aglit-Remote-Session']) {
    headers['X-Aglit-Remote-Session'] = '';
  }

  if (options.bootstrapNonce) {
    headers['X-Aglit-Bootstrap-Version'] = '2';
    headers['X-Aglit-Bootstrap-Nonce'] = options.bootstrapNonce;
  }

  return headers;
};

const requestRemoteSurfaceAuthEndpoint = async (
  endpoint: RuntimeApiEndpointType,
  options: RemoteSurfaceAuthRequestOptions = {}
): Promise<RemoteSurfaceAuthResult> => {
  // Native requests only a fresh challenge; it grants no authorization.
  if (typeof window !== 'undefined' && options.deviceId &&
      (window as any).__AGLIT_NATIVE_REVERIFICATION_DEVICE__ === options.deviceId) {
    options = { ...options, pairDevice: true, includeRemoteSessionToken: false };
  }
  const authSignal = createRemoteSurfaceAuthSignal(options.timeoutMs);
  try {
    const includeRemoteSessionToken =
      options.includeRemoteSessionToken ?? endpoint !== RuntimeApiEndpoint.AUTHENTICATE;
    const establishedSessionRead =
      endpoint === RuntimeApiEndpoint.CHECK_AUTH &&
      includeRemoteSessionToken &&
      !options.pairDevice &&
      !options.resetChallenge &&
      Boolean(getRemoteSessionToken());
    const requestEndpoint = establishedSessionRead
      ? RuntimeApiEndpoint.CHECK_ESTABLISHED_REMOTE_AUTH
      : endpoint;
    const bootstrapNonce = endpoint === RuntimeApiEndpoint.AUTHENTICATE
      ? options.bootstrapNonce ?? remoteSessionBytesToBase64(crypto.getRandomValues(new Uint8Array(32)))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      : undefined;
    const payload = (await runtimeAPI.requestEndpoint(requestEndpoint, {
      method: endpoint === RuntimeApiEndpoint.AUTHENTICATE ? 'POST' : 'GET',
      params: {},
      query: { ...buildRemoteDeviceAuthQuery({ deviceId: options.deviceId ?? undefined }),
        ...(options.pairDevice ? { pairDevice: '1' } : {}),
        ...(options.resetChallenge ? { resetChallenge: '1' } : {}) },
      headers: buildRemoteSurfaceAuthHeaders({
        ...options,
        includeRemoteSessionToken,
        bootstrapNonce,
      }),
      body: options.body,
      signal: authSignal.signal,
    })) as RemoteSurfaceAuthPayload | null | undefined;

    return {
      ok: true,
      status: 200,
      payload: payload ?? null,
    };
  } catch (error) {
    const status =
      typeof (error as { status?: unknown })?.status === 'number'
        ? ((error as { status: number }).status as number)
        : 0;
    if (status <= 0) {
      throw error;
    }
    const body = (error as { body?: unknown }).body;
    return {
      ok: false,
      status,
      payload:
        body && typeof body === 'object' && !Array.isArray(body)
          ? (body as RemoteSurfaceAuthPayload)
          : null,
    };
  } finally {
    authSignal.cleanup();
  }
};

export const checkRemoteSurfaceAuth = (
  options: RemoteSurfaceAuthRequestOptions = {}
): Promise<RemoteSurfaceAuthResult> =>
  requestRemoteSurfaceAuthEndpoint(RuntimeApiEndpoint.CHECK_AUTH, options);

export const authenticateRemoteSurface = (
  options: RemoteSurfaceAuthRequestOptions = {}
): Promise<RemoteSurfaceAuthResult> =>
  requestRemoteSurfaceAuthEndpoint(RuntimeApiEndpoint.AUTHENTICATE, options);

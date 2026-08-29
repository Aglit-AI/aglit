import { RuntimeApiEndpoint, type RuntimeApiEndpointType } from '@aglit-ai/types';

import { runtimeAPI } from '../api/runtime-api';
import {
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemotePublicApiAuthHeaders,
} from '../config/api';
import { buildRemoteWorkspaceAuthQuery } from './remoteWorkspaceAuthParams';

export type RemoteSurfaceAuthPayload = {
  authenticated?: boolean;
  requiresTwoFactor?: boolean;
  requiresEmail?: boolean;
  challenge?: unknown;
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
  workspaceId?: string | null;
  deviceId?: string | null;
  includeRemoteSessionToken?: boolean;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
};

const REMOTE_SURFACE_AUTH_TIMEOUT_MS = 30_000;

const createRemoteSurfaceAuthSignal = (): {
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
          `Remote authentication timed out after ${REMOTE_SURFACE_AUTH_TIMEOUT_MS}ms.`,
          'TimeoutError'
        )
      ),
    REMOTE_SURFACE_AUTH_TIMEOUT_MS
  );
  return {
    signal: controller.signal,
    cleanup: () => globalThis.clearTimeout(timeoutId),
  };
};

const sanitizeRemoteSurfaceAuthBody = (
  body: Record<string, unknown> | undefined
): Record<string, unknown> | undefined => {
  if (!body) {
    return undefined;
  }
  const sanitizedBody = { ...body };
  delete sanitizedBody.workspaceId;
  return sanitizedBody;
};

export const buildRemoteSurfaceAuthHeaders = (
  options: Pick<RemoteSurfaceAuthRequestOptions, 'includeRemoteSessionToken' | 'headers'> = {}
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
    headers.Authorization ||
    headers['X-Aglit-Authorization']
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

  return headers;
};

const requestRemoteSurfaceAuthEndpoint = async (
  endpoint: RuntimeApiEndpointType,
  options: RemoteSurfaceAuthRequestOptions = {}
): Promise<RemoteSurfaceAuthResult> => {
  const authSignal = createRemoteSurfaceAuthSignal();
  try {
    const includeRemoteSessionToken =
      options.includeRemoteSessionToken ?? endpoint !== RuntimeApiEndpoint.AUTHENTICATE;
    const payload = (await runtimeAPI.requestEndpoint(endpoint, {
      method: endpoint === RuntimeApiEndpoint.AUTHENTICATE ? 'POST' : 'GET',
      params: {},
      query: buildRemoteWorkspaceAuthQuery({
        workspaceId: options.workspaceId ?? undefined,
        deviceId: options.deviceId ?? undefined,
      }),
      headers: buildRemoteSurfaceAuthHeaders({
        ...options,
        includeRemoteSessionToken,
      }),
      body: sanitizeRemoteSurfaceAuthBody(options.body),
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

import { RuntimeApiEndpoint, type RuntimeApiEndpointType } from '@aglit-ai/types';
import { remoteSessionBytesToBase64 } from '@aglit-ai/crypto/remote-session-crypto';
import { logRemoteAuthDiagnostic, remoteAuthDiagnosticReason } from '@aglit-ai/public-api-client/browser-device-identity';

import { getNativeRemoteBootstrapKeys, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { runtimeAPI } from '../api/runtime-api';
import { getPublicChatAuthGeneration } from '../config/api-auth-storage';
import { browserAccountServerOrigin } from '../config/browserAccountServer';
import { getTeamApprovalKeys } from '../api/scoped-remote-request';
import { fetchRemoteAuthenticatedAccountEmail } from './remoteAuthenticatedAccount';
import {
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemotePublicApiAuthHeaders,
  getRemoteUserEmail,
} from '../config/api';
import { buildRemoteDeviceAuthQuery } from './remoteWorkspaceAuthParams';
import { deviceCooldownRemaining, noteDeviceResponse, recentDeviceBackoffMs } from './deviceReachability';
import { remoteSignInDeviceLabelHeaders } from './remoteSignInDeviceLabel';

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

// Support details deliberately exclude identifiers, URLs, credentials and raw response text.
export type RemoteSurfaceAuthDiagnostic = {
  endpoint: 'auth' | 'auth/session';
  method?: 'GET' | 'POST';
  status: number | null;
  reason: string;
  authenticated?: boolean;
  requiresTwoFactor?: boolean;
  requiresEmail?: boolean;
};

const projectAuthDiagnostic = (
  endpoint: RemoteSurfaceAuthDiagnostic['endpoint'], status: number, payload: RemoteSurfaceAuthPayload | null | undefined,
  method: NonNullable<RemoteSurfaceAuthDiagnostic['method']>
): RemoteSurfaceAuthDiagnostic => ({
  endpoint,
  method,
  status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
  reason: remoteAuthDiagnosticReason(payload?.reason),
  ...(typeof payload?.authenticated === 'boolean' ? { authenticated: payload.authenticated } : {}),
  ...(typeof payload?.requiresTwoFactor === 'boolean' ? { requiresTwoFactor: payload.requiresTwoFactor } : {}),
  ...(typeof payload?.requiresEmail === 'boolean' ? { requiresEmail: payload.requiresEmail } : {}),
});

export type RemoteSurfaceAuthResult = {
  ok: boolean;
  status: number;
  payload: RemoteSurfaceAuthPayload | null;
  diagnostic?: RemoteSurfaceAuthDiagnostic;
};

export const REMOTE_ENROLLMENT_UNAVAILABLE = 'enrollment_unavailable';
export const REMOTE_ENROLLMENT_RETRY_MESSAGE =
  'Secure device enrollment is temporarily unavailable. Retry the connection.';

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
const ESTABLISHED_DEVICE_AUTH_TIMEOUT_MS = 8_000;
const CONVERSATION_AUTH_HEADER = 'x-aglit-conversation-session-id';
const pendingDeviceAuthChecks = new Map<string, {
  sessionToken: string;
  result: Promise<RemoteSurfaceAuthResult>;
}>();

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
    ...remoteSignInDeviceLabelHeaders(),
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
  // The tunnel to this device just failed; answer locally instead of re-probing.
  if (deviceCooldownRemaining(options.deviceId)) {
    return { ok: false, status: 502, payload: { authenticated: false, reason: 'tunnel_unreachable',
      error: 'tunnel_unreachable' } as RemoteSurfaceAuthPayload };
  }
  const includeRemoteSessionToken =
    options.includeRemoteSessionToken ?? endpoint !== RuntimeApiEndpoint.AUTHENTICATE;
  const establishedSessionRead =
    endpoint === RuntimeApiEndpoint.CHECK_AUTH &&
    includeRemoteSessionToken &&
    !options.pairDevice &&
    !options.resetChallenge &&
    Boolean(getRemoteSessionToken());
  const authSignal = createRemoteSurfaceAuthSignal(
    options.timeoutMs ?? (establishedSessionRead ? ESTABLISHED_DEVICE_AUTH_TIMEOUT_MS : undefined)
  );
  const diagnosticEndpoint = establishedSessionRead ? 'auth/session' : 'auth';
  const diagnosticMethod = endpoint === RuntimeApiEndpoint.AUTHENTICATE ? 'POST' : 'GET';
  try {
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
      remoteAuthProbe: establishedSessionRead,
    })) as RemoteSurfaceAuthPayload | null | undefined;

    noteDeviceResponse(options.deviceId, 200);
    return {
      ok: true,
      status: 200,
      payload: payload ?? null,
      diagnostic: projectAuthDiagnostic(diagnosticEndpoint, 200, payload, diagnosticMethod),
    };
  } catch (error) {
    if (establishedSessionRead && authSignal.signal?.reason?.name === 'TimeoutError') {
      // A slow device consumes one request budget. Keep the verified credentials
      // and let only this device back off before the next normal check.
      noteDeviceResponse(options.deviceId, 504);
      const payload = { authenticated: false, reason: 'tunnel_unreachable' };
      return {
        ok: false,
        status: 504,
        payload,
        diagnostic: projectAuthDiagnostic(diagnosticEndpoint, 0, payload, diagnosticMethod),
      };
    }
    const status =
      typeof (error as { status?: unknown })?.status === 'number'
        ? ((error as { status: number }).status as number)
        : 0;
    if (status <= 0) {
      throw error;
    }
    noteDeviceResponse(options.deviceId, status);
    const body = (error as { body?: unknown }).body;
    const payload = body && typeof body === 'object' && !Array.isArray(body)
      ? (body as RemoteSurfaceAuthPayload)
      : null;
    // The encrypted channel redacts unsigned error details. A 401 on the
    // established-session endpoint still means the saved session cannot be used.
    // Let bootstrap retry without it and require the device's verification.
    return {
      ok: false,
      status,
      // Project the actual response before the client supplies a retry hint.
      diagnostic: projectAuthDiagnostic(diagnosticEndpoint, status, payload, diagnosticMethod),
      payload: establishedSessionRead && status === 401 && !payload?.reason
        ? { ...payload, reason: 'invalid_session' }
        : payload,
    };
  } finally {
    authSignal.cleanup();
  }
};

export const checkRemoteSurfaceAuth = (
  options: RemoteSurfaceAuthRequestOptions = {}
): Promise<RemoteSurfaceAuthResult> => {
  const request = () => requestRemoteSurfaceAuthEndpoint(RuntimeApiEndpoint.CHECK_AUTH, options);
  const { deviceId, includeRemoteSessionToken, pairDevice, resetChallenge, headers, timeoutMs } = options;
  if (!deviceId || includeRemoteSessionToken === false || pairDevice || resetChallenge ||
      isNativeRemoteSessionContext() || Object.keys(headers ?? {}).some(name => name !== CONVERSATION_AUTH_HEADER)) {
    return request();
  }

  const account = getRemoteUserEmail()?.trim().toLowerCase();
  const clientId = getRemoteSessionClientId();
  const sessionToken = getRemoteSessionToken();
  if (!account || !sessionToken) return request();
  // Concrete chat checks may return a conversation owner proof. Share only
  // requests with the same account, device, client, credential and conversation.
  const key = JSON.stringify([
    browserAccountServerOrigin(), getPublicChatAuthGeneration(), account, clientId, deviceId,
    headers?.[CONVERSATION_AUTH_HEADER] ?? null, timeoutMs ?? null,
  ]);
  const pending = pendingDeviceAuthChecks.get(key);
  if (pending?.sessionToken === sessionToken) return pending.result;

  // After a transport failure, a fixed eight-second deadline kept discarding
  // slow but valid replies, followed by up to fifteen seconds of idle backoff.
  // Extend only a retried established read. Preserve explicit caller deadlines.
  const recoveryMs = timeoutMs == null ? recentDeviceBackoffMs(deviceId) : 0;
  const check = recoveryMs
    ? requestRemoteSurfaceAuthEndpoint(RuntimeApiEndpoint.CHECK_AUTH, {
        ...options, timeoutMs: ESTABLISHED_DEVICE_AUTH_TIMEOUT_MS + recoveryMs,
      })
    : request();
  const result = check.finally(() => {
    if (pendingDeviceAuthChecks.get(key)?.result === result) pendingDeviceAuthChecks.delete(key);
  });
  pendingDeviceAuthChecks.set(key, { sessionToken, result });
  return result;
};

export const authenticateRemoteSurface = (
  options: RemoteSurfaceAuthRequestOptions = {}
): Promise<RemoteSurfaceAuthResult> =>
  requestRemoteSurfaceAuthEndpoint(RuntimeApiEndpoint.AUTHENTICATE, options);

export async function authenticateRemoteSurfaceSession({
  deviceId, authenticatedEmail, isCurrent, teamApprovalOnly, verifyPublicAccount, registeredDeviceFingerprint,
}: {
  deviceId?: string | null;
  authenticatedEmail?: string | null;
  isCurrent: () => boolean;
  teamApprovalOnly?: boolean;
  registeredDeviceFingerprint?: string;
  verifyPublicAccount?: () => Promise<string | null>;
}) {
  let clientInstanceId: string | undefined;
  if (teamApprovalOnly) {
    if (!deviceId || isNativeRemoteSessionContext()) return null;
    authenticatedEmail = await (verifyPublicAccount?.() ?? fetchRemoteAuthenticatedAccountEmail({ isCurrent }));
    if (!authenticatedEmail || !isCurrent()) return null;
  }
  // Key-enrollment repair must use the same verified browser identity as pairing,
  // just like a team-only restore, rather than falling back to legacy tab keys.
  if (deviceId && authenticatedEmail && !isNativeRemoteSessionContext()) {
    const keys = await getTeamApprovalKeys(deviceId, authenticatedEmail);
    if (!isCurrent() || getRemoteUserEmail()?.trim().toLowerCase() !== authenticatedEmail) return null;
    if (teamApprovalOnly && !keys) {
      logRemoteAuthDiagnostic('grant_restore_result', { reason: 'missing_pairing', hadGrant: false,
        hadSession: Boolean(getRemoteSessionToken()) });
      return null;
    }
    clientInstanceId = keys?.clientInstanceId;
  }

  const nativeKeys = registeredDeviceFingerprint && isNativeRemoteSessionContext()
    ? await getNativeRemoteBootstrapKeys() : null;
  if (!isCurrent()) return null;

  let response: RemoteSurfaceAuthResult | undefined;
  const session = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
    clientInstanceId: clientInstanceId ?? getRemoteSessionClientId(), authenticatedEmail,
    registeredDeviceFingerprint, logPrefix: '[RemoteSurface]',
    externalSigningPublicKey: nativeKeys?.signingKeyInfo.publicKeyBase64,
    externalSigningKeyAlgorithm: nativeKeys?.signingKeyInfo.algorithm,
    request: async (body, { requestNonce }) => {
      if (!isCurrent() || (teamApprovalOnly && (!body.enrollment ||
          getRemoteUserEmail()?.trim().toLowerCase() !== authenticatedEmail))) return null;
      response = await authenticateRemoteSurface({
        deviceId, bootstrapNonce: requestNonce, headers: { 'X-Aglit-Client-Instance': body.clientInstanceId },
        body: deviceId ? { ...body, deviceId } : body,
      });
      if (isCurrent() && body.enrollment) logRemoteAuthDiagnostic('grant_restore_result', {
        reason: response.payload?.authenticated === true ? 'authenticated' : response.payload?.reason,
        status: response.status, hadGrant: true, hasChallenge: Boolean(response.payload?.challenge),
      });
      // The computer has already replaced the previous session token, so a newer view check must
      // not discard this reply. The security manager still refuses it when the account, device,
      // client or sign-out state changed, before it verifies and stores anything.
      return response.ok ? response.payload : null;
    },
  });
  // A protected request can own the shared repair while this view is mounting.
  // Its network callback knows whether the device explicitly reported an outage.
  if (isCurrent() && !session && !response) {
    const reason = await runtimeAPI.getSharedSecurityRepairFailureReason();
    if (reason === REMOTE_ENROLLMENT_UNAVAILABLE || reason === 'enrollment_pairing_required') {
      response = { ok: false, status: reason === REMOTE_ENROLLMENT_UNAVAILABLE ? 503 : 401, payload: { reason } };
    }
  }
  return isCurrent() ? { authenticatedEmail, session: session?.payload.authenticated === true ? session : null, response } : null;
}

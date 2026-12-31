import { deviceFetch } from './device-channel';
import { desktopUpdateDelay, desktopUpdateError } from '../utils/desktopUpdate';
import { browserAccountServerRequestCredentials } from '../config/browserAccountServer';
import { getApiUrl } from '../config/api';
import { rememberDelegatedChat } from './delegated-chat';
import type { SessionConversation } from '@aglit-ai/types';
import { getRemoteSessionClientId, prepareSavedBrowserSessionRotation } from '../config/api-auth-storage';
import { canRepairRemoteChannelRead } from '../utils/remoteChannelReadRecovery';
import { remoteSignInDeviceLabelHeaders } from '../utils/remoteSignInDeviceLabel';
import { decodeRemoteHttpResponse } from '@aglit-ai/crypto/remote-http-channel';
import {
  authenticateRemoteDevicePairing,
  getOrCreateRemoteEnrollmentKeys,
  getRemoteClientEnrollmentKeys,
  getRemoteEnrollmentRefreshIssuer,
  readBrowserEnrollmentKeys,
  prepareRemoteClientEnrollment,
  requiresRemoteDevicePairing,
} from '@aglit-ai/public-api-client/browser-device-identity';
import { createRemoteBootstrapNonce, openPublicApiSecurityBootstrapResponse } from '@aglit-ai/public-api-client/browser-remote-session-manager';
import { isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { readVerifiedDeviceFingerprint, verifyRemoteBootstrapIdentity } from './verified-device-identity';
import { buildRuntimeApiPath, RuntimeApiEndpoint, privateAssetRequest } from '@aglit-ai/types';
import { signRequestWithKey } from '@aglit-ai/crypto/request-signing';
import {
  decryptRemoteSessionPayload,
  encryptRemoteSessionPayload,
  isRemoteSessionEncryptedPayload,
} from '@aglit-ai/crypto/remote-session-crypto';
import { buildRemoteSessionHeaders } from '@aglit-ai/crypto/remote-session';
import {
  connectionCacheId,
  deriveScopedConnectionAesKey,
  readScopedConnectionCache,
  persistScopedConnectionCache,
  deleteScopedConnectionCache,
  type ScopedConnection,
} from './scoped-remote-connection-cache';

import { withRemoteReadBackoff } from './remote-read-backoff';
import { isTransientUnauthorizedRead, SCOPED_CHAT_SESSION_REJECTED } from '../utils/restoredChatRead';
import { deviceCooldownRemaining, noteDeviceResponse } from '../utils/deviceReachability';
import { devFlipRetryableResponse, devFlipRetryDelay, isIdempotentRead, sleepForDevFlipRetry } from './dev-flip-retry';

export function bindScopedRemoteDevicePath(deviceScope: string, path: string, body?: unknown, headers?: Record<string, string>): string {
  const requestUrl = new URL(path, window.location.origin);
  const deviceId = deviceScope.trim();
  const bodyDeviceId = body && typeof body === 'object'
    ? (body as { deviceId?: unknown }).deviceId : undefined;
  const headerDeviceId = new Headers(headers).get('x-aglit-device-id');
  if (!deviceId || requestUrl.searchParams.getAll('deviceId').some(value => value.trim() !== deviceId) ||
      (bodyDeviceId !== undefined && bodyDeviceId !== deviceId) ||
      (headerDeviceId !== null && headerDeviceId.trim() !== deviceId)) {
    throw new Error('Remote request device scope does not match the selected device');
  }
  // The public gateway and desktop must authorize the same explicit scope. Include
  // it before signing so neither gateway routing nor cookies alter the proof path.
  requestUrl.searchParams.set('deviceId', deviceId);
  requestUrl.searchParams.delete('workspaceId');
  return /^https?:/i.test(path)
    ? requestUrl.toString()
    : requestUrl.pathname + requestUrl.search + requestUrl.hash;
}

export type ScopedRemoteTransportDependencies = {
  getRemoteUserEmail(): string | null;
  getRemotePublicApiAuthHeaders(): Record<string, string>;
  getScopeEpoch(): number;
  requestDevicePairingCode?(deviceId: string): Promise<string | null>;
  canAuthenticateDevice?(deviceId: string): boolean;
  getRegisteredDeviceFingerprint?(deviceId: string): string | null;
  /** Loads the registered fingerprint when a computer enrolls without a code (team 2FA off). */
  loadRegisteredDeviceFingerprint?(deviceId: string): Promise<string | null>;
  /** Optional authorization revision, distinct from desktop presentation/cache epochs. */
  getAuthorizationEpoch?(): number;
  rememberWarmChatRead(account: string, device: string, conversation: SessionConversation, current: () => boolean): void;
  warmChatReadInvalidation(account: string | null, device?: string | null, session?: string | null): string;
  clearWarmChatReads(): void;
  revokeWarmChatRead(account: string | null, device: string, session: string): void;
};

/** The existing verified E2E transport, shared by desktop and standalone device tools.
 * Hosts provide their authenticated account/epoch and optional chat-cache integration.
 * Device/session keys and identity verification remain owned by this canonical transport.
 */
export async function waitForScopedRequest<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  if (signal.aborted) throw signal.reason ?? new DOMException('Request cancelled', 'AbortError');
  let abort!: () => void;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason ?? new DOMException('Request cancelled', 'AbortError'));
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export function createScopedRemoteTransport(dependencies: ScopedRemoteTransportDependencies) {
  const getAuthorizationEpoch = dependencies.getAuthorizationEpoch ?? (() => 0);
  const { getRemoteUserEmail, getRemotePublicApiAuthHeaders, getScopeEpoch,
    rememberWarmChatRead, warmChatReadInvalidation, clearWarmChatReads, revokeWarmChatRead } = dependencies;
type Scope = { deviceId: string };
type AuthenticationMode = 'interactive' | 'enrolled' | 'cached-preview';
type Session = ScopedConnection;

// Explicit request scopes cannot borrow the selected page's mutable credentials.
// Keep handshakes per account/device/runtime chat; never commit them to page bootstrap state.
const sessions = new Map<string, Promise<Session>>();
// Only a successful, authenticated desktop admission can enable standby. Identify
// that exact connection without exposing its credentials or keeping it alive.
const desktopAdmissions = new WeakMap<object, number>();
let nextAdmission = 0;
function desktopConnectionGeneration(deviceId: string, admission?: object): number | null {
  const pending = sessions.get(JSON.stringify([deviceId, null]));
  if (!pending || !sessionAccount || sessionAccount !== getRemoteUserEmail()?.trim().toLowerCase()) return null;
  const generation = desktopAdmissions.get(pending);
  if (!generation || (admission && desktopAdmissions.get(admission) !== generation)) return null;
  return generation;
}
// A background thumbnail or restored chat can share a recent enrollment denial.
// Interactive connections always get their own attempt.
const passiveDenials = new Map<string, { epoch: number; until: number; error: unknown }>();
// Chats whose runtime generation refused the shared device connection (an app swap).
const chatPinnedConnections = new Set<string>();
let sessionAccount: string | null = null;
let rosterRefresh: { account: string; issuer: string; epoch: number; at: number; pending: Promise<unknown> } | undefined;

function isScopedChannelHeader(key: string): boolean {
  return key.startsWith('x-aglit-request-') || [
    'x-aglit-remote-session',
    'x-aglit-client-instance',
    'x-aglit-runtime-session-id',
    'x-aglit-encrypted',
    'content-type',
  ].includes(key);
}

function publicHeaders(metadata?: Record<string, string>): Record<string, string> {
  const headers = new Headers(metadata);
  // Caller metadata may come from another device or an earlier credential generation.
  // Keep asset-owner capabilities, but reconstruct account and channel credentials here.
  for (const key of [...headers.keys()]) {
    if (isScopedChannelHeader(key) || [
      'authorization',
      'x-aglit-authorization',
      'x-aglit-user-email',
      'x-aglit-public-chat-session',
      'x-aglit-auth-mode',
      'x-aglit-csrf',
    ].includes(key)) headers.delete(key);
  }
  for (const [key, value] of Object.entries(getRemotePublicApiAuthHeaders())) {
    if (!isScopedChannelHeader(key.toLowerCase())) headers.set(key, value);
  }
  return Object.fromEntries(headers.entries());
}

async function responsePayload(response: Response, aesKey?: Uint8Array): Promise<any> {
  if (response.status === 204) return undefined;
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const failure =
      aesKey && isRemoteSessionEncryptedPayload(body)
        ? decryptRemoteSessionPayload(aesKey, body)
        : body;
    throw Object.assign(
      new Error(failure?.message || failure?.error || `Request failed (${response.status})`),
      {
        status: response.status,
        body: failure,
      }
    );
  }
  return body;
}

async function getTeamApprovalKeys(deviceId: string, account: string, refresh = true) {
  const epoch = getAuthorizationEpoch();
  const current = () => getRemoteUserEmail()?.trim().toLowerCase() === account && getAuthorizationEpoch() === epoch;
  if (isNativeRemoteSessionContext() || !current()) return null;
  const clientId = getRemoteSessionClientId();
  const read = () => getRemoteClientEnrollmentKeys(deviceId, account, clientId, { reuseOtherTrustedClients: true });
  const keys = await read();
  if (!current()) return null;
  const issuer = !keys && refresh && getRemoteEnrollmentRefreshIssuer(deviceId, account);
  if (!issuer) return keys;

  // Only the already-approved issuer may refresh the roster. The target still verifies the grant.
  const at = Date.now();
  if (!rosterRefresh || rosterRefresh.account !== account || rosterRefresh.issuer !== issuer ||
      rosterRefresh.epoch !== epoch || at - rosterRefresh.at >= 60_000) {
    rosterRefresh = { account, issuer, epoch, at,
      pending: authenticate({ deviceId: issuer }, account, undefined, 'enrolled', false).catch(() => undefined) };
  }
  await rosterRefresh.pending;
  const refreshed = current() ? await read() : null;
  return current() ? refreshed : null;
}

// A device that answers "pair this computer" keeps answering it until someone pairs. Background
// connections stop asking for a while; an interactive pairing attempt always goes through.
const PAIRING_REQUIRED_MS = 10 * 60_000;
const pairingRequiredKey = (account: string, deviceId: string) =>
  `aglit:pairing-required:${account}:${deviceId.trim().toLowerCase()}`;
const pairingRequired = (account: string, deviceId: string): boolean => {
  try {
    return Number(sessionStorage.getItem(pairingRequiredKey(account, deviceId))) > Date.now();
  } catch { return false; }
};
const notePairingRequired = (account: string, deviceId: string, required: boolean) => {
  try {
    if (required) sessionStorage.setItem(pairingRequiredKey(account, deviceId), String(Date.now() + PAIRING_REQUIRED_MS));
    else sessionStorage.removeItem(pairingRequiredKey(account, deviceId));
  } catch { /* Storage unavailable: fall back to asking the device. */ }
};
const pairingRequiredError = () => Object.assign(
  new Error('Pair this computer using the code shown on the target computer.'),
  { status: 401, code: 'device_pairing_required' });

async function authenticate(
  scope: Scope,
  account: string,
  runtimeSessionId: string | undefined,
  mode: AuthenticationMode,
  allowRosterRefresh = true,
  requestPairingCode: ScopedRemoteTransportDependencies['requestDevicePairingCode'] | null = dependencies.requestDevicePairingCode
): Promise<Session> {
  if (isNativeRemoteSessionContext()) throw Object.assign(new Error('Choose this computer in the Employees list to do this on your phone.'), { status: 426 });
  if (dependencies.canAuthenticateDevice && !dependencies.canAuthenticateDevice(scope.deviceId))
    throw Object.assign(new Error('Connect this computer to view pipelines.'), { status: 401, code: 'device_pairing_required' });
  const authorizationEpoch = getAuthorizationEpoch();
  const assertAccount = () => {
    if (getRemoteUserEmail()?.trim().toLowerCase() !== account) throw new Error('Remote authentication account changed');
    if (getAuthorizationEpoch() !== authorizationEpoch) throw new Error('Remote authorization changed; refresh to retry.');
  };
  assertAccount();
  const enrollmentOnly = mode !== 'interactive';
  const canPromptForPairing = !enrollmentOnly && Boolean(requestPairingCode);
  if (!canPromptForPairing && pairingRequired(account, scope.deviceId)) throw pairingRequiredError();
  const sharedClientId = getRemoteSessionClientId();
  const identityScope = JSON.stringify([account, scope.deviceId]);
  const canProbeCachedPreview = mode === 'cached-preview' &&
    Boolean(readVerifiedDeviceFingerprint(scope.deviceId, identityScope));
  // A transport retry is still the same requesting browser. Creating an ephemeral
  // identity here produces unrelated native approval codes that the page cannot use.
  // Local keys do not establish enrollment; the PAKE and verified-device checks below do.
  const approvedKeys = await getTeamApprovalKeys(scope.deviceId, account, allowRosterRefresh);
  assertAccount();
  const enrollmentKeys = approvedKeys ?? (canProbeCachedPreview
    ? await readBrowserEnrollmentKeys(account, sharedClientId)
    : enrollmentOnly ? null : await getOrCreateRemoteEnrollmentKeys(account, sharedClientId));
  assertAccount();
  if (!enrollmentKeys) {
    throw Object.assign(new Error('Pair this computer before loading its preview.'), { status: 401 });
  }
  const [encryption, signing] = [enrollmentKeys.encryption, enrollmentKeys.signing] as const;
  const clientInstanceId = enrollmentKeys.clientInstanceId;
  const url = new URL(
    getApiUrl(buildRuntimeApiPath(RuntimeApiEndpoint.AUTHENTICATE, {}, 'remote')),
    window.location.origin
  );
  url.searchParams.set('deviceId', scope.deviceId);
  const authBody = {
    clientInstanceId, deviceId: scope.deviceId,
    signingPublicKey: signing.publicKeyBase64, signingKeyAlgorithm: signing.algorithm,
    encryptionPublicKey: encryption.publicKeyBase64, encryptionKeyAlgorithm: 'ECDH-P256',
  };
  const enrollment = await prepareRemoteClientEnrollment(scope.deviceId, account, authBody, signing.privateKey);
  assertAccount();
  if (enrollmentOnly && !enrollment && !canProbeCachedPreview) {
    throw Object.assign(new Error('Pair this computer before loading its preview.'), { status: 401 });
  }
  const initialAuthBody = enrollment ? { ...authBody, enrollment } : authBody;
  const updateSavedSession = enrollment && !runtimeSessionId
    ? prepareSavedBrowserSessionRotation(account, scope.deviceId, clientInstanceId)
    : undefined;
  let bootstrapNonce: string | null = null;
  let bootstrapStatus: number | null = null;
  const request = async (body?: Record<string, unknown>, pairingChallenge = false) => {
    assertAccount();
    const endpoint = new URL(url);
    if (pairingChallenge) endpoint.searchParams.set('pairDevice', '1');
    else if (!body) endpoint.searchParams.set('devicePolicy', '1');
    const requestNonce = body ? createRemoteBootstrapNonce() : null;
    if (deviceCooldownRemaining(scope.deviceId)) {
      throw Object.assign(new Error('The device is not reachable right now. Check that Aglit is running on it, then retry.'),
        { status: 502, code: 'device_unreachable' });
    }
    const response = await deviceFetch(endpoint, {
      method: body ? 'POST' : 'GET',
      credentials: browserAccountServerRequestCredentials(), signal: AbortSignal.timeout(30_000),
      headers: { ...publicHeaders(), 'Content-Type': 'application/json',
        ...remoteSignInDeviceLabelHeaders(),
        'X-Aglit-Client-Instance': clientInstanceId,
        ...(requestNonce ? { 'X-Aglit-Bootstrap-Version': '2', 'X-Aglit-Bootstrap-Nonce': requestNonce } : {}),
        ...(runtimeSessionId ? { 'X-Aglit-Runtime-Session-Id': runtimeSessionId } : {}),
        'X-Aglit-Remote-Session': '', 'X-Requested-With': 'XMLHttpRequest' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assertAccount();
    const desktopRetryDelay = desktopUpdateDelay(response);
    if (desktopRetryDelay !== null) {
      void response.body?.cancel().catch(() => undefined);
      throw desktopUpdateError(desktopRetryDelay);
    }
    noteDeviceResponse(scope.deviceId, response.status);
    const payload = await responsePayload(response);
    if (requestNonce) {
      bootstrapNonce = requestNonce;
      bootstrapStatus = response.status;
    }
    assertAccount();
    return payload;
  };
  let registeredFingerprint = dependencies.getRegisteredDeviceFingerprint?.(scope.deviceId) ?? null;
  const needsPairing = canPromptForPairing && !enrollment && !registeredFingerprint &&
    requiresRemoteDevicePairing(scope.deviceId, account);
  if (!canPromptForPairing && !enrollment) {
    // Only the primary viewer can collect a code. Probe policy before sending
    // keys, since an unpaired POST can open an unrelated approval window.
    const policy = await request();
    // Older gateways return discovery metadata even for a policy query.
    if (policy?.selectedDeviceId || policy?.viewerAuthorized !== true || policy?.requiresKeyEnrollment !== true ||
        policy?.requiresTwoFactor !== false || policy.challenge) throw pairingRequiredError();
    if (!canProbeCachedPreview && !registeredFingerprint) {
      registeredFingerprint = await dependencies.loadRegisteredDeviceFingerprint?.(scope.deviceId) ?? null;
      assertAccount();
      if (!registeredFingerprint) throw pairingRequiredError();
    }
  }
  // A 503 `enrollment_unavailable` refuses nothing: the computer could not finish its
  // own check (its team roster read timed out, usually while the gateway restarts).
  // Ask again with a fresh single-use proof before reporting a failure.
  const requestEnrolled = async () => {
    let unavailable: unknown;
    for (let attempt = 0; ; attempt += 1) {
      const retryEnrollment = attempt && enrollment
        ? await prepareRemoteClientEnrollment(scope.deviceId, account, authBody, signing.privateKey) : null;
      assertAccount();
      // Never present the used proof again: the computer would read it as a replay.
      if (attempt && enrollment && !retryEnrollment) throw unavailable;
      try {
        return await request(needsPairing ? undefined : retryEnrollment
          ? { ...authBody, enrollment: retryEnrollment } : initialAuthBody, needsPairing);
      } catch (error) {
        const failure = error as { status?: number; body?: { reason?: unknown } } | null;
        if (failure?.status !== 503 || failure.body?.reason !== 'enrollment_unavailable' || attempt >= 2) throw error;
        unavailable = error;
        console.warn('[ScopedRemote] enrollment check unavailable; retrying', {
          deviceId: scope.deviceId, attempt: attempt + 1, status: 503, reason: 'enrollment_unavailable' });
        await new Promise(resolve => setTimeout(resolve, 1_500 * (attempt + 1)));
        assertAccount();
      }
    }
  };
  let payload: Awaited<ReturnType<typeof request>>;
  try {
    payload = await requestEnrolled();
  } catch (error) {
    // The device no longer accepts this browser's saved enrollment (never paired here,
    // or the enrollment was revoked). Background connections remember that instead of
    // asking on every page load; an interactive connection asks for the local code.
    const failure = error as { status?: number; body?: { reason?: unknown } } | null;
    if (failure?.status !== 401 || failure.body?.reason !== 'enrollment_pairing_required') throw error;
    if (!canPromptForPairing || needsPairing) {
      notePairingRequired(account, scope.deviceId, true);
      throw pairingRequiredError();
    }
    payload = await request(undefined, true);
  }
  if (canPromptForPairing && payload?.viewerAuthorized === true &&
      payload.requiresTwoFactor === false && payload.requiresKeyEnrollment === true &&
      !payload.challenge) {
    // The computer does not require 2FA (team 2FA off): enroll these keys without a code.
    // The registered key from the signed-in account anchors the identity proof below.
    registeredFingerprint = await dependencies.loadRegisteredDeviceFingerprint?.(scope.deviceId) ?? null;
    assertAccount();
    if (!registeredFingerprint) throw pairingRequiredError();
    payload = await request(authBody);
  }
  if (payload?.requiresTwoFactor === true && payload.challenge?.challengeId) {
    if (enrollmentOnly || !requestPairingCode) {
      notePairingRequired(account, scope.deviceId, true);
      throw pairingRequiredError();
    }
    const code = await requestPairingCode(scope.deviceId);
    assertAccount();
    if (!code) throw Object.assign(new Error('Computer pairing cancelled. Refresh to connect.'), { status: 401 });
    if (!/^\d{6}$/.test(code)) throw new Error('Enter the six-digit code shown on the target computer.');
    const challengeId = payload.challenge.challengeId;
    payload = await authenticateRemoteDevicePairing({ code,
      binding: { deviceId: scope.deviceId, authenticatedEmail: account, challengeId,
        clientInstanceId, clientSigningPublicKey: signing.publicKeyBase64,
        clientEncryptionPublicKey: encryption.publicKeyBase64 },
      request: pairing => request({ ...authBody, challengeId, pairing }),
    });
  }
  assertAccount();
  if (!bootstrapNonce || !bootstrapStatus) throw new Error('Encrypted remote bootstrap required.');
  payload = await openPublicApiSecurityBootstrapResponse(payload, {
    requestNonce: bootstrapNonce, httpStatus: bootstrapStatus,
    path: '/remote-access/api/auth', deviceId: scope.deviceId,
    authenticatedEmail: account, clientEncryptionPublicKey: encryption.publicKeyBase64,
    clientSigningPublicKey: signing.publicKeyBase64,
  }, encryption);
  assertAccount();
  if (
    payload.authenticated !== true ||
    payload.authenticatedEmail?.trim().toLowerCase() !== account ||
    !payload.sessionToken ||
    !payload.serverEncryptionPublicKey
  ) {
    throw Object.assign(new Error(payload.message || 'Remote scope authentication required'), {
      status: 401,
    });
  }
  const sessionId = payload.remoteSessionId || payload.sessionId;
  const identity = await verifyRemoteBootstrapIdentity(payload, {
    identityScope,
    deviceId: scope.deviceId, authenticatedEmail: account, sessionId,
    sessionToken: payload.sessionToken, clientEncryptionPublicKey: encryption.publicKeyBase64,
    clientSigningPublicKey: signing.publicKeyBase64,
    serverEncryptionPublicKey: payload.serverEncryptionPublicKey,
  }, registeredFingerprint);
  notePairingRequired(account, scope.deviceId, false);
  const aesKey = await deriveScopedConnectionAesKey(
    encryption.privateKey,
    payload.serverEncryptionPublicKey
  );
  assertAccount();
  if (typeof sessionId === 'string') updateSavedSession?.(sessionId, payload.sessionToken);
  return {
    identityScope,
    token: payload.sessionToken,
    deviceId: scope.deviceId,
    verifiedIdentityFingerprint: identity.verifiedIdentityFingerprint,
    clientInstanceId,
    signingKey: signing.privateKey,
    aesKey,
    cacheMaterial: {
      encryptionKey: encryption.privateKey,
      serverPublicKey: payload.serverEncryptionPublicKey,
    },
  };
}

const TRANSIENT_READ_STATUSES = new Set([502, 503, 504]);
const TRANSIENT_READ_RETRY_DELAYS_MS = [400, 1_200];

async function requestScopedRemote<T>(
  scope: Scope,
  path: string,
  method: string,
  body: unknown,
  options?: {
    signal?: AbortSignal;
    timeoutMs?: number;
    headers?: Record<string, string>;
    sessionId?: string;
    cache?: RequestCache;
    keepalive?: boolean;
    rawResponse?: boolean;
    // Only an explicit foreground action can supply a challenge handler.
    requestPairingCode?: ScopedRemoteTransportDependencies['requestDevicePairingCode'];
    enrollmentOnly?: boolean;
    cachedDevicePreview?: boolean;
    protectedChatRead?: { sessionId: string; employeeId: string | null;
      handoffTarget?: { deviceId: string; employeeId: string; sessionId: string } };
  },
  authRecoveryAttempted = false,
  transientRetry = 0
): Promise<T> {
  // One budget includes cached credentials, shared handshake, GET and auth recovery.
  options = {
    ...options,
    signal:
      options?.signal ?? (options?.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined),
  };
  ({ method, path, body } = privateAssetRequest(method, path, body));
  path = bindScopedRemoteDevicePath(scope.deviceId, path, body, options?.headers);
  if (isNativeRemoteSessionContext()) throw Object.assign(new Error('Choose this computer in the Employees list to do this on your phone.'), { status: 426 });
  const account = getRemoteUserEmail()?.trim().toLowerCase();
  if (!account) throw new Error('Authenticated account is required for a scoped remote connection');
  const authorizationEpoch = getAuthorizationEpoch();
  const assertAccount = () => {
    if (getRemoteUserEmail()?.trim().toLowerCase() !== account) throw new Error('Remote request account changed');
    if (getAuthorizationEpoch() !== authorizationEpoch) throw new Error('Remote authorization changed; refresh to inspect the saved outcome.');
  };
  if (account !== sessionAccount) {
    sessions.clear();
    passiveDenials.clear();
    chatPinnedConnections.clear();
    if (sessionAccount !== null) clearWarmChatReads();
    sessionAccount = account;
  }
  // The supervisor can keep a running chat on an older generation during a swap.
  // Authenticate on the same generation as its protected requests, including cold starts.
  const runtimeSessionId = options?.sessionId?.trim() || undefined;
  // One verified connection per device serves all of its chats: the runtime
  // session header only routes a request to its generation and grants nothing.
  // A chat that generation refuses (during a swap) falls back to its own handshake.
  const pathname = new URL(path, window.location.origin).pathname;
  const followsActiveDesktopRuntime =
    /\/remote-desktop\/webrtc(?:\/|$)/.test(pathname) ||
    /\/live-streams\/desktop\/(?:start|state)\/?$/.test(pathname);
  const pinKey = runtimeSessionId && !followsActiveDesktopRuntime
    ? JSON.stringify([scope.deviceId, runtimeSessionId]) : null;
  const pinnedToChat = Boolean(pinKey && chatPinnedConnections.has(pinKey));
  const connectionSessionId = pinnedToChat ? runtimeSessionId : undefined;
  const interactiveKey = JSON.stringify([scope.deviceId, connectionSessionId ?? null]);
  // A failed passive handshake must not block explicit navigation to the device.
  const mode: AuthenticationMode = options?.enrollmentOnly
    ? options.cachedDevicePreview ? 'cached-preview' : 'enrolled'
    : 'interactive';
  const key = options?.enrollmentOnly && !sessions.has(interactiveKey)
    ? JSON.stringify([scope.deviceId, connectionSessionId ?? null, mode])
    : interactiveKey;
  const diskId = account ? connectionCacheId(account, scope.deviceId, connectionSessionId) : null;
  let pending = sessions.get(key);
  if (!pending) {
    pending = (async () => {
      const cached =
        diskId && !authRecoveryAttempted ? await readScopedConnectionCache(diskId) : null;
      if (cached) return cached;
      // The handshake is shared by all readers in this scope. Each reader waits
      // within its own budget below; a short reader must not cancel the connection
      // that another reader or foreground retry is still waiting for.
      const passive = mode !== 'interactive';
      const denial = passiveDenials.get(interactiveKey);
      if (passive && denial && denial.epoch === authorizationEpoch && Date.now() < denial.until) {
        throw denial.error;
      }
      const session = await authenticate(
        scope, account, connectionSessionId, mode, true, options?.requestPairingCode
      ).catch(error => {
        if (passive && sessionAccount === account && getAuthorizationEpoch() === authorizationEpoch &&
            (error?.status === 401 || error?.status === 403) && !isTransientUnauthorizedRead(error)) {
          passiveDenials.set(interactiveKey, { epoch: authorizationEpoch, until: Date.now() + 30_000, error });
          if (passiveDenials.size > 128) passiveDenials.delete(passiveDenials.keys().next().value!);
        }
        throw error;
      });
      passiveDenials.delete(interactiveKey);
      if (diskId) void persistScopedConnectionCache(diskId, session);
      return session;
    })();
    sessions.set(key, pending);
    const ownPending = pending;
    void pending.catch(() => {
      if (sessions.get(key) === ownPending) sessions.delete(key);
    });
  }
  const requestEpoch = getScopeEpoch();
  const readGeneration = warmChatReadInvalidation(`email:${account}`, scope.deviceId, options?.protectedChatRead?.sessionId);
  const session = await waitForScopedRequest(pending, options?.signal);
  assertAccount();
  // A bodiless DELETE stays bodiless (see makeRequest in runtime-api.ts).
  const hasBody = method !== 'GET' && method !== 'HEAD' && !(method.toUpperCase() === 'DELETE' && body == null);
  const payload = hasBody
    ? encryptRemoteSessionPayload(body ?? {}, session.aesKey, length =>
        crypto.getRandomValues(new Uint8Array(length))
      )
    : undefined;
  const employeeId =
    (body as { context?: { employeeId?: string }; employeeId?: string } | undefined)?.context?.employeeId ||
    (body as { employeeId?: string } | undefined)?.employeeId;
  if (payload && employeeId) Object.assign(payload, { employeeId });
  const nonce = crypto.randomUUID();
  const timestamp = String(Date.now());
  const headers = buildRemoteSessionHeaders({
    headers: {
      ...publicHeaders(options?.headers),
      'Content-Type': 'application/json',
      'X-Aglit-Client-Instance': session.clientInstanceId,
      ...(options?.sessionId ? { 'X-Aglit-Runtime-Session-Id': options.sessionId } : {}),
    },
    remoteSessionToken: session.token,
    signingHeaders: {
      'x-aglit-request-version': '2',
      'x-aglit-request-timestamp': timestamp,
      'x-aglit-request-nonce': nonce,
      'x-aglit-request-signature': await signRequestWithKey(
        session.signingKey,
        payload ?? {},
        nonce,
        { version: '2', timestamp, method, path, sessionToken: session.token }
      ),
    },
    payload,
  });
  assertAccount();
  let response: Response;
  try {
    response = await deviceFetch(getApiUrl(path), {
      method,
      headers,
      credentials: browserAccountServerRequestCredentials(),
      signal: options?.signal,
      cache: options?.cache,
      ...(options?.keepalive ? { keepalive: true } : {}),
      ...(hasBody ? { body: JSON.stringify(payload) } : {}),
    });
  } catch (error) {
    // Dev only: a backend flip closes the device channel under reads in flight.
    // Re-run the whole request so it is signed again with a fresh nonce.
    const devFlipDelay = isIdempotentRead(method) && !options?.signal?.aborted ? devFlipRetryDelay(transientRetry) : null;
    if (devFlipDelay === null) throw error;
    await sleepForDevFlipRetry(devFlipDelay, options?.signal);
    return requestScopedRemote<T>(scope, path, method, body, options, authRecoveryAttempted, transientRetry + 1);
  }
  assertAccount();
  const desktopRetryDelay = desktopUpdateDelay(response);
  if (desktopRetryDelay !== null) {
    if (options?.rawResponse) return response as T;
    void response.body?.cancel().catch(() => undefined);
    throw desktopUpdateError(desktopRetryDelay);
  }
  if (devFlipRetryableResponse(method, response)) {
    const devFlipDelay = devFlipRetryDelay(transientRetry);
    if (devFlipDelay !== null) {
      await response.body?.cancel().catch(() => undefined);
      await sleepForDevFlipRetry(devFlipDelay, options?.signal);
      return requestScopedRemote<T>(scope, path, method, body, options, authRecoveryAttempted, transientRetry + 1);
    }
  }
  // Data-path 502s can be a hidden device denial, so they only clear the cooldown.
  if (response.ok) noteDeviceResponse(scope.deviceId, response.status);
  // A relay or tunnel blip on a read is retried with a freshly signed request
  // (new nonce and timestamp) before it becomes an error or trips the read backoff.
  if ((method === 'GET' || method === 'HEAD') && TRANSIENT_READ_STATUSES.has(response.status) &&
      transientRetry < TRANSIENT_READ_RETRY_DELAYS_MS.length) {
    await response.body?.cancel().catch(() => undefined);
    await waitForScopedRequest(
      new Promise(resolve => setTimeout(resolve, TRANSIENT_READ_RETRY_DELAYS_MS[transientRetry])),
      options?.signal
    );
    return requestScopedRemote<T>(scope, path, method, body, options, authRecoveryAttempted, transientRetry + 1);
  }
  if (response.ok && response.status !== 204 && !response.headers.get('content-type')?.includes('json') && !response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new Error('Unencrypted remote response refused');
  }
  if (response.status === 401 && authRecoveryAttempted && pinKey && !pinnedToChat) {
    // The device connection was just repaired and this chat still refused it:
    // the chat runs on another runtime generation. Authenticate on that one.
    // A 401 means the request was not accepted, so retrying it is safe.
    chatPinnedConnections.add(pinKey);
    if (chatPinnedConnections.size > 256) chatPinnedConnections.delete(chatPinnedConnections.values().next().value!);
    await response.body?.cancel().catch(() => undefined);
    return requestScopedRemote<T>(scope, path, method, body, options, true, transientRetry);
  }
  if (response.status === 401) {
    if (sessions.get(key) === pending) {
      sessions.delete(key);
      // An expired connection is repaired below. Only a final denial revokes
      // this chat; invalidating before a successful repair remounts its transcript.
      if (authRecoveryAttempted && runtimeSessionId && !(method === 'GET' && options?.protectedChatRead))
        revokeWarmChatRead(`email:${account}`, scope.deviceId, runtimeSessionId);
    }
    if (diskId) void deleteScopedConnectionCache(diskId);
    if (!authRecoveryAttempted) {
      if (options?.signal?.aborted) {
        throw options.signal.reason ?? new DOMException('Request cancelled', 'AbortError');
      }
      await response.body?.cancel().catch(() => undefined);
      // A rejected credential means this request was not accepted. Repair it and retry
      // the same body once, preserving the caller's durable message/idempotency ID.
      return requestScopedRemote<T>(scope, path, method, body, options, true, transientRetry);
    }
  }
  // A team Viewer reads a chat but is refused a message. Drop the connection, and keep the
  // chat on screen so its composer can say "Not sent": only a refused read revokes the chat,
  // and the read that follows a failed send still does.
  const messageRefused = method === 'POST' && /\/chats\/stream\/?$/.test(pathname);
  const invalidateForbiddenConnection = () => {
    if (response.status !== 403 || !diskId) return;
    if (sessions.get(key) === pending) {
      sessions.delete(key);
      if (runtimeSessionId && !messageRefused) revokeWarmChatRead(`email:${account}`, scope.deviceId, runtimeSessionId);
    }
    void deleteScopedConnectionCache(diskId);
  };
  // A device can reject an individual PTY while the chat remains readable.
  // Only distinguish that denial after verifying the device response.
  const terminalForbidden = response.status === 403 && !options?.protectedChatRead &&
    /\/terminal\/sessions\/[^/]+\/(?:stream|resize|input)\/?$/.test(pathname);
  if (!terminalForbidden) invalidateForbiddenConnection();
  let decoded: Response;
  try {
    decoded = await decodeRemoteHttpResponse(response, {
      requestNonce: nonce,
      binaryRepresentation: options?.rawResponse ? 'body' : 'json',
      isEnvelope: isRemoteSessionEncryptedPayload,
      decrypt: envelope => { assertAccount(); return decryptRemoteSessionPayload(session.aesKey, envelope); },
    });
    if (terminalForbidden) {
      const denial = await decoded.clone().json().catch(() => null);
      if (denial?.error !== 'terminal_scope_denied') invalidateForbiddenConnection();
    }
  } catch (error) {
    if (terminalForbidden) invalidateForbiddenConnection();
    assertAccount();
    if (!canRepairRemoteChannelRead(method, error, authRecoveryAttempted)) throw error;
    if (sessions.get(key) === pending) {
      sessions.delete(key);
      if (diskId) void deleteScopedConnectionCache(diskId);
    }
    // Skip the failed cached generation; authenticate and verify this same
    // account/device again. The failed response never reaches application state.
    return requestScopedRemote<T>(scope, path, method, body, options, true, transientRetry);
  }
  assertAccount();
  if (options?.rawResponse) return decoded as T;
  const result = await decoded.json();
  assertAccount();
  if (!decoded.ok) {
    // The signed chat read was rejected after a scoped authentication repair.
    // The relay can return a channel setup error with status 401 even after repair.
    // Classify the verified response before invalidating a mounted conversation.
    const sessionRejected = decoded.status === 401 && authRecoveryAttempted && options?.protectedChatRead &&
      !isTransientUnauthorizedRead({ status: decoded.status, body: result });
    if (sessionRejected && runtimeSessionId && method === 'GET') {
      revokeWarmChatRead(`email:${account}`, scope.deviceId, runtimeSessionId);
    }
    throw Object.assign(new Error(result?.message || result?.error || `Request failed (${decoded.status})`), {
      status: decoded.status,
      body: result,
      ...(sessionRejected ? { code: SCOPED_CHAT_SESSION_REJECTED } : {}),
    });
  }
  if (method === 'POST' && /\/remote-desktop\/webrtc\/(?:connect|sessions)\/?$/.test(pathname) &&
      typeof result?.sessionId === 'string' && session.deviceId === scope.deviceId &&
      sessions.get(interactiveKey) === pending && getScopeEpoch() === requestEpoch) {
    const generation = desktopAdmissions.get(pending) ?? ++nextAdmission;
    desktopAdmissions.set(pending, generation);
    desktopAdmissions.set(result, generation);
  }
  if (method === 'POST' && result?.success !== false &&
      (pathname === '/chats/init' || pathname === buildRuntimeApiPath(RuntimeApiEndpoint.INIT_SESSION, {}, 'remote'))) {
    rememberDelegatedChat(response.headers, scope.deviceId, result?.sessionId);
  }
  const chatRead = options?.protectedChatRead;
  const conversation = (result?.conversation ?? result?.chat) as SessionConversation | undefined;
  const exactChatPath = chatRead && new URL(path, window.location.origin).pathname ===
    new URL(buildRuntimeApiPath(RuntimeApiEndpoint.GET_CHAT, { sessionId: chatRead.sessionId }, 'remote'), window.location.origin).pathname;
  // A team hand-off read returns the later hop's chat, held on another computer.
  const relayed = chatRead?.handoffTarget;
  if (method === 'GET' && exactChatPath && chatRead && result?.success !== false && conversation &&
      conversation.id === (relayed?.sessionId ?? chatRead.sessionId) &&
      (relayed ? conversation.employeeId === relayed.employeeId
        : !chatRead.employeeId || conversation.employeeId === chatRead.employeeId)) {
    rememberWarmChatRead(account, relayed?.deviceId ?? scope.deviceId, conversation, () =>
      sessions.get(key) === pending && sessionAccount === account &&
      getRemoteUserEmail()?.trim().toLowerCase() === account &&
      getScopeEpoch() === requestEpoch &&
      warmChatReadInvalidation(`email:${account}`, scope.deviceId, chatRead.sessionId) === readGeneration
    );
  } else if (chatRead) {
    revokeWarmChatRead(`email:${account}`, relayed?.deviceId ?? scope.deviceId, relayed?.sessionId ?? chatRead.sessionId);
  }
  return result as T;

}

type ScopedRequestOptions = NonNullable<Parameters<typeof requestScopedRemote>[4]>;
const requestScopedRemoteJson = <T>(
  scope: Scope,
  path: string,
  method: string,
  body: unknown,
  options?: ScopedRequestOptions
): Promise<T> => {
  ({ method, path, body } = privateAssetRequest(method, path, body));
  const finiteRead = (!options?.rawResponse && (method === 'GET' || method === 'HEAD')) ||
    path.split('?')[0].endsWith('/assets/read');
  const timeoutMs = options?.timeoutMs ?? (finiteRead ? 12_000 : undefined);
  const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  const signal = options?.signal && timeout
    ? AbortSignal.any([options.signal, timeout])
    : options?.signal ?? timeout;
  const deviceKey = JSON.stringify([getRemoteUserEmail(), scope.deviceId]);
  const readKey = JSON.stringify([deviceKey, options?.sessionId ?? null]);
  const operation = () => requestScopedRemote<T>(scope, path, method, body, { ...options, signal });
  // The device channel multiplexes reads on one socket; no per-connection queue is needed.
  return waitForScopedRequest(
    finiteRead ? withRemoteReadBackoff(readKey, operation) : operation(),
    signal
  );
};

/** Authenticate and decrypt media with the target device's credentials, never the open page's. */
const requestScopedRemoteRaw = (
  scope: Scope,
  path: string,
  options?: ScopedRequestOptions & { method?: string; body?: unknown }
): Promise<Response> => {
  const { method = 'GET', body, ...requestOptions } = options ?? {};
  return requestScopedRemoteJson<Response>(scope, path, method, body, {
    ...requestOptions,
    rawResponse: true,
  });
};

async function rememberVerifiedTeamConnection(account: string, session: Session): Promise<void> {
  if (getRemoteUserEmail()?.trim().toLowerCase() !== account ||
      session.identityScope !== JSON.stringify([account, session.deviceId]))
    throw Error('Remote approval account changed.');
  if (sessionAccount !== account) {
    sessions.clear();
    passiveDenials.clear();
    chatPinnedConnections.clear();
    if (sessionAccount !== null) clearWarmChatReads();
    sessionAccount = account;
  }
  const id = connectionCacheId(account, session.deviceId);
  await persistScopedConnectionCache(id, session);
  if (getRemoteUserEmail()?.trim().toLowerCase() !== account)
    throw Error('Remote approval account changed.');
  sessions.set(JSON.stringify([session.deviceId, null]), Promise.resolve(session));
}
// A team computer that asks for no code accepts the key this browser already uses. Enroll it
// in the background, so a computer never looks unpaired only because it was not opened here.
// It never prompts: a computer that wants a code answers the policy probe and is left alone.
const backgroundPairings = new Map<string, Promise<boolean>>();
function pairWithoutCode(deviceId: string): Promise<boolean> {
  const account = getRemoteUserEmail()?.trim().toLowerCase();
  if (!account || isNativeRemoteSessionContext()) return Promise.resolve(false);
  const id = JSON.stringify([account, deviceId]);
  let pending = backgroundPairings.get(id);
  if (!pending) {
    pending = authenticate({ deviceId }, account, undefined, 'interactive', true, null)
      .then(session => rememberVerifiedTeamConnection(account, session))
      .then(() => true, error => {
        const failure = error as { status?: number; code?: string; message?: string } | null;
        console.warn('[ScopedRemote] background pairing did not complete', {
          deviceId, status: failure?.status, code: failure?.code, reason: failure?.message });
        // A computer that was restarting can be asked again later.
        setTimeout(() => { if (backgroundPairings.get(id) === pending) backgroundPairings.delete(id); }, 60_000);
        return false;
      });
    backgroundPairings.set(id, pending);
  }
  return pending;
}
return { desktopConnectionGeneration, getTeamApprovalKeys, pairWithoutCode, rememberVerifiedTeamConnection, requestScopedRemoteJson, requestScopedRemoteRaw };
}

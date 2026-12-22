import { devicePairingConfirmation, type DevicePairingRequest } from '@aglit-ai/crypto/remote-device-pairing';
import { teamEnrollmentHash, type TeamEnrollmentProposal, type RemoteClientEnrollment,
  type RemoteClientEnrollmentRequest } from '@aglit-ai/crypto/remote-client-enrollment';
import { approvedEnrollmentTeam, rememberTeamApproval, verifyTeamActivation, activateEnrollmentTeam } from '../services/remote/team-enrollment-state';
import { rememberNativeMemoryClientEnrollment, recordNativeMemoryEnrollmentRefresh } from '../services/remote/native-memory-client-enrollment';
import { issueClientEnrollment, refreshClientEnrollmentRoster, verifyEnrollmentRequest, type EnrollmentTeam } from '../services/remote/remote-client-enrollment';
import { currentEnrollmentTeam } from '../services/remote/team-enrollment-trust';
import { personalDeviceEnrollmentTeam } from '../services/remote/personal-device-enrollment';
import { EnrollmentRosterCoolingDown, EnrollmentRosterRestoreGate } from '../services/remote/enrollment-roster-restore-gate';
import { desktopTeamExtension, TEAM_UNAVAILABLE_MESSAGE } from '../edition';
import { broadcastClientKeyRevocation } from '../services/remote/device-trust-revocation';
import { Response } from 'express';
import { createHash } from 'node:crypto';
import { checkTeamEmailAccess } from '../services/auth/team-email-access';
import { container } from 'tsyringe';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import type {
  RemoteAccessChatConfig,
  PublicChatAuthMode,
} from '../services/remote/remote-access-service';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import {
  RemoteSessionService,
  RemoteClientEnrollmentRevokedError,
  REMOTE_SESSION_COOKIE,
} from '../services/remote/remote-session-service';
import { RemoteAccessAssetsServer } from './remote-access-assets-server';
import { createDesktopPublicApiClient } from '../utils/public-api-client';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { SystemSettingsService } from '../services/system-settings-service';
import type { EmployeeManagementService } from '../services/agent/employee-management-service';

const EMAIL_CANDIDATE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_EXACT_PATTERN_RE = EMAIL_CANDIDATE_RE;
const EMAIL_DOMAIN_WILDCARD_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
/** First 16 hex of SHA-256 over the presented public signing key (base64 SPKI DER). */
const presentedKeyFingerprint = (key: unknown): string | undefined => {
  if (typeof key !== 'string' || !key || key.length > 4096) return undefined;
  return createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 16);
};
/** Keys this computer refused as revoked. Peers on older builds re-present a refused
 * key many times a second; answering those from memory keeps the main process
 * responsive. This only skips work before a refusal; it never admits a key. */
const REVOKED_KEY_TTL_MS = 10 * 60 * 1000;
const revokedEnrollmentKeys = new Map<string, { until: number; suppressed: number; loggedAt: number }>();
const restoreRosterGates = new WeakMap<FileStorageManager, { deviceId: string; gate: EnrollmentRosterRestoreGate<EnrollmentTeam | null> }>();
export function rememberRevokedEnrollmentKey(fingerprint: string | undefined, now = Date.now()): void {
  if (!fingerprint) return;
  if (revokedEnrollmentKeys.size >= 256) revokedEnrollmentKeys.delete(revokedEnrollmentKeys.keys().next().value!);
  const current = revokedEnrollmentKeys.get(fingerprint);
  revokedEnrollmentKeys.set(fingerprint, { until: now + REVOKED_KEY_TTL_MS,
    suppressed: current?.suppressed ?? 0, loggedAt: current?.loggedAt ?? now });
}
/** Returns the suppressed count to log (once per TTL), null to stay quiet, or undefined when not refused. */
export function checkRevokedEnrollmentKey(fingerprint: string | undefined, now = Date.now()): number | null | undefined {
  const entry = fingerprint ? revokedEnrollmentKeys.get(fingerprint) : undefined;
  if (!entry) return undefined;
  if (entry.until <= now) { revokedEnrollmentKeys.delete(fingerprint!); return undefined; }
  entry.suppressed += 1;
  if (now - entry.loggedAt < REVOKED_KEY_TTL_MS) return null;
  const count = entry.suppressed; entry.suppressed = 0; entry.loggedAt = now;
  return count;
}
/** Closed codes for enrollment refusals; exception text never reaches the log. */
const ENROLLMENT_DENIAL_CAUSES: Record<string, string> = {
  'Enrollment scope denied': 'scope',
  'Enrollment destination mismatch': 'destination_mismatch',
  'Enrollment roster unavailable': 'roster_unavailable',
  'Fresh team roster unavailable': 'roster_unavailable',
  'Model account owner sign-in required': 'host_account_sign_in_required',
  'Team enrollment identity unavailable': 'own_identity_not_in_roster',
  'Enrollment team changed': 'team_changed',
  'Enrollment issuer is not locally trusted': 'issuer_not_in_roster',
  'Enrollment grant does not include this computer': 'computer_not_in_grant',
  'Device enrollment verification failed': 'grant_invalid',
  'Enrollment destination changed': 'computer_key_changed',
  'Invalid enrollment signing key': 'signing_key_invalid',
  'Enrollment possession proof failed': 'possession_proof_failed',
  'Invalid enrollment request': 'request_invalid',
  'Native enrollment account changed': 'account_changed',
  'Enrollment client keys changed': 'client_keys_changed',
  'Enrollment account denied': 'account_denied',
  'Enrollment session unavailable': 'session_unavailable',
};
/** Closed code for a refusal: a known cause, a timeout, or the error class name (never its text). */
function enrollmentDenialCause(error: unknown): string {
  if (!(error instanceof Error)) return 'other';
  const known = ENROLLMENT_DENIAL_CAUSES[error.message];
  if (known) return known;
  if (error.name === 'TimeoutError' || error.name === 'AbortError' ||
      (error as { code?: unknown }).code === 'ETIMEDOUT') return 'timeout';
  // Subclasses that never set `name` still report 'Error'; their constructor names the class.
  const name = error.name !== 'Error' ? error.name : error.constructor?.name ?? '';
  return /^[A-Za-z]\w{0,39}$/.test(name) && name !== 'Error' ? 'other:' + name : 'other';
}

export const PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE = 'aglit_public_chat_session';
export const PUBLIC_API_REMOTE_AUTH_SESSION_HEADER = 'x-aglit-public-chat-session';
export const PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM = 'sessionId';
import { PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER } from '../utils/remote-auth-headers';
import { readSignedClientLocation } from '../utils/remote-client-location';
import { withTailnetRequester } from '../utils/tailnet-requester';
export { PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER } from '../utils/remote-auth-headers';
const REMOTE_ACCESS_API_PREFIX = '/remote-access/api';
export const AUTH_ROUTE = '/auth';
const AUTH_BOOTSTRAP_ROUTE = '/auth/bootstrap';
const LOGIN_LINK_QUERY_PARAM = 'loginToken';
const HEADER_CLIENT_INSTANCE = 'x-aglit-client-instance';
const HEADER_DEVICE_LABEL = 'x-aglit-device-label';
const HEADER_REMOTE_SESSION = 'x-aglit-remote-session';
const HEADER_BOOTSTRAP_VERSION = 'x-aglit-bootstrap-version';
const HEADER_BOOTSTRAP_NONCE = 'x-aglit-bootstrap-nonce';
const REMOTE_BOOTSTRAP_PROTOCOL = 'aglit-remote-bootstrap-v2';
const readRemoteBootstrapNonce = (req: RemoteAccessRequest): string | null => {
  const version = req.headers[HEADER_BOOTSTRAP_VERSION];
  const nonce = req.headers[HEADER_BOOTSTRAP_NONCE];
  if (version !== '2' || typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) return null;
  const bytes = Buffer.from(nonce, 'base64url');
  return bytes.length === 32 && bytes.toString('base64url') === nonce ? nonce : null;
};
const shouldLogRemoteAccessInfo = (): boolean => process.env.AGLIT_REMOTE_ACCESS_INFO_LOGS === '1';

const logRemoteAccessInfo = (...args: Parameters<typeof console.log>): void => {
  if (shouldLogRemoteAccessInfo()) {
    console.log(...args);
  }
};

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> => {
  let timeout: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>(resolve => {
        timeout = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
};

const getRemoteAccessService = () => container.resolve<RemoteAccessService>('RemoteAccessService');
const getRemoteSessionService = () => container.resolve(RemoteSessionService);
const getSystemSettingsService = () => container.resolve(SystemSettingsService);
const getStorageManager = (): FileStorageManager => {
  try {
    return container.resolve<FileStorageManager>('FileStorageManager');
  } catch {
    return container.resolve<FileStorageManager>('StorageManager');
  }
};

const maskRemoteAuthEmailForLog = (email: string | null | undefined): string | null => {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalized) {
    return null;
  }
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0) {
    return `${normalized.slice(0, 2)}***`;
  }
  return `${normalized.slice(0, Math.min(2, atIndex))}***${normalized.slice(atIndex)}`;
};

const resolveDeviceAuthEmployeeId = async (req: RemoteAccessRequest): Promise<string | null> => {
  const deviceId = extractExpectedDeviceId(req);
  if (deviceId) {
    const installed = await container.resolve<EmployeeManagementService>('EmployeeManagementService').getInstalledEmployeeScope(deviceId);
    if (!installed) return null;
    req.employeeId = installed.employeeId;
    return installed.employeeId;
  }
  return typeof req.employeeId === 'string' ? req.employeeId.trim() || null : null;
};

interface ResolvedSession {
  authMode: PublicChatAuthMode | null;
  authenticatedEmail: string | null;
  sessionId: string | null;
  deviceId?: string | null;
}

interface ResolvedPublicEmailAccess {
  authMode: PublicChatAuthMode;
  allowedEmailPatterns: string[];
  
}

type RemoteResolvedContextPayload = {
  authenticatedEmail?: string;
  
  deviceId?: string;
  resolvedEmployeeId?: string;
  resolvedAgentName?: string;
  resolvedAgentShortDescription?: string;
  resolvedAgentExamplePhrases?: string[];
  slug?: string;
  displayName?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: unknown;
  runtimeConfig?: Record<string, unknown>;
};

export interface PublicAuthRequestBody {
  email?: string;
  code?: string;
  requestCode?: boolean;
  challengeId?: string;
  pairing?: DevicePairingRequest;
  enrollment?: RemoteClientEnrollmentRequest;
  resume?: { sessionToken: string; nonce: string; timestamp: string; signature: string };
  teamEnrollment?: TeamEnrollmentProposal;
  teamApprovals?: RemoteClientEnrollment[];
  deviceId?: string;
  clientInstanceId?: string;
  deviceLabel?: string;
  signingPublicKey?: string;
  signingKeyAlgorithm?: 'Ed25519' | 'RSA-SHA256';
  encryptionPublicKey?: string;
  encryptionKeyAlgorithm?: 'ECDH-P256';
}

export interface PublicRouteAuthResult {
  authMode: PublicChatAuthMode;
  authenticatedEmail: string | null;
  sessionId: string | null;
}

export interface PublicRouteResolvedAuthState extends PublicRouteAuthResult {
  authenticated: boolean;
  /** Always false: API-key access is retired. Kept for API compatibility. */
  requiresApiKey: boolean;
  requiresEmail: boolean;
}

const sanitizeHeaderValue = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
  }
  return null;
};

const getClientInstanceId = (
  req: RemoteAccessRequest,
  body?: PublicAuthRequestBody
): string | null => {
  const header = sanitizeHeaderValue(req.headers?.[HEADER_CLIENT_INSTANCE]);
  if (header) {
    return header;
  }
  const bodyValue = typeof body?.clientInstanceId === 'string' ? body.clientInstanceId.trim() : '';
  if (bodyValue) {
    return bodyValue;
  }
  const queryValue =
    typeof req.query?.clientInstanceId === 'string' ? req.query.clientInstanceId.trim() : '';
  return queryValue.length > 0 ? queryValue : null;
};

const getRemoteSessionToken = (req: RemoteAccessRequest): string | null => {
  const headerToken = sanitizeHeaderValue(req.headers?.[HEADER_REMOTE_SESSION]);
  if (headerToken) {
    return headerToken;
  }
  const cookies = (req as RemoteAccessRequest & { cookies?: Record<string, unknown> }).cookies;
  const cookieToken =
    typeof cookies?.[REMOTE_SESSION_COOKIE] === 'string'
      ? (cookies[REMOTE_SESSION_COOKIE] as string).trim()
      : null;
  return cookieToken && cookieToken.length > 0 ? cookieToken : null;
};

const getClientIpAddress = (req: RemoteAccessRequest): string | undefined => {
  const edgeIp = sanitizeHeaderValue(req.headers?.['cf-connecting-ip']);
  const firstEdgeIp = edgeIp?.split(',')[0]?.trim();
  if (firstEdgeIp) return firstEdgeIp;
  if (typeof req.ip === 'string' && req.ip.trim().length > 0) {
    return req.ip.trim();
  }
  const socketAddress = req.socket?.remoteAddress;
  return typeof socketAddress === 'string' && socketAddress.trim().length > 0
    ? socketAddress.trim()
    : undefined;
};

const getRemoteDeviceLabel = (
  req: RemoteAccessRequest,
  body?: PublicAuthRequestBody
): string | null => {
  const header = sanitizeHeaderValue(req.headers?.[HEADER_DEVICE_LABEL]);
  if (header) {
    return header;
  }
  const bodyValue = typeof body?.deviceLabel === 'string' ? body.deviceLabel.trim() : '';
  return bodyValue.length > 0 ? bodyValue : null;
};

const normalizeSurfaceRoutePath = (value: string | null | undefined): string => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return '/';
  }
  const [withoutQuery] = trimmed.split('?');
  const [withoutHash] = (withoutQuery ?? trimmed).split('#');
  const normalized = withoutHash.startsWith('/') ? withoutHash : `/${withoutHash}`;
  return normalized || '/';
};

export const isRemoteAccessAuthPath = (value: string | null | undefined): boolean => {
  const normalized = normalizeSurfaceRoutePath(value);
  return normalized === AUTH_ROUTE || normalized === AUTH_BOOTSTRAP_ROUTE;
};

const REMOTE_ACCESS_AGENT_OPTIONAL_PATHS = new Set([
  '/agents',
  '/chats',
  '/chats/active',
  '/system/cli-auth-status',
  '/system/settings',
  '/system/user-settings',
  '/system/user-settings/setup-status',
  AUTH_ROUTE,
  AUTH_BOOTSTRAP_ROUTE,
  '/auth/session',
]);

export const isRemoteAccessAgentOptionalPath = (value: string | null | undefined): boolean =>
  REMOTE_ACCESS_AGENT_OPTIONAL_PATHS.has(normalizeSurfaceRoutePath(value)) ||
  /^\/(?:pipelines|models)(?:\/|$)/.test(normalizeSurfaceRoutePath(value));

const isDeviceRemoteAuthRequest = (
  req: RemoteAccessRequest,
  body?: PublicAuthRequestBody | null
): boolean => {
  const expectedDeviceId = extractExpectedDeviceId(req, body ?? null);
  if (expectedDeviceId) {
    return typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX);
  }
  return typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX);
};

const buildRemoteSessionAuthSuccessPayload = (
  session: {
    sessionId: string;
    signingPublicKey?: string | null;
    encryptionPublicKey?: string | null;
    encryptionServerPublicKey?: string | null;
  },
  sessionToken: string | null,
  ownerSession?: {
    sessionId: string;
    ownerToken: string;
  } | null
) => ({
  authenticated: true,
  requiresTwoFactor: false,
  sessionId: session.sessionId,
  ...(sessionToken ? { sessionToken } : {}),
  ...(ownerSession
    ? {
        sessionOwnerSessionId: ownerSession.sessionId,
        sessionOwnerToken: ownerSession.ownerToken,
      }
    : {}),
  ...(session.encryptionServerPublicKey
    ? { serverEncryptionPublicKey: session.encryptionServerPublicKey }
    : {}),
  ...(session.encryptionPublicKey
    ? { clientEncryptionPublicKey: session.encryptionPublicKey }
    : {}),
  signingKeyRegistered: Boolean(session.signingPublicKey),
  encryptionKeyRegistered: Boolean(session.encryptionPublicKey),
});

const publicRemoteChallenge = (challenge: {
  challengeId: string; deviceLabel: string; userAgentSummary?: string | null;
  createdAt: string; expiresAt: string; issuerDeviceId?: unknown;
}, issuerDeviceId: unknown = challenge.issuerDeviceId) => ({
  challengeId: challenge.challengeId,
  deviceLabel: challenge.deviceLabel,
  userAgentSummary: challenge.userAgentSummary ?? null,
  createdAt: challenge.createdAt,
  expiresAt: challenge.expiresAt,
  // Discovery hint only: clients must authorize this inventory entry and prove
  // its exact identity through pairing before selecting it.
  ...(typeof issuerDeviceId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(issuerDeviceId)
    ? { issuerDeviceId } : {}),
});

const publicRemoteAuthMetadata = (body: Record<string, unknown>): Record<string, unknown> => {
  const result: Record<string, unknown> = { authenticated: false };
  for (const key of ['viewerAuthorized', 'requiresKeyEnrollment', 'requiresTwoFactor',
    'requiresApiKey', 'requiresEmail', 'enrollmentRevoked']) {
    if (typeof body[key] === 'boolean') result[key] = body[key];
  }
  if (body.authMode === 'email') result.authMode = 'email';
  for (const key of ['reason', 'message', 'error']) {
    if (typeof body[key] === 'string') result[key] = body[key];
  }
  const challenge = body.challenge as Record<string, unknown> | undefined;
  if (challenge && typeof challenge.challengeId === 'string' &&
      typeof challenge.deviceLabel === 'string' &&
      typeof challenge.createdAt === 'string' && typeof challenge.expiresAt === 'string') {
    result.challenge = publicRemoteChallenge(challenge as {
      challengeId: string; deviceLabel: string; userAgentSummary?: string | null;
      createdAt: string; expiresAt: string; issuerDeviceId?: unknown;
    });
  }
  const pairing = body.pairing as Record<string, unknown> | undefined;
  if (pairing?.version === 1 && typeof pairing.exchangeId === 'string' &&
      typeof pairing.message === 'string') {
    result.pairing = { version: 1, exchangeId: pairing.exchangeId, message: pairing.message };
  }
  return result;
};

const buildDeviceRemoteSessionBootstrapPayload = (
  session: {
    sessionId: string;
    signingPublicKey?: string | null;
    encryptionPublicKey?: string | null;
    encryptionServerPublicKey?: string | null;
  },
  sessionToken: string | null
) => {
  const payload = buildRemoteSessionAuthSuccessPayload(session, sessionToken);
  return {
    remoteSessionId: payload.sessionId,
    ...(payload.sessionToken ? { sessionToken: payload.sessionToken } : {}),
    ...(payload.serverEncryptionPublicKey
      ? { serverEncryptionPublicKey: payload.serverEncryptionPublicKey }
      : {}),
    signingKeyRegistered: payload.signingKeyRegistered,
    encryptionKeyRegistered: payload.encryptionKeyRegistered,
  };
};

const buildRemoteResolvedContextPayload = async ({ authenticatedEmail, deviceId, resolvedEmployeeId }: {
  authenticatedEmail?: string | null; deviceId?: string | null; resolvedEmployeeId?: string | null;
}): Promise<RemoteResolvedContextPayload> => {
  const payload: RemoteResolvedContextPayload = {};
  if (authenticatedEmail?.trim()) payload.authenticatedEmail = authenticatedEmail.trim().toLowerCase();
  if (deviceId?.trim()) payload.deviceId = deviceId.trim();
  if (resolvedEmployeeId?.trim()) {
    payload.resolvedEmployeeId = resolvedEmployeeId.trim();
    const employee = await container.resolve<EmployeeManagementService>('EmployeeManagementService').getAgent(payload.resolvedEmployeeId, {skipProviderHydration:true});
    if (employee) {
      payload.resolvedAgentName = employee.name;
      payload.resolvedAgentShortDescription = employee.shortDescription;
      payload.resolvedAgentExamplePhrases = Array.isArray(employee.examplePhrases) ? employee.examplePhrases.flatMap(entry => {
        const phrase = typeof entry === 'string' ? entry : entry?.phrase;
        return typeof phrase === 'string' && phrase.trim() ? [phrase] : [];
      }) : undefined;
    }
  }
  return payload;
};



const resolveDeviceRemoteSessionBootstrap = async (
  req: RemoteAccessRequest,
  res: Response,
  userEmail: string,
  body?: PublicAuthRequestBody,
  options: { createIfMissing?: boolean; forceNewSession?: boolean } = {}
): Promise<{
  remoteSessionId: string;
  sessionToken?: string;
  serverEncryptionPublicKey?: string;
  signingKeyRegistered: boolean;
  encryptionKeyRegistered: boolean;
} | null> => {
  if (!(await getSystemSettingsService().isAnywhereAccessEnabled()))
    throw new Error('Anywhere Access is disabled.');
  const normalizedEmail = userEmail.trim().toLowerCase();
  if (!normalizedEmail) {
    return null;
  }

  const startedAt = Date.now();
  const remoteSessionService = getRemoteSessionService();
  const userAgent = req.get('user-agent') ?? undefined;
  const clientInstanceId = getClientInstanceId(req, body);
  const clientIp = getClientIpAddress(req);
  const existingToken = getRemoteSessionToken(req);
  const shouldForceNewSession = options.forceNewSession === true;
  const encryptionPublicKey =
    typeof body?.encryptionPublicKey === 'string' ? body.encryptionPublicKey.trim() : '';
  const hasFreshEncryptionBootstrap = encryptionPublicKey.length > 0;
  const logContext = {
    path: req.originalUrl,
    email: maskRemoteAuthEmailForLog(normalizedEmail),
    clientInstanceId,
    hasExistingToken: Boolean(existingToken),
    forceNewSession: shouldForceNewSession,
    createIfMissing: options.createIfMissing === true,
    hasSigningPublicKey:
      typeof body?.signingPublicKey === 'string' && body.signingPublicKey.trim().length > 0,
    hasEncryptionPublicKey: Boolean(encryptionPublicKey),
  };
  logRemoteAccessInfo('[RemoteAccessAuth] remote-session-bootstrap:start', logContext);

  if (!shouldForceNewSession && existingToken && !hasFreshEncryptionBootstrap) {
    const tokenResult = await remoteSessionService.validateSessionToken({
      userEmail: normalizedEmail,
      sessionToken: existingToken,
      userAgent,
      ipAddress: clientIp,
    });
    if (tokenResult.session) {
      logRemoteAccessInfo('[RemoteAccessAuth] remote-session-bootstrap:existing-token', {
        ...logContext,
        remoteSessionId: tokenResult.session.sessionId,
        elapsedMs: Date.now() - startedAt,
      });
      return buildDeviceRemoteSessionBootstrapPayload(tokenResult.session, existingToken);
    }
  }
  if (!shouldForceNewSession && existingToken && hasFreshEncryptionBootstrap) {
    logRemoteAccessInfo(
      '[RemoteAccessAuth] remote-session-bootstrap:skip-existing-token-for-key-bootstrap',
      {
        ...logContext,
        reason: 'fresh_encryption_public_key',
      }
    );
  }

  if (!shouldForceNewSession && !hasFreshEncryptionBootstrap) {
    const deviceResult = await remoteSessionService.findActiveSessionForDevice({
      userEmail: normalizedEmail,
      userAgent,
      clientInstanceId,
      ipAddress: clientIp,
    });
    if (deviceResult.session) {
      const rotatedToken = await remoteSessionService.rotateSessionToken(
        deviceResult.session.sessionId
      );
      logRemoteAccessInfo('[RemoteAccessAuth] remote-session-bootstrap:device-session', {
        ...logContext,
        remoteSessionId: deviceResult.session.sessionId,
        rotatedToken: Boolean(rotatedToken),
        elapsedMs: Date.now() - startedAt,
      });
      return buildDeviceRemoteSessionBootstrapPayload(deviceResult.session, rotatedToken);
    }
  }
  if (!shouldForceNewSession && hasFreshEncryptionBootstrap) {
    logRemoteAccessInfo('[RemoteAccessAuth] remote-session-bootstrap:mint-for-key-bootstrap', {
      ...logContext,
      reason: 'fresh_encryption_public_key',
    });
  }

  if (!options.createIfMissing) {
    return null;
  }

  if (!encryptionPublicKey) {
    throw new Error('Encryption public key is required.');
  }

  // The mandatory destination code must be verified before enrolling new keys.
  const twoFactorRequired = await getSystemSettingsService().isAnywhereAccessTwoFactorRequired();
  const codeInBody = typeof body?.code === 'string' ? body.code.trim() : '';
  const challengeIdInBody = typeof body?.challengeId === 'string' ? body.challengeId.trim() : '';
  if (twoFactorRequired && !(challengeIdInBody && codeInBody)) {
    logRemoteAccessInfo(
      '[RemoteAccessAuth] remote-session-bootstrap:2fa-required-before-key-exchange',
      {
        ...logContext,
      }
    );
    // Defer key exchange. Do not call create with encryption keys.
    // The outer auth flow should have presented a challenge; client submits code first.
    // Return null so caller knows no bootstrap keys yet (will surface requiresTwoFactor in response).
    return null;
  }

  if (!twoFactorRequired && !challengeIdInBody && !codeInBody) {
    
    if (getTrustedOAuthEmail(req)!==normalizedEmail || !body?.signingPublicKey ||
        !['Ed25519','RSA-SHA256'].includes(body.signingKeyAlgorithm ?? '') ||
        !(await getSystemSettingsService().isAnywhereAccessEnabled()) ||
        !(await isCurrentEmailAllowed(req,normalizedEmail,normalizeAllowedEmailPatterns({allowedEmailPatterns:[]}))))
      throw Error('Current authorized account and signing key required');
    const result=await remoteSessionService.createSessionForEnrolledDevice({userEmail:normalizedEmail,
      deviceFingerprint:remoteSessionService.computeDeviceFingerprint(normalizedEmail,userAgent,clientInstanceId),
      deviceLabel:getRemoteDeviceLabel(req,body),userAgent,ipAddress:clientIp,signingPublicKey:body.signingPublicKey,
      signingKeyAlgorithm:body.signingKeyAlgorithm,encryptionPublicKey,encryptionKeyAlgorithm:'ECDH-P256'},Date.now());
    if(!result.success||!result.session||!result.sessionToken)throw Error('Team key enrollment denied');
    return {...buildDeviceRemoteSessionBootstrapPayload(result.session,result.sessionToken),serverEncryptionPublicKey:result.serverEncryptionPublicKey ?? undefined};
  }

  const result = await remoteSessionService.verifyChallenge({
    challengeId: challengeIdInBody,
    code: codeInBody,
    userEmail: normalizedEmail,
    userAgent,
    ipAddress: clientIp,
    signingPublicKey:
      typeof body?.signingPublicKey === 'string' ? body.signingPublicKey.trim() : null,
    signingKeyAlgorithm: body?.signingKeyAlgorithm ?? null,
    encryptionPublicKey,
    encryptionKeyAlgorithm: body?.encryptionKeyAlgorithm ?? null,
  });

  if (!result.success || !result.session || !result.sessionToken) {
    console.warn('[RemoteAccessAuth] remote-session-bootstrap:create-failed', {
      ...logContext,
      reason: result.reason ?? null,
      message: result.message ?? null,
      elapsedMs: Date.now() - startedAt,
    });
    throw new Error(result.message ?? 'Failed to create remote session.');
  }

  logRemoteAccessInfo('[RemoteAccessAuth] remote-session-bootstrap:created', {
    ...logContext,
    remoteSessionId: result.session.sessionId,
    signingKeyRegistered: result.signingKeyRegistered === true,
    encryptionKeyRegistered: result.encryptionKeyRegistered === true,
    elapsedMs: Date.now() - startedAt,
  });
  return {
    ...buildDeviceRemoteSessionBootstrapPayload(result.session, result.sessionToken),
    ...(result.serverEncryptionPublicKey
      ? { serverEncryptionPublicKey: result.serverEncryptionPublicKey }
      : {}),
    signingKeyRegistered: result.signingKeyRegistered === true,
    encryptionKeyRegistered: result.encryptionKeyRegistered === true,
  };
};

const teamEmailChecks = new WeakMap<RemoteAccessRequest, Map<string, Promise<boolean>>>();
async function isCurrentEmailAllowed(
  req: RemoteAccessRequest,
  email: string | null | undefined,
  patterns: string[]
): Promise<boolean> {
  if (!email) return false;
  const deviceId = await getRemoteAccessService().getRegisteredDeviceId();
  if (!deviceId) return isAllowedEmailForPatterns(email, patterns);
  const normalizedEmail = email.trim().toLowerCase();
  if (getAuthenticatedRemoteChannel(req)?.kind === 'viewer' &&
      extractExpectedDeviceId(req, null) === deviceId && patterns.length === 0 &&
      getTrustedOAuthEmail(req) === normalizedEmail &&
      req.remoteSession?.userEmail.trim().toLowerCase() === normalizedEmail) {
    // The admitted personal viewer already passed device-key/session validation.
    // Reading that established channel does not need company membership metadata.
    return true;
  }
  let checks = teamEmailChecks.get(req);
  if (!checks) {
    checks = new Map();
    teamEmailChecks.set(req, checks);
  }
  const normalized = email.trim().toLowerCase();
  let check = checks.get(normalized);
  if (!check) {
    check = checkTeamEmailAccess(getStorageManager(), normalized);
    checks.set(normalized, check);
  }
  return check;
}

/** Another person can only sign in here with the team edition, which ends sessions after a removal. */
const requireTeamExtension = () => {
  const extension = desktopTeamExtension();
  if (!extension) throw new Error(TEAM_UNAVAILABLE_MESSAGE);
  return extension;
};

const handleDeviceRemoteRouteAuthState = async (
  req: RemoteAccessRequest,
  res: Response
): Promise<boolean> => {
  if (!isDeviceRemoteAuthRequest(req)) {
    return false;
  }

  // Retired clients polling the bootstrap URL get one metadata-free response.
  // Token validity is deliberately not checked, and no challenge or cookie is issued.
  const shouldResetChallenge =
    req.query?.resetChallenge === '1' ||
    sanitizeHeaderValue(req.headers?.['x-aglit-force-challenge-reset']) === '1';
  const requirePairing = req.query?.pairDevice === '1';
  if (!shouldResetChallenge && !requirePairing && getRemoteSessionToken(req)) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(409).json({ authenticated: false, reason: 'encrypted_session_required' });
    return true;
  }

  const trustedOAuthEmail = getTrustedOAuthEmail(req);
  if (!trustedOAuthEmail) {
    res.status(401).json({
      authenticated: false,
      requiresTwoFactor: false,
      message: 'Authentication required',
    });
    return true;
  }

  const remoteSessionService = getRemoteSessionService();
  const userAgent = req.get('user-agent') ?? undefined;
  const clientInstanceId = getClientInstanceId(req);
  const clientIp = getClientIpAddress(req);
  
  const allowedEmailPatterns = normalizeAllowedEmailPatterns({
    allowedEmailPatterns: [],
  });
  if (!(await isCurrentEmailAllowed(req, trustedOAuthEmail, allowedEmailPatterns))) {
    const allowedDomain = getSingleAllowedEmailDomain(allowedEmailPatterns);
    res.status(403).json({
      authenticated: false,
      requiresTwoFactor: false,
      requiresEmail: true,
      error: 'email_not_allowed',
      message: allowedDomain
        ? `Use your @${allowedDomain} email to access this workspace.`
        : 'This email is not allowed for this workspace.',
    });
    return true;
  }
  const expectedDeviceId = extractExpectedDeviceId(req, null);
  const resolvedEmployeeId = await resolveDeviceAuthEmployeeId(req);
  if (requirePairing && (req.remoteUser?.email?.trim().toLowerCase() !== trustedOAuthEmail ||
      !(await getSystemSettingsService().isAnywhereAccessEnabled()))) {
    res.status(403).json({ authenticated: false, error: 'device_pairing_scope_denied' });
    return true;
  }

  // pairDevice asks for a code only when this computer requires 2FA. With team 2FA off
  // the browser enrolls its keys without a code (identity is still proven on POST).
  const twoFactorRequired = await getSystemSettingsService().isAnywhereAccessTwoFactorRequired();
  if (!twoFactorRequired) {
    res.json({
      authenticated: false,
      viewerAuthorized: true,
      requiresKeyEnrollment: true,
      reason: 'key_enrollment_required',
      authMode: 'email',
      requiresApiKey: false,
      requiresEmail: false,
      requiresTwoFactor: false,
    });
    return true;
  }

  // An auth probe is not a request to show a code on the computer. Existing
  // clients may still be restoring their signed enrollment at this point.
  if (!requirePairing && !shouldResetChallenge) {
    res.json({ authenticated: false, requiresTwoFactor: true, reason: 'challenge_required' });
    return true;
  }

  const deviceFingerprint = remoteSessionService.computeDeviceFingerprint(
    trustedOAuthEmail,
    userAgent,
    clientInstanceId
  );
  const challenge = await remoteSessionService.ensurePendingChallenge(
    {
      userEmail: trustedOAuthEmail,
      clientInstanceId,
      deviceFingerprint,
      deviceLabel: getRemoteDeviceLabel(req),
      userAgent,
      ipAddress: clientIp,
      location: await withTailnetRequester(readSignedClientLocation(req)),
    },
    {
      reset: shouldResetChallenge,
    }
  );

  logRemoteAccessInfo('[RemoteAccessAuth] Issued 2FA challenge for device route', {
    authenticatedEmail: trustedOAuthEmail,
    expectedDeviceId,
    resolvedEmployeeId,
    challengeId: challenge.challengeId,
    challengeCreatedAt: challenge.createdAt,
    challengeExpiresAt: challenge.expiresAt,
    clientInstanceId,
    shouldResetChallenge,
  });

  res.json({
    authenticated: false,
    requiresTwoFactor: true,
    reason: 'challenge_required',
    challenge: publicRemoteChallenge(challenge, await getRemoteAccessService().getRegisteredDeviceId()),
  });
  return true;
};

/** Reuse account/ACL admission from the calling auth flow; PAKE never grants ownership. */
const handleRemoteDevicePairing = async (
  req: RemoteAccessRequest, res: Response, body: PublicAuthRequestBody,
  authenticatedEmail: string, resolvedEmployeeId: string | null
): Promise<boolean> => {
  if (body.pairing === undefined) return false;
  // Require the principal minted by the existing admission middleware, never
  // an email header or claimed device/account identifier by itself.
  if (req.remoteUser?.email?.trim().toLowerCase() !== authenticatedEmail) {
    res.status(401).json({ authenticated: false, error: 'authenticated_pairing_principal_required' });
    return true;
  }
  const pairing = body.pairing;
  if (Object.keys(body).some(key => !['challengeId', 'pairing', 'enrollment', 'teamEnrollment', 'clientInstanceId', 'deviceLabel', 'deviceId',
      'signingPublicKey', 'signingKeyAlgorithm', 'encryptionPublicKey', 'encryptionKeyAlgorithm'].includes(key)) ||
      !pairing || typeof pairing !== 'object' || Array.isArray(pairing) ||
      Object.keys(pairing).some(key => !['version', 'stage', 'message', 'exchangeId'].includes(key)) ||
      pairing.version !== 1 || !['start', 'finish'].includes(pairing.stage) ||
      typeof pairing.message !== 'string' || !/^[A-Za-z0-9_-]{1,2048}$/.test(pairing.message) ||
      (pairing.stage === 'start' ? pairing.exchangeId !== undefined : typeof pairing.exchangeId !== 'string' || !/^[a-f0-9-]{36}$/.test(pairing.exchangeId)) ||
      body.code !== undefined || body.requestCode === true ||
      body.deviceLabel !== undefined && (typeof body.deviceLabel !== 'string' || body.deviceLabel.length > 256) ||
      body.deviceId !== undefined && (typeof body.deviceId !== 'string' || !body.deviceId.trim()) ||
      typeof body.challengeId !== 'string' || !body.challengeId.trim() ||
      typeof body.signingPublicKey !== 'string' || !body.signingPublicKey.trim() ||
      typeof body.encryptionPublicKey !== 'string' || !body.encryptionPublicKey.trim() ||
      (body.encryptionKeyAlgorithm !== undefined && body.encryptionKeyAlgorithm !== 'ECDH-P256') ||
      !['Ed25519', 'RSA-SHA256'].includes(body.signingKeyAlgorithm ?? '')) {
    res.status(400).json({ authenticated: false, error: 'invalid_device_pairing' });
    return true;
  }
  const localDeviceId = await getRemoteAccessService().getRegisteredDeviceId();
  const requestedDeviceId = extractExpectedDeviceId(req, body);
  const deviceId = localDeviceId;
  if (!deviceId || requestedDeviceId && requestedDeviceId !== deviceId ||
      body.deviceId !== undefined && body.deviceId !== deviceId ||
      !(await getSystemSettingsService().isAnywhereAccessEnabled())) {
    res.status(403).json({ authenticated: false, error: 'device_pairing_scope_denied' });
    return true;
  }
  let rosterHash: string | undefined;
  try { if (body.teamEnrollment !== undefined) {
    rosterHash = teamEnrollmentHash(body.teamEnrollment);
    if (body.teamEnrollment.security) { const { verifyTeamSecurityProposal } = await import('../services/remote/team-security');
      await verifyTeamSecurityProposal(getStorageManager(),deviceId,body.teamEnrollment,authenticatedEmail); }
  } }
  catch { res.status(400).json({ authenticated: false, error: 'invalid_team_proposal' }); return true; }
  const binding = { deviceId, authenticatedEmail, challengeId: body.challengeId.trim(),
    clientInstanceId: getClientInstanceId(req, body) ?? '',
    clientSigningPublicKey: body.signingPublicKey.trim(), clientEncryptionPublicKey: body.encryptionPublicKey.trim(),
    ...(rosterHash ? { teamEnrollmentHash: rosterHash } : {}) };
  const service = getRemoteSessionService();
  try {
    if (pairing.stage === 'start') {
      const response = await service.beginDevicePairing(binding, pairing.message, req.get('user-agent'));
      res.json({ authenticated: false, requiresTwoFactor: true, pairing: response });
      return true;
    }
    const finishStartedAt = Date.now();
    const result = await service.finishDevicePairing(binding, pairing.exchangeId!, pairing.message, {
      userAgent: req.get('user-agent'), ipAddress: getClientIpAddress(req), signingKeyAlgorithm: body.signingKeyAlgorithm });
    const sessionReadyAt = Date.now();
    let rosterReadyAt = 0, accessReadyAt = 0;
    if (!result.success || !result.session || !result.sessionToken) throw new Error('Pairing session unavailable');
    // Native-only response context, never a request/body claim. The proof wrapper
    // authenticates the exact signature/transcript it actually returns.
    res.locals.devicePairing = { exchangeId: result.pairingExchangeId, sessionKey: result.pairingKey };
    // Issue only after successful mutual code pairing, never login/repair alone.
    let enrollmentIssueStage = 'team_roster';
    res.locals.clientEnrollment = await (async () => {
      const storage = getStorageManager();
      const team: EnrollmentTeam | null = body.teamEnrollment ?? await currentEnrollmentTeam(storage, deviceId);
      rosterReadyAt = Date.now();
      // An invited member's one approval covers the team's computers, like the owner's.
      enrollmentIssueStage = 'account_access';
      const acceptedMember = Boolean(team?.account && team.account !== authenticatedEmail) &&
        await isCurrentEmailAllowed(req, authenticatedEmail, normalizeAllowedEmailPatterns({ allowedEmailPatterns: [] }));
      accessReadyAt = Date.now();
      enrollmentIssueStage = 'certificate';
      const certificate = await issueClientEnrollment({ profile: storage.userDataPath,
        deviceId, account: authenticatedEmail, team, acceptedMember,
        clientInstanceId: binding.clientInstanceId, signingPublicKey: binding.clientSigningPublicKey,
        signingKeyAlgorithm: body.signingKeyAlgorithm!, encryptionPublicKey: binding.clientEncryptionPublicKey,
        ...(body.teamEnrollment ? { teamRequestId: body.teamEnrollment.requestId, ...(body.teamEnrollment.security ? {security:body.teamEnrollment.security} : {}) } : {}) });
      if (!certificate) console.warn('[RemoteAccessAuth] client_enrollment_unavailable', {
        at: Date.now(), stage: enrollmentIssueStage, explicitTeam: Boolean(body.teamEnrollment),
      });
      enrollmentIssueStage = 'team_approval';
      if (body.teamEnrollment && !body.teamEnrollment.security) {
        if (!certificate) throw Error('Local team approval unavailable');
        await rememberTeamApproval(storage, body.teamEnrollment, certificate);
      }
      void rememberNativeMemoryClientEnrollment(storage,result.session!,certificate);
      return certificate;
    })().catch(() => {
      // Pairing can succeed without a reusable grant. Keep that distinct from a
      // later restore denial without logging account, key or certificate data.
      console.warn('[RemoteAccessAuth] client_enrollment_issue_failed', {
        at: Date.now(), stage: enrollmentIssueStage, explicitTeam: Boolean(body.teamEnrollment),
      });
      return null;
    });
    const enrollmentReadyAt = Date.now();
    const ownerSession = await resolveScopedOwnerSessionPayload(req);
    const resolvedContext = await buildRemoteResolvedContextPayload({ authenticatedEmail, deviceId, resolvedEmployeeId });
    // Durations only: no account, device, key or code.
    if (Date.now() - finishStartedAt >= 2000) console.warn('[RemoteAccessAuth] pairing_finish_slow', {
      totalMs: Date.now() - finishStartedAt, sessionMs: sessionReadyAt - finishStartedAt,
      rosterMs: rosterReadyAt ? rosterReadyAt - sessionReadyAt : null,
      accessMs: accessReadyAt ? accessReadyAt - rosterReadyAt : null,
      enrollmentMs: enrollmentReadyAt - sessionReadyAt, contextMs: Date.now() - enrollmentReadyAt,
    });
    res.json({ ...buildRemoteSessionAuthSuccessPayload(result.session, result.sessionToken, ownerSession),
      ...resolvedContext,
      serverEncryptionPublicKey: result.serverEncryptionPublicKey,
      signingKeyRegistered: result.signingKeyRegistered === true, encryptionKeyRegistered: result.encryptionKeyRegistered === true });
  } catch {
    res.status(401).json({ authenticated: false, requiresTwoFactor: true, reason: 'pairing_failed',
      message: 'Pairing failed. Check the code on the target computer or request a new code.' });
  }
  return true;
};

const handleDeviceRemoteRouteAuthSessionCreate = async (
  req: RemoteAccessRequest,
  res: Response,
  body?: PublicAuthRequestBody
): Promise<boolean> => {
  if (!isDeviceRemoteAuthRequest(req, body ?? null)) {
    return false;
  }

  const trustedOAuthEmail = getTrustedOAuthEmail(req);
  if (!trustedOAuthEmail) {
    res.status(401).json({
      authenticated: false,
      requiresTwoFactor: false,
      message: 'Authentication required',
    });
    return true;
  }

  if (body?.pairing !== undefined && await handleRemoteDevicePairing(req, res, body,
    trustedOAuthEmail, await resolveDeviceAuthEmployeeId(req))) return true;

  if (body?.resume !== undefined) {
    let stage = 'scope';
    try {
      const { resume, ...signedBody } = body;
      if (!resume || Object.keys(resume).sort().join(',') !== 'nonce,sessionToken,signature,timestamp' ||
          Object.keys(signedBody).some(key => !['deviceId', 'clientInstanceId', 'deviceLabel',
            'signingPublicKey', 'signingKeyAlgorithm', 'encryptionPublicKey', 'encryptionKeyAlgorithm'].includes(key)) ||
          ![resume.sessionToken, resume.nonce, resume.signature, resume.timestamp].every(value => typeof value === 'string' && value.length > 0) ||
          req.remoteUser?.email?.trim().toLowerCase() !== trustedOAuthEmail)
        throw new Error('Session resume scope denied');
      stage = 'destination';
      const deviceId = await getRemoteAccessService().getRegisteredDeviceId();
      if (!deviceId || extractExpectedDeviceId(req, body) !== deviceId) throw new Error('Session resume destination mismatch');
      const service = getRemoteSessionService();
      stage = 'session';
      const validation = await service.validateSessionToken({ userEmail: trustedOAuthEmail,
        sessionToken: resume.sessionToken, userAgent: req.get('user-agent'), ipAddress: getClientIpAddress(req) });
      const session = validation.session;
      if (!session) throw new Error('Session resume grant unavailable');
      stage = 'missing_server_key';
      if (!session.encryptionServerPublicKey) throw new Error('Session resume server key unavailable');
      stage = 'signing_key';
      if (body.signingPublicKey !== session.signingPublicKey) throw new Error('Session resume signing key changed');
      stage = 'signing_algorithm';
      if (body.signingKeyAlgorithm !== session.signingKeyAlgorithm) throw new Error('Session resume signing algorithm changed');
      stage = 'encryption_key';
      if (body.encryptionPublicKey !== session.encryptionPublicKey) throw new Error('Session resume encryption key changed');
      stage = 'encryption_algorithm';
      if (body.encryptionKeyAlgorithm !== 'ECDH-P256') throw new Error('Session resume encryption algorithm changed');
      stage = 'possession';
      const proof = await service.verifyRequestSignature(session.sessionId,
        { ...signedBody, bootstrapNonce: readRemoteBootstrapNonce(req) }, resume.nonce, resume.signature,
        { version: '2', timestamp: resume.timestamp, method: 'POST', path: '/auth/resume', sessionToken: resume.sessionToken });
      if (!proof.valid) {
        if (['invalid_signature', 'signature_expired', 'nonce_reused'].includes(proof.reason ?? '')) stage = 'possession_' + proof.reason;
        throw new Error('Session resume possession proof failed');
      }
      stage = 'account';
      
      if (!(await isCurrentEmailAllowed(req, trustedOAuthEmail, normalizeAllowedEmailPatterns({
        allowedEmailPatterns: [],
      })))) throw new Error('Session resume account denied');
      const storage = getStorageManager();
      const approvedTeam = await approvedEnrollmentTeam(storage) ?? await personalDeviceEnrollmentTeam(storage, deviceId);
      if (approvedTeam?.account && approvedTeam.account.trim().toLowerCase() !== trustedOAuthEmail) {
        stage = 'team_removal';
        await requireTeamExtension().reconcileRemovedTeamMembers(storage, deviceId, service, approvedTeam);
        // The original approval can predate a restored session. Recheck the stored
        // grant after applying cutoffs, before issuing any renewed certificate.
        if (!await service.getSessionById(session.sessionId))
          throw new Error('Session no longer approved');
      }
      stage = 'context';
      // Refresh the client-carried certificate only after the original grant,
      // exact keys, fresh possession proof and current account ACL pass.
      let enrollmentStage:'client_instance'|'team'|'certificate'|'remember'|'complete'='client_instance';
      res.locals.clientEnrollment = await (async () => {
        const clientInstanceId = typeof signedBody.clientInstanceId === 'string' ? signedBody.clientInstanceId.trim() : '';
        if (!clientInstanceId || clientInstanceId.length > 256 ||
            service.computeDeviceFingerprint(trustedOAuthEmail, session.userAgent, clientInstanceId) !== session.deviceFingerprint)
          throw Error('Original paired client instance required');
        enrollmentStage='team';
        const team = await currentEnrollmentTeam(storage, deviceId, true);
        enrollmentStage='certificate';
        // This account passed isCurrentEmailAllowed above.
        const certificate = await issueClientEnrollment({ profile: storage.userDataPath, deviceId,
          account: trustedOAuthEmail, team, acceptedMember: true, clientInstanceId,
          signingPublicKey: session.signingPublicKey!, signingKeyAlgorithm: session.signingKeyAlgorithm!,
          encryptionPublicKey: session.encryptionPublicKey! });
        enrollmentStage='remember';
        if(!certificate)recordNativeMemoryEnrollmentRefresh(storage,'certificate');
        void rememberNativeMemoryClientEnrollment(storage,session,certificate,reason=>recordNativeMemoryEnrollmentRefresh(storage,`remember_${reason}`));
        return certificate;
      })().catch(error => {
        recordNativeMemoryEnrollmentRefresh(getStorageManager(),enrollmentStage);
        // Closed stage and cause codes plus public identifiers; no exception text.
        console.warn('[RemoteAccessAuth] session_enrollment_refresh_deferred:' + enrollmentStage, {
          at: Date.now(), cause: enrollmentDenialCause(error), deviceId,
          keyFingerprint: presentedKeyFingerprint(session.signingPublicKey) });
        return null;
      });
      // Reuse the completed 2FA grant; never mint a session or replace its keys.
      res.json({ ...buildRemoteSessionAuthSuccessPayload(session, resume.sessionToken,
        await resolveScopedOwnerSessionPayload(req)),
        ...(await buildRemoteResolvedContextPayload({ authenticatedEmail: trustedOAuthEmail, deviceId,
          resolvedEmployeeId: await resolveDeviceAuthEmployeeId(req) })) });
    } catch {
      // Closed stage identifiers only: no accounts, tokens, keys or exception text.
      // Logged as an error: the device log keeps only errors, and every denial
      // sends the browser back to verification.
      console.error('[RemoteAccessAuth] session_resume_denied:' + stage, {
        at: Date.now(), status: 401,
      });
      res.status(401).json({ authenticated: false, reason: 'session_resume_denied_' + stage });
    }
    return true;
  }

  if (body?.enrollment !== undefined) {
    let stage = 'request';
    let unavailableOnError = false;
    let rosterGate: EnrollmentRosterRestoreGate<EnrollmentTeam | null> | undefined;
    try {
      if (Object.keys(body).some(key => !['enrollment', 'teamEnrollment', 'teamApprovals', 'deviceId', 'clientInstanceId', 'deviceLabel',
        'signingPublicKey', 'signingKeyAlgorithm', 'encryptionPublicKey', 'encryptionKeyAlgorithm'].includes(key)) ||
        req.remoteUser?.email?.trim().toLowerCase() !== trustedOAuthEmail ||
        (!body.teamEnrollment && body.teamApprovals !== undefined)) throw new Error('Enrollment scope denied');

      stage = 'settings';
      unavailableOnError = true;
      const enabled = await getSystemSettingsService().isAnywhereAccessEnabled();
      unavailableOnError = false;
      if (!enabled) throw new Error('Enrollment scope denied');

      stage = 'destination';
      unavailableOnError = true;
      const deviceId = await getRemoteAccessService().getRegisteredDeviceId();
      unavailableOnError = false;
      if (!deviceId || extractExpectedDeviceId(req, body) !== deviceId) throw new Error('Enrollment destination mismatch');

      // A peer-issued key this computer already refused as revoked: answer from memory.
      // Locally issued certificates may be re-approved by local pairing, so they
      // always take the full path.
      const presentedFingerprint = presentedKeyFingerprint(body.enrollment?.certificate?.signingPublicKey);
      const repeatedRefusal = body.enrollment?.certificate?.issuerDeviceId !== deviceId
        ? checkRevokedEnrollmentKey(presentedFingerprint) : undefined;
      if (repeatedRefusal !== undefined) {
        if (repeatedRefusal !== null) console.error('[RemoteAccessAuth] enrollment_restore_denied:revoked_repeated', {
          at: Date.now(), status: 401, keyFingerprint: presentedFingerprint, refusedSinceLastLog: repeatedRefusal });
        res.status(401).json({ authenticated: false, requiresTwoFactor: true, reason: 'enrollment_pairing_required',
          enrollmentRevoked: true, refusedKeyFingerprint: presentedFingerprint,
          message: 'Pair this computer using its local code.' });
        return true;
      }

      stage = body.teamEnrollment ? 'team_activation' : 'team_roster';
      unavailableOnError = !body.teamEnrollment;
      const rosterStorage = getStorageManager();
      if (!body.teamEnrollment) {
        const existing = restoreRosterGates.get(rosterStorage);
        rosterGate = existing?.deviceId === deviceId ? existing.gate : new EnrollmentRosterRestoreGate();
        if (existing?.gate !== rosterGate) restoreRosterGates.set(rosterStorage, { deviceId, gate: rosterGate });
      }
      const team: EnrollmentTeam | null = rosterGate ? await rosterGate.read(() => currentEnrollmentTeam(rosterStorage, deviceId, 'required')) :
        await verifyTeamActivation(rosterStorage, deviceId, body.teamEnrollment!, body.teamApprovals!, body.enrollment.certificate);
      unavailableOnError = false;

      stage = 'certificate';
      const certificate = await verifyEnrollmentRequest({ profile: getStorageManager().userDataPath,
        deviceId, account: trustedOAuthEmail, team, request: body.enrollment });
      stage = 'client_binding';
      if (body.signingPublicKey !== certificate.signingPublicKey ||
        body.encryptionPublicKey !== certificate.encryptionPublicKey ||
        body.signingKeyAlgorithm !== certificate.signingKeyAlgorithm ||
        getClientInstanceId(req, body) !== certificate.clientInstanceId ||
        body.encryptionKeyAlgorithm !== undefined && body.encryptionKeyAlgorithm !== 'ECDH-P256')
        throw new Error('Enrollment client keys changed');

      stage = 'account_access';
      unavailableOnError = true;
      const accountAllowed = team?.account === trustedOAuthEmail || await isCurrentEmailAllowed(req, trustedOAuthEmail,
        normalizeAllowedEmailPatterns({ allowedEmailPatterns: [] }));
      if (accountAllowed && !body.teamEnrollment && team && team.account !== trustedOAuthEmail) {
        stage = 'team_removal';
        // Reconciled peer keys omit the approving account. Resolve it locally
        // only for cutoff checks, never as a substitute for account admission.
        const roster = team.account ? team : await approvedEnrollmentTeam(rosterStorage);
        if (!roster?.account || roster.teamId !== team.teamId) throw new Error('Enrollment team changed');
        if (roster.account.trim().toLowerCase() !== trustedOAuthEmail)
          await requireTeamExtension().reconcileRemovedTeamMembers(rosterStorage, deviceId, getRemoteSessionService(), roster);
      }
      const removedSinceApproval = team !== null && team.account !== trustedOAuthEmail &&
        await desktopTeamExtension()?.enrollmentPredatesRemoval(getStorageManager(), team.teamId, trustedOAuthEmail, certificate.issuedAt);
      unavailableOnError = false;
      if (!accountAllowed || removedSinceApproval) throw new Error('Enrollment account denied');

      stage = 'session_mint';
      unavailableOnError = true;
      const service = getRemoteSessionService();
      const result = await service.createSessionForEnrolledDevice({ userEmail: trustedOAuthEmail,
        deviceFingerprint: service.computeDeviceFingerprint(trustedOAuthEmail, req.get('user-agent'), certificate.clientInstanceId),
        deviceLabel: getRemoteDeviceLabel(req, body), userAgent: req.get('user-agent'), ipAddress: getClientIpAddress(req),
        signingPublicKey: certificate.signingPublicKey, signingKeyAlgorithm: certificate.signingKeyAlgorithm,
        encryptionPublicKey: certificate.encryptionPublicKey, encryptionKeyAlgorithm: 'ECDH-P256' },
        certificate.issuedAt, certificate.issuerDeviceId === deviceId);
      unavailableOnError = false;
      if (!result.success || !result.session || !result.sessionToken) throw new Error('Enrollment session unavailable');

      stage = 'response';
      unavailableOnError = true;
      if (body.teamEnrollment) await activateEnrollmentTeam(getStorageManager(), deviceId,
        body.teamEnrollment, body.teamApprovals!, certificate);
      const storage = getStorageManager();
      const currentEnrollment = body.teamEnrollment ? certificate :
        await refreshClientEnrollmentRoster(storage.userDataPath, deviceId, team, certificate).catch(() => certificate);
      void rememberNativeMemoryClientEnrollment(storage, result.session, currentEnrollment);
      res.json({ ...buildRemoteSessionAuthSuccessPayload(result.session, result.sessionToken,
        await resolveScopedOwnerSessionPayload(req)),
        ...(await buildRemoteResolvedContextPayload({ authenticatedEmail: trustedOAuthEmail, deviceId,
          resolvedEmployeeId: await resolveDeviceAuthEmployeeId(req) })), serverEncryptionPublicKey: result.serverEncryptionPublicKey, clientEnrollment: currentEnrollment });
    } catch (error) {
      // Only closed stage names are retained. Transient authorization/data failures
      // deny this request without invalidating an otherwise enrolled browser.
      const revoked = error instanceof RemoteClientEnrollmentRevokedError;
      const unavailable = unavailableOnError && !revoked;
      if (revoked) rememberRevokedEnrollmentKey(presentedKeyFingerprint(body.enrollment?.certificate?.signingPublicKey));
      // Logged as an error: the device log keeps only errors, and a denial sends
      // the browser back to verification. The cause is a closed code, never text.
      if (!(error instanceof EnrollmentRosterCoolingDown)) console.error('[RemoteAccessAuth] enrollment_restore_' +
        (unavailable ? 'unavailable:' : 'denied:') + (revoked ? 'revoked' : stage), {
          at: Date.now(), status: unavailable ? 503 : 401, requiresTwoFactor: !unavailable,
          cause: revoked ? 'revoked' : enrollmentDenialCause(error),
          expired: typeof body.enrollment?.certificate?.expiresAt === 'number' &&
            body.enrollment.certificate.expiresAt <= Date.now(),
          explicitTeam: Boolean(body.teamEnrollment),
          // Public identifiers only, so both sides can name the refused key.
          keyFingerprint: presentedKeyFingerprint(body.enrollment?.certificate?.signingPublicKey),
          issuerDeviceId: typeof body.enrollment?.certificate?.issuerDeviceId === 'string'
            ? body.enrollment.certificate.issuerDeviceId.slice(0, 64) : undefined,
          rosterStatus: typeof (error as { status?: unknown })?.status === 'number' ? (error as { status: number }).status : undefined,
        });
      if (unavailable) {
        const retryAfter = error instanceof EnrollmentRosterCoolingDown ? error.retryAfterSeconds :
          stage === 'team_roster' ? rosterGate?.retryAfterSeconds : undefined;
        if (retryAfter) res.set('Retry-After', String(retryAfter));
        res.status(503).json({ authenticated: false, requiresTwoFactor: false, reason: 'enrollment_unavailable',
          message: 'The existing device enrollment could not be checked. Retry the connection.' });
      } else {
        // `enrollmentRevoked` tells a native client to stop presenting this key; the
        // reason stays the same so existing viewers keep their pairing prompt.
        res.status(401).json({ authenticated: false, requiresTwoFactor: true, reason: 'enrollment_pairing_required',
          ...(revoked ? { enrollmentRevoked: true } : {}),
          refusedKeyFingerprint: presentedKeyFingerprint(body.enrollment?.certificate?.signingPublicKey),
          message: 'Pair this computer using its local code.' });
      }
    }
    return true;
  }

  // Account and device keys remain required, with a mandatory destination code.
  const twoFactorRequired = await getSystemSettingsService().isAnywhereAccessTwoFactorRequired();

  const encryptionPublicKey =
    typeof body?.encryptionPublicKey === 'string' ? body.encryptionPublicKey.trim() : '';
  if (!encryptionPublicKey) {
    res.status(400).json({
      authenticated: false,
      requiresTwoFactor: twoFactorRequired,
      reason: 'challenge_required',
      message: 'Encryption public key is required.',
    });
    return true;
  }

  // Enforce: if 2FA is required for this remote access, a valid 2FA code (via challenge)
  // must be provided *before* key exchange (the encryptionPublicKey) can occur.
  // This prevents setting up E2E keys for a binding that hasn't been 2FA-approved.
  // (twoFactorRequired already computed above)
  const challengeIdForCheck = typeof body?.challengeId === 'string' ? body.challengeId.trim() : '';
  const codeForCheck = typeof body?.code === 'string' ? body.code.trim() : '';
  if (twoFactorRequired && !(challengeIdForCheck && codeForCheck)) {
    logRemoteAccessInfo(
      '[RemoteAccessAuth] device-remote-auth:2fa-code-required-before-key-exchange',
      {
        authenticatedEmail: maskRemoteAuthEmailForLog(trustedOAuthEmail),
        hasEncryptionPublicKey: true,
        clientInstanceId: getClientInstanceId(req, body),
      }
    );
    // Do not perform key exchange. Return requires 2FA + a (new or pending) challenge.
    // Client must submit code first (the verify path will then include the pubkey).
    const remoteSessionService = getRemoteSessionService();
    const userAgent = req.get('user-agent') ?? undefined;
    const clientIp = getClientIpAddress(req);
    const clientInstanceId = getClientInstanceId(req, body);
    const deviceFingerprint = remoteSessionService.computeDeviceFingerprint(
      trustedOAuthEmail,
      userAgent,
      clientInstanceId
    );
    const challenge = await remoteSessionService.ensurePendingChallenge({
      userEmail: trustedOAuthEmail,
      clientInstanceId,
      deviceFingerprint,
      deviceLabel: getRemoteDeviceLabel(req, body),
      userAgent,
      ipAddress: clientIp,
      location: await withTailnetRequester(readSignedClientLocation(req)),
    });
    res.json({
      authenticated: false,
      requiresTwoFactor: true,
      reason: 'challenge_required',
      challenge: publicRemoteChallenge(challenge, await getRemoteAccessService().getRegisteredDeviceId()),
    });
    return true;
  }

  const remoteSessionService = getRemoteSessionService();
  const userAgent = req.get('user-agent') ?? undefined;
  const clientIp = getClientIpAddress(req);

  const challengeId = typeof body?.challengeId === 'string' ? body.challengeId.trim() : '';
  const code = typeof body?.code === 'string' ? body.code.trim() : '';
  
  const expectedDeviceId = extractExpectedDeviceId(req, body ?? null);
  const resolvedEmployeeId = await resolveDeviceAuthEmployeeId(req);

  if (!twoFactorRequired && !challengeId && !code) {
    if (!body?.signingPublicKey || !['Ed25519','RSA-SHA256'].includes(body.signingKeyAlgorithm ?? '') ||
        req.remoteUser?.email?.trim().toLowerCase() !== trustedOAuthEmail ||
        !(await getSystemSettingsService().isAnywhereAccessEnabled()) ||
        !(await isCurrentEmailAllowed(req,trustedOAuthEmail,normalizeAllowedEmailPatterns({allowedEmailPatterns:[]})))) {
      res.status(403).json({authenticated:false,error:'team_security_scope_denied'}); return true;
    }
    const result = await remoteSessionService.createSessionForEnrolledDevice({userEmail:trustedOAuthEmail,
      deviceFingerprint:remoteSessionService.computeDeviceFingerprint(trustedOAuthEmail,userAgent,getClientInstanceId(req,body)),
      deviceLabel:getRemoteDeviceLabel(req,body),userAgent,ipAddress:clientIp, signingPublicKey:body?.signingPublicKey ?? null,
      signingKeyAlgorithm:body?.signingKeyAlgorithm ?? null,encryptionPublicKey,encryptionKeyAlgorithm:'ECDH-P256'}, Date.now());
    if (!result.success || !result.session || !result.sessionToken) {res.status(401).json({authenticated:false,error:'team_key_enrollment_denied'});return true;}
    res.json({...buildRemoteSessionAuthSuccessPayload(result.session,result.sessionToken,await resolveScopedOwnerSessionPayload(req)),
      ...(await buildRemoteResolvedContextPayload({authenticatedEmail:trustedOAuthEmail,deviceId:expectedDeviceId,resolvedEmployeeId})),
      serverEncryptionPublicKey:result.serverEncryptionPublicKey ?? undefined}); return true;
  }

  const result = await remoteSessionService.verifyChallenge({
    challengeId,
    code,
    userEmail: trustedOAuthEmail,
    userAgent,
    ipAddress: clientIp,
    signingPublicKey:
      typeof body?.signingPublicKey === 'string' ? body.signingPublicKey.trim() : null,
    signingKeyAlgorithm: body?.signingKeyAlgorithm ?? null,
    encryptionPublicKey,
    encryptionKeyAlgorithm: body?.encryptionKeyAlgorithm ?? null,
  });

  if (result.success && result.session && result.sessionToken) {
    const ownerSession = await resolveScopedOwnerSessionPayload(req);
    res.status(challengeId && code ? 200 : 201).json({
      ...buildRemoteSessionAuthSuccessPayload(result.session, result.sessionToken, ownerSession),
      ...(await buildRemoteResolvedContextPayload({
        authenticatedEmail: trustedOAuthEmail,
        deviceId: expectedDeviceId,
        resolvedEmployeeId,
      })),
      ...(result.serverEncryptionPublicKey
        ? { serverEncryptionPublicKey: result.serverEncryptionPublicKey }
        : {}),
      signingKeyRegistered: result.signingKeyRegistered === true,
      encryptionKeyRegistered: result.encryptionKeyRegistered === true,
    });
    return true;
  }

  if (result.reason === 'already_verified' && result.session) {
    const rotatedToken = await remoteSessionService.rotateSessionToken(result.session.sessionId);
    let repairedServerEncryptionPublicKey: string | null = null;
    if (!result.session.encryptionServerPublicKey) {
      try {
        const repair = await remoteSessionService.repairEncryptionKeys(result.session.sessionId);
        if (repair.repaired && repair.serverPublicKey) {
          repairedServerEncryptionPublicKey = repair.serverPublicKey;
          result.session.encryptionServerPublicKey = repair.serverPublicKey;
        }
      } catch (repairError) {
        console.error(
          '❌ [RemoteAccessAuth] Failed to repair encryption keys for already-verified session:',
          repairError
        );
      }
    }
    const ownerSession = await resolveScopedOwnerSessionPayload(req);
    res.status(200).json({
      ...buildRemoteSessionAuthSuccessPayload(result.session, rotatedToken, ownerSession),
      ...(await buildRemoteResolvedContextPayload({
        authenticatedEmail: trustedOAuthEmail,
        deviceId: expectedDeviceId,
        resolvedEmployeeId,
      })),
      ...(repairedServerEncryptionPublicKey
        ? { serverEncryptionPublicKey: repairedServerEncryptionPublicKey }
        : {}),
    });
    return true;
  }

  res.status(401).json({
    authenticated: false,
    requiresTwoFactor: twoFactorRequired,
    reason: result.reason ?? 'challenge_required',
    message: result.message ?? 'Verification failed.',
  });
  return true;
};

const readTrimmedQueryString = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const trimmed = entry.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
};

const getTrimmedQueryParam = (req: RemoteAccessRequest, key: string): string | undefined =>
  readTrimmedQueryString(req.query?.[key]);

const getQueryValueFromReferer = (req: RemoteAccessRequest, ...keys: string[]): string | null => {
  const refererHeader = req.get('referer');
  if (!refererHeader) {
    return null;
  }

  try {
    const refererUrl = new URL(refererHeader, 'http://localhost');
    for (const key of keys) {
      const value = refererUrl.searchParams.get(key);
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
    }
  } catch {
    return null;
  }

  return null;
};





const clearRequestApiKey = (req: RemoteAccessRequest): void => {
  delete req.headers['x-api-key'];
  delete req.headers['X-Api-Key'];
  const queryRecord = req.query as Record<string, unknown> | undefined;
  if (queryRecord) {
    delete queryRecord.apiKey;
    delete queryRecord.api_key;
  }
};

const readRemoteAuthSessionIdFromQuery = (req: RemoteAccessRequest): string | undefined => {
  return getTrimmedQueryParam(req, PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM);
};



const extractExpectedDeviceId = (req: RemoteAccessRequest, body?: unknown): string | undefined => {
  const readValue = (value: unknown): string | undefined => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry !== 'string') {
          continue;
        }
        const trimmed = entry.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
    return undefined;
  };

  return (
    readValue(req.params?.deviceId) ||
    readValue(req.query?.deviceId) ||
    (body && typeof body === 'object' && !Array.isArray(body)
      ? readValue((body as { deviceId?: unknown }).deviceId)
      : undefined) ||
    getQueryValueFromReferer(req, 'deviceId') ||
    undefined
  );
};

const writeResolvedDeviceId = (
  req: RemoteAccessRequest,
  deviceId: string | null | undefined
): void => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!normalizedDeviceId) {
    return;
  }
  const queryRecord = req.query as Record<string, unknown> | undefined;
  if (queryRecord && typeof queryRecord === 'object') {
    queryRecord.deviceId = normalizedDeviceId;
    return;
  }
  try {
    Object.defineProperty(req, 'query', {
      value: { deviceId: normalizedDeviceId },
      configurable: true,
      enumerable: true,
      writable: true,
    });
  } catch {
    // Best effort only. Downstream readers still have access to header/body/referer sources.
  }
};

const getPublicChatSessionIdFromRequest = (req: RemoteAccessRequest): string | null => {
  const isRemoteScopedRequest =
    Boolean(extractExpectedDeviceId(req)) ||
    (typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX));
  if (isRemoteScopedRequest) {
    return null;
  }

  const headerValue = sanitizeHeaderValue(req.headers?.[PUBLIC_API_REMOTE_AUTH_SESSION_HEADER]);
  if (headerValue) {
    return headerValue;
  }

  const queryValue = readRemoteAuthSessionIdFromQuery(req);
  if (queryValue) {
    return queryValue;
  }

  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  const cookieValue =
    typeof cookies?.[PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE] === 'string'
      ? cookies[PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE].trim()
      : '';
  return cookieValue.length > 0 ? cookieValue : null;
};

const getRequestedSessionId = (req: RemoteAccessRequest): string | null =>
  sanitizeHeaderValue(req.query?.[PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM]) ??
  getQueryValueFromReferer(req, PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM);

const isRemoteScopedAuthRequest = (req: RemoteAccessRequest, body?: unknown): boolean =>
  Boolean(extractExpectedDeviceId(req, body)) ||
  (typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX));

const resolvePublicChatAuthMode = (
  chatConfig: RemoteAccessChatConfig | null | undefined
): PublicChatAuthMode => {
  if (chatConfig?.authMode === 'email') {
    return 'email';
  }
  return 'email';
};

const normalizeAllowedEmailPatterns = (
  source: { allowedEmailPatterns?: unknown } | null | undefined
): string[] => {
  if (!Array.isArray(source?.allowedEmailPatterns)) {
    return [];
  }
  const unique = new Set<string>();
  for (const raw of source.allowedEmailPatterns) {
    if (typeof raw !== 'string') {
      continue;
    }
    const normalized = raw.trim().toLowerCase();
    if (!normalized) {
      continue;
    }
    if (!EMAIL_EXACT_PATTERN_RE.test(normalized) && !EMAIL_DOMAIN_WILDCARD_RE.test(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return Array.from(unique);
};

const isEmailPatternMatch = (email: string, pattern: string): boolean => {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedPattern = pattern.trim().toLowerCase();
  if (!normalizedEmail || !normalizedPattern) {
    return false;
  }
  if (!EMAIL_CANDIDATE_RE.test(normalizedEmail)) {
    return false;
  }
  if (EMAIL_DOMAIN_WILDCARD_RE.test(normalizedPattern)) {
    const domain = normalizedPattern.slice(2);
    return normalizedEmail.endsWith(`@${domain}`);
  }
  if (EMAIL_EXACT_PATTERN_RE.test(normalizedPattern)) {
    return normalizedEmail === normalizedPattern;
  }
  return false;
};

const isAllowedEmailForPatterns = (email: string, patterns: string[]): boolean => {
  const normalizedEmail = email.trim().toLowerCase();
  if (!EMAIL_CANDIDATE_RE.test(normalizedEmail)) {
    return false;
  }
  if (patterns.length === 0) {
    return false;
  }
  return patterns.some(pattern => isEmailPatternMatch(normalizedEmail, pattern));
};

const getTrustedOAuthEmail = (req: RemoteAccessRequest): string | null => {
  const candidates = [
    req.remoteUser?.email,
    req.headers['x-aglit-user-email'],
  ];
  for (const value of candidates) {
    const normalized = sanitizeHeaderValue(value);
    if (normalized && EMAIL_CANDIDATE_RE.test(normalized.toLowerCase())) {
      return normalized.toLowerCase();
    }
  }
  return null;
};

// This is conversation context, never the public account session credential.
const REMOTE_CONVERSATION_SESSION_HEADER = 'x-aglit-conversation-session-id';

const resolveScopedOwnerSessionPayload = async (
  req: RemoteAccessRequest,
  installedEmployeeId?: string | null
): Promise<{ sessionId: string; ownerToken: string } | null> => {
  const explicitSessionId = sanitizeHeaderValue(
    req.headers?.[REMOTE_CONVERSATION_SESSION_HEADER]
  );
  if (!explicitSessionId) {
    return null;
  }

  const employeeId = installedEmployeeId === undefined
    ? await resolveDeviceAuthEmployeeId(req)
    : installedEmployeeId;
  if (!employeeId) {
    return null;
  }

  const ownerToken = getRemoteAccessService().createPublicChatSessionOwner(
    employeeId,
    explicitSessionId
  );
  if (!ownerToken) {
    return null;
  }

  return {
    sessionId: explicitSessionId,
    ownerToken,
  };
};

const fetchPublicApiEmailAuth = async (
  path: '/auth/email/request-code' | '/auth/email/verify-code',
  payload: Record<string, unknown>
): Promise<void> => {
  const input = payload as { email: string } | { email: string; code: string };
  // Authentication stays on the configured environment. Never retry an email
  // challenge or verification against a different account authority.
  await createDesktopPublicApiClient().invoke(path, input);
};

const requestPublicApiEmailChallengeCode = async (email: string): Promise<void> => {
  await fetchPublicApiEmailAuth('/auth/email/request-code', { email });
};

const verifyPublicApiEmailChallengeCode = async (email: string, code: string): Promise<void> => {
  await fetchPublicApiEmailAuth('/auth/email/verify-code', { email, code });
};


const resolvePublicEmailAccess = async (req: RemoteAccessRequest, chatConfig: RemoteAccessChatConfig | null | undefined, body?: unknown): Promise<ResolvedPublicEmailAccess> => {
  clearRequestApiKey(req);
  return {authMode:'email',allowedEmailPatterns:resolvePublicChatAuthMode(chatConfig)==='email' ? normalizeAllowedEmailPatterns(chatConfig) : []};
};

const validatePublicRouteSession = (
  req: RemoteAccessRequest,
  employeeId: string,
  sessionId: string
): {
  employeeId: string;
  authMode: PublicChatAuthMode;
  authenticatedEmail: string | null;
  deviceId?: string | null;
  expiresAt: number;
} | null => {
  const remoteAccessService = getRemoteAccessService();
  const directSession = remoteAccessService.validatePublicChatSession(employeeId, sessionId);
  if (directSession) {
    return {
      employeeId,
      ...directSession,
    };
  }

  const expectedDeviceId = extractExpectedDeviceId(req);
  if (expectedDeviceId) {
    const deviceSession = remoteAccessService.validatePublicChatSessionByDeviceId(
      expectedDeviceId,
      sessionId
    );
    if (deviceSession) {
      req.employeeId = deviceSession.employeeId;
      return deviceSession;
    }
  }

  return null;
};

const validatePublicChatSessionForAuthRequest = (
  req: RemoteAccessRequest,
  employeeId: string,
  sessionId: string
) => validatePublicRouteSession(req, employeeId, sessionId);

const getSingleAllowedEmailDomain = (patterns: string[]): string | null => {
  if (patterns.length !== 1) {
    return null;
  }
  const [pattern] = patterns;
  if (!EMAIL_DOMAIN_WILDCARD_RE.test(pattern)) {
    return null;
  }
  return pattern.slice(2).trim().toLowerCase();
};

async function resolvePublicChatSession(
  req: RemoteAccessRequest,
  res: Response
): Promise<ResolvedSession> {
  const remoteAccessService = getRemoteAccessService();
  const employeeId = req.employeeId!;
  let authMode: PublicChatAuthMode | null = null;

  let authenticatedEmail: string | null =
    typeof req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] === 'string'
      ? (req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] as string).trim().toLowerCase()
      : null;

  const cookieSessionId = getPublicChatSessionIdFromRequest(req);
  const host = req.get('Host') ?? undefined;
  const isRemoteScopedRequest = isRemoteScopedAuthRequest(req);

  if (isRemoteScopedRequest) {
    if (req.cookies?.[PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE]) {
      RemoteAccessAssetsServer.clearPublicChatSessionCookie(res, host);
    }
    return {
      authMode,
      authenticatedEmail,
      sessionId: null,
      deviceId: extractExpectedDeviceId(req),
    };
  }

  if (cookieSessionId) {
    const session = validatePublicRouteSession(req, employeeId, cookieSessionId);
    if (session) {
      authMode = session.authMode;
      authenticatedEmail = session.authenticatedEmail;
      if (session.deviceId?.trim()) {
        writeResolvedDeviceId(req, session.deviceId);
      }
      delete req.headers['x-api-key'];
      if (authenticatedEmail) {
        req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = authenticatedEmail;
      }
      RemoteAccessAssetsServer.setPublicChatSessionCookie(res, cookieSessionId, host);
    } else {
      RemoteAccessAssetsServer.clearPublicChatSessionCookie(res, host);
    }
  }

  return {
    authMode,
    authenticatedEmail,
    sessionId: cookieSessionId,
    deviceId: extractExpectedDeviceId(req),
  };
}

const tryRestorePublicEmailSessionFromLoginLink = async (
  req: RemoteAccessRequest,
  res: Response,
  employeeId: string,
  host: string | undefined
): Promise<{ sessionId: string; expiresAt: number; authenticatedEmail: string } | null> => {
  const loginToken =
    getTrimmedQueryParam(req, LOGIN_LINK_QUERY_PARAM) ??
    getQueryValueFromReferer(req, LOGIN_LINK_QUERY_PARAM);
  if (!loginToken) {
    return null;
  }

  const requestedSessionId = getRequestedSessionId(req);
  const requestedDeviceId = extractExpectedDeviceId(req);
  const payload = getRemoteAccessService().consumePublicChatLoginLink(
    employeeId,
    loginToken,
    requestedSessionId ?? undefined
  );
  if (!payload) {
    return null;
  }

  const remainingTtlMs = Math.max(1000, payload.expiresAt - Date.now());
  const restored = getRemoteAccessService().createPublicChatEmailSession(
    employeeId,
    payload.authenticatedEmail,
    {
      deviceId: requestedDeviceId ?? null,
      ttlMs: remainingTtlMs,
    }
  );
  RemoteAccessAssetsServer.setPublicChatSessionCookie(res, restored.sessionId, host);
  req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = payload.authenticatedEmail;
  return {
    sessionId: restored.sessionId,
    expiresAt: restored.expiresAt,
    authenticatedEmail: payload.authenticatedEmail,
  };
};

const resolveDeviceAuthenticatedEmail = async (
  req: RemoteAccessRequest
): Promise<string | null> => {
  const trustedOAuthEmail = getTrustedOAuthEmail(req);
  if (trustedOAuthEmail) {
    return trustedOAuthEmail;
  }

  const remoteSessionToken = getRemoteSessionToken(req);
  if (!remoteSessionToken) {
    return null;
  }

  const remoteSessionService = getRemoteSessionService();
  const tokenResult = await remoteSessionService.validateSessionTokenByToken({
    sessionToken: remoteSessionToken,
    userAgent: req.get('user-agent') ?? undefined,
    ipAddress: getClientIpAddress(req),
  });

  const sessionEmail = tokenResult.session?.userEmail?.trim().toLowerCase();
  return sessionEmail && EMAIL_CANDIDATE_RE.test(sessionEmail) ? sessionEmail : null;
};

export const resolvePublicRouteAuthState = async (
  req: RemoteAccessRequest,
  res: Response,
  chatConfig: RemoteAccessChatConfig | null | undefined,
  requestBody?: unknown
): Promise<PublicRouteResolvedAuthState> => {
  const host = req.get('Host') ?? undefined;
  
  const expectedDeviceId = extractExpectedDeviceId(req, requestBody ?? req.body);

  const { authMode, allowedEmailPatterns } = await resolvePublicEmailAccess(
    req,
    chatConfig,
    requestBody ?? req.body
  );
  const configuredAuthMode = resolvePublicChatAuthMode(chatConfig);
  const {
    authMode: sessionAuthMode,
    authenticatedEmail,
    sessionId,
    deviceId: sessionDeviceId,
  } = await resolvePublicChatSession(req, res);
  
  const resolvedEmployeeId = req.employeeId!;
  
  const isRemoteScopedRequest = isRemoteScopedAuthRequest(req, requestBody ?? req.body);

  if (isRemoteScopedRequest) {
    const workspaceAuthenticatedEmail =
      authenticatedEmail ?? (await resolveDeviceAuthenticatedEmail(req));
    if (
      workspaceAuthenticatedEmail &&
      (await isCurrentEmailAllowed(req, workspaceAuthenticatedEmail, allowedEmailPatterns))
    ) {
      clearRequestApiKey(req);
      writeResolvedDeviceId(req, sessionDeviceId ?? expectedDeviceId ?? null);
      req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = workspaceAuthenticatedEmail;
      return {
        authenticated: true,
        authMode: 'email',
        authenticatedEmail: workspaceAuthenticatedEmail,
        sessionId: null,
        requiresApiKey: false,
        requiresEmail: false,
      };
    }

    const trustedOAuthEmail = getTrustedOAuthEmail(req);
    if (
      trustedOAuthEmail &&
      (await isCurrentEmailAllowed(req, trustedOAuthEmail, allowedEmailPatterns))
    ) {
      clearRequestApiKey(req);
      writeResolvedDeviceId(req, expectedDeviceId ?? null);
      req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = trustedOAuthEmail;
      return {
        authenticated: true,
        authMode: 'email',
        authenticatedEmail: trustedOAuthEmail,
        sessionId: null,
        requiresApiKey: false,
        requiresEmail: false,
      };
    }

    const restoredLoginSession = await tryRestorePublicEmailSessionFromLoginLink(
      req,
      res,
      resolvedEmployeeId,
      host
    );
    if (
      restoredLoginSession &&
      (await isCurrentEmailAllowed(
        req,
        restoredLoginSession.authenticatedEmail,
        allowedEmailPatterns
      ))
    ) {
      clearRequestApiKey(req);
      writeResolvedDeviceId(req, expectedDeviceId ?? null);
      req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] =
        restoredLoginSession.authenticatedEmail;
      return {
        authenticated: true,
        authMode: 'email',
        authenticatedEmail: restoredLoginSession.authenticatedEmail,
        sessionId: restoredLoginSession.sessionId,
        requiresApiKey: false,
        requiresEmail: false,
      };
    }

    return {
      authenticated: false,
      authMode: 'email',
      authenticatedEmail: null,
      sessionId: null,
      requiresApiKey: false,
      requiresEmail: true,
    };
  }

  if (sessionAuthMode === 'email' && sessionId && authenticatedEmail) {
    clearRequestApiKey(req);
    writeResolvedDeviceId(req, sessionDeviceId ?? expectedDeviceId ?? null);
    req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = authenticatedEmail;
    return {
      authenticated: true,
      authMode: 'email',
      authenticatedEmail,
      sessionId,
      requiresApiKey: false,
      requiresEmail: false,
    };
  }

  if (
    sessionAuthMode !== 'email' ||
    !sessionId ||
    !authenticatedEmail ||
    !(await isCurrentEmailAllowed(req, authenticatedEmail, allowedEmailPatterns))
  ) {
    const trustedOAuthEmail = getTrustedOAuthEmail(req);
    if (
      trustedOAuthEmail &&
      (await isCurrentEmailAllowed(req, trustedOAuthEmail, allowedEmailPatterns))
    ) {
      const created = getRemoteAccessService().createPublicChatEmailSession(
        resolvedEmployeeId,
        trustedOAuthEmail,
        { deviceId: expectedDeviceId ?? null }
      );
      RemoteAccessAssetsServer.setPublicChatSessionCookie(res, created.sessionId, host);
      clearRequestApiKey(req);
      writeResolvedDeviceId(req, expectedDeviceId ?? null);
      req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = trustedOAuthEmail;
      return {
        authenticated: true,
        authMode,
        authenticatedEmail: trustedOAuthEmail,
        sessionId: created.sessionId,
        requiresApiKey: false,
        requiresEmail: false,
      };
    }

    const restoredLoginSession = await tryRestorePublicEmailSessionFromLoginLink(
      req,
      res,
      resolvedEmployeeId,
      host
    );
    if (restoredLoginSession) {
      clearRequestApiKey(req);
      writeResolvedDeviceId(req, expectedDeviceId ?? null);
      req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] =
        restoredLoginSession.authenticatedEmail;
      return {
        authenticated: true,
        authMode,
        authenticatedEmail: restoredLoginSession.authenticatedEmail,
        sessionId: restoredLoginSession.sessionId,
        requiresApiKey: false,
        requiresEmail: false,
      };
    }

    if (isRemoteScopedRequest) {
      if (sessionId) {
        getRemoteAccessService().revokePublicChatSession(resolvedEmployeeId, sessionId);
        RemoteAccessAssetsServer.clearPublicChatSessionCookie(res, host);
      }
      return {
        authenticated: false,
        authMode: 'email',
        authenticatedEmail: null,
        sessionId: null,
        requiresApiKey: false,
        requiresEmail: true,
      };
    }

    if (sessionId) {
      getRemoteAccessService().revokePublicChatSession(resolvedEmployeeId, sessionId);
      RemoteAccessAssetsServer.clearPublicChatSessionCookie(res, host);
    }
    return {
      authenticated: false,
      authMode,
      authenticatedEmail: null,
      sessionId: null,
      requiresApiKey: false,
      requiresEmail: true,
    };
  }

  clearRequestApiKey(req);
  writeResolvedDeviceId(req, sessionDeviceId ?? expectedDeviceId ?? null);
  req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = authenticatedEmail;
  return {
    authenticated: true,
    authMode,
    authenticatedEmail,
    sessionId,
    requiresApiKey: false,
    requiresEmail: false,
  };
};

const ensurePublicRouteAuth = async (
  req: RemoteAccessRequest,
  res: Response,
  chatConfig: RemoteAccessChatConfig | null | undefined,
  requestBody?: unknown
): Promise<PublicRouteAuthResult | null> => {
  const authState = await resolvePublicRouteAuthState(req, res, chatConfig, requestBody);
  if (!authState.authenticated) {
    res.status(401).json({
      success: false,
      error: 'Authentication required',
      requiresApiKey: authState.requiresApiKey,
      ...(authState.requiresEmail ? { requiresEmail: true } : {}),
      authMode: authState.authMode,
    });
    return null;
  }

  return {
    authMode: authState.authMode,
    authenticatedEmail: authState.authenticatedEmail,
    sessionId: authState.sessionId,
  };
};

const createPublicRouteAuthSession = async (
  req: RemoteAccessRequest,
  res: Response,
  chatConfig: RemoteAccessChatConfig | null | undefined,
  body: PublicAuthRequestBody | undefined,
  resolvedEmployeeId: string
): Promise<void> => {
  const host = req.get('Host') ?? undefined;
  const isRemoteScopedRequest = isRemoteScopedAuthRequest(req, body ?? null);
  const expectedDeviceId = extractExpectedDeviceId(req, body ?? null);
  if (isRemoteScopedRequest) {
    RemoteAccessAssetsServer.clearPublicChatSessionCookie(res, host);
  }
  const {
    authMode: resolvedAuthMode,
    allowedEmailPatterns,
  } = await resolvePublicEmailAccess(req, chatConfig, body ?? null);
  let authMode = resolvedAuthMode;
  const runEmailAuthFlow = async (): Promise<void> => {
    const normalizedEmail = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const normalizedCode = typeof body?.code === 'string' ? body.code.trim() : '';
    const isRequestCode = body?.requestCode === true;
    const trustedOAuthEmail = getTrustedOAuthEmail(req);

    if (
      !isRequestCode &&
      !normalizedCode &&
      trustedOAuthEmail &&
      (await isCurrentEmailAllowed(req, trustedOAuthEmail, allowedEmailPatterns))
    ) {
      if (!isRemoteScopedRequest) {
        const created = getRemoteAccessService().createPublicChatEmailSession(
          resolvedEmployeeId,
          trustedOAuthEmail,
          { deviceId: expectedDeviceId ?? null }
        );
        RemoteAccessAssetsServer.setPublicChatSessionCookie(res, created.sessionId, host);
        res.status(201).json({
          authenticated: true,
          authMode,
          requiresApiKey: false,
          requiresEmail: false,
          authenticatedEmail: trustedOAuthEmail,
          sessionId: created.sessionId,
          expiresAt: created.expiresAt,
        });
        return;
      }

      if (body?.pairing !== undefined && await handleRemoteDevicePairing(req, res, body,
        trustedOAuthEmail, resolvedEmployeeId)) return;

      const encryptionPublicKey =
        typeof body?.encryptionPublicKey === 'string' ? body.encryptionPublicKey.trim() : '';
      if (!encryptionPublicKey) {
        res.status(400).json({
          authenticated: false,
          error: 'encryption_public_key_required',
          message: 'Encryption public key is required.',
          authMode,
          requiresEmail: true,
        });
        return;
      }

      const remoteSessionBootstrap = await resolveDeviceRemoteSessionBootstrap(
        req,
        res,
        trustedOAuthEmail,
        body,
        {
          createIfMissing: true,
          forceNewSession: true,
        }
      );
      if (isRemoteScopedRequest && !remoteSessionBootstrap) {
        throw new Error('Remote-scoped authentication requires a remote session bootstrap.');
      }
      res.status(201).json({
        authenticated: true,
        authMode,
        requiresApiKey: false,
        requiresEmail: false,
        authenticatedEmail: trustedOAuthEmail,
        ...(await buildRemoteResolvedContextPayload({
          authenticatedEmail: trustedOAuthEmail,
          deviceId: expectedDeviceId,
          resolvedEmployeeId,
        })),
        ...(remoteSessionBootstrap ?? {}),
      });
      return;
    }

    if (!normalizedEmail || !EMAIL_CANDIDATE_RE.test(normalizedEmail)) {
      res.status(400).json({
        error: 'invalid_email',
        message: 'A valid email is required.',
        authMode,
        requiresEmail: true,
      });
      return;
    }

    if (!(await isCurrentEmailAllowed(req, normalizedEmail, allowedEmailPatterns))) {
      const allowedDomain = getSingleAllowedEmailDomain(allowedEmailPatterns);
      res.status(403).json({
        error: 'email_not_allowed',
        message: allowedDomain
          ? `Use your @${allowedDomain} email to access this workspace.`
          : 'This email is not allowed for this workspace.',
        authMode,
        requiresEmail: true,
      });
      return;
    }

    if (isRequestCode) {
      await requestPublicApiEmailChallengeCode(normalizedEmail);
      res.status(200).json({
        authenticated: false,
        authMode,
        requiresEmail: true,
        codeSent: true,
      });
      return;
    }

    if (!normalizedCode) {
      res.status(400).json({
        error: 'code_required',
        message: 'Verification code is required.',
        authMode,
        requiresEmail: true,
      });
      return;
    }

    try {
      await verifyPublicApiEmailChallengeCode(normalizedEmail, normalizedCode);
    } catch (error) {
      res.status(401).json({
        error: 'invalid_code',
        message:
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : 'Invalid or expired verification code.',
        authMode,
        requiresEmail: true,
      });
      return;
    }

    if (!isRemoteScopedRequest) {
      const created = getRemoteAccessService().createPublicChatEmailSession(
        resolvedEmployeeId,
        normalizedEmail,
        { deviceId: expectedDeviceId ?? null }
      );
      RemoteAccessAssetsServer.setPublicChatSessionCookie(res, created.sessionId, host);
      res.status(201).json({
        authenticated: true,
        authMode,
        requiresApiKey: false,
        requiresEmail: false,
        authenticatedEmail: normalizedEmail,
        sessionId: created.sessionId,
        expiresAt: created.expiresAt,
      });
      return;
    }

    const encryptionPublicKey =
      typeof body?.encryptionPublicKey === 'string' ? body.encryptionPublicKey.trim() : '';
    if (!encryptionPublicKey) {
      res.status(400).json({
        authenticated: false,
        error: 'encryption_public_key_required',
        message: 'Encryption public key is required.',
        authMode,
        requiresEmail: true,
      });
      return;
    }

    const remoteSessionBootstrap = await resolveDeviceRemoteSessionBootstrap(
      req,
      res,
      normalizedEmail,
      body,
      {
        createIfMissing: true,
        forceNewSession: true,
      }
    );
    if (!remoteSessionBootstrap) {
      throw new Error('Remote-scoped authentication requires a remote session bootstrap.');
    }

    res.status(201).json({
      authenticated: true,
      authMode,
      requiresApiKey: false,
      requiresEmail: false,
      authenticatedEmail: normalizedEmail,
      ...(await buildRemoteResolvedContextPayload({
        authenticatedEmail: normalizedEmail,
        deviceId: expectedDeviceId,
        resolvedEmployeeId,
      })),
      ...(remoteSessionBootstrap ?? {}),
    });
  };

  authMode = 'email';
  await runEmailAuthFlow();
};

const identityProofResponse = (req: RemoteAccessRequest, res: Response): void => {
  const json = res.json.bind(res);
  res.json = ((body: any) => {
    const remoteBootstrap = req.method === 'POST' && isRemoteScopedAuthRequest(req, req.body);
    if (!body?.authenticated) return json(remoteBootstrap && body && typeof body === 'object'
      ? publicRemoteAuthMetadata(body) : body);
    if (!remoteBootstrap && !body.serverEncryptionPublicKey) return json(body);
    // The v2 wire has one success status, which is authenticated inside the envelope.
    if (remoteBootstrap) res.status(200);
    const sessionId = body.remoteSessionId || body.sessionId;
    const token = body.sessionToken || req.headers['x-aglit-remote-session'] || req.cookies?.[REMOTE_SESSION_COOKIE];
    if (typeof sessionId !== 'string' || !sessionId || typeof token !== 'string' || !token ||
        (remoteBootstrap && (typeof body.sessionToken !== 'string' || !body.sessionToken))) {
      res.removeHeader('Set-Cookie');
      if (remoteBootstrap) res.setHeader('Cache-Control', 'no-store');
      res.status(503);
      return json({ error: 'identity_proof_unavailable', authenticated: false });
    }
    void (async () => {
      const localDeviceId = await getRemoteAccessService().getRegisteredDeviceId();
      const requestedDeviceId = extractExpectedDeviceId(req, req.body as PublicAuthRequestBody);
      if (requestedDeviceId && requestedDeviceId !== localDeviceId) throw new Error('Original device identity required');
      const deviceId = localDeviceId;
      const service = getRemoteSessionService();
      const deviceIdentityProof = await service.createDeviceIdentityProof(sessionId, token, deviceId);
      const pairing = res.locals.devicePairing;
      delete res.locals.devicePairing;
      const clientEnrollment = res.locals.clientEnrollment;
      delete res.locals.clientEnrollment;
      const proofPayload = { ...body, deviceIdentityProof, ...(clientEnrollment ? { clientEnrollment } : {}),
        ...(pairing ? { devicePairingProof: {
          version: 1, exchangeId: pairing.exchangeId,
          confirmation: devicePairingConfirmation(pairing.sessionKey, pairing.exchangeId, deviceIdentityProof),
        } } : {}) };
      if (!remoteBootstrap) return proofPayload;

      const transcript = deviceIdentityProof.transcript;
      const requestBody = req.body as PublicAuthRequestBody | undefined;
      const nonce = readRemoteBootstrapNonce(req);
      if (req.baseUrl !== REMOTE_ACCESS_API_PREFIX || !isRemoteAccessAuthPath(req.path) ||
          !nonce || !transcript ||
          transcript.deviceId !== deviceId || transcript.sessionId !== sessionId ||
          (body.serverEncryptionPublicKey && body.serverEncryptionPublicKey !== transcript.serverEncryptionPublicKey) ||
          (body.authenticatedEmail && body.authenticatedEmail !== transcript.authenticatedEmail) ||
          (body.deviceId && body.deviceId !== transcript.deviceId) ||
          (body.clientEncryptionPublicKey && body.clientEncryptionPublicKey !== transcript.clientEncryptionPublicKey) ||
          (body.remoteSessionId && body.remoteSessionId !== transcript.sessionId) ||
          (body.sessionId && body.sessionId !== transcript.sessionId) ||
          (requestBody?.encryptionPublicKey && requestBody.encryptionPublicKey !== transcript.clientEncryptionPublicKey) ||
          (requestBody?.signingPublicKey && requestBody.signingPublicKey !== transcript.clientSigningPublicKey)) {
        throw new Error('Remote bootstrap binding unavailable');
      }
      const payload = { ...proofPayload,
        authenticatedEmail: transcript.authenticatedEmail,
        deviceId: transcript.deviceId,
        serverEncryptionPublicKey: transcript.serverEncryptionPublicKey };
      const { key } = await service.getEncryptionContext(sessionId);
      const envelope = service.encryptPayloadWithKey(key, {
        protocol: REMOTE_BOOTSTRAP_PROTOCOL,
        requestNonce: nonce,
        method: 'POST',
        path: `${REMOTE_ACCESS_API_PREFIX}${AUTH_ROUTE}`,
        httpStatus: res.statusCode,
        deviceId: transcript.deviceId,
        authenticatedEmail: transcript.authenticatedEmail,
        clientEncryptionPublicKey: transcript.clientEncryptionPublicKey,
        clientSigningPublicKey: transcript.clientSigningPublicKey,
        payload,
      });
      return { bootstrapVersion: 2, serverEncryptionPublicKey: transcript.serverEncryptionPublicKey, envelope };
    })()
      .then(payload => {
        if (remoteBootstrap) {
          res.removeHeader('Set-Cookie');
          res.setHeader('X-Aglit-Encrypted', '1');
          res.setHeader('Cache-Control', 'no-store');
        }
        return json(payload);
      })
      .catch(() => {
        res.removeHeader('Set-Cookie');
        if (remoteBootstrap) res.setHeader('Cache-Control', 'no-store');
        res.status(503);
        json({ error: 'identity_proof_unavailable', authenticated: false });
      });
    return res;
  }) as Response['json'];
};

export const handleCreatePublicRouteAuthSession = async (
  req: RemoteAccessRequest,
  res: Response
): Promise<void> => {
  const body = req.body as PublicAuthRequestBody | undefined;
  if (body && typeof body === 'object' &&
      Object.prototype.hasOwnProperty.call(body, 'code') &&
      isRemoteScopedAuthRequest(req, body)) {
    // A plaintext code cannot establish or repair an encrypted device session.
    // Public-chat email verification remains a separate, unscoped flow.
    res.setHeader('Cache-Control', 'no-store');
    res.status(400).json({ authenticated: false, reason: 'device_pairing_required' });
    return;
  }
  if (isRemoteScopedAuthRequest(req, body) &&
      (req.method !== 'POST' || req.baseUrl !== REMOTE_ACCESS_API_PREFIX ||
        !isRemoteAccessAuthPath(req.path) || !readRemoteBootstrapNonce(req))) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(426).json({ authenticated: false, reason: 'encrypted_bootstrap_required' });
    return;
  }
  identityProofResponse(req, res);
  try {
    if (isDeviceRemoteAuthRequest(req, body ?? null) &&
        !(await getSystemSettingsService().isAnywhereAccessEnabled())) {
      res.status(403).json({ authenticated: false, error: 'anywhere_access_disabled' });
      return;
    }
    if (await handleDeviceRemoteRouteAuthSessionCreate(req, res, body)) {
      return;
    }
    const employeeId = await resolveDeviceAuthEmployeeId(req);
    if (!employeeId) {
      res.status(400).json({
        error: 'invalid_request',
        message: 'Unable to resolve agent for remote chat auth session creation',
      });
      return;
    }
    const { chatConfig } = await RemoteAccessAssetsServer.loadChatResources(employeeId);
    await createPublicRouteAuthSession(req, res, chatConfig, body, employeeId);
  } catch (error) {
    // A request addressed to another computer (named in the request, or derived from the
    // page it came from) is refused, not a fault here. Answer exactly like an enrollment
    // sent to the wrong destination, so the viewer asks for pairing or another computer.
    let wrongDestination = false;
    let namedInRequest = false;
    try {
      const requestedDeviceId = extractExpectedDeviceId(req, body ?? null);
      if (requestedDeviceId) {
        const localDeviceId = await getRemoteAccessService().getRegisteredDeviceId();
        wrongDestination = Boolean(localDeviceId) && requestedDeviceId !== localDeviceId;
        // False when the destination was only derived from the requesting page.
        namedInRequest = [req.params?.deviceId, req.query?.deviceId, body?.deviceId]
          .some(value => typeof value === 'string' && value.trim().length > 0);
      }
    } catch {
      // The local identity could not be read: report the original failure below.
    }
    if (wrongDestination && !res.headersSent) {
      // Closed reason only: no accounts, device ids, keys or exception text. Logged as
      // an error because the device log keeps only errors.
      console.error('[RemoteAccessAuth] session_create_denied:destination', {
        at: Date.now(), status: 401, requiresTwoFactor: true, namedInRequest,
        cause: enrollmentDenialCause(error),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(401).json({ authenticated: false, requiresTwoFactor: true, reason: 'enrollment_pairing_required',
        message: 'Pair this computer using its local code.' });
      return;
    }
    console.error('❌ [RemoteAccessAuth] Failed to create session:', {
      at: Date.now(), status: 500, errorClass: enrollmentDenialCause(error),
    }, error);
    res.status(500).json({
      error: 'session_creation_failed',
      message: 'Failed to create remote chat session',
      ...(process.env.NODE_ENV !== 'production'
        ? {
            details: error instanceof Error ? error.message : String(error),
          }
        : {}),
    });
  }
};

export const handleGetEstablishedRemoteAuthSession = async (
  req: RemoteAccessRequest,
  res: Response
): Promise<void> => {
  const startedAt = process.env.AGLIT_DEV_USER_DATA_PATH ? performance.now() : undefined;
  try {
    const session = req.remoteSession;
    const token = getRemoteSessionToken(req);
    const authenticatedEmail = getTrustedOAuthEmail(req);
    if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !req.encryptionKey ||
        !session || !token || !authenticatedEmail ||
        session.userEmail.trim().toLowerCase() !== authenticatedEmail) {
      res.status(401).json({ authenticated: false, reason: 'encrypted_session_required' });
      return;
    }
    if (!session.encryptionServerPublicKey || !session.encryptionPublicKey || !session.signingPublicKey) {
      res.status(401).json({ authenticated: false, reason: 'key_bound_session_required' });
      return;
    }
    const deviceId = extractExpectedDeviceId(req, null);
    if (!deviceId) {
      res.status(400).json({ authenticated: false, reason: 'explicit_device_required' });
      return;
    }
    
    const allowedEmailPatterns = normalizeAllowedEmailPatterns({
      allowedEmailPatterns: [],
    });
    if (!(await isCurrentEmailAllowed(req, authenticatedEmail, allowedEmailPatterns))) {
      res.status(403).json({ authenticated: false, reason: 'email_not_allowed' });
      return;
    }
    const resolvedEmployeeId = await resolveDeviceAuthEmployeeId(req);
    const [ownerSession, resolvedContext] = await Promise.all([
      resolveScopedOwnerSessionPayload(req, resolvedEmployeeId),
      buildRemoteResolvedContextPayload({ authenticatedEmail, deviceId, resolvedEmployeeId }),
    ]);
    identityProofResponse(req, res);
    if (startedAt !== undefined) {
      res.append('Server-Timing', `device_session_handler;dur=${Math.round(performance.now() - startedAt)}`);
    }
    res.json({
      ...buildRemoteSessionAuthSuccessPayload(session, token, ownerSession),
      ...resolvedContext,
      sealedRequestContent: 1,
    });
  } catch (error) {
    console.error('[RemoteAccessAuth] Failed to read encrypted established session:', error);
    res.status(503).json({ authenticated: false, reason: 'session_validation_failed' });
  }
};

export const handleRevokeEstablishedRemoteAuthSession = async (
  req: RemoteAccessRequest,
  res: Response
): Promise<void> => {
  const session = req.remoteSession;
  const account = req.remoteUser?.email?.trim().toLowerCase();
  if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !req.encryptionKey ||
      !session || session.status !== 'active' || !session.encryptionPublicKey ||
      !session.signingPublicKey || !account || session.userEmail.trim().toLowerCase() !== account) {
    res.status(401).json({ error: 'encrypted_session_required' });
    return;
  }
  const deviceId = extractExpectedDeviceId(req, null);
  if (!deviceId || !req.body || typeof req.body !== 'object' ||
      Array.isArray(req.body) || Object.keys(req.body).length !== 0) {
    res.status(400).json({ error: 'invalid_revocation_request' });
    return;
  }
  try {
    if ((await getRemoteAccessService().getRegisteredDeviceId()) !== deviceId) {
      res.status(403).json({ error: 'device_scope_denied' });
      return;
    }
    const pending = await broadcastClientKeyRevocation(getStorageManager(), deviceId, {
      type: 'client_revocation',
      account,
      signingPublicKey: session.signingPublicKey,
      revokedAt: Date.now(),
    }, getRemoteSessionService());
    res.json({ revoked: true, teamDeliveryPending: pending > 0 });
  } catch {
    res.status(503).json({ error: 'client_revocation_unavailable' });
  }
};

export const handleGetPublicRouteAuthState = async (
  remoteReq: RemoteAccessRequest,
  res: Response
): Promise<void> => {
  // Reference-scoped legacy GETs must not restore or rotate a device token through
  // this plaintext bootstrap route. The device-scoped branch applies the same rule.
  if (isRemoteScopedAuthRequest(remoteReq) &&
      !isDeviceRemoteAuthRequest(remoteReq) &&
      getRemoteSessionToken(remoteReq)) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(409).json({ authenticated: false, reason: 'encrypted_session_required' });
    return;
  }
  identityProofResponse(remoteReq, res);
  try {
    if (await handleDeviceRemoteRouteAuthState(remoteReq, res)) {
      return;
    }
    const employeeId = await resolveDeviceAuthEmployeeId(remoteReq);
    if (!employeeId) {
      res.status(400).json({
        error: 'invalid_request',
        message: 'Unable to resolve agent for remote chat auth state',
      });
      return;
    }
    const { chatConfig } = await RemoteAccessAssetsServer.loadChatResources(employeeId);
    const { allowedEmailPatterns } = await resolvePublicEmailAccess(
      remoteReq,
      chatConfig
    );

    const isRemoteScopedRequest = isRemoteScopedAuthRequest(remoteReq);

    if (isRemoteScopedRequest) {
      const authenticatedEmail = getTrustedOAuthEmail(remoteReq);
      if (!authenticatedEmail ||
          !(await isCurrentEmailAllowed(remoteReq, authenticatedEmail, allowedEmailPatterns))) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(401).json({ authenticated: false, authMode: 'email', requiresEmail: true });
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        authenticated: false,
        viewerAuthorized: true,
        authMode: 'email',
        requiresApiKey: false,
        requiresEmail: false,
        requiresKeyEnrollment: true,
        reason: 'key_enrollment_required',
      });
      return;
    }

    const authResult = await ensurePublicRouteAuth(remoteReq, res, chatConfig);
    if (!authResult) {
      return;
    }

    const session =
      authResult.sessionId != null
        ? validatePublicChatSessionForAuthRequest(remoteReq, employeeId, authResult.sessionId)
        : null;
    const sessionOwnerToken =
      authResult.sessionId != null
        ? getRemoteAccessService().createPublicChatSessionOwner(employeeId, authResult.sessionId)
        : null;

    res.json({
      authenticated: true,
      authMode: authResult.authMode,
      requiresApiKey: false,
      requiresEmail: false,
      ...(await buildRemoteResolvedContextPayload({
        authenticatedEmail: authResult.authenticatedEmail,
        deviceId: extractExpectedDeviceId(remoteReq, null),
        resolvedEmployeeId: employeeId,
      })),
      ...(authResult.sessionId ? { sessionId: authResult.sessionId } : {}),
      ...(authResult.sessionId && sessionOwnerToken
        ? {
            sessionOwnerSessionId: authResult.sessionId,
            sessionOwnerToken,
          }
        : {}),
      ...(session?.expiresAt ? { expiresAt: session.expiresAt } : {}),
      ...(authResult.authenticatedEmail
        ? { authenticatedEmail: authResult.authenticatedEmail }
        : {}),
    });
  } catch (error) {
    console.error('❌ [RemoteAccessAuth] Failed to validate session:', error);
    const debugAuth = remoteReq.get('x-aglit-debug-auth') === '1';
    res.status(500).json({
      error: 'session_validation_failed',
      message: 'Failed to validate remote chat session',
      ...(debugAuth
        ? {
            debug: {
              errorMessage: error instanceof Error ? error.message : String(error),
              stack: error instanceof Error ? error.stack : null,
              host: remoteReq.get('host') ?? null,
              employeeId: remoteReq.employeeId ?? null,
              deviceId: extractExpectedDeviceId(remoteReq) ?? null,
              sessionId: getPublicChatSessionIdFromRequest(remoteReq),
            },
          }
        : {}),
    });
  }
};

export const requestPublicEmailCode = requestPublicApiEmailChallengeCode;
export const verifyPublicEmailCode = verifyPublicApiEmailChallengeCode;

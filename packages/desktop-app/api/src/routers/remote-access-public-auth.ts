import { Response } from 'express';
import { container } from 'tsyringe';
import type { AglitReferenceAccess } from '../services/package/aglit-reference-api-key-service.js';
import {
  resolveAglitReferenceAccessByReferenceId,
  validateAgentOrAglitApiKey,
} from '../services/package/aglit-reference-api-key-service.js';
import { resolveManagedWorkspacePrimaryAgentId } from '../services/package/managed-aglit-pointer-service.js';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware.js';
import type {
  RemoteAccessChatConfig,
  PublicChatAuthMode,
} from '../services/remote/remote-access-service.js';
import { RemoteAccessService } from '../services/remote/remote-access-service.js';
import {
  RemoteSessionService,
  REMOTE_SESSION_COOKIE,
} from '../services/remote/remote-session-service.js';
import { RemoteAccessChatPageService } from './remote-access-chat-page-service.js';
import { createDesktopPublicApiClient } from '../utils/public-api-client.js';
import { FileStorageManager } from '../services/core/file-storage-manager.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';

const EMAIL_CANDIDATE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_EXACT_PATTERN_RE = EMAIL_CANDIDATE_RE;
const EMAIL_DOMAIN_WILDCARD_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
const PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE = 'aglit_public_chat_session';
const PUBLIC_API_REMOTE_AUTH_SESSION_HEADER = 'x-aglit-public-chat-session';
const PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM = 'sessionId';
const PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER = 'x-aglit-user-email';
const REMOTE_ACCESS_API_PREFIX = '/remote-access/api';
const AUTH_ROUTE = '/chats/auth';
const LOGIN_LINK_QUERY_PARAM = 'loginToken';
const HEADER_CLIENT_INSTANCE = 'x-aglit-client-instance';
const HEADER_DEVICE_LABEL = 'x-aglit-device-label';
const HEADER_REMOTE_SESSION = 'x-aglit-remote-session';

const getApiKeyService = () => container.resolve<ApiKeyService>('ApiKeyService');
const getRemoteAccessService = () => container.resolve<RemoteAccessService>('RemoteAccessService');
const getRemoteSessionService = () => container.resolve(RemoteSessionService);
const getStorageManager = (): FileStorageManager => {
  try {
    return container.resolve<FileStorageManager>('FileStorageManager');
  } catch {
    return container.resolve<FileStorageManager>('StorageManager');
  }
};

const resolveWorkspaceAuthAgentId = async (req: RemoteAccessRequest): Promise<string | null> => {
  const existingAgentId = typeof req.agentId === 'string' ? req.agentId.trim() : '';
  if (existingAgentId) {
    return existingAgentId;
  }

  const workspaceId = extractExpectedAglitReferenceId(req);
  if (!workspaceId) {
    return null;
  }

  try {
    const resolvedAgentId = await resolveManagedWorkspacePrimaryAgentId(
      getStorageManager(),
      workspaceId
    );
    const normalizedAgentId = typeof resolvedAgentId === 'string' ? resolvedAgentId.trim() : '';
    if (normalizedAgentId) {
      req.agentId = normalizedAgentId;
      return normalizedAgentId;
    }
  } catch (error) {
    console.warn(
      `⚠️ [RemoteAccessAuth] Failed to resolve primary assistant for workspace ${workspaceId}:`,
      error
    );
  }

  req.agentId = 'root-agent';
  return req.agentId;
};

interface ResolvedSession {
  authMode: PublicChatAuthMode | null;
  apiKey: string | null;
  authenticatedEmail: string | null;
  sessionId: string | null;
  deviceId?: string | null;
  cryptoEnabled: boolean;
  keyHint?: string;
  aglitAccess?: AglitReferenceAccess | null;
}

interface ResolvedPublicEmailAccess {
  authMode: PublicChatAuthMode;
  allowedEmailPatterns: string[];
  referenceAccess: AglitReferenceAccess | null;
}

export interface PublicAuthRequestBody {
  apiKey?: string;
  email?: string;
  code?: string;
  requestCode?: boolean;
  cryptoEnabled?: boolean;
  challengeId?: string;
  clientInstanceId?: string;
  deviceLabel?: string;
  signingPublicKey?: string;
  signingKeyAlgorithm?: 'Ed25519' | 'RSA-SHA256';
  encryptionPublicKey?: string;
  encryptionKeyAlgorithm?: 'ECDH-P256';
}

export interface PublicRouteAuthResult {
  authMode: PublicChatAuthMode;
  apiKey: string | null;
  authenticatedEmail: string | null;
  sessionId: string | null;
  keyHint?: string;
  aglitAccess: AglitReferenceAccess | null;
}

export interface PublicRouteResolvedAuthState extends PublicRouteAuthResult {
  authenticated: boolean;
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
  const headerCandidates = [
    'x-aglit-remote-ip',
    'cf-connecting-ip',
    'true-client-ip',
    'x-real-ip',
    'x-forwarded-for',
  ];
  for (const header of headerCandidates) {
    const raw = sanitizeHeaderValue(req.headers?.[header]);
    if (!raw) {
      continue;
    }
    const [first] = raw.split(',');
    const trimmed = first?.trim();
    if (trimmed) {
      return trimmed;
    }
  }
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

const isDeviceRemoteAuthRequest = (
  req: RemoteAccessRequest,
  body?: PublicAuthRequestBody | null
): boolean => {
  if (extractExpectedAglitReferenceId(req, body ?? null)) {
    return false;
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
  sessionToken: string | null
) => ({
  authenticated: true,
  requiresTwoFactor: false,
  sessionId: session.sessionId,
  ...(sessionToken ? { sessionToken } : {}),
  ...(session.encryptionServerPublicKey
    ? { serverEncryptionPublicKey: session.encryptionServerPublicKey }
    : {}),
  signingKeyRegistered: Boolean(session.signingPublicKey),
  encryptionKeyRegistered: Boolean(session.encryptionPublicKey),
});

const buildWorkspaceRemoteSessionBootstrapPayload = (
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

const resolveWorkspaceRemoteSessionBootstrap = async (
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
  const normalizedEmail = userEmail.trim().toLowerCase();
  if (!normalizedEmail) {
    return null;
  }

  const remoteSessionService = getRemoteSessionService();
  const userAgent = req.get('user-agent') ?? undefined;
  const clientInstanceId = getClientInstanceId(req, body);
  const clientIp = getClientIpAddress(req);
  const host = req.get('Host') ?? undefined;
  const existingToken = getRemoteSessionToken(req);
  const shouldForceNewSession = options.forceNewSession === true;

  if (!shouldForceNewSession && existingToken) {
    const tokenResult = await remoteSessionService.validateSessionToken({
      userEmail: normalizedEmail,
      sessionToken: existingToken,
      userAgent,
      ipAddress: clientIp,
    });
    if (tokenResult.session) {
      RemoteAccessChatPageService.setRemoteSessionCookie(res, existingToken, host);
      return buildWorkspaceRemoteSessionBootstrapPayload(tokenResult.session, existingToken);
    }
  }

  if (!shouldForceNewSession) {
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
      if (rotatedToken) {
        RemoteAccessChatPageService.setRemoteSessionCookie(res, rotatedToken, host);
      }
      return buildWorkspaceRemoteSessionBootstrapPayload(deviceResult.session, rotatedToken);
    }
  }

  if (!options.createIfMissing) {
    return null;
  }

  const encryptionPublicKey =
    typeof body?.encryptionPublicKey === 'string' ? body.encryptionPublicKey.trim() : '';
  if (!encryptionPublicKey) {
    throw new Error('Encryption public key is required.');
  }

  const deviceFingerprint = remoteSessionService.computeDeviceFingerprint(
    normalizedEmail,
    userAgent,
    clientInstanceId
  );
  const result = await remoteSessionService.createSessionForAuthenticatedDevice({
    userEmail: normalizedEmail,
    deviceFingerprint,
    deviceLabel: getRemoteDeviceLabel(req, body),
    userAgent,
    ipAddress: clientIp,
    signingPublicKey:
      typeof body?.signingPublicKey === 'string' ? body.signingPublicKey.trim() : null,
    signingKeyAlgorithm: body?.signingKeyAlgorithm ?? null,
    encryptionPublicKey,
    encryptionKeyAlgorithm: body?.encryptionKeyAlgorithm ?? null,
  });

  if (!result.success || !result.session || !result.sessionToken) {
    throw new Error(result.message ?? 'Failed to create remote session.');
  }

  RemoteAccessChatPageService.setRemoteSessionCookie(res, result.sessionToken, host);
  return {
    ...buildWorkspaceRemoteSessionBootstrapPayload(result.session, result.sessionToken),
    ...(result.serverEncryptionPublicKey
      ? { serverEncryptionPublicKey: result.serverEncryptionPublicKey }
      : {}),
    signingKeyRegistered: result.signingKeyRegistered === true,
    encryptionKeyRegistered: result.encryptionKeyRegistered === true,
  };
};

const handleDeviceRemoteRouteAuthState = async (
  req: RemoteAccessRequest,
  res: Response
): Promise<boolean> => {
  if (!isDeviceRemoteAuthRequest(req)) {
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

  const remoteSessionService = getRemoteSessionService();
  const userAgent = req.get('user-agent') ?? undefined;
  const clientInstanceId = getClientInstanceId(req);
  const clientIp = getClientIpAddress(req);
  const host = req.get('Host') ?? undefined;
  const existingToken = getRemoteSessionToken(req);
  const shouldResetChallenge =
    req.query?.resetChallenge === '1' ||
    sanitizeHeaderValue(req.headers?.['x-aglit-force-challenge-reset']) === '1';

  if (!shouldResetChallenge && existingToken) {
    const tokenResult = await remoteSessionService.validateSessionToken({
      userEmail: trustedOAuthEmail,
      sessionToken: existingToken,
      userAgent,
      ipAddress: clientIp,
    });
    if (tokenResult.session) {
      RemoteAccessChatPageService.setRemoteSessionCookie(res, existingToken, host);
      res.json(buildRemoteSessionAuthSuccessPayload(tokenResult.session, existingToken));
      return true;
    }
  }

  if (!shouldResetChallenge) {
    const deviceResult = await remoteSessionService.findActiveSessionForDevice({
      userEmail: trustedOAuthEmail,
      userAgent,
      clientInstanceId,
      ipAddress: clientIp,
    });
    if (deviceResult.session) {
      const rotatedToken = await remoteSessionService.rotateSessionToken(
        deviceResult.session.sessionId
      );
      if (rotatedToken) {
        RemoteAccessChatPageService.setRemoteSessionCookie(res, rotatedToken, host);
      }
      res.json(buildRemoteSessionAuthSuccessPayload(deviceResult.session, rotatedToken));
      return true;
    }
  }

  const deviceFingerprint = remoteSessionService.computeDeviceFingerprint(
    trustedOAuthEmail,
    userAgent,
    clientInstanceId
  );
  const challenge = await remoteSessionService.ensurePendingChallenge(
    {
      userEmail: trustedOAuthEmail,
      deviceFingerprint,
      deviceLabel: getRemoteDeviceLabel(req),
      userAgent,
      ipAddress: clientIp,
    },
    {
      reset: shouldResetChallenge,
    }
  );

  res.json({
    authenticated: false,
    requiresTwoFactor: true,
    reason: 'challenge_required',
    challenge,
  });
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

  const encryptionPublicKey =
    typeof body?.encryptionPublicKey === 'string' ? body.encryptionPublicKey.trim() : '';
  if (!encryptionPublicKey) {
    res.status(400).json({
      authenticated: false,
      requiresTwoFactor: true,
      reason: 'challenge_required',
      message: 'Encryption public key is required.',
    });
    return true;
  }

  const remoteSessionService = getRemoteSessionService();
  const userAgent = req.get('user-agent') ?? undefined;
  const clientInstanceId = getClientInstanceId(req, body);
  const clientIp = getClientIpAddress(req);
  const host = req.get('Host') ?? undefined;
  const deviceFingerprint = remoteSessionService.computeDeviceFingerprint(
    trustedOAuthEmail,
    userAgent,
    clientInstanceId
  );

  const challengeId = typeof body?.challengeId === 'string' ? body.challengeId.trim() : '';
  const code = typeof body?.code === 'string' ? body.code.trim() : '';

  const result =
    challengeId && code
      ? await remoteSessionService.verifyChallenge({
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
        })
      : await remoteSessionService.createSessionForAuthenticatedDevice({
          userEmail: trustedOAuthEmail,
          deviceFingerprint,
          deviceLabel: getRemoteDeviceLabel(req, body),
          userAgent,
          ipAddress: clientIp,
          signingPublicKey:
            typeof body?.signingPublicKey === 'string' ? body.signingPublicKey.trim() : null,
          signingKeyAlgorithm: body?.signingKeyAlgorithm ?? null,
          encryptionPublicKey,
          encryptionKeyAlgorithm: body?.encryptionKeyAlgorithm ?? null,
        });

  if (result.success && result.session && result.sessionToken) {
    RemoteAccessChatPageService.setRemoteSessionCookie(res, result.sessionToken, host);
    res.status(challengeId && code ? 200 : 201).json({
      ...buildRemoteSessionAuthSuccessPayload(result.session, result.sessionToken),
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
    if (rotatedToken) {
      RemoteAccessChatPageService.setRemoteSessionCookie(res, rotatedToken, host);
    }
    res.status(200).json(buildRemoteSessionAuthSuccessPayload(result.session, rotatedToken));
    return true;
  }

  res.status(401).json({
    authenticated: false,
    requiresTwoFactor: true,
    reason: result.reason ?? 'challenge_required',
    message: result.message ?? 'Verification failed.',
    ...(result.session ? { sessionId: result.session.sessionId } : {}),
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

const normalizeCompanyLogoUrlForRequest = (
  req: RemoteAccessRequest,
  companyLogoUrl: unknown
): string | undefined => {
  const raw = typeof companyLogoUrl === 'string' ? companyLogoUrl.trim() : '';
  if (!raw) {
    return undefined;
  }
  if (raw.startsWith('/remote-access/assets/company-assets/')) {
    return raw;
  }
  try {
    const url = new URL(raw);
    if (
      url.pathname.startsWith('/remote-access/assets/company-assets/') &&
      (url.hostname === 'app.aglit.ai' || url.hostname.endsWith('.aglit.ai'))
    ) {
      return `${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    return raw;
  }
  return raw;
};

const normalizeAglitAccessForRequest = (
  req: RemoteAccessRequest,
  aglitAccess: AglitReferenceAccess | null | undefined
): AglitReferenceAccess | null => {
  if (!aglitAccess) {
    return null;
  }
  const companyLogoUrl = normalizeCompanyLogoUrlForRequest(req, aglitAccess.companyLogoUrl);
  if (companyLogoUrl === aglitAccess.companyLogoUrl) {
    return aglitAccess;
  }
  return {
    ...aglitAccess,
    ...(companyLogoUrl ? { companyLogoUrl } : {}),
  };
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

const readRequestApiKey = (req: RemoteAccessRequest, body?: unknown): string | null => {
  const headerApiKey =
    typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
  if (headerApiKey.length > 0) {
    return headerApiKey;
  }

  const queryApiKey = getTrimmedQueryParam(req, 'apiKey') ?? getTrimmedQueryParam(req, 'api_key');
  if (queryApiKey) {
    req.headers['x-api-key'] = queryApiKey;
    return queryApiKey;
  }

  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const bodyRecord = body as Record<string, unknown>;
    const bodyApiKey =
      (typeof bodyRecord.apiKey === 'string' && bodyRecord.apiKey.trim().length > 0
        ? bodyRecord.apiKey.trim()
        : '') ||
      (typeof bodyRecord.api_key === 'string' && bodyRecord.api_key.trim().length > 0
        ? bodyRecord.api_key.trim()
        : '');
    if (bodyApiKey.length > 0) {
      req.headers['x-api-key'] = bodyApiKey;
      return bodyApiKey;
    }
  }

  return null;
};

const extractExpectedAglitReferenceId = (
  req: RemoteAccessRequest,
  body?: unknown
): string | undefined => {
  const readPathnameValue = (pathname: string): string | undefined => {
    const match = pathname.match(/^\/remote-access\/workspaces\/([^/?#]+)/);
    if (!match?.[1]) {
      return undefined;
    }
    try {
      const decoded = decodeURIComponent(match[1]).trim();
      return decoded.length > 0 ? decoded : undefined;
    } catch {
      const trimmed = match[1].trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
  };

  if (typeof req.params?.workspaceId === 'string' && req.params.workspaceId.trim().length > 0) {
    return req.params.workspaceId.trim();
  }

  const rawQuery = req.query?.workspaceId;
  const queryValue = Array.isArray(rawQuery) ? rawQuery[0] : rawQuery;
  if (typeof queryValue === 'string' && queryValue.trim().length > 0) {
    return queryValue.trim();
  }

  if (
    body &&
    typeof body === 'object' &&
    'workspaceId' in body &&
    typeof (body as { workspaceId?: unknown }).workspaceId === 'string' &&
    (body as { workspaceId: string }).workspaceId.trim().length > 0
  ) {
    return (body as { workspaceId: string }).workspaceId.trim();
  }

  const refererHeader = req.headers?.referer;
  if (typeof refererHeader === 'string') {
    try {
      const refererUrl = new URL(refererHeader);
      const fromReferer = readPathnameValue(refererUrl.pathname);
      if (fromReferer) {
        return fromReferer;
      }
    } catch {
      // Ignore malformed referer.
    }
  }

  const originalUrl = typeof req.originalUrl === 'string' ? req.originalUrl : req.url;
  if (typeof originalUrl === 'string' && originalUrl.length > 0) {
    try {
      const parsed = new URL(originalUrl, 'http://localhost');
      const fromPath = readPathnameValue(parsed.pathname);
      if (fromPath) {
        return fromPath;
      }
    } catch {
      const fromPath = readPathnameValue(originalUrl);
      if (fromPath) {
        return fromPath;
      }
    }
  }

  return undefined;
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
    Boolean(extractExpectedAglitReferenceId(req)) ||
    Boolean(extractExpectedDeviceId(req)) ||
    Boolean(getTrimmedQueryParam(req, 'workspaceId')) ||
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
  Boolean(extractExpectedAglitReferenceId(req, body)) ||
  Boolean(extractExpectedDeviceId(req, body)) ||
  Boolean(getTrimmedQueryParam(req, 'workspaceId')) ||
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
  if (normalizedEmail.endsWith('@aglit.ai')) {
    return true;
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
    req.headers['x-cloudflare-oauth-email'],
    req.headers['cf-access-authenticated-user-email'],
  ];
  for (const value of candidates) {
    const normalized = sanitizeHeaderValue(value);
    if (normalized && EMAIL_CANDIDATE_RE.test(normalized.toLowerCase())) {
      return normalized.toLowerCase();
    }
  }
  return null;
};

const fetchPublicApiEmailAuth = async (
  path: '/auth/email/request-code' | '/auth/email/verify-code',
  payload: Record<string, unknown>
): Promise<void> => {
  const input = payload as { email: string } | { email: string; code: string };
  try {
    await createDesktopPublicApiClient().invoke(path, input);
    return;
  } catch (error) {
    const isDevelopmentRuntime =
      process.env.AGLIT_RUNTIME_MODE === 'development' || process.env.NODE_ENV === 'development';
    if (!isDevelopmentRuntime) {
      throw error;
    }

    console.warn(
      '[PublicChat] Local public API email auth failed; retrying against canonical API',
      {
        path,
        error: error instanceof Error ? error.message : String(error),
      }
    );
    await createDesktopPublicApiClient('https://app.aglit.ai').invoke(path, input);
  }
};

const requestPublicApiEmailChallengeCode = async (email: string): Promise<void> => {
  await fetchPublicApiEmailAuth('/auth/email/request-code', { email });
};

const verifyPublicApiEmailChallengeCode = async (email: string, code: string): Promise<void> => {
  await fetchPublicApiEmailAuth('/auth/email/verify-code', { email, code });
};

const validatePublicRuntimeApiKey = async (
  agentId: string,
  apiKey: string,
  expectedReferenceId?: string
): Promise<{ isValid: boolean; aglitAccess?: AglitReferenceAccess }> => {
  const validation = await validateAgentOrAglitApiKey({
    agentId,
    apiKey,
    apiKeyService: getApiKeyService(),
    storageManager: getStorageManager(),
    expectedReferenceId,
  });

  if (!validation.valid) {
    return { isValid: false };
  }

  return {
    isValid: true,
    aglitAccess: validation.aglitAccess,
  };
};

const resolvePublicEmailAccess = async (
  req: RemoteAccessRequest,
  chatConfig: RemoteAccessChatConfig | null | undefined,
  body?: unknown
): Promise<ResolvedPublicEmailAccess> => {
  clearRequestApiKey(req);
  const expectedReferenceId = extractExpectedAglitReferenceId(req, body);
  const referenceAccess = normalizeAglitAccessForRequest(
    req,
    expectedReferenceId
      ? await resolveAglitReferenceAccessByReferenceId(expectedReferenceId, getStorageManager())
      : null
  );
  const configuredAuthMode = resolvePublicChatAuthMode(chatConfig);
  const configuredAllowedEmailPatterns = normalizeAllowedEmailPatterns(chatConfig);
  const workspaceAllowedEmailPatterns = normalizeAllowedEmailPatterns({
    allowedEmailPatterns: referenceAccess?.remoteAccessAllowedEmailPatterns ?? [],
  });

  if (referenceAccess) {
    return {
      authMode: 'email',
      allowedEmailPatterns: workspaceAllowedEmailPatterns,
      referenceAccess,
    };
  }

  if (configuredAuthMode === 'email') {
    return {
      authMode: 'email',
      allowedEmailPatterns: configuredAllowedEmailPatterns,
      referenceAccess,
    };
  }

  return {
    authMode: 'email',
    allowedEmailPatterns: [],
    referenceAccess,
  };
};

const validatePublicRouteSession = (
  req: RemoteAccessRequest,
  agentId: string,
  sessionId: string
): {
  agentId: string;
  authMode: PublicChatAuthMode;
  apiKey: string | null;
  authenticatedEmail: string | null;
  deviceId?: string | null;
  expiresAt: number;
  cryptoEnabled: boolean;
  keyHint?: string;
  aglitAccess?: AglitReferenceAccess | null;
} | null => {
  const remoteAccessService = getRemoteAccessService();
  const directSession = remoteAccessService.validatePublicChatSession(agentId, sessionId);
  if (directSession) {
    return {
      agentId,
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
      req.agentId = deviceSession.agentId;
      return deviceSession;
    }
  }

  const expectedReferenceId = extractExpectedAglitReferenceId(req);
  if (!expectedReferenceId) {
    return null;
  }

  const workspaceSession = remoteAccessService.validatePublicChatSessionByWorkspaceId(
    expectedReferenceId,
    sessionId
  );
  if (workspaceSession) {
    req.agentId = workspaceSession.agentId;
  }
  return workspaceSession;
};

const validatePublicChatSessionForAuthRequest = (
  req: RemoteAccessRequest,
  agentId: string,
  sessionId: string
) => validatePublicRouteSession(req, agentId, sessionId);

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

async function resolveSessionApiKey(
  req: RemoteAccessRequest,
  res: Response
): Promise<ResolvedSession> {
  const remoteAccessService = getRemoteAccessService();
  const agentId = req.agentId!;
  let authMode: PublicChatAuthMode | null = null;

  let apiKey: string | null = readRequestApiKey(req);
  let authenticatedEmail: string | null =
    typeof req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] === 'string'
      ? (req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] as string).trim().toLowerCase()
      : null;

  const cookieSessionId = getPublicChatSessionIdFromRequest(req);
  const host = req.get('Host') ?? undefined;
  let cryptoEnabled = false;
  let keyHint: string | undefined;
  let aglitAccess: AglitReferenceAccess | null = null;
  const isRemoteScopedRequest = isRemoteScopedAuthRequest(req);

  if (isRemoteScopedRequest) {
    if (req.cookies?.[PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE]) {
      RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
    }
    if (!authMode && apiKey) {
      authMode = 'api_key';
    }
    return {
      authMode,
      apiKey,
      authenticatedEmail,
      sessionId: null,
      deviceId: extractExpectedDeviceId(req),
      cryptoEnabled,
      keyHint,
      aglitAccess,
    };
  }

  if (cookieSessionId) {
    const session = validatePublicRouteSession(req, agentId, cookieSessionId);
    if (session) {
      authMode = session.authMode;
      apiKey = session.authMode === 'api_key' ? session.apiKey : null;
      authenticatedEmail = session.authenticatedEmail;
      if (session.deviceId?.trim()) {
        writeResolvedDeviceId(req, session.deviceId);
      }
      cryptoEnabled = session.cryptoEnabled;
      keyHint = session.keyHint;
      aglitAccess = session.aglitAccess ?? null;
      if (session.authMode === 'api_key' && apiKey) {
        req.headers['x-api-key'] = apiKey;
      } else {
        delete req.headers['x-api-key'];
      }
      if (authenticatedEmail) {
        req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = authenticatedEmail;
      }
      RemoteAccessChatPageService.setPublicChatSessionCookie(res, cookieSessionId, host);
    } else {
      RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
    }
  }

  if (!authMode && apiKey) {
    authMode = 'api_key';
  }
  return {
    authMode,
    apiKey,
    authenticatedEmail,
    sessionId: cookieSessionId,
    deviceId: extractExpectedDeviceId(req),
    cryptoEnabled,
    keyHint,
    aglitAccess,
  };
}

const tryRestorePublicEmailSessionFromLoginLink = async (
  req: RemoteAccessRequest,
  res: Response,
  agentId: string,
  host: string | undefined,
  referenceAccess: AglitReferenceAccess | null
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
    agentId,
    loginToken,
    requestedSessionId ?? undefined
  );
  if (!payload) {
    return null;
  }

  const remainingTtlMs = Math.max(1000, payload.expiresAt - Date.now());
  const restored = getRemoteAccessService().createPublicChatEmailSession(
    agentId,
    payload.authenticatedEmail,
    {
      aglitAccess: referenceAccess,
      deviceId: requestedDeviceId ?? null,
      ttlMs: remainingTtlMs,
    }
  );
  RemoteAccessChatPageService.setPublicChatSessionCookie(res, restored.sessionId, host);
  req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = payload.authenticatedEmail;
  return {
    sessionId: restored.sessionId,
    expiresAt: restored.expiresAt,
    authenticatedEmail: payload.authenticatedEmail,
  };
};

const resolveWorkspaceAuthenticatedEmail = async (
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
  const expectedReferenceId = extractExpectedAglitReferenceId(req, requestBody ?? req.body);
  const expectedDeviceId = extractExpectedDeviceId(req, requestBody ?? req.body);
  const requestApiKey = readRequestApiKey(req);

  const { authMode, allowedEmailPatterns, referenceAccess } = await resolvePublicEmailAccess(
    req,
    chatConfig,
    requestBody ?? req.body
  );
  const configuredAuthMode = resolvePublicChatAuthMode(chatConfig);
  const {
    authMode: sessionAuthMode,
    apiKey: initialApiKey,
    authenticatedEmail,
    sessionId,
    deviceId: sessionDeviceId,
    keyHint,
    aglitAccess: sessionAglitAccess,
  } = await resolveSessionApiKey(req, res);
  const normalizedSessionAglitAccess = normalizeAglitAccessForRequest(req, sessionAglitAccess);
  const resolvedAgentId = req.agentId!;
  const scopedReferenceIdForValidation =
    expectedReferenceId ??
    normalizedSessionAglitAccess?.workspaceId ??
    referenceAccess?.workspaceId ??
    undefined;
  const isRemoteScopedRequest = isRemoteScopedAuthRequest(req, requestBody ?? req.body);

  if (isRemoteScopedRequest) {
    const workspaceAuthenticatedEmail =
      authenticatedEmail ?? (await resolveWorkspaceAuthenticatedEmail(req));
    if (
      workspaceAuthenticatedEmail &&
      isAllowedEmailForPatterns(workspaceAuthenticatedEmail, allowedEmailPatterns)
    ) {
      clearRequestApiKey(req);
      writeResolvedDeviceId(req, sessionDeviceId ?? expectedDeviceId ?? null);
      req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = workspaceAuthenticatedEmail;
      return {
        authenticated: true,
        authMode: 'email',
        apiKey: null,
        authenticatedEmail: workspaceAuthenticatedEmail,
        sessionId: null,
        requiresApiKey: false,
        requiresEmail: false,
        aglitAccess: normalizedSessionAglitAccess ?? referenceAccess ?? null,
      };
    }

    const trustedOAuthEmail = getTrustedOAuthEmail(req);
    if (trustedOAuthEmail && isAllowedEmailForPatterns(trustedOAuthEmail, allowedEmailPatterns)) {
      clearRequestApiKey(req);
      writeResolvedDeviceId(req, expectedDeviceId ?? null);
      req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = trustedOAuthEmail;
      return {
        authenticated: true,
        authMode: 'email',
        apiKey: null,
        authenticatedEmail: trustedOAuthEmail,
        sessionId: null,
        requiresApiKey: false,
        requiresEmail: false,
        aglitAccess: referenceAccess,
      };
    }

    return {
      authenticated: false,
      authMode: 'email',
      apiKey: null,
      authenticatedEmail: null,
      sessionId: null,
      aglitAccess: referenceAccess ?? normalizedSessionAglitAccess ?? null,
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
      apiKey: null,
      authenticatedEmail,
      sessionId,
      requiresApiKey: false,
      requiresEmail: false,
      aglitAccess: normalizedSessionAglitAccess ?? referenceAccess ?? null,
    };
  }

  if (
    sessionAuthMode !== 'email' ||
    !sessionId ||
    !authenticatedEmail ||
    !isAllowedEmailForPatterns(authenticatedEmail, allowedEmailPatterns)
  ) {
    const trustedOAuthEmail = getTrustedOAuthEmail(req);
    if (trustedOAuthEmail && isAllowedEmailForPatterns(trustedOAuthEmail, allowedEmailPatterns)) {
      const created = getRemoteAccessService().createPublicChatEmailSession(
        resolvedAgentId,
        trustedOAuthEmail,
        { aglitAccess: referenceAccess, deviceId: expectedDeviceId ?? null }
      );
      RemoteAccessChatPageService.setPublicChatSessionCookie(res, created.sessionId, host);
      clearRequestApiKey(req);
      writeResolvedDeviceId(req, expectedDeviceId ?? null);
      req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] = trustedOAuthEmail;
      return {
        authenticated: true,
        authMode,
        apiKey: null,
        authenticatedEmail: trustedOAuthEmail,
        sessionId: created.sessionId,
        requiresApiKey: false,
        requiresEmail: false,
        aglitAccess: referenceAccess,
      };
    }

    const restoredLoginSession = await tryRestorePublicEmailSessionFromLoginLink(
      req,
      res,
      resolvedAgentId,
      host,
      referenceAccess
    );
    if (restoredLoginSession) {
      clearRequestApiKey(req);
      writeResolvedDeviceId(req, expectedDeviceId ?? null);
      req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] =
        restoredLoginSession.authenticatedEmail;
      return {
        authenticated: true,
        authMode,
        apiKey: null,
        authenticatedEmail: restoredLoginSession.authenticatedEmail,
        sessionId: restoredLoginSession.sessionId,
        requiresApiKey: false,
        requiresEmail: false,
        aglitAccess: referenceAccess,
      };
    }

    if (isRemoteScopedRequest) {
      if (sessionId) {
        getRemoteAccessService().revokePublicChatSession(resolvedAgentId, sessionId);
        RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
      }
      return {
        authenticated: false,
        authMode: 'email',
        apiKey: null,
        authenticatedEmail: null,
        sessionId: null,
        aglitAccess: referenceAccess ?? normalizedSessionAglitAccess ?? null,
        requiresApiKey: false,
        requiresEmail: true,
      };
    }

    if (sessionId) {
      getRemoteAccessService().revokePublicChatSession(resolvedAgentId, sessionId);
      RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
    }
    return {
      authenticated: false,
      authMode,
      apiKey: null,
      authenticatedEmail: null,
      sessionId: null,
      aglitAccess: referenceAccess ?? normalizedSessionAglitAccess ?? null,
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
    apiKey: null,
    authenticatedEmail,
    sessionId,
    requiresApiKey: false,
    requiresEmail: false,
    aglitAccess: normalizedSessionAglitAccess ?? referenceAccess ?? null,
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
    apiKey: authState.apiKey,
    authenticatedEmail: authState.authenticatedEmail,
    sessionId: authState.sessionId,
    ...(authState.keyHint ? { keyHint: authState.keyHint } : {}),
    aglitAccess: authState.aglitAccess,
  };
};

const createPublicRouteAuthSession = async (
  req: RemoteAccessRequest,
  res: Response,
  chatConfig: RemoteAccessChatConfig | null | undefined,
  body?: PublicAuthRequestBody
): Promise<void> => {
  const host = req.get('Host') ?? undefined;
  const isRemoteScopedRequest = isRemoteScopedAuthRequest(req, body ?? null);
  if (isRemoteScopedRequest) {
    RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
  }
  const {
    authMode: resolvedAuthMode,
    allowedEmailPatterns,
    referenceAccess,
  } = await resolvePublicEmailAccess(req, chatConfig, body ?? null);
  let authMode = resolvedAuthMode;
  const normalizedHost = (req.get('host') || req.hostname || '').trim().toLowerCase();
  const isLocalDevHost =
    normalizedHost === 'localhost' ||
    normalizedHost.startsWith('localhost:') ||
    normalizedHost === '127.0.0.1' ||
    normalizedHost.startsWith('127.0.0.1:') ||
    normalizedHost.endsWith('.localhost') ||
    normalizedHost.includes('.localhost:');

  const runEmailAuthFlow = async (): Promise<void> => {
    const normalizedEmail = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const normalizedCode = typeof body?.code === 'string' ? body.code.trim() : '';
    const isRequestCode = body?.requestCode === true;
    const trustedOAuthEmail = getTrustedOAuthEmail(req);

    if (
      !isRequestCode &&
      !normalizedCode &&
      trustedOAuthEmail &&
      isAllowedEmailForPatterns(trustedOAuthEmail, allowedEmailPatterns)
    ) {
      const remoteSessionBootstrap = await resolveWorkspaceRemoteSessionBootstrap(
        req,
        res,
        trustedOAuthEmail,
        body,
        {
          createIfMissing: isRemoteScopedRequest,
          forceNewSession: typeof body?.encryptionPublicKey === 'string',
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
        aglitAccess: referenceAccess,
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

    if (!isAllowedEmailForPatterns(normalizedEmail, allowedEmailPatterns)) {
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

    const remoteSessionBootstrap = await resolveWorkspaceRemoteSessionBootstrap(
      req,
      res,
      normalizedEmail,
      body,
      {
        createIfMissing: isRemoteScopedRequest,
        forceNewSession: typeof body?.encryptionPublicKey === 'string',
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
      authenticatedEmail: normalizedEmail,
      aglitAccess: referenceAccess,
      ...(remoteSessionBootstrap ?? {}),
    });
  };

  if (isRemoteScopedAuthRequest(req, body ?? null) && isLocalDevHost) {
    const allowedDomain = getSingleAllowedEmailDomain(allowedEmailPatterns);
    const localDevEmail =
      allowedDomain && allowedDomain.trim().length > 0
        ? `local-dev@${allowedDomain.trim().toLowerCase()}`
        : 'local-dev@example.com';
    const remoteSessionBootstrap = await resolveWorkspaceRemoteSessionBootstrap(
      req,
      res,
      localDevEmail,
      body,
      {
        createIfMissing: isRemoteScopedRequest,
        forceNewSession: typeof body?.encryptionPublicKey === 'string',
      }
    );
    if (isRemoteScopedRequest && !remoteSessionBootstrap) {
      throw new Error('Remote-scoped authentication requires a remote session bootstrap.');
    }
    res.status(201).json({
      authenticated: true,
      authMode: 'email',
      requiresApiKey: false,
      requiresEmail: false,
      authenticatedEmail: localDevEmail,
      aglitAccess: referenceAccess,
      ...(remoteSessionBootstrap ?? {}),
    });
    return;
  }

  authMode = 'email';
  await runEmailAuthFlow();
};

export const handleCreatePublicRouteAuthSession = async (
  req: RemoteAccessRequest,
  res: Response
): Promise<void> => {
  try {
    const body = req.body as PublicAuthRequestBody | undefined;
    if (await handleDeviceRemoteRouteAuthSessionCreate(req, res, body)) {
      return;
    }
    const agentId = await resolveWorkspaceAuthAgentId(req);
    if (!agentId) {
      res.status(400).json({
        error: 'invalid_request',
        message: 'Unable to resolve agent for remote chat auth session creation',
      });
      return;
    }
    const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
    await createPublicRouteAuthSession(req, res, chatConfig, body);
  } catch (error) {
    console.error('❌ [RemoteAccessAuth] Failed to create session:', error);
    res.status(500).json({
      error: 'session_creation_failed',
      message: 'Failed to create remote chat session',
    });
  }
};

export const handleGetPublicRouteAuthState = async (
  remoteReq: RemoteAccessRequest,
  res: Response
): Promise<void> => {
  try {
    if (await handleDeviceRemoteRouteAuthState(remoteReq, res)) {
      return;
    }
    const agentId = await resolveWorkspaceAuthAgentId(remoteReq);
    if (!agentId) {
      res.status(400).json({
        error: 'invalid_request',
        message: 'Unable to resolve agent for remote chat auth state',
      });
      return;
    }
    const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
    const { allowedEmailPatterns, referenceAccess } = await resolvePublicEmailAccess(
      remoteReq,
      chatConfig
    );

    const isRemoteScopedRequest = isRemoteScopedAuthRequest(remoteReq);

    if (isRemoteScopedRequest) {
      const normalizedHost = (remoteReq.get('host') || remoteReq.hostname || '')
        .trim()
        .toLowerCase();
      const isLocalDevHost =
        normalizedHost === 'localhost' ||
        normalizedHost.startsWith('localhost:') ||
        normalizedHost === '127.0.0.1' ||
        normalizedHost.startsWith('127.0.0.1:') ||
        normalizedHost.endsWith('.localhost') ||
        normalizedHost.includes('.localhost:');

      if (isLocalDevHost) {
        const allowedDomain = getSingleAllowedEmailDomain(allowedEmailPatterns);
        const localDevEmail =
          allowedDomain && allowedDomain.trim().length > 0
            ? `local-dev@${allowedDomain.trim().toLowerCase()}`
            : 'local-dev@example.com';
        const remoteSessionBootstrap = await resolveWorkspaceRemoteSessionBootstrap(
          remoteReq,
          res,
          localDevEmail,
          undefined,
          {
            createIfMissing: false,
          }
        );
        res.json({
          authenticated: true,
          authMode: 'email',
          requiresApiKey: false,
          requiresEmail: false,
          authenticatedEmail: localDevEmail,
          aglitAccess: referenceAccess ?? null,
          ...(remoteSessionBootstrap ?? {}),
        });
        return;
      }

      const authResult = await ensurePublicRouteAuth(remoteReq, res, chatConfig);
      if (!authResult) {
        return;
      }

      const remoteSessionBootstrap = authResult.authenticatedEmail
        ? await resolveWorkspaceRemoteSessionBootstrap(
            remoteReq,
            res,
            authResult.authenticatedEmail
          )
        : null;

      res.json({
        authenticated: true,
        authMode: 'email',
        requiresApiKey: false,
        requiresEmail: false,
        ...(authResult.authenticatedEmail
          ? { authenticatedEmail: authResult.authenticatedEmail }
          : {}),
        aglitAccess: authResult.aglitAccess ?? referenceAccess ?? null,
        ...(remoteSessionBootstrap ?? {}),
      });
      return;
    }

    const authResult = await ensurePublicRouteAuth(remoteReq, res, chatConfig);
    if (!authResult) {
      return;
    }

    const session =
      authResult.sessionId != null
        ? validatePublicChatSessionForAuthRequest(remoteReq, agentId, authResult.sessionId)
        : null;

    res.json({
      authenticated: true,
      authMode: authResult.authMode,
      requiresApiKey: authResult.authMode === 'api_key',
      requiresEmail: false,
      ...(authResult.sessionId ? { sessionId: authResult.sessionId } : {}),
      ...(session?.expiresAt ? { expiresAt: session.expiresAt } : {}),
      ...(authResult.authenticatedEmail
        ? { authenticatedEmail: authResult.authenticatedEmail }
        : {}),
      ...(authResult.authMode === 'api_key'
        ? {
            cryptoEnabled: session?.cryptoEnabled === true,
            ...(session?.cryptoEnabled === true && session?.keyHint
              ? { keyHint: session.keyHint }
              : {}),
          }
        : {}),
      aglitAccess: authResult.aglitAccess ?? referenceAccess ?? null,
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
              agentId: remoteReq.agentId ?? null,
              workspaceId: extractExpectedAglitReferenceId(remoteReq) ?? null,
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

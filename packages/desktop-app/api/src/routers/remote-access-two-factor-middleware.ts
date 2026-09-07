import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { Request, RequestHandler, Response } from 'express';
import { container } from 'tsyringe';
import type {
  EncryptionKeyAlgorithm,
  RemoteClientSession,
  RemoteSessionFailureReason,
} from '@aglit-ai/types';
import { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { SystemSettingsService } from '../services/system-settings-service';
import {
  REMOTE_SESSION_COOKIE,
  RemoteSessionService,
} from '../services/remote/remote-session-service';
import type { EncryptedPayloadEnvelope } from '../services/remote/remote-session-service';
import {
  verifyRemoteWorkerEmailIdentity,
  verifyRemoteWorkerIdentity,
} from '../utils/remote-worker-identity';
import { RemoteAccessAssetsServer } from './remote-access-assets-server';

/**
 * @deprecated / implementation detail only.
 *
 * All usage of remote auth enforcement now goes through the SINGLE CONSOLIDATED
 * `remoteAccessSecurity` (in remote-api-access-security-middleware.ts).
 *
 * The router applies ONLY that one middleware.
 *
 * Key flow (per requirement):
 * - If 2FA required (isAnywhereAccessTwoFactorRequired, unless AGLIT_MANAGED_DEVICE bypass):
 *     2FA code (challenge verify) MUST happen BEFORE any E2E key exchange
 *     (client sending encryptionPublicKey to get serverEncryptionPublicKey + token).
 * - If not required: key exchange is immediate; server generates its ECDH pair,
 *   registers client's pub, returns its pub, both derive the AES-GCM key and sync.
 * - Subsequent /remote-access/api calls (init, execute, getAgent for streams, etc.)
 *   then get proper remoteSession + encryptionKey attached, with signing + body
 *   crypto.
 *
 * This (plus the cache invalidation on key rotation and client-side repair robustness)
 * resolves the repeated "aes/gcm: invalid ghash tag", repair storms, and 4xx on
 * scoped desktop live stream paths.
 */

const AUTH_ROUTE = '/auth';
const HEADER_REMOTE_SESSION = 'x-aglit-remote-session';
const HEADER_CLIENT_INSTANCE = 'x-aglit-client-instance';
const HEADER_DEVICE_LABEL = 'x-aglit-device-label';
const HEADER_REQUEST_NONCE = 'x-aglit-request-nonce';
const HEADER_REQUEST_SIGNATURE = 'x-aglit-request-signature';
const HEADER_SERVER_ENCRYPTION_KEY = 'x-aglit-server-encryption-key';
const ENCRYPTED_RESPONSE_HEADER = 'x-aglit-encrypted';
const RESPONSE_ENCRYPTION_FLAG = Symbol('aglitResponseEncryption');
const RESPONSE_ENCRYPTION_KEY = Symbol('aglitResponseEncryptionKey');
const RESPONSE_ENCRYPTION_BYPASS = Symbol('aglitResponseEncryptionBypass');

type RemoteAccessEncryptedBodyRequest = RemoteAccessRequest & {
  decryptedBody?: unknown;
};

const isUnsignedSessionAssetSafeRequest = (req: Request, isSafeMethod: boolean): boolean => {
  if (!isSafeMethod) {
    return false;
  }
  const requestPath = req.path || '';
  return (
    requestPath.startsWith('/session-assets/') || requestPath.startsWith('/session-live-streams/')
  );
};

const ensureExposedHeaders = (res: Response, headers: string[]): void => {
  const existing = res.getHeader('Access-Control-Expose-Headers');
  const current =
    typeof existing === 'string'
      ? existing
          .split(',')
          .map(entry => entry.trim())
          .filter(Boolean)
      : [];
  const normalized = new Set(current.map(value => value.toLowerCase()));
  let updated = false;
  for (const header of headers) {
    const trimmed = header.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!normalized.has(key)) {
      normalized.add(key);
      current.push(trimmed);
      updated = true;
    }
  }
  if (updated) {
    res.setHeader('Access-Control-Expose-Headers', current.join(', '));
  }
};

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

const getHeaderValue = (req: RemoteAccessRequest, name: string): string | null =>
  sanitizeHeaderValue(req.headers?.[name]);

const fingerprintBufferForLog = (value: Buffer): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 12);

const fingerprintValueForLog = (value: unknown): string | null => {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized) {
    return null;
  }
  return createHash('sha256').update(normalized).digest('hex').slice(0, 12);
};

const getClientInstanceId = (req: RemoteAccessRequest): string | null => {
  const header = getHeaderValue(req, HEADER_CLIENT_INSTANCE);
  if (header) {
    return header;
  }
  const queryValue =
    typeof req.query?.clientInstanceId === 'string' ? req.query.clientInstanceId.trim() : '';
  return queryValue.length > 0 ? queryValue : null;
};

interface SignatureInfo {
  nonce: string | null;
  signature: string | null;
  timestamp: string | null;
  source: 'header' | 'query' | null;
}

const wrapResponseEncryption = (
  res: Response,
  encryptionKey: Buffer,
  sessionService: RemoteSessionService
): void => {
  (res as unknown as Record<symbol, unknown>)[RESPONSE_ENCRYPTION_KEY] = encryptionKey;
  if ((res as unknown as Record<symbol, unknown>)[RESPONSE_ENCRYPTION_FLAG]) {
    return;
  }

  const originalJson = res.json.bind(res);
  res.json = (body: unknown) => {
    if ((res as unknown as Record<symbol, unknown>)[RESPONSE_ENCRYPTION_BYPASS]) {
      res.removeHeader(ENCRYPTED_RESPONSE_HEADER);
      return originalJson(body);
    }
    if (sessionService.isEncryptedEnvelope(body)) {
      res.setHeader(ENCRYPTED_RESPONSE_HEADER, '1');
      ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
      return originalJson(body);
    }
    const activeEncryptionKey =
      ((res as unknown as Record<symbol, unknown>)[RESPONSE_ENCRYPTION_KEY] as
        | Buffer
        | undefined) ?? encryptionKey;
    const encrypted = sessionService.encryptPayloadWithKey(activeEncryptionKey, body);
    res.setHeader(ENCRYPTED_RESPONSE_HEADER, '1');
    ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
    return originalJson(encrypted);
  };

  (res as unknown as Record<symbol, unknown>)[RESPONSE_ENCRYPTION_FLAG] = true;
};

const decryptRequestBodyIfNeeded = async (
  req: RemoteAccessRequest,
  res: Response,
  encryptionKey: Buffer,
  sessionService: RemoteSessionService
): Promise<boolean> => {
  const payload = req.body as EncryptedPayloadEnvelope | undefined;
  if (!sessionService.isEncryptedEnvelope(payload)) {
    return true;
  }

  try {
    const decrypted = sessionService.decryptPayloadWithKey(encryptionKey, payload);
    req.body = decrypted;
    (req as RemoteAccessEncryptedBodyRequest).decryptedBody = decrypted;
    return true;
  } catch (error) {
    const remoteUserEmail = req.remoteUser?.email;
    if (remoteUserEmail) {
      const originalSessionId = req.remoteSession?.sessionId ?? null;
      const activeSessions = await sessionService.findActiveSessionsForDevice({
        userEmail: remoteUserEmail,
        userAgent: req.get('user-agent') ?? undefined,
        clientInstanceId: getClientInstanceId(req),
        ipAddress: getClientIpAddress(req as Request),
      });
      for (const candidate of activeSessions) {
        if (candidate.sessionId === req.remoteSession?.sessionId) {
          continue;
        }
        try {
          const candidateEncryptionContext = await sessionService.getEncryptionContext(
            candidate.sessionId
          );
          const decrypted = sessionService.decryptPayloadWithKey(
            candidateEncryptionContext.key,
            payload
          );
          req.remoteSession = candidate;
          req.encryptionKey = candidateEncryptionContext.key;
          req.encryptionKeyAlgorithm =
            candidateEncryptionContext.algorithm as EncryptionKeyAlgorithm;
          (res as unknown as Record<symbol, unknown>)[RESPONSE_ENCRYPTION_KEY] =
            candidateEncryptionContext.key;
          const serverPublicKey = await sessionService.getServerEncryptionPublicKey(
            candidate.sessionId
          );
          if (serverPublicKey) {
            res.setHeader(HEADER_SERVER_ENCRYPTION_KEY, serverPublicKey);
            ensureExposedHeaders(res, [HEADER_SERVER_ENCRYPTION_KEY, 'X-Aglit-Encrypted']);
          }
          req.body = decrypted;
          (req as RemoteAccessEncryptedBodyRequest).decryptedBody = decrypted;
          console.warn('[RemoteAccess] Recovered encrypted request with alternate session key', {
            path: req.originalUrl ?? req.url,
            method: req.method,
            originalSessionId,
            recoveredSessionId: candidate.sessionId,
          });
          return true;
        } catch {
          // Try the next active session for this browser/device binding.
        }
      }
    }

    const serverPublicKey = req.remoteSession?.sessionId
      ? await sessionService.getServerEncryptionPublicKey(req.remoteSession.sessionId)
      : null;
    if (serverPublicKey) {
      res.setHeader(HEADER_SERVER_ENCRYPTION_KEY, serverPublicKey);
      ensureExposedHeaders(res, [HEADER_SERVER_ENCRYPTION_KEY]);
    }
    (res as unknown as Record<symbol, unknown>)[RESPONSE_ENCRYPTION_BYPASS] = true;
    console.error('❌ [RemoteAccess] Failed to decrypt request payload:', error);
    const logContext = {
      path: req.originalUrl ?? req.url,
      method: req.method,
      sessionId: req.remoteSession?.sessionId ?? null,
      encryptionKeyFingerprint: fingerprintBufferForLog(encryptionKey),
      clientEncryptionKeyFingerprint: fingerprintValueForLog(
        req.remoteSession?.encryptionPublicKey
      ),
      serverEncryptionKeyFingerprint: fingerprintValueForLog(
        req.remoteSession?.encryptionServerPublicKey
      ),
      hasRemoteSession: typeof req.headers['x-aglit-remote-session'] === 'string',
      hasNonceHeader: typeof req.headers[HEADER_REQUEST_NONCE.toLowerCase()] === 'string',
      hasSignatureHeader: typeof req.headers[HEADER_REQUEST_SIGNATURE.toLowerCase()] === 'string',
    };
    console.warn(
      `[RemoteAccess] Rejecting encrypted request payload during remote session verify ${JSON.stringify(
        logContext
      )}`
    );
    res.status(401).json({
      authenticated: false,
      requiresTwoFactor: true,
      reason: 'client_key_mismatch' as RemoteSessionFailureReason,
      message: 'Encrypted payload could not be decrypted with the active session key.',
      serverEncryptionPublicKey: serverPublicKey ?? undefined,
      sessionId: req.remoteSession?.sessionId ?? undefined,
    });
    return false;
  }
};

const getSignatureInfo = (req: RemoteAccessRequest): SignatureInfo => {
  const headerNonce = getHeaderValue(req, HEADER_REQUEST_NONCE);
  const headerSig = getHeaderValue(req, HEADER_REQUEST_SIGNATURE);
  if (headerNonce && headerSig) {
    return {
      nonce: headerNonce,
      signature: headerSig,
      timestamp: null,
      source: 'header',
    };
  }

  const queryNonce = typeof req.query?._nonce === 'string' ? req.query._nonce : null;
  const querySig = typeof req.query?._sig === 'string' ? req.query._sig : null;
  const queryTs = typeof req.query?._ts === 'string' ? req.query._ts : null;
  if (queryNonce && querySig && queryTs) {
    return {
      nonce: queryNonce,
      signature: querySig,
      timestamp: queryTs,
      source: 'query',
    };
  }

  return { nonce: null, signature: null, timestamp: null, source: null };
};

const getSessionTokenDetails = (
  req: RemoteAccessRequest
): { token: string | null; source: 'header' | 'cookie' | null } => {
  const headerToken = getHeaderValue(req, HEADER_REMOTE_SESSION);
  if (headerToken) {
    return { token: headerToken, source: 'header' };
  }

  const cookies = (req as RemoteAccessRequest & { cookies?: Record<string, unknown> }).cookies;
  const cookieToken =
    typeof cookies?.[REMOTE_SESSION_COOKIE] === 'string'
      ? (cookies[REMOTE_SESSION_COOKIE] as string).trim()
      : null;
  if (cookieToken) {
    return { token: cookieToken, source: 'cookie' };
  }
  return { token: null, source: null };
};

const CLIENT_IP_HEADERS = [
  'x-aglit-remote-ip',
  'cf-connecting-ip',
  'true-client-ip',
  'x-real-ip',
  'x-forwarded-for',
];

const getClientIpAddress = (req: Request): string | undefined => {
  for (const header of CLIENT_IP_HEADERS) {
    const raw = req.headers?.[header];
    const value = sanitizeHeaderValue(raw);
    if (value) {
      const [first] = value.split(',');
      const trimmed = first?.trim();
      if (trimmed) {
        return trimmed;
      }
    }
  }
  if (typeof req.ip === 'string' && req.ip.trim().length > 0) {
    return req.ip.trim();
  }
  const socketAddress = req.socket?.remoteAddress;
  if (typeof socketAddress === 'string' && socketAddress.trim().length > 0) {
    return socketAddress.trim();
  }
  return undefined;
};

interface RemoteSessionValidationResult {
  session: RemoteClientSession | null;
  reason?: string;
  token?: string | null;
  source: 'header' | 'cookie' | 'device' | null;
}

const validateSessionForRequest = async (
  req: RemoteAccessRequest,
  remoteSessionService: RemoteSessionService
): Promise<RemoteSessionValidationResult> => {
  const remoteUserEmail = req.remoteUser?.email;
  const { token, source } = getSessionTokenDetails(req);
  const clientIp = getClientIpAddress(req as Request);
  const userAgent = req.get('user-agent') ?? undefined;
  const clientInstanceId = getClientInstanceId(req);

  if (!remoteUserEmail) {
    return { session: null, reason: 'missing_session', token: null, source };
  }

  let tokenResult: {
    session: RemoteClientSession | null;
    reason?: RemoteSessionFailureReason;
  } | null = null;

  if (token) {
    tokenResult = await remoteSessionService.validateSessionToken({
      userEmail: remoteUserEmail,
      sessionToken: token,
      userAgent,
      ipAddress: clientIp,
    });

    if (tokenResult.session) {
      return {
        session: tokenResult.session,
        reason: tokenResult.reason,
        token,
        source,
      };
    }
  }

  const signatureInfo = getSignatureInfo(req);
  if (signatureInfo.signature && signatureInfo.nonce && signatureInfo.source) {
    let signatureResult;
    if (signatureInfo.source === 'header') {
      signatureResult = await remoteSessionService.findSessionBySignature({
        userEmail: remoteUserEmail,
        nonce: signatureInfo.nonce,
        signature: signatureInfo.signature,
        source: 'header',
        body: req.body ?? {},
        userAgent,
        ipAddress: clientIp,
      });
    } else {
      if (!signatureInfo.timestamp) {
        return { session: null, reason: 'invalid_timestamp', token: null, source: null };
      }
      const originalPath = req.originalUrl.split('?')[0];
      signatureResult = await remoteSessionService.findSessionBySignature({
        userEmail: remoteUserEmail,
        nonce: signatureInfo.nonce,
        signature: signatureInfo.signature,
        source: 'query',
        path: originalPath,
        timestamp: signatureInfo.timestamp,
        userAgent,
        ipAddress: clientIp,
      });
    }

    if (signatureResult.session) {
      return {
        session: signatureResult.session,
        reason: signatureResult.reason,
        token: null,
        source: 'device',
      };
    }
  }

  const deviceResult = await remoteSessionService.findActiveSessionForDevice({
    userEmail: remoteUserEmail,
    userAgent,
    clientInstanceId,
    ipAddress: clientIp,
  });

  if (deviceResult.session) {
    return {
      session: deviceResult.session,
      reason: tokenResult?.reason ?? deviceResult.reason,
      token: null,
      source: 'device',
    };
  }

  if (!token) {
    return { session: null, reason: 'missing_session', token: null, source };
  }

  return {
    session: null,
    reason: tokenResult?.reason ?? 'invalid_session',
    token: null,
    source,
  };
};

const resolveTwoFactorRequirement = async (): Promise<boolean> => {
  const systemSettingsService = container.resolve(SystemSettingsService);
  return systemSettingsService.isAnywhereAccessTwoFactorRequired();
};

const shouldBypassTwoFactorForRequest = (req: RemoteAccessRequest): boolean =>
  !req.remoteUser?.email;

const isDeviceLatestFrameRequest = (req: Request): boolean => {
  if (req.method.toUpperCase() !== 'GET') {
    return false;
  }
  const candidates = [req.path, req.originalUrl, req.url]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .map(value => value.split('?')[0] ?? value);
  return candidates.some(
    pathname =>
      pathname.endsWith('/session-assets/sessions/device-latest-frame/desktop/latest.png') ||
      pathname.endsWith('/session-assets/root-agent/device-latest-frame/desktop/latest.png')
  );
};

export const requireTwoFactorSession: RequestHandler = async (req, res, next) => {
  let twoFactorRequired = false;
  try {
    const remoteReq = req as RemoteAccessRequest;
    if (shouldBypassTwoFactorForRequest(remoteReq)) {
      return next();
    }
    const remoteUserEmail = remoteReq.remoteUser?.email;
    if (!remoteUserEmail) {
      return next();
    }

    const response = res as Response;
    const method = req.method.toUpperCase();
    const isSafeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
    const isAuthGetRequest = req.path === AUTH_ROUTE && method === 'GET';
    const isAuthPostRequest = req.path === AUTH_ROUTE && method === 'POST';

    twoFactorRequired = await resolveTwoFactorRequirement();
    // Note: managed device default (no 2FA) is now handled inside
    // SystemSettingsService.isAnywhereAccessTwoFactorRequired() so that explicit
    // user configuration to require 2FA on a managed device is respected.

    // Always run remote session binding + E2E encryption key validation/bootstrap
    // for remote access (this provides the server public key on 'no_encryption_key'
    // so clients can complete the binding). Only the additional user 2FA *challenge*
    // (code entry) is gated by the setting.
    // twoFactorRequired comes from the service, which now honors per-device
    // managed config via AGLIT_MANAGED_REQUIRE_TWO_FACTOR env (set from that
    // device's config) + explicit setting + managed default.
    // When false we still enforce E2E but return requiresTwoFactor:false.

    if (isAuthGetRequest || isAuthPostRequest) {
      return next();
    }

    // Internal public-worker control calls already carry a body-bound, path-bound
    // worker identity. They do not (and must not need to) borrow a viewer's
    // remote-session cookie. Verify the stronger request identity here so the
    // consolidated auth boundary can pass the same cached verification to the
    // route-level remote-worker gate without accidentally diverting the request
    // into viewer 2FA/session bootstrap.
    const workerIdentityVerification = verifyRemoteWorkerIdentity(remoteReq, {
      email: remoteUserEmail,
      userId: null,
      authMode: 'email',
    });
    const remoteSessionService = container.resolve(RemoteSessionService);
    // Worker signatures authenticate transport, but an encrypted viewer body
    // still requires its session key before downstream scope authorization.
    const hasEncryptedBody = remoteSessionService.isEncryptedEnvelope(remoteReq.body);
    if (workerIdentityVerification.ok && !hasEncryptedBody) {
      return next();
    }

    const workerEmailIdentityVerification = verifyRemoteWorkerEmailIdentity(
      remoteReq,
      remoteUserEmail
    );
    const hasScopedPublicChatSession =
      typeof remoteReq.headers?.['x-aglit-public-chat-session'] === 'string' &&
      remoteReq.headers['x-aglit-public-chat-session'].trim().length > 0;
    if (
      workerEmailIdentityVerification.ok &&
      !hasEncryptedBody &&
      (hasScopedPublicChatSession || isDeviceLatestFrameRequest(req))
    ) {
      return next();
    }

    const { session, reason, token, source } = await validateSessionForRequest(
      remoteReq,
      remoteSessionService
    );

    if (session) {
      remoteReq.remoteSession = session;

      if (source === 'header' && token) {
        const host = remoteReq.get('Host') ?? undefined;
        RemoteAccessAssetsServer.setRemoteSessionCookie(response, token, host);
      }

      if (isUnsignedSessionAssetSafeRequest(req, isSafeMethod)) {
        return next();
      }

      // Cookie-authenticated safe reads should not require per-request signing,
      // but they still need the session encryption context for encrypted SSE/JSON.
      if (!isSafeMethod && !isAuthPostRequest && !workerEmailIdentityVerification.ok) {
        const hasSigningKey = await remoteSessionService.sessionHasSigningKey(session.sessionId);
        if (!hasSigningKey) {
          return response.status(401).json({
            authenticated: false,
            requiresTwoFactor: twoFactorRequired,
            reason: 'signing_key_missing' as RemoteSessionFailureReason,
            message: 'Request signing key is required for this session.',
          });
        }

        const sigInfo = getSignatureInfo(remoteReq);
        if (!sigInfo.nonce || !sigInfo.signature || !sigInfo.source) {
          return response.status(401).json({
            authenticated: false,
            requiresTwoFactor: twoFactorRequired,
            reason: 'signature_required' as RemoteSessionFailureReason,
          });
        }

        let verificationResult;
        if (sigInfo.source === 'header') {
          verificationResult = await remoteSessionService.verifyRequestSignature(
            session.sessionId,
            req.body,
            sigInfo.nonce,
            sigInfo.signature
          );
        } else {
          const originalPath = req.originalUrl.split('?')[0];
          verificationResult = await remoteSessionService.verifyUrlSignature(
            session.sessionId,
            originalPath,
            sigInfo.nonce,
            sigInfo.timestamp!,
            sigInfo.signature
          );
        }

        if (!verificationResult.valid) {
          console.warn('[RemoteAccess] Remote session signature verification failed', {
            path: req.originalUrl ?? req.url,
            method: req.method,
            reason: verificationResult.reason ?? 'invalid_signature',
            sessionId: session.sessionId,
          });
          const requiresFullReauth =
            verificationResult.reason === 'invalid_session' ||
            verificationResult.reason === 'no_signing_key';
          return response.status(401).json({
            authenticated: !requiresFullReauth,
            requiresTwoFactor: requiresFullReauth,
            reason: verificationResult.reason ?? 'invalid_signature',
            retryable: !requiresFullReauth,
          });
        }
      }

      try {
        const encryptionContext = await remoteSessionService.getEncryptionContext(
          session.sessionId
        );
        const serverPublicKey = await remoteSessionService.getServerEncryptionPublicKey(
          session.sessionId
        );
        if (serverPublicKey) {
          response.setHeader(HEADER_SERVER_ENCRYPTION_KEY, serverPublicKey);
          ensureExposedHeaders(response, [HEADER_SERVER_ENCRYPTION_KEY, 'X-Aglit-Encrypted']);
        }
        remoteReq.encryptionKey = encryptionContext.key;
        remoteReq.encryptionKeyAlgorithm = encryptionContext.algorithm as EncryptionKeyAlgorithm;
        wrapResponseEncryption(response, encryptionContext.key, remoteSessionService);
        if (!isSafeMethod && !isAuthPostRequest) {
          const payload = remoteReq.body as EncryptedPayloadEnvelope | undefined;
          if (!remoteSessionService.isEncryptedEnvelope(payload)) {
            return response.status(400).json({
              authenticated: false,
              requiresTwoFactor: twoFactorRequired,
              reason: 'encryption_required' as RemoteSessionFailureReason,
              message: 'End-to-end encrypted payload is required for this request.',
            });
          }
        }
        const payload = remoteReq.body as EncryptedPayloadEnvelope | undefined;
        if (remoteSessionService.isEncryptedEnvelope(payload)) {
          const decrypted = await decryptRequestBodyIfNeeded(
            remoteReq,
            response,
            encryptionContext.key,
            remoteSessionService
          );
          if (!decrypted) {
            return;
          }
        }
      } catch (error) {
        let rotatedKey: string | null = null;
        try {
          const repair = await remoteSessionService.repairEncryptionKeys(session.sessionId);
          if (repair.repaired && repair.serverPublicKey) {
            rotatedKey = repair.serverPublicKey;
            response.setHeader(HEADER_SERVER_ENCRYPTION_KEY, repair.serverPublicKey);
            ensureExposedHeaders(response, [HEADER_SERVER_ENCRYPTION_KEY]);
          }
          const repairedContext = await remoteSessionService.getEncryptionContext(
            session.sessionId
          );
          const serverPublicKey = await remoteSessionService.getServerEncryptionPublicKey(
            session.sessionId
          );
          if (serverPublicKey) {
            response.setHeader(HEADER_SERVER_ENCRYPTION_KEY, serverPublicKey);
            ensureExposedHeaders(response, [HEADER_SERVER_ENCRYPTION_KEY, 'X-Aglit-Encrypted']);
          }
          remoteReq.encryptionKey = repairedContext.key;
          remoteReq.encryptionKeyAlgorithm = repairedContext.algorithm as EncryptionKeyAlgorithm;
          wrapResponseEncryption(response, repairedContext.key, remoteSessionService);
          if (!isSafeMethod && !isAuthPostRequest) {
            const payload = remoteReq.body as EncryptedPayloadEnvelope | undefined;
            if (!remoteSessionService.isEncryptedEnvelope(payload)) {
              return response.status(400).json({
                authenticated: false,
                requiresTwoFactor: twoFactorRequired,
                reason: 'encryption_required' as RemoteSessionFailureReason,
                message: 'End-to-end encrypted payload is required for this request.',
              });
            }
          }
          const payload = remoteReq.body as EncryptedPayloadEnvelope | undefined;
          if (remoteSessionService.isEncryptedEnvelope(payload)) {
            const decrypted = await decryptRequestBodyIfNeeded(
              remoteReq,
              response,
              repairedContext.key,
              remoteSessionService
            );
            if (!decrypted) {
              return;
            }
          }
        } catch (repairError) {
          console.error('❌ [RemoteAccess] Failed to repair encryption keys:', repairError);
          return response.status(401).json({
            authenticated: false,
            requiresTwoFactor: twoFactorRequired,
            reason: 'no_encryption_key',
            serverEncryptionPublicKey: rotatedKey ?? undefined,
            sessionId: session.sessionId,
          });
        }
      }

      return next();
    }

    const isAuthValidationRequest = req.path === AUTH_ROUTE && method === 'GET';
    if (isAuthValidationRequest) {
      return next();
    }

    if (twoFactorRequired) {
      return response.status(401).json({
        authenticated: false,
        requiresTwoFactor: true,
        reason: reason ?? 'challenge_required',
      });
    }
    // For managed devices (or when two-factor not required), still return auth failure
    // with the reason so the client can trigger repair/binding, but set the flag false
    // so we don't force the 2FA UI or treat it as challenge.
    return response.status(401).json({
      authenticated: false,
      requiresTwoFactor: false,
      reason: reason ?? 'invalid_session',
    });
  } catch (error) {
    console.error('❌ [RemoteAccess] Two-factor session validation failed:', error);
    return (res as Response).status(500).json({
      authenticated: false,
      requiresTwoFactor: twoFactorRequired,
      reason: 'internal_error',
    });
  }
};

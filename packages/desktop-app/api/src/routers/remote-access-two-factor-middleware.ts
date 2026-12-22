import { remoteClientRequestContext } from '../services/remote/remote-client-request-context';
import { Buffer } from 'node:buffer';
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
import { bindRemoteResponse, createRemoteFrameEncoder } from '@aglit-ai/crypto/remote-channel-binding';
import { SEALED_REPLY_NONCE_PREFIX } from '@aglit-ai/crypto/request-proof';
import { admitPreparedRemoteChannel, prepareRemoteChannelResponse } from '../middleware/remote-channel-principal';
import { RemoteAccessAssetsServer } from './remote-access-assets-server';
import { isOwnerSessionEventRelay } from './session-events-owner-relay';

/** Viewer endpoint adapter: validate one session and device proof, then admit its channel.
 * Bootstrap handlers live outside the protected router and never enter this adapter.
 */
const HEADER_REMOTE_SESSION = 'x-aglit-remote-session';
const HEADER_REQUEST_NONCE = 'x-aglit-request-nonce';
const HEADER_REQUEST_SIGNATURE = 'x-aglit-request-signature';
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

interface SignatureInfo {
  nonce: string | null;
  signature: string | null;
  timestamp: string | null;
  source: 'header' | 'query' | null;
}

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

const getClientIpAddress = (req: Request): string | undefined => {
  const edgeIp = sanitizeHeaderValue(req.headers?.['cf-connecting-ip']);
  const firstEdgeIp = edgeIp?.split(',')[0]?.trim();
  if (firstEdgeIp) return firstEdgeIp;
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
  reason?: RemoteSessionFailureReason;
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

const sessionRejectLogAt = new Map<RemoteSessionFailureReason | 'signing_key_missing', number>();
const logEstablishedSessionRejection = (
  req: Request,
  reason: RemoteSessionFailureReason | 'signing_key_missing'
): void => {
  if (req.method !== 'GET' || !/^\/remote-access\/api\/auth\/session\/?(?:\?|$)/.test(req.originalUrl)) return;
  const now = Date.now();
  if (now - (sessionRejectLogAt.get(reason) ?? 0) < 30_000) return;
  sessionRejectLogAt.set(reason, now);
  // This stays on the desktop. The public API still hides unsigned rejection reasons.
  console.error('[RemoteAccessAuth] established_session_denied', { status: 401, reason });
};

export const requireTwoFactorSession: RequestHandler = async (req, res, next) => {
  const chatReadStartedAt = process.env.AGLIT_DEV_USER_DATA_PATH &&
    req.method === 'GET' && req.query.compactHistory === 'true' && req.query.includeMessages !== 'false' &&
    req.query.includeFullToolData !== 'true' &&
    /^\/remote-access\/api\/chats\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?(?:\?|$)/i.test(req.originalUrl)
    ? performance.now() : undefined;
  const remoteReq = req as RemoteAccessRequest;
  try {
    if (!remoteReq.remoteUser?.email) {
      logEstablishedSessionRejection(req, 'missing_session');
      res.status(401).json({ authenticated: false, reason: 'missing_session' });
      return;
    }
    // HEAD cannot carry the authenticated response record. Use a protected GET instead.
    if (req.method.toUpperCase() === 'HEAD') {
      res.status(405).json({ error: 'Authenticated response body required' });
      return;
    }
    if (!(await container.resolve(SystemSettingsService).isAnywhereAccessEnabled())) {
      res.status(403).json({ authenticated: false, error: 'anywhere_access_disabled' });
      return;
    }
    const twoFactorRequired = await resolveTwoFactorRequirement();
    const service = container.resolve(RemoteSessionService);
    const { session, reason, token, source } = await validateSessionForRequest(remoteReq, service);
    if (!session || !token) {
      logEstablishedSessionRejection(req, reason ?? 'missing_session');
      res.status(401).json({ authenticated: false, requiresTwoFactor: twoFactorRequired, reason: reason ?? 'missing_session' });
      return;
    }
    if (!(await service.sessionHasSigningKey(session.sessionId))) {
      logEstablishedSessionRejection(req, 'signing_key_missing');
      res.status(401).json({ authenticated: false, reason: 'signing_key_missing' });
      return;
    }
    const proof = getSignatureInfo(remoteReq);
    if (!proof.nonce || !proof.signature || !proof.source) {
      logEstablishedSessionRejection(req, 'signature_required');
      res.status(401).json({ authenticated: false, reason: 'signature_required' });
      return;
    }
    const context = {
      version: getHeaderValue(remoteReq, 'x-aglit-request-version') ?? String(req.query?._v ?? ''),
      timestamp: getHeaderValue(remoteReq, 'x-aglit-request-timestamp') ?? proof.timestamp ?? '',
      method: req.method,
      path: req.originalUrl || req.url,
      sessionToken: token,
    };
    const verification = proof.source === 'header'
      ? await service.verifyRequestSignature(session.sessionId, req.body ?? {}, proof.nonce, proof.signature, context)
      : await service.verifyUrlSignature(session.sessionId, context.path, proof.nonce, proof.timestamp!, proof.signature, context);
    if (!verification.valid) {
      logEstablishedSessionRejection(req, verification.reason ?? 'invalid_signature');
      res.status(401).json({ authenticated: false, reason: verification.reason ?? 'invalid_signature' });
      return;
    }
    const encryption = await service.getEncryptionContext(session.sessionId);
    remoteReq.remoteSession = session;
    remoteReq.encryptionKey = encryption.key;
    remoteReq.encryptionKeyAlgorithm = encryption.algorithm as EncryptionKeyAlgorithm;
    const requestNonce = proof.nonce;
    // Another runtime on this computer reads a relayed event stream with the session key only.
    const sealReplies = requestNonce.startsWith(SEALED_REPLY_NONCE_PREFIX) && !isOwnerSessionEventRelay(req);
    const seal = (payload: unknown) => sealReplies
      ? service.sealReplyWithKey(encryption.key, payload)
      : service.encryptPayloadWithKey(encryption.key, payload);
    prepareRemoteChannelResponse(req, res, {
      kind: 'viewer', requestNonce,
      sealResponse: (payload, status) => seal(bindRemoteResponse(payload, requestNonce, status)),
      stream: status => {
        const encoder = createRemoteFrameEncoder({ channel: 'http', direction: 'response', requestNonce, httpStatus: status });
        return { seal: payload => seal(encoder.encode(payload)), close: () => seal(encoder.close()) };
      },
    });
    // Reading the established auth session must not refresh or emit a session cookie.
    const isEstablishedAuthRead = req.baseUrl === '/remote-access/api' &&
      /^\/auth\/session\/?$/.test(req.path);
    if (source === 'header' && !isEstablishedAuthRead)
      RemoteAccessAssetsServer.setRemoteSessionCookie(res, token, req.get('Host') ?? undefined);
    const encrypted = service.isEncryptedEnvelope(req.body);
    const requestMethod = req.method.toUpperCase();
    // A DELETE with no body has nothing to decrypt; its signature covers method and path.
    const bodilessDelete = requestMethod === 'DELETE' && req.body === undefined &&
      !((req as { rawBody?: Buffer }).rawBody?.length);
    if (!['GET', 'OPTIONS'].includes(requestMethod) && !encrypted && !bodilessDelete) {
      console.warn('[RemoteAccessAuth] encryption_required', {
        method: requestMethod, path: req.baseUrl + req.path,
        contentLength: req.get('content-length') ?? null, transferEncoding: req.get('transfer-encoding') ?? null,
        rawBodyBytes: (req as { rawBody?: Buffer }).rawBody?.length ?? null,
        bodyType: req.body === undefined ? 'undefined' : Array.isArray(req.body) ? 'array' : typeof req.body,
      });
      res.status(400).json({ authenticated: false, reason: 'encryption_required' });
      return;
    }
    if (encrypted) {
      // No alternate key, inferred session, plaintext error, or in-request repair is permitted.
      try {
        req.body = service.openRequestBody(encryption.key, req.body);
        (remoteReq as RemoteAccessRequest & { decryptedBody?: unknown }).decryptedBody = req.body;
      } catch (error) {
        // A JSON error quotes decrypted text, so log only its kind.
        console.error('[RemoteAccessAuth] request_body_open_failed', {
          method: requestMethod, path: req.baseUrl + req.path,
          sealedContentChars: typeof req.body?.content === 'string' ? req.body.content.length : null,
          reason: error instanceof SyntaxError ? 'invalid_json' : error instanceof Error ? error.message : 'unknown',
        });
        res.destroy();
        return;
      }
    }
    admitPreparedRemoteChannel(req);
    if (chatReadStartedAt !== undefined) {
      res.locals.compactChatTiming = { startedAt: chatReadStartedAt, admittedAt: performance.now() };
    }
    remoteClientRequestContext.run(session.sessionId, next);
  } catch {
    res.destroy();
  }
};

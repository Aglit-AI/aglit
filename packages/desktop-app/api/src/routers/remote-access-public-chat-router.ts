import { Request, Response, Router, NextFunction } from 'express';
import { container } from 'tsyringe';
import {
  RemoteAccessRequest,
  remoteChatSecurity,
} from '../middleware/remote-api-access-security-middleware.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import { FileStorageManager } from '../services/core/file-storage-manager.js';
import {
  RemoteAccessService,
  RemoteAccessChatConfig,
  PUBLIC_CHAT_SESSION_COOKIE,
} from '../services/remote/remote-access-service.js';
import { ChatHistoryService } from '../services/chat/chat-history-service.js';
import { RemoteAccessChatPageService } from './remote-access-chat-page-service.js';
import { getRemoteInfraConfig } from '../config/remote-config.js';
import {
  SymmetricSessionCrypto,
  isEncryptedPayload,
  type EncryptedPayloadEnvelope,
} from '../services/remote/session-crypto.js';
import { getDatadogMetricsClient } from '../services/core/datadog-metrics.js';
import { addRemoteCameraRoutes } from './remote-camera-subrouter.js';
import { addRemoteDesktopWebRtcRoutes } from './remote-desktop-webrtc-subrouter.js';
import { addVoiceRoutes } from './voice-subrouter.js';
import { addMimicRoutes } from './mimic-subrouter.js';
import { BaseRouter } from '../utils/base-router.js';
import {
  AglitReferenceAccess,
  validateAgentOrAglitApiKey,
} from '../services/package/aglit-reference-api-key-service.js';

const PUBLIC_CHAT_ENABLED = getRemoteInfraConfig().features.publicChatEnabled;
const SESSION_OWNER_HEADER = 'x-aglit-session-owner';
const SESSION_OWNER_QUERY_PARAM = 'sessionOwnerToken';
const REMOTE_CHAT_SUMMARY_OVERFETCH_LIMIT = 500;

// Nonce tracking for replay prevention
const NONCE_LIFETIME_MS = 5 * 60 * 1000; // 5 minutes
const NONCE_CLEANUP_INTERVAL_MS = 60 * 1000; // Clean up every minute
const usedNonces = new Map<string, number>(); // nonce -> timestamp

// Periodically clean up expired nonces
setInterval(() => {
  const now = Date.now();
  for (const [nonce, timestamp] of usedNonces.entries()) {
    if (now - timestamp > NONCE_LIFETIME_MS) {
      usedNonces.delete(nonce);
    }
  }
}, NONCE_CLEANUP_INTERVAL_MS);

const getApiKeyService = () => container.resolve<ApiKeyService>('ApiKeyService');
const getRemoteAccessService = () => container.resolve<RemoteAccessService>('RemoteAccessService');
const getChatHistoryService = () => container.resolve(ChatHistoryService);
const getStorageManager = (): FileStorageManager => {
  try {
    return container.resolve<FileStorageManager>('FileStorageManager');
  } catch {
    return container.resolve<FileStorageManager>('StorageManager');
  }
};
const getMainServerPort = (): string => process.env.SERVER_PORT || process.env.PORT || '49117';
const getMainServerUrl = (): string => `http://localhost:${getMainServerPort()}`;

const proxyDesktopSessionRequest = async (
  req: RemoteAccessRequest,
  res: Response,
  targetPath: string
): Promise<void> => {
  try {
    const targetUrl = `${getMainServerUrl()}${targetPath}`;
    const method = req.method?.toUpperCase() ?? 'GET';
    const bodyAllowed = !['GET', 'HEAD'].includes(method);
    const body = bodyAllowed ? JSON.stringify(req.body ?? {}) : undefined;

    const response = await fetch(targetUrl, {
      method,
      headers: bodyAllowed ? { 'Content-Type': 'application/json' } : undefined,
      body,
    });

    const contentType = response.headers.get('content-type') ?? '';
    let data: any;
    if (contentType.includes('application/json')) {
      data = await response.json().catch(() => ({}));
    } else {
      const text = await response.text().catch(() => '');
      data = { error: text || 'Unexpected response format' };
    }

    if (!response.ok) {
      console.error(
        `❌ [PublicChat] Desktop session proxy failed: ${response.status} ${response.statusText}`,
        data
      );
      res.status(response.status).json(data);
      return;
    }

    res.json(data);
  } catch (error) {
    console.error('❌ [PublicChat] Failed to proxy desktop session request:', error);
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to proxy desktop session request',
    });
  }
};

export interface RemoteAccessPublicChatRouters {
  staticRouter: Router;
  apiRouter: Router;
}

interface ResolvedSession {
  apiKey: string | null;
  sessionId: string | null;
  cryptoEnabled: boolean;
  keyHint?: string;
  aglitAccess?: AglitReferenceAccess | null;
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

const getSessionOwnerToken = (req: RemoteAccessRequest): string | null => {
  const headerValue = sanitizeHeaderValue(req.headers?.[SESSION_OWNER_HEADER]);
  if (headerValue) {
    return headerValue;
  }

  const queryValue = req.query?.[SESSION_OWNER_QUERY_PARAM];
  return sanitizeHeaderValue(queryValue);
};

const requirePublicSessionOwner = (
  req: RemoteAccessRequest,
  res: Response,
  sessionId: string
): boolean => {
  const agentId = req.agentId;
  if (!agentId) {
    res.status(400).json({ success: false, error: 'Agent ID is required' });
    return false;
  }

  const ownerToken = getSessionOwnerToken(req);
  if (!ownerToken) {
    res.status(403).json({
      success: false,
      error: 'session_owner_required',
      message: 'Session owner token is required for this request',
    });
    return false;
  }

  const remoteAccessService = getRemoteAccessService();
  const isValid = remoteAccessService.validatePublicChatSessionOwner(
    agentId,
    sessionId,
    ownerToken
  );
  if (!isValid) {
    res.status(403).json({
      success: false,
      error: 'session_owner_invalid',
      message: 'Session owner token is invalid or expired',
    });
    return false;
  }

  return true;
};

async function resolveSessionApiKey(
  req: RemoteAccessRequest,
  res: Response
): Promise<ResolvedSession> {
  const remoteAccessService = getRemoteAccessService();
  const agentId = req.agentId!;

  let apiKey: string | null =
    typeof req.headers['x-api-key'] === 'string'
      ? (req.headers['x-api-key'] as string).trim()
      : null;

  const cookieSessionIdRaw = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];
  const cookieSessionId =
    typeof cookieSessionIdRaw === 'string' && cookieSessionIdRaw.trim().length > 0
      ? cookieSessionIdRaw.trim()
      : null;

  const host = req.get('Host') ?? undefined;
  let cryptoEnabled = false;
  let keyHint: string | undefined;
  let aglitAccess: AglitReferenceAccess | null = null;

  if (!apiKey && cookieSessionId) {
    const session = remoteAccessService.validatePublicChatSession(agentId, cookieSessionId);
    if (session) {
      apiKey = session.apiKey;
      cryptoEnabled = session.cryptoEnabled;
      keyHint = session.keyHint;
      aglitAccess = session.aglitAccess ?? null;
      req.headers['x-api-key'] = apiKey;
      RemoteAccessChatPageService.setPublicChatSessionCookie(res, cookieSessionId, host);
    } else {
      RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
    }
  }

  return { apiKey, sessionId: cookieSessionId, cryptoEnabled, keyHint, aglitAccess };
}

const extractExpectedAglitReferenceId = (
  req: RemoteAccessRequest,
  body?: unknown
): string | undefined => {
  const rawQuery = req.query?.aglitReferenceId;
  const queryValue = Array.isArray(rawQuery) ? rawQuery[0] : rawQuery;
  if (typeof queryValue === 'string' && queryValue.trim().length > 0) {
    return queryValue.trim();
  }

  if (
    body &&
    typeof body === 'object' &&
    'aglitReferenceId' in body &&
    typeof (body as { aglitReferenceId?: unknown }).aglitReferenceId === 'string' &&
    (body as { aglitReferenceId: string }).aglitReferenceId.trim().length > 0
  ) {
    return (body as { aglitReferenceId: string }).aglitReferenceId.trim();
  }

  return undefined;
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

const proxyPackageResourceBinary = async (res: Response, targetPath: string): Promise<void> => {
  const targetUrl = `${getMainServerUrl()}${targetPath}`;
  const response = await fetch(targetUrl, {
    method: 'GET',
  });

  if (!response.ok) {
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const data = await response.json().catch(() => ({}));
      res.status(response.status).json(data);
      return;
    }
    const text = await response.text().catch(() => '');
    res.status(response.status).send(text || 'Failed to load package resource asset');
    return;
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const contentType = response.headers.get('content-type');
  const cacheControl = response.headers.get('cache-control');
  const contentLength = response.headers.get('content-length');
  const contentDisposition = response.headers.get('content-disposition');
  const xContentTypeOptions = response.headers.get('x-content-type-options');

  if (contentType) res.setHeader('Content-Type', contentType);
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);
  if (contentLength) res.setHeader('Content-Length', contentLength);
  if (contentDisposition) res.setHeader('Content-Disposition', contentDisposition);
  if (xContentTypeOptions) res.setHeader('X-Content-Type-Options', xContentTypeOptions);
  res.status(response.status).send(buffer);
};

const validatePublicChatApiKey = async (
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

/**
 * Middleware that handles symmetric crypto for public chat sessions.
 * - Verifies HMAC signatures on requests
 * - Decrypts encrypted request bodies
 * - Encrypts response bodies
 */
function publicChatCryptoMiddleware(
  req: RemoteAccessRequest,
  res: Response,
  next: NextFunction
): void {
  const remoteAccessService = getRemoteAccessService();
  const agentId = req.agentId;

  if (!agentId) {
    return next();
  }

  const cookieSessionIdRaw = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];
  const sessionId =
    typeof cookieSessionIdRaw === 'string' && cookieSessionIdRaw.trim().length > 0
      ? cookieSessionIdRaw.trim()
      : null;

  if (!sessionId) {
    return next();
  }

  const sessionCrypto = remoteAccessService.getPublicChatSessionCrypto(agentId, sessionId);
  if (!sessionCrypto) {
    // Session doesn't have crypto enabled, proceed normally
    return next();
  }

  // Get signature headers
  const nonce = req.headers['x-aglit-request-nonce'];
  const signature = req.headers['x-aglit-request-signature'];

  // If crypto is enabled, signature is required for mutating requests
  const requiresSignature = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);

  if (requiresSignature) {
    if (typeof nonce !== 'string' || typeof signature !== 'string') {
      res.status(401).json({
        error: 'signature_required',
        message: 'Request signature is required for this session',
        retryable: true,
      });
      return;
    }

    // Check nonce hasn't been used (replay prevention)
    if (usedNonces.has(nonce)) {
      res.status(401).json({
        error: 'nonce_reused',
        message: 'Request nonce has already been used',
        retryable: true,
      });
      return;
    }

    // Mark nonce as used
    usedNonces.set(nonce, Date.now());

    // Verify signature
    const bodyToVerify = req.body ? JSON.stringify(req.body) : '';
    const dataToVerify = Buffer.from(bodyToVerify + nonce, 'utf8');
    const signatureBuffer = Buffer.from(signature, 'base64');

    const verificationResult = sessionCrypto.verify(dataToVerify, signatureBuffer);
    if (!verificationResult.valid) {
      res.status(401).json({
        error: 'invalid_signature',
        message: 'Request signature verification failed',
        reason: verificationResult.reason,
        retryable: true,
      });
      return;
    }
  }

  // Decrypt request body if encrypted
  if (req.body && isEncryptedPayload(req.body)) {
    try {
      const decrypted = sessionCrypto.decrypt(req.body as EncryptedPayloadEnvelope);
      req.body = JSON.parse(decrypted.toString('utf8'));
    } catch (error) {
      console.error('[PublicChatCrypto] Failed to decrypt request body:', error);
      res.status(400).json({
        error: 'decryption_failed',
        message: 'Failed to decrypt request body',
      });
      return;
    }
  }

  // Intercept response to encrypt it
  const originalJson = res.json.bind(res);
  res.json = (body: any) => {
    try {
      const plaintext = Buffer.from(JSON.stringify(body), 'utf8');
      const encrypted = sessionCrypto.encrypt(plaintext);
      res.setHeader('X-Aglit-Key-Hint', sessionCrypto.getServerKeyInfo());
      res.setHeader('X-Aglit-Encrypted', 'true');
      return originalJson(encrypted);
    } catch (error) {
      console.error('[PublicChatCrypto] Failed to encrypt response:', error);
      return originalJson(body);
    }
  };

  next();
}

const AUTH_ROUTE = '/chats/auth';

export function createRemoteAccessPublicChatRouters(): RemoteAccessPublicChatRouters {
  const staticRouter = Router();
  const apiRouter = Router();

  if (!PUBLIC_CHAT_ENABLED) {
    const unavailable = (_req: Request, res: Response) =>
      res.status(503).json({
        error: 'public_chat_disabled',
        message: 'Remote remote chat is disabled by configuration',
      });
    staticRouter.use(unavailable);
    apiRouter.use(unavailable);
    return { staticRouter, apiRouter };
  }

  const datadogClient = getDatadogMetricsClient();
  const parseMetricLabel = (label: string): { method: string | null; route: string | null } => {
    const [method, ...rest] = label.split(' ');
    const route = rest.join(' ').trim();
    return {
      method: method || null,
      route: route || null,
    };
  };
  const getStatusClass = (status: number): string => `${Math.floor(status / 100)}xx`;
  const isCreateChatRoute = (route: string): boolean =>
    route === '/chats/init' || route.endsWith('/chats/init');
  const buildMetricTags = (params: {
    method: string;
    route: string;
    status: number;
    source: string;
  }): string[] => [
    `method:${params.method}`,
    `route:${params.route}`,
    `status:${params.status}`,
    `status_class:${getStatusClass(params.status)}`,
    `source:${params.source}`,
  ];

  const withMetrics =
    (
      label: string,
      handler: (req: RemoteAccessRequest, res: Response) => Promise<void | Response> | void
    ) =>
    async (req: RemoteAccessRequest, res: Response) => {
      const start = Date.now();
      let status = 200;
      try {
        await handler(req, res);
        status = res.statusCode || status;
      } catch (error) {
        status = res.statusCode || 500;
        throw error;
      } finally {
        if (datadogClient.enabled) {
          const parsed = parseMetricLabel(label);
          const method = parsed.method || req.method;
          const route = parsed.route || req.path || label;
          const tags = buildMetricTags({
            method,
            route,
            status,
            source: 'desktop-app',
          });
          const metrics = [
            {
              metric: 'aglit.public_api.request.count',
              type: 'count' as const,
              value: 1,
              tags,
            },
            {
              metric: 'aglit.public_api.request.latency_ms',
              type: 'distribution' as const,
              value: Date.now() - start,
              tags,
            },
          ];
          if (isCreateChatRoute(route)) {
            metrics.push({
              metric: 'aglit.public_api.chat.create',
              type: 'count' as const,
              value: 1,
              tags,
            });
          }
          if (status >= 400) {
            metrics.push({
              metric: 'aglit.public_api.request.error',
              type: 'count' as const,
              value: 1,
              tags,
            });
            if (isCreateChatRoute(route)) {
              metrics.push({
                metric: 'aglit.public_api.chat.create.error',
                type: 'count' as const,
                value: 1,
                tags,
              });
            }
          }
          void datadogClient.send(metrics);
        }
        console.log(
          `📡 [PublicChat] ${label} responded in ${Date.now() - start}ms (path=${req.path})`
        );
      }
    };

  apiRouter.post(
    AUTH_ROUTE,
    remoteChatSecurity,
    withMetrics('POST /chats/auth', async (req, res) => {
      try {
        const agentId = req.agentId!;
        const remoteAccessService = getRemoteAccessService();
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);

        const host = req.get('Host') ?? undefined;
        const requireApiKey = chatConfig?.requireApiKey !== false;

        if (!requireApiKey) {
          RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
          return res.status(200).json({
            authenticated: true,
            requiresApiKey: false,
            expiresAt: null,
          });
        }

        const body = req.body as { apiKey?: string; cryptoEnabled?: boolean } | undefined;
        const rawApiKey = body?.apiKey;
        const apiKey = typeof rawApiKey === 'string' ? rawApiKey.trim() : '';
        const cryptoEnabled = body?.cryptoEnabled === true;
        const expectedReferenceId = extractExpectedAglitReferenceId(req, body ?? null);

        if (!apiKey) {
          return res.status(400).json({
            error: 'api_key_required',
            message: 'API key is required',
          });
        }

        const validation = await validatePublicChatApiKey(agentId, apiKey, expectedReferenceId);
        if (!validation.isValid) {
          return res.status(401).json({
            error: 'invalid_api_key',
            message: 'Invalid API key',
          });
        }

        const {
          sessionId,
          expiresAt,
          keyHint,
          cryptoEnabled: sessionCryptoEnabled,
        } = remoteAccessService.createPublicChatSession(agentId, apiKey, {
          cryptoEnabled,
          aglitAccess: validation.aglitAccess ?? null,
        });
        RemoteAccessChatPageService.setPublicChatSessionCookie(res, sessionId, host);

        res.status(201).json({
          authenticated: true,
          requiresApiKey: true,
          expiresAt,
          sessionId,
          cryptoEnabled: sessionCryptoEnabled,
          keyHint: sessionCryptoEnabled ? keyHint : undefined,
          aglitAccess: validation.aglitAccess ?? null,
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to create session:', error);
        res.status(500).json({
          error: 'session_creation_failed',
          message: 'Failed to create remote chat session',
        });
      }
    })
  );

  apiRouter.get(
    AUTH_ROUTE,
    remoteChatSecurity,
    withMetrics('GET /chats/auth', async (req, res) => {
      try {
        const agentId = req.agentId!;
        const remoteAccessService = getRemoteAccessService();
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const host = req.get('Host') ?? undefined;
        const requireApiKey = chatConfig?.requireApiKey !== false;

        if (!requireApiKey) {
          RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
          return res.json({
            authenticated: true,
            requiresApiKey: false,
            expiresAt: null,
          });
        }

        const cookieSessionIdRaw = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];
        const cookieSessionId =
          typeof cookieSessionIdRaw === 'string' && cookieSessionIdRaw.trim().length > 0
            ? cookieSessionIdRaw.trim()
            : null;

        if (!cookieSessionId) {
          RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
          return res.status(401).json({ authenticated: false, requiresApiKey: true });
        }

        const session = remoteAccessService.validatePublicChatSession(agentId, cookieSessionId);
        if (!session) {
          RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
          return res.status(401).json({ authenticated: false, requiresApiKey: true });
        }

        const expectedReferenceId =
          extractExpectedAglitReferenceId(req) ??
          (session.aglitAccess?.referenceId ? session.aglitAccess.referenceId : undefined);
        const validation = await validatePublicChatApiKey(
          agentId,
          session.apiKey,
          expectedReferenceId
        );
        if (!validation.isValid) {
          remoteAccessService.revokePublicChatSession(agentId, cookieSessionId);
          RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
          return res.status(401).json({ authenticated: false, requiresApiKey: true });
        }

        RemoteAccessChatPageService.setPublicChatSessionCookie(res, cookieSessionId, host);
        res.json({
          authenticated: true,
          requiresApiKey: true,
          expiresAt: session.expiresAt,
          sessionId: cookieSessionId,
          cryptoEnabled: session.cryptoEnabled,
          keyHint: session.cryptoEnabled ? session.keyHint : undefined,
          aglitAccess: validation.aglitAccess ?? null,
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to validate session:', error);
        res.status(500).json({
          error: 'session_validation_failed',
          message: 'Failed to validate remote chat session',
        });
      }
    })
  );

  staticRouter.get('/', remoteChatSecurity, async (req: RemoteAccessRequest, res: Response) => {
    const host = req.get('Host');
    console.log(`💬 [PublicChat] Chat page request from: ${host}`);

    try {
      const agentId = req.agentId!;
      const agent = req.agent!;
      const host = req.get('Host') ?? undefined;
      const { chatConfig, fullAgentConfig } =
        await RemoteAccessChatPageService.loadChatResources(agentId);
      const requireApiKey = chatConfig?.requireApiKey !== false;

      const { apiKey, sessionId } = await resolveSessionApiKey(req, res);
      let aglitAccess: AglitReferenceAccess | null = null;

      if (requireApiKey && apiKey) {
        const validation = await validatePublicChatApiKey(
          agentId,
          apiKey,
          extractExpectedAglitReferenceId(req)
        );
        if (!validation.isValid) {
          const remoteAccessService = getRemoteAccessService();
          if (sessionId) {
            remoteAccessService.revokePublicChatSession(agentId, sessionId);
          }
          RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
          return res.status(401).json({
            error: 'Unauthorized',
            message: 'Invalid API key',
          });
        }
        aglitAccess = validation.aglitAccess ?? null;
      } else if (requireApiKey && !apiKey) {
        console.log('🔐 [PublicChat] No API key provided; page will render login prompt.');
      }

      // Note: We intentionally do NOT set activeSessionId here.
      // The sessionId from resolveSessionApiKey is the AUTH session ID (cookie-based),
      // not a conversation session ID. Setting it would cause the client to try to
      // load a non-existent conversation. Conversation sessions are created via
      // POST /chats/init and managed by the client.

      const renderAgent = fullAgentConfig ?? agent;
      await RemoteAccessChatPageService.renderChatPage({
        agentId,
        agent: renderAgent,
        chatConfig,
        res,
        scope: 'public',
        aglitAccess,
      });
    } catch (error) {
      console.error('❌ [PublicChat] Error serving chat page:', error);
      if (error instanceof Error && error.message === 'Failed to load chat interface') {
        res.status(500).send('Failed to load chat interface');
      } else {
        res.status(500).json({
          error: 'chat_render_failed',
          message: 'Failed to render chat page',
        });
      }
    }
  });

  // Stop a running chat session
  apiRouter.post(
    '/chats/:sessionId/stop',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const { sessionId } = req.params ?? {};
      if (!sessionId) {
        return res.status(400).json({ success: false, error: 'Session ID is required' });
      }

      if (!requirePublicSessionOwner(req, res, sessionId)) {
        return;
      }

      console.log(`🛑 [PublicChat] Stopping chat session: ${sessionId}`);
      const agentId =
        typeof req.agentId === 'string' && req.agentId.trim().length > 0
          ? req.agentId.trim()
          : null;
      const stopPath = agentId
        ? `/chats/${encodeURIComponent(sessionId)}/stop?agentId=${encodeURIComponent(agentId)}`
        : `/chats/${encodeURIComponent(sessionId)}/stop`;
      await proxyDesktopSessionRequest(req, res, stopPath);
    }
  );

  // Initialize a new chat session - proxies to main server's /agents/:agentId/sessions/init
  apiRouter.post(
    '/chats/init',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics('POST /chats/init', async (req: RemoteAccessRequest, res: Response) => {
      try {
        // SECURITY: Use req.agentId which was validated by remoteChatSecurity middleware.
        // The middleware ensures subdomain-resolved agents take precedence over query params
        // (see getResolvedAgentId in subdomain-resolver-middleware.ts).
        const agentId = req.agentId;

        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'Agent ID is required for session initialization',
          });
        }

        // Validate API key if required
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const requireApiKey = chatConfig?.requireApiKey !== false;
        const expectedReferenceId = extractExpectedAglitReferenceId(req, req.body);
        let validatedAglitAccess: AglitReferenceAccess | undefined;

        if (requireApiKey) {
          const { apiKey, sessionId: cookieSessionId } = await resolveSessionApiKey(req, res);
          if (!apiKey) {
            return res.status(401).json({
              success: false,
              error: 'Authentication required',
            });
          }

          const validation = await validatePublicChatApiKey(agentId, apiKey, expectedReferenceId);
          if (!validation.isValid) {
            const host = req.get('Host') ?? undefined;
            if (cookieSessionId) {
              getRemoteAccessService().revokePublicChatSession(agentId, cookieSessionId);
              RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
            }
            return res.status(401).json({
              success: false,
              error: 'Invalid API key',
            });
          }
          validatedAglitAccess = validation.aglitAccess;
        }

        const sessionIdFromBody =
          req.body && typeof req.body.sessionId === 'string' && req.body.sessionId.trim().length > 0
            ? req.body.sessionId.trim()
            : null;
        if (sessionIdFromBody && !requirePublicSessionOwner(req, res, sessionIdFromBody)) {
          return;
        }

        const mainServerPort = process.env.SERVER_PORT || process.env.PORT || '49117';
        const targetPath = `/agents/${encodeURIComponent(agentId)}/sessions/init`;
        const targetUrl = `http://localhost:${mainServerPort}${targetPath}`;
        const scopedReferenceId = validatedAglitAccess?.referenceId ?? expectedReferenceId;
        const baseBody =
          req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        const proxiedBody = {
          ...baseBody,
          ...(scopedReferenceId ? { aglitReferenceId: scopedReferenceId } : {}),
        };

        console.log(`🔄 [PublicChat] Proxying session init to: ${targetUrl}`);

        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Aglit-Remote-Chat': '1',
          },
          body: JSON.stringify(proxiedBody),
        });

        const contentType = response.headers.get('content-type') ?? '';
        let data: any;

        if (contentType.includes('application/json')) {
          data = await response.json().catch(() => ({}));
        } else {
          const text = await response.text().catch(() => '');
          data = { error: text || 'Unexpected response format' };
        }

        if (!response.ok) {
          console.error(
            `❌ [PublicChat] Session init proxy failed: ${response.status} ${response.statusText}`,
            data
          );
          return res.status(response.status).json(data);
        }

        const sessionIdFromResponse =
          data && typeof data.sessionId === 'string' && data.sessionId.trim().length > 0
            ? data.sessionId.trim()
            : null;

        if (sessionIdFromResponse) {
          try {
            const ownerToken = getRemoteAccessService().createPublicChatSessionOwner(
              agentId!,
              sessionIdFromResponse
            );
            data.sessionOwnerToken = ownerToken;
          } catch (error) {
            console.error('❌ [PublicChat] Failed to create session owner token:', error);
          }
        }

        console.log(`✅ [PublicChat] Session init succeeded: ${data?.sessionId ?? 'unknown'}`);
        res.json(data);
      } catch (error: any) {
        console.error('❌ [PublicChat] Failed to proxy session init:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to initialize session',
        });
      }
    })
  );

  apiRouter.get(
    '/chats',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics('GET /chats', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId!;
        const host = req.get('Host') ?? undefined;
        const remoteAccessService = getRemoteAccessService();
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const requireApiKey = chatConfig?.requireApiKey !== false;

        if (requireApiKey) {
          const { apiKey, sessionId: cookieSessionId } = await resolveSessionApiKey(req, res);
          if (!apiKey) {
            return res.status(401).json({
              success: false,
              error: 'Authentication required',
            });
          }

          const validation = await validatePublicChatApiKey(
            agentId,
            apiKey,
            extractExpectedAglitReferenceId(req)
          );
          if (!validation.isValid) {
            if (cookieSessionId) {
              remoteAccessService.revokePublicChatSession(agentId, cookieSessionId);
              RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
            }
            return res.status(401).json({
              success: false,
              error: 'Invalid API key',
            });
          }
        }

        const parsedLimit =
          typeof req.query?.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
        const limit =
          Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 50) : 20;
        const historyLimit = Math.min(
          Math.max(limit * 10, Math.min(limit + 100, 200)),
          REMOTE_CHAT_SUMMARY_OVERFETCH_LIMIT
        );

        const sessionsService = getChatHistoryService();
        const result = await sessionsService.getRecentConversations({
          agentId,
          limit: historyLimit,
          sortBy: 'lastActivity',
          sortOrder: 'desc',
          includeMessages: false,
          includeToolExecutions: false,
        });

        const conversations = (result.conversations ?? []).slice(0, limit).map(conversation => {
          const startTime =
            conversation && typeof conversation === 'object' && 'startTime' in conversation
              ? (conversation as { startTime?: unknown }).startTime
              : undefined;
          const title =
            typeof conversation.title === 'string' && conversation.title.trim().length > 0
              ? conversation.title.trim()
              : `Session ${conversation.id}`;
          return {
            id: conversation.id,
            agentId: conversation.agentId,
            agentName: conversation.agentName,
            title,
            startTime,
            lastActivity: conversation.lastActivity,
          };
        });

        res.json({
          success: true,
          conversations,
          totalCount: result.totalCount,
          lastScanTime: result.lastScanTime,
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to list chats:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list chats',
        });
      }
    })
  );

  apiRouter.get(
    '/chats/:sessionId',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics('GET /chats/:sessionId', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId!;
        const { sessionId } = req.params ?? {};
        const host = req.get('Host') ?? undefined;
        if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
          return res.status(400).json({
            success: false,
            error: 'sessionId parameter is required',
          });
        }

        const trimmedSessionId = sessionId.trim();
        const remoteAccessService = getRemoteAccessService();
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const requireApiKey = chatConfig?.requireApiKey !== false;

        if (requireApiKey) {
          const { apiKey, sessionId: cookieSessionId } = await resolveSessionApiKey(req, res);
          if (!apiKey) {
            return res.status(401).json({
              success: false,
              error: 'Authentication required',
            });
          }

          const validation = await validatePublicChatApiKey(agentId, apiKey);
          if (!validation.isValid) {
            if (cookieSessionId) {
              remoteAccessService.revokePublicChatSession(agentId, cookieSessionId);
              RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
            }
            return res.status(401).json({
              success: false,
              error: 'Invalid API key',
            });
          }
        }

        if (!requirePublicSessionOwner(req, res, trimmedSessionId)) {
          return;
        }

        const sessionsService = getChatHistoryService();
        const conversation = await sessionsService.getConversationById(trimmedSessionId, agentId);

        if (!conversation) {
          return res.status(404).json({
            success: false,
            error: 'Session not found',
          });
        }

        res.json({
          success: true,
          conversation,
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to fetch session history:', error);
        res.status(500).json({
          success: false,
          error:
            error instanceof Error && error.message
              ? error.message
              : 'Failed to retrieve session history',
        });
      }
    })
  );

  // Send a message to the chat - proxies to main server's /chats/:agentId/send
  apiRouter.post(
    '/chats/send',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics('POST /chats/send', async (req: RemoteAccessRequest, res: Response) => {
      try {
        // SECURITY: Use req.agentId which was validated by remoteChatSecurity middleware.
        const agentId = req.agentId;

        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'Agent ID is required for sending messages',
          });
        }

        // Validate API key if required
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const requireApiKey = chatConfig?.requireApiKey !== false;

        if (requireApiKey) {
          const { apiKey, sessionId: cookieSessionId } = await resolveSessionApiKey(req, res);
          if (!apiKey) {
            return res.status(401).json({
              success: false,
              error: 'Authentication required',
            });
          }

          const validation = await validatePublicChatApiKey(agentId, apiKey);
          if (!validation.isValid) {
            const host = req.get('Host') ?? undefined;
            if (cookieSessionId) {
              getRemoteAccessService().revokePublicChatSession(agentId, cookieSessionId);
              RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
            }
            return res.status(401).json({
              success: false,
              error: 'Invalid API key',
            });
          }
        }

        const mainServerPort = process.env.SERVER_PORT || process.env.PORT || '49117';
        const targetPath = `/chats/${encodeURIComponent(agentId)}/send`;
        const targetUrl = `http://localhost:${mainServerPort}${targetPath}`;

        console.log(`🔄 [PublicChat] Proxying message send to: ${targetUrl}`);

        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(req.body ?? {}),
        });

        const contentType = response.headers.get('content-type') ?? '';
        let data: any;

        if (contentType.includes('application/json')) {
          data = await response.json().catch(() => ({}));
        } else {
          const text = await response.text().catch(() => '');
          data = { error: text || 'Unexpected response format' };
        }

        if (!response.ok) {
          console.error(
            `❌ [PublicChat] Message send proxy failed: ${response.status} ${response.statusText}`,
            data
          );
          return res.status(response.status).json(data);
        }

        console.log(`✅ [PublicChat] Message send succeeded`);
        res.json(data);
      } catch (error: any) {
        console.error('❌ [PublicChat] Failed to proxy message send:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to send message',
        });
      }
    })
  );

  // Minimal queue endpoint to keep remote chat UI polling stable even if no queued work exists.
  apiRouter.get(
    '/chats/:sessionId/queue',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics('GET /chats/:sessionId/queue', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const { sessionId } = req.params ?? {};
        const agentId = req.agentId;

        if (
          !sessionId ||
          typeof sessionId !== 'string' ||
          sessionId.trim().length === 0 ||
          !agentId
        ) {
          return res.status(400).json({
            success: false,
            error: 'sessionId and agentId are required',
          });
        }

        const trimmedSessionId = sessionId.trim();
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const requireApiKey = chatConfig?.requireApiKey !== false;

        if (requireApiKey) {
          const { apiKey, sessionId: cookieSessionId } = await resolveSessionApiKey(req, res);
          if (!apiKey) {
            return res.status(401).json({
              success: false,
              error: 'Authentication required',
            });
          }

          const validation = await validatePublicChatApiKey(agentId, apiKey);
          if (!validation.isValid) {
            const host = req.get('Host') ?? undefined;
            if (cookieSessionId) {
              getRemoteAccessService().revokePublicChatSession(agentId, cookieSessionId);
              RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
            }
            return res.status(401).json({
              success: false,
              error: 'Invalid API key',
            });
          }
        }

        const mainServerPort = process.env.SERVER_PORT || process.env.PORT || '49117';
        const targetUrl = `http://localhost:${mainServerPort}/chats/${encodeURIComponent(trimmedSessionId)}/queue?agentId=${encodeURIComponent(agentId)}`;

        const response = await fetch(targetUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        });

        const contentType = response.headers.get('content-type') ?? '';
        let data: any;

        if (contentType.includes('application/json')) {
          data = await response.json().catch(() => ({}));
        } else {
          const text = await response.text().catch(() => '');
          data = text ? { error: text } : {};
        }

        if (!response.ok) {
          console.error(
            `❌ [PublicChat] Queue proxy failed: ${response.status} ${response.statusText}`,
            data
          );
          return res.status(response.status).json(data);
        }

        res.json(data);
      } catch (error: any) {
        console.error('❌ [PublicChat] Failed to proxy queue fetch:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to load queued messages',
        });
      }
    })
  );

  // Session events stream proxy - forwards SSE to main server's chats router.
  // Required for tool approvals and other live session events in public chat.
  apiRouter.get(
    '/chats/:sessionId/events/stream',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const { sessionId } = req.params ?? {};
      if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
        return res.status(400).json({
          success: false,
          error: 'sessionId parameter is required',
        });
      }

      if (!requirePublicSessionOwner(req, res, sessionId.trim())) {
        return;
      }

      const cookieSessionIdRaw = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];
      const cookieSessionId =
        typeof cookieSessionIdRaw === 'string' && cookieSessionIdRaw.trim().length > 0
          ? cookieSessionIdRaw.trim()
          : null;
      const sessionCrypto =
        cookieSessionId && req.agentId
          ? getRemoteAccessService().getPublicChatSessionCrypto(req.agentId, cookieSessionId)
          : null;

      const mainServerPort = process.env.SERVER_PORT || process.env.PORT || '49117';
      const targetUrl = `http://localhost:${mainServerPort}/chats/${encodeURIComponent(sessionId)}/events/stream`;

      try {
        const response = await fetch(targetUrl, {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
            ...(req.headers['x-api-key']
              ? { 'x-api-key': req.headers['x-api-key'] as string }
              : {}),
          },
        });

        if (!response.ok) {
          const errorText = await response.text().catch(() => 'Unknown error');
          console.error(
            `❌ [PublicChat] Session events stream upstream error: ${response.status} - ${errorText}`
          );
          return res.status(response.status).json({
            success: false,
            error: `Upstream error: ${response.status}`,
          });
        }

        // Set SSE headers
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        if (sessionCrypto) {
          res.setHeader('X-Aglit-Encrypted', '1');
          res.setHeader('X-Aglit-Key-Hint', sessionCrypto.getServerKeyInfo());
        }
        res.flushHeaders?.();

        const reader = response.body?.getReader();
        if (!reader) {
          return res.status(502).json({ success: false, error: 'No response body' });
        }

        const decoder = new TextDecoder();
        let encryptedBuffer = '';
        const pump = async () => {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) {
                res.end();
                break;
              }
              if (value) {
                const chunk = decoder.decode(value, { stream: true });
                if (!sessionCrypto) {
                  res.write(chunk);
                  continue;
                }

                encryptedBuffer += chunk;
                const segments = encryptedBuffer.split('\n\n');
                encryptedBuffer = segments.pop() || '';

                for (const segment of segments) {
                  const lines = segment.split('\n');
                  let serialized = '';
                  for (const line of lines) {
                    if (line.startsWith('data: ')) {
                      const payload = line.slice(6);
                      try {
                        const parsed = JSON.parse(payload);
                        const encryptedPayload = sessionCrypto.encrypt(
                          Buffer.from(JSON.stringify(parsed), 'utf8')
                        );
                        serialized += `data: ${JSON.stringify(encryptedPayload)}\n`;
                      } catch (error) {
                        console.warn(
                          '⚠️ [PublicChat] Failed to encrypt SSE payload, forwarding raw:',
                          error
                        );
                        serialized += `${line}\n`;
                      }
                    } else {
                      serialized += `${line}\n`;
                    }
                  }
                  res.write(`${serialized}\n`);
                }
              }
            }
          } catch (error) {
            console.error('❌ [PublicChat] Session events stream proxy error:', error);
            try {
              res.end();
            } catch {
              /* ignore */
            }
          }
        };

        void pump();
      } catch (error) {
        console.error('❌ [PublicChat] Failed to proxy session events stream:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to proxy session events stream',
        });
      }
    }
  );

  // Get chat configuration - local resolution to avoid tunnel 502s.
  // Public version: agent is resolved by remoteChatSecurity (subdomain/API key), not by path param.
  apiRouter.get(
    '/chat-config',
    remoteChatSecurity,
    withMetrics('GET /chat-config', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId =
          typeof req.agentId === 'string' && req.agentId.trim().length > 0
            ? req.agentId.trim()
            : '';
        if (!agentId) {
          return res.status(400).json({ success: false, error: 'agentId is required' });
        }
        const { chatConfig, fullAgentConfig } =
          await RemoteAccessChatPageService.loadChatResources(agentId);
        res.json({
          success: true,
          agentId,
          chatConfig: chatConfig ?? null,
          agent: fullAgentConfig ?? null,
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to load chat-config:', error);
        res.status(502).json({
          success: false,
          error: 'chat_config_unavailable',
          message: error instanceof Error ? error.message : 'Failed to load chat configuration',
        });
      }
    })
  );

  apiRouter.get(
    '/system/package-resources/references',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics(
      'GET /system/package-resources/references',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId!;
          const host = req.get('Host') ?? undefined;
          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
          const requireApiKey = chatConfig?.requireApiKey !== false;

          const requestedReferenceId = getTrimmedQueryParam(req, 'referenceId');
          let scopedReferenceId = requestedReferenceId;

          if (requireApiKey) {
            const {
              apiKey,
              sessionId: cookieSessionId,
              aglitAccess: sessionAglitAccess,
            } = await resolveSessionApiKey(req, res);
            if (!apiKey) {
              return res.status(401).json({
                success: false,
                error: 'Authentication required',
              });
            }

            const expectedReferenceId =
              requestedReferenceId ??
              sessionAglitAccess?.referenceId ??
              extractExpectedAglitReferenceId(req);
            const validation = await validatePublicChatApiKey(agentId, apiKey, expectedReferenceId);
            if (!validation.isValid) {
              if (cookieSessionId) {
                getRemoteAccessService().revokePublicChatSession(agentId, cookieSessionId);
                RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
              }
              return res.status(401).json({
                success: false,
                error: 'Invalid API key',
              });
            }

            const validatedAglitAccess = validation.aglitAccess ?? sessionAglitAccess ?? null;
            if (!validatedAglitAccess?.referenceId) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_required',
                message: 'This endpoint requires a package-scoped API key.',
              });
            }
            if (requestedReferenceId && requestedReferenceId !== validatedAglitAccess.referenceId) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_mismatch',
                message: 'Requested reference does not match API key scope',
              });
            }
            scopedReferenceId = validatedAglitAccess.referenceId;
          } else if (!scopedReferenceId) {
            scopedReferenceId = extractExpectedAglitReferenceId(req);
          }

          const targetUrl = `${getMainServerUrl()}/system/package-resources/references`;
          const response = await fetch(targetUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
            },
          });

          const contentType = response.headers.get('content-type') ?? '';
          let data: any;

          if (contentType.includes('application/json')) {
            data = await response.json().catch(() => ({}));
          } else {
            const text = await response.text().catch(() => '');
            data = { error: text || 'Unexpected response format' };
          }

          if (!response.ok) {
            return res.status(response.status).json(data);
          }

          const references = Array.isArray(data?.references) ? data.references : [];
          const filteredReferences =
            scopedReferenceId && scopedReferenceId.trim().length > 0
              ? references.filter(
                  (reference: any) =>
                    typeof reference?.id === 'string' && reference.id.trim() === scopedReferenceId
                )
              : references;

          res.json({
            ...data,
            references: filteredReferences,
          });
        } catch (error) {
          console.error('❌ [PublicChat] Failed to load package references:', error);
          res.status(500).json({
            success: false,
            error:
              error instanceof Error ? error.message : 'Failed to load scoped package references',
          });
        }
      }
    )
  );

  apiRouter.get(
    '/system/package-resources/home-widgets',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics(
      'GET /system/package-resources/home-widgets',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId!;
          const host = req.get('Host') ?? undefined;
          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
          const requireApiKey = chatConfig?.requireApiKey !== false;

          const requestedReferenceId = getTrimmedQueryParam(req, 'referenceId');
          const includeData = getTrimmedQueryParam(req, 'includeData');
          let scopedReferenceId = requestedReferenceId;

          if (requireApiKey) {
            const {
              apiKey,
              sessionId: cookieSessionId,
              aglitAccess: sessionAglitAccess,
            } = await resolveSessionApiKey(req, res);
            if (!apiKey) {
              return res.status(401).json({
                success: false,
                error: 'Authentication required',
              });
            }

            const expectedReferenceId =
              requestedReferenceId ??
              sessionAglitAccess?.referenceId ??
              extractExpectedAglitReferenceId(req);
            const validation = await validatePublicChatApiKey(agentId, apiKey, expectedReferenceId);
            if (!validation.isValid) {
              if (cookieSessionId) {
                getRemoteAccessService().revokePublicChatSession(agentId, cookieSessionId);
                RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
              }
              return res.status(401).json({
                success: false,
                error: 'Invalid API key',
              });
            }

            const validatedAglitAccess = validation.aglitAccess ?? sessionAglitAccess ?? null;
            if (
              requestedReferenceId &&
              validatedAglitAccess?.referenceId &&
              requestedReferenceId !== validatedAglitAccess.referenceId
            ) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_mismatch',
                message: 'Requested reference does not match API key scope',
              });
            }
            scopedReferenceId = requestedReferenceId ?? validatedAglitAccess?.referenceId;
          }

          const searchParams = new URLSearchParams();
          if (scopedReferenceId) {
            searchParams.set('referenceId', scopedReferenceId);
          }
          if (includeData) {
            searchParams.set('includeData', includeData);
          }
          const queryString = searchParams.toString();
          const targetPath = `/system/package-resources/home-widgets${
            queryString ? `?${queryString}` : ''
          }`;
          const targetUrl = `${getMainServerUrl()}${targetPath}`;

          const response = await fetch(targetUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
            },
          });

          const contentType = response.headers.get('content-type') ?? '';
          let data: any;
          if (contentType.includes('application/json')) {
            data = await response.json().catch(() => ({}));
          } else {
            const text = await response.text().catch(() => '');
            data = { error: text || 'Unexpected response format' };
          }

          if (!response.ok) {
            return res.status(response.status).json(data);
          }

          res.json(data);
        } catch (error) {
          console.error('❌ [PublicChat] Failed to proxy home widgets:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to load home widgets',
          });
        }
      }
    )
  );

  const addScopedPublicPackageAssetRoute = (
    routePath: string,
    metricName: string,
    buildTargetPath: (req: RemoteAccessRequest) => string
  ): void => {
    apiRouter.get(
      routePath,
      remoteChatSecurity,
      publicChatCryptoMiddleware,
      withMetrics(metricName, async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId!;
          const host = req.get('Host') ?? undefined;
          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
          const requireApiKey = chatConfig?.requireApiKey !== false;
          const requestedReferenceId =
            typeof req.params?.referenceId === 'string' ? req.params.referenceId.trim() : '';
          if (!requestedReferenceId) {
            return res.status(400).json({
              success: false,
              error: 'referenceId is required',
            });
          }

          if (requireApiKey) {
            const {
              apiKey,
              sessionId: cookieSessionId,
              aglitAccess: sessionAglitAccess,
            } = await resolveSessionApiKey(req, res);
            if (!apiKey) {
              return res.status(401).json({
                success: false,
                error: 'Authentication required',
              });
            }

            const validation = await validatePublicChatApiKey(
              agentId,
              apiKey,
              requestedReferenceId
            );
            if (!validation.isValid) {
              if (cookieSessionId) {
                getRemoteAccessService().revokePublicChatSession(agentId, cookieSessionId);
                RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
              }
              return res.status(401).json({
                success: false,
                error: 'Invalid API key',
              });
            }

            const validatedAglitAccess = validation.aglitAccess ?? sessionAglitAccess ?? null;
            if (validatedAglitAccess?.referenceId !== requestedReferenceId) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_mismatch',
                message: 'Requested reference does not match API key scope',
              });
            }
          }

          await proxyPackageResourceBinary(res, buildTargetPath(req));
        } catch (error) {
          console.error(`❌ [PublicChat] Failed to proxy ${metricName}:`, error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to load package resource asset',
          });
        }
      })
    );
  };

  addScopedPublicPackageAssetRoute(
    '/system/package-resources/references/:referenceId/assets/*assetPath',
    'GET /system/package-resources/references/:referenceId/assets/*assetPath',
    req => {
      const rawAssetPath = Array.isArray(req.params?.assetPath)
        ? req.params.assetPath
            .map(segment => String(segment))
            .join('/')
            .trim()
        : typeof req.params?.assetPath === 'string'
          ? req.params.assetPath.trim()
          : typeof req.params?.['0'] === 'string'
            ? req.params['0'].trim()
            : '';
      const encodedAssetPath = rawAssetPath
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/');
      return `/system/package-resources/references/${encodeURIComponent(req.params.referenceId)}/assets/${encodedAssetPath}`;
    }
  );

  addScopedPublicPackageAssetRoute(
    '/system/package-resources/references/:referenceId/icon',
    'GET /system/package-resources/references/:referenceId/icon',
    req => `/system/package-resources/references/${encodeURIComponent(req.params.referenceId)}/icon`
  );

  addScopedPublicPackageAssetRoute(
    '/system/package-resources/references/:referenceId/widgets/:widgetId/icon',
    'GET /system/package-resources/references/:referenceId/widgets/:widgetId/icon',
    req =>
      `/system/package-resources/references/${encodeURIComponent(req.params.referenceId)}/widgets/${encodeURIComponent(req.params.widgetId)}/icon`
  );

  addScopedPublicPackageAssetRoute(
    '/system/package-resources/references/:referenceId/widgets/:widgetId/media/:mediaIndex',
    'GET /system/package-resources/references/:referenceId/widgets/:widgetId/media/:mediaIndex',
    req =>
      `/system/package-resources/references/${encodeURIComponent(req.params.referenceId)}/widgets/${encodeURIComponent(req.params.widgetId)}/media/${encodeURIComponent(req.params.mediaIndex)}`
  );

  // Proxy tool execution to main server - needed for live stream interact mode
  // Public version: agent determined by subdomain, not path parameter
  apiRouter.post(
    '/tools/execute',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics('POST /tools/execute', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId;

        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'Agent ID could not be determined from subdomain',
          });
        }

        // Validate API key if required
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const requireApiKey = chatConfig?.requireApiKey !== false;

        if (requireApiKey) {
          const { apiKey, sessionId: cookieSessionId } = await resolveSessionApiKey(req, res);
          if (!apiKey) {
            return res.status(401).json({
              success: false,
              error: 'Authentication required',
            });
          }

          const validation = await validatePublicChatApiKey(agentId, apiKey);
          if (!validation.isValid) {
            const host = req.get('Host') ?? undefined;
            if (cookieSessionId) {
              getRemoteAccessService().revokePublicChatSession(agentId, cookieSessionId);
              RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
            }
            return res.status(401).json({
              success: false,
              error: 'Invalid API key',
            });
          }
        }

        const targetPath = `/agents/${encodeURIComponent(agentId)}/tools/execute`;
        console.log(`🔄 [PublicChat] Proxying tool execution via IPC: ${targetPath}`);

        const result = await BaseRouter.handleApiRequest(
          {
            method: 'POST',
            path: targetPath,
            body: req.body ?? {},
          },
          { isIpc: true, allowError: true }
        );

        res.status(result.statusCode).json(result.body ?? {});
      } catch (error: any) {
        console.error('❌ [PublicChat] Failed to proxy tool execution:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to execute tool',
        });
      }
    })
  );

  // Provider invocation stream proxy - needed for streaming AI responses
  // Public version: agent determined by subdomain, not query parameter
  apiRouter.post(
    '/chats/stream',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const agentId = req.agentId;

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'Agent ID could not be determined from subdomain',
        });
      }

      // Validate API key if required
      const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
      const requireApiKey = chatConfig?.requireApiKey !== false;

      if (requireApiKey) {
        const { apiKey, sessionId: cookieSessionId } = await resolveSessionApiKey(req, res);
        if (!apiKey) {
          return res.status(401).json({
            success: false,
            error: 'Authentication required',
          });
        }

        const validation = await validatePublicChatApiKey(agentId, apiKey);
        if (!validation.isValid) {
          const host = req.get('Host') ?? undefined;
          if (cookieSessionId) {
            getRemoteAccessService().revokePublicChatSession(agentId, cookieSessionId);
            RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
          }
          return res.status(401).json({
            success: false,
            error: 'Invalid API key',
          });
        }
      }

      const sessionIdFromBody =
        req.body && typeof req.body.sessionId === 'string' && req.body.sessionId.trim().length > 0
          ? req.body.sessionId.trim()
          : null;
      if (sessionIdFromBody && !requirePublicSessionOwner(req, res, sessionIdFromBody)) {
        return;
      }

      const cookieSessionIdRaw = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];
      const cookieSessionId =
        typeof cookieSessionIdRaw === 'string' && cookieSessionIdRaw.trim().length > 0
          ? cookieSessionIdRaw.trim()
          : null;
      const sessionCrypto =
        cookieSessionId && agentId
          ? getRemoteAccessService().getPublicChatSessionCrypto(agentId, cookieSessionId)
          : null;

      const mainServerPort = process.env.SERVER_PORT || process.env.PORT || '49117';
      const targetUrl = `http://localhost:${mainServerPort}/chats/stream?agentId=${encodeURIComponent(
        agentId
      )}`;

      console.log(`🔄 [PublicChat] Proxying provider stream to: ${targetUrl}`);

      try {
        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify(req.body ?? {}),
        });

        if (!response.ok) {
          const errorText = await response.text().catch(() => 'Unknown error');
          console.error(
            `❌ [PublicChat] Provider stream upstream error: ${response.status} - ${errorText}`
          );
          return res.status(response.status).json({ success: false, error: errorText });
        }

        // Set SSE headers
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        if (sessionCrypto) {
          res.setHeader('X-Aglit-Encrypted', '1');
          res.setHeader('X-Aglit-Key-Hint', sessionCrypto.getServerKeyInfo());
        }
        res.flushHeaders?.();

        const reader = response.body?.getReader();
        if (!reader) {
          return res.status(502).json({ success: false, error: 'No response body' });
        }

        const decoder = new TextDecoder();
        let encryptedBuffer = '';
        const pump = async () => {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) {
                res.end();
                break;
              }
              if (value) {
                const chunk = decoder.decode(value, { stream: true });
                if (!sessionCrypto) {
                  res.write(chunk);
                  continue;
                }

                encryptedBuffer += chunk;
                const segments = encryptedBuffer.split('\n\n');
                encryptedBuffer = segments.pop() || '';

                for (const segment of segments) {
                  const lines = segment.split('\n');
                  let serialized = '';
                  for (const line of lines) {
                    if (line.startsWith('data: ')) {
                      const payload = line.slice(6);
                      try {
                        const parsed = JSON.parse(payload);
                        const encryptedPayload = sessionCrypto.encrypt(
                          Buffer.from(JSON.stringify(parsed), 'utf8')
                        );
                        serialized += `data: ${JSON.stringify(encryptedPayload)}\n`;
                      } catch (error) {
                        console.warn(
                          '⚠️ [PublicChat] Failed to encrypt SSE payload, forwarding raw:',
                          error
                        );
                        serialized += `${line}\n`;
                      }
                    } else {
                      serialized += `${line}\n`;
                    }
                  }
                  res.write(`${serialized}\n`);
                }
              }
            }
          } catch (error) {
            console.error('❌ [PublicChat] Provider stream proxy error:', error);
            try {
              res.end();
            } catch {
              /* ignore */
            }
          }
        };

        void pump();
      } catch (error: any) {
        console.error('❌ [PublicChat] Failed to proxy provider stream:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to proxy provider stream',
        });
      }
    }
  );

  // Session live stream state - proxies to main server for live stream snapshots
  // Public version: agent determined by subdomain, sessionId from path
  apiRouter.get(
    '/session-assets/:sessionId/live-streams/state.json',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics(
      'GET /session-assets/:sessionId/live-streams/state.json',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId;
          const { sessionId } = req.params ?? {};

          if (!agentId) {
            return res.status(400).json({
              success: false,
              error: 'Agent ID could not be determined from subdomain',
            });
          }

          if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
            return res.status(400).json({
              success: false,
              error: 'sessionId parameter is required',
            });
          }

          const trimmedSessionId = sessionId.trim();

          // Validate API key if required
          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
          const requireApiKey = chatConfig?.requireApiKey !== false;

          if (requireApiKey) {
            const { apiKey, sessionId: cookieSessionId } = await resolveSessionApiKey(req, res);
            if (!apiKey) {
              return res.status(401).json({
                success: false,
                error: 'Authentication required',
              });
            }

            const validation = await validatePublicChatApiKey(agentId, apiKey);
            if (!validation.isValid) {
              const host = req.get('Host') ?? undefined;
              if (cookieSessionId) {
                getRemoteAccessService().revokePublicChatSession(agentId, cookieSessionId);
                RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
              }
              return res.status(401).json({
                success: false,
                error: 'Invalid API key',
              });
            }
          }

          if (!requirePublicSessionOwner(req, res, trimmedSessionId)) {
            return;
          }

          const mainServerPort = process.env.SERVER_PORT || process.env.PORT || '49117';
          const targetPath = `/session-live-streams/${encodeURIComponent(agentId)}/${encodeURIComponent(trimmedSessionId)}`;
          const targetUrl = `http://localhost:${mainServerPort}${targetPath}`;

          console.log(`🔄 [PublicChat] Proxying live stream state to: ${targetUrl}`);

          const response = await fetch(targetUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
            },
          });

          const contentType = response.headers.get('content-type') ?? '';
          let data: any;

          if (contentType.includes('application/json')) {
            data = await response.json().catch(() => ({}));
          } else {
            const text = await response.text().catch(() => '');
            data = { error: text || 'Unexpected response format' };
          }

          if (!response.ok) {
            console.error(
              `❌ [PublicChat] Live stream state proxy failed: ${response.status} ${response.statusText}`,
              data
            );
            return res.status(response.status).json(data);
          }

          // Return just the snapshots for the state.json format
          res.json(data?.snapshots ?? {});
        } catch (error: any) {
          console.error('❌ [PublicChat] Failed to proxy live stream state:', error);
          res.status(500).json({
            success: false,
            error: error?.message || 'Failed to fetch live stream state',
          });
        }
      }
    )
  );

  // ============================================================================
  // Desktop Session Endpoints
  // ============================================================================
  apiRouter.get(
    '/desktop-sessions/running-applications',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics('GET /desktop-sessions/running-applications', async (req, res) => {
      await proxyDesktopSessionRequest(req, res, '/desktop-sessions/running-applications');
    })
  );

  apiRouter.post(
    '/desktop-sessions/capture-window',
    remoteChatSecurity,
    publicChatCryptoMiddleware,
    withMetrics('POST /desktop-sessions/capture-window', async (req, res) => {
      await proxyDesktopSessionRequest(req, res, '/desktop-sessions/capture-window');
    })
  );

  // ============================================================================
  // Remote Camera Endpoints
  // ============================================================================
  addRemoteCameraRoutes(apiRouter, {
    securityMiddleware: remoteChatSecurity,
    cryptoMiddleware: publicChatCryptoMiddleware,
    validateSessionOwner: requirePublicSessionOwner,
    logPrefix: 'PublicChat',
    getAgentId: req => req.agentId,
  });

  addRemoteDesktopWebRtcRoutes(apiRouter, {
    securityMiddleware: remoteChatSecurity,
    cryptoMiddleware: publicChatCryptoMiddleware,
    validateSessionOwner: requirePublicSessionOwner,
    logPrefix: 'PublicChat',
    getAgentId: req => req.agentId,
  });

  // ============================================================================
  // Voice Session Endpoints (client-side audio capture, server-side processing)
  // ============================================================================
  addVoiceRoutes(apiRouter, {
    securityMiddleware: remoteChatSecurity,
    cryptoMiddleware: publicChatCryptoMiddleware,
    logPrefix: 'PublicChat',
    getAgentId: req => req.agentId,
  });

  // ============================================================================
  // Avatar Mimic Endpoints (motion capture from client device camera)
  // ============================================================================
  addMimicRoutes(apiRouter, {
    securityMiddleware: remoteChatSecurity,
    cryptoMiddleware: publicChatCryptoMiddleware,
    logPrefix: 'PublicChat',
    getAgentId: req => req.agentId,
  });

  return { staticRouter, apiRouter };
}

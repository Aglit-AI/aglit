import type {
  ActiveSessionSnapshot,
  ConversationSummary,
  RemoteClientSession,
  RemoteSessionFailureReason,
  RemoteTwoFactorChallenge,
  SessionHistoryQuery,
  SigningKeyAlgorithm,
} from '@aglit-ai/types';
import { Request, RequestHandler, Response, Router } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';
import {
  RemoteAccessRequest,
  userChatSecurity,
} from '../middleware/remote-api-access-security-middleware.js';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { ChatHistoryService } from '../services/chat/chat-history-service.js';
import { ConversationSearchService } from '../services/chat/conversation-search-service.js';
import { RemoteAccessService } from '../services/remote/remote-access-service.js';
import { SystemSettingsService } from '../services/system-settings-service.js';
import {
  REMOTE_SESSION_COOKIE,
  RemoteSessionService,
} from '../services/remote/remote-session-service.js';
import {
  ActiveSessionsChangeReason,
  getActiveProviderInvocations,
  setActiveSessionsChangeCallback,
} from '../services/chat/chat-orchestrator-service.js';
import { RemoteAccessChatPageService } from './remote-access-chat-page-service.js';

const AUTH_ROUTE = '/chats/auth';
const HEADER_REMOTE_SESSION = 'x-aglit-remote-session';
const HEADER_CLIENT_INSTANCE = 'x-aglit-client-instance';
const HEADER_DEVICE_LABEL = 'x-aglit-device-label';
const HEADER_REQUEST_NONCE = 'x-aglit-request-nonce';
const HEADER_REQUEST_SIGNATURE = 'x-aglit-request-signature';

const isTruthyQueryValue = (value: unknown): boolean => {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes';
  }

  if (Array.isArray(value)) {
    return value.some(entry => isTruthyQueryValue(entry));
  }

  return false;
};

const shouldForceChallengeReset = (req: RemoteAccessRequest): boolean => {
  const query = req.query as Record<string, unknown> | undefined;
  if (!query) {
    return false;
  }
  return isTruthyQueryValue(query['resetChallenge']);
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

const getHeaderValue = (req: RemoteAccessRequest, name: string): string | null => {
  const raw = req.headers?.[name];
  return sanitizeHeaderValue(raw);
};

const getClientInstanceId = (req: RemoteAccessRequest): string | null =>
  getHeaderValue(req, HEADER_CLIENT_INSTANCE);

const getDeviceLabel = (req: RemoteAccessRequest): string | null =>
  getHeaderValue(req, HEADER_DEVICE_LABEL);

interface SignatureInfo {
  nonce: string | null;
  signature: string | null;
}

const getSignatureInfo = (req: RemoteAccessRequest): SignatureInfo => ({
  nonce: getHeaderValue(req, HEADER_REQUEST_NONCE),
  signature: getHeaderValue(req, HEADER_REQUEST_SIGNATURE),
});

const getSessionTokenDetails = (
  req: RemoteAccessRequest
): { token: string | null; source: 'header' | 'cookie' | null } => {
  const headerToken = getHeaderValue(req, HEADER_REMOTE_SESSION);
  if (headerToken) {
    return { token: headerToken, source: 'header' };
  }

  const cookieToken =
    typeof (req as any)?.cookies?.[REMOTE_SESSION_COOKIE] === 'string'
      ? ((req as any).cookies[REMOTE_SESSION_COOKIE] as string).trim()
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
    const value = sanitizeHeaderValue(raw as any);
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
  source: 'header' | 'cookie' | null;
}

interface RemoteSessionAuthChallenge {
  challengeId: string;
  deviceLabel: string;
  userAgentSummary: string | null;
  createdAt: string;
  expiresAt: string;
}

const buildChallengePayload = (
  challenge: RemoteTwoFactorChallenge | null | undefined
): RemoteSessionAuthChallenge | null => {
  if (!challenge) {
    return null;
  }

  return {
    challengeId: challenge.challengeId,
    deviceLabel: challenge.deviceLabel,
    userAgentSummary: challenge.userAgentSummary ?? null,
    createdAt: challenge.createdAt,
    expiresAt: challenge.expiresAt,
  };
};

const validateSessionForRequest = async (
  req: RemoteAccessRequest,
  remoteSessionService: RemoteSessionService
): Promise<RemoteSessionValidationResult> => {
  const remoteUserEmail = req.remoteUser?.email;
  const { token, source } = getSessionTokenDetails(req);
  const clientIp = getClientIpAddress(req as Request);

  if (!remoteUserEmail || !token) {
    return {
      session: null,
      reason: token ? 'invalid_session' : 'missing_session',
      token: null,
      source,
    };
  }

  const { session, reason } = await remoteSessionService.validateSessionToken({
    userEmail: remoteUserEmail,
    sessionToken: token,
    userAgent: req.get('user-agent') ?? undefined,
    ipAddress: clientIp,
  });

  return {
    session,
    reason,
    token: session ? token : null,
    source,
  };
};

const resolveTwoFactorRequirement = async (): Promise<boolean> => {
  const systemSettingsService = container.resolve(SystemSettingsService);
  return systemSettingsService.isAnywhereAccessTwoFactorRequired();
};

export const requireTwoFactorSession: RequestHandler = async (req, res, next) => {
  try {
    const remoteReq = req as RemoteAccessRequest;
    const response = res as Response;

    const twoFactorRequired = await resolveTwoFactorRequirement();
    if (!twoFactorRequired) {
      return next();
    }

    if (!remoteReq.remoteUser?.email) {
      return response.status(401).json({
        authenticated: false,
        requiresTwoFactor: true,
        reason: 'challenge_required',
      });
    }

    const remoteSessionService = container.resolve(RemoteSessionService);
    const { session, reason, token, source } = await validateSessionForRequest(
      remoteReq,
      remoteSessionService
    );

    if (session) {
      remoteReq.remoteSession = session;

      if (source === 'header' && token) {
        const host = remoteReq.get('Host') ?? undefined;
        RemoteAccessChatPageService.setRemoteSessionCookie(response, token, host);
      }

      // For mutating requests (non-GET), verify request signature if session has a signing key
      const isMutatingRequest =
        req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';

      if (
        isMutatingRequest &&
        (await remoteSessionService.sessionHasSigningKey(session.sessionId))
      ) {
        const { nonce, signature } = getSignatureInfo(remoteReq);

        if (!nonce || !signature) {
          console.warn(
            `⚠️ [UserChat] Missing signature for mutating request (session=${session.sessionId}, path=${req.path})`
          );
          return response.status(401).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'signature_required' as RemoteSessionFailureReason,
          });
        }

        const verificationResult = await remoteSessionService.verifyRequestSignature(
          session.sessionId,
          req.body,
          nonce,
          signature
        );

        if (!verificationResult.valid) {
          console.warn(
            `⚠️ [UserChat] Invalid signature for request (session=${session.sessionId}, path=${req.path}, reason=${verificationResult.reason})`
          );
          return response.status(401).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: verificationResult.reason ?? 'invalid_signature',
          });
        }
      }

      return next();
    }

    return response.status(401).json({
      authenticated: false,
      requiresTwoFactor: true,
      reason: reason ?? 'challenge_required',
    });
  } catch (error) {
    console.error('❌ [UserChat] Two-factor session validation failed:', error);
    return (res as Response).status(500).json({
      authenticated: false,
      requiresTwoFactor: true,
      reason: 'internal_error',
    });
  }
};

export interface RemoteAccessUserChatRouters {
  staticRouter: Router;
  apiRouter: Router;
}

export function createRemoteAccessUserChatRouters(): RemoteAccessUserChatRouters {
  const staticRouter = Router();
  const apiRouter = Router();

  const withMetrics =
    (
      label: string,
      handler: (req: RemoteAccessRequest, res: Response) => void | Promise<void | Response>
    ) =>
    async (req: RemoteAccessRequest, res: Response) => {
      const start = Date.now();
      try {
        await handler(req, res);
      } finally {
        console.log(
          `📡 [UserChat] ${label} responded in ${Date.now() - start}ms (path=${req.path})`
        );
      }
    };

  const activeSessionsStreamSubscribers = new Set<
    (sessions: ActiveSessionSnapshot[], reason: ActiveSessionsChangeReason) => void
  >();

  const broadcastActiveSessions = (reason: ActiveSessionsChangeReason = 'session-refresh') => {
    const sessions = getActiveProviderInvocations();
    for (const subscriber of activeSessionsStreamSubscribers) {
      try {
        subscriber(sessions, reason);
      } catch (error) {
        console.warn('⚠️ [UserChat] Failed to deliver active sessions update:', error);
      }
    }
  };

  setActiveSessionsChangeCallback(broadcastActiveSessions);

  apiRouter.post(
    AUTH_ROUTE,
    userChatSecurity,
    withMetrics('POST /chats/auth', async (req, res) => {
      const remoteReq = req as RemoteAccessRequest;
      const response = res as Response;

      try {
        if (!remoteReq.remoteUser?.email) {
          return response.status(401).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'challenge_required',
          });
        }

        const twoFactorRequired = await resolveTwoFactorRequirement();
        if (!twoFactorRequired) {
          return response.json({
            authenticated: true,
            requiresTwoFactor: false,
            sessionId: null,
            sessionToken: null,
            challenge: null,
          });
        }

        const body = (req.body ?? {}) as {
          challengeId?: string;
          code?: string;
          deviceLabel?: string;
          clientInstanceId?: string;
          /** Base64-encoded Ed25519 public key (SPKI DER format) for request signing */
          signingPublicKey?: string;
        };

        const rawChallengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
        const rawCode = typeof body.code === 'string' ? body.code.trim() : '';
        if (!rawChallengeId) {
          return response.status(400).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'challenge_not_found',
            message: 'challengeId is required',
          });
        }

        if (!rawCode) {
          return response.status(400).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'invalid_code',
            message: 'A 6-digit two-factor code is required.',
          });
        }

        const remoteSessionService = container.resolve(RemoteSessionService);
        const clientIp = getClientIpAddress(req as Request);

        // Extract and validate signing public key if provided
        const rawSigningPublicKey =
          typeof body.signingPublicKey === 'string' ? body.signingPublicKey.trim() : undefined;

        const verification = await remoteSessionService.verifyChallenge({
          challengeId: rawChallengeId,
          code: rawCode,
          userEmail: remoteReq.remoteUser.email,
          userAgent: req.get('user-agent') ?? undefined,
          ipAddress: clientIp,
          signingPublicKey: rawSigningPublicKey,
          signingKeyAlgorithm: rawSigningPublicKey ? 'Ed25519' : undefined,
        });

        if (verification.success && verification.sessionToken && verification.session) {
          const host = req.get('Host') ?? undefined;
          RemoteAccessChatPageService.setRemoteSessionCookie(
            response,
            verification.sessionToken,
            host
          );

          return response.json({
            authenticated: true,
            requiresTwoFactor: false,
            sessionId: verification.session.sessionId,
            sessionToken: verification.sessionToken,
            challenge: null,
            // Indicate if request signing is active for this session
            signingKeyRegistered: Boolean(verification.session.signingPublicKey),
          });
        }

        let pendingChallenge: RemoteTwoFactorChallenge | null = null;
        const clientInstanceId =
          typeof body.clientInstanceId === 'string' && body.clientInstanceId.trim().length > 0
            ? body.clientInstanceId.trim()
            : getClientInstanceId(remoteReq);

        if (
          verification.reason === 'challenge_not_found' ||
          verification.reason === 'challenge_expired' ||
          verification.reason === 'challenge_revoked'
        ) {
          const fingerprint = remoteSessionService.computeDeviceFingerprint(
            remoteReq.remoteUser.email,
            req.get('user-agent') ?? undefined,
            clientInstanceId
          );

          pendingChallenge = await remoteSessionService.ensurePendingChallenge(
            {
              userEmail: remoteReq.remoteUser.email,
              deviceFingerprint: fingerprint,
              deviceLabel: body.deviceLabel ?? getDeviceLabel(remoteReq),
              userAgent: req.get('user-agent') ?? undefined,
              ipAddress: clientIp,
            },
            { reset: verification.reason !== 'challenge_not_found' }
          );
        } else {
          const activeChallenges = await remoteSessionService.getPendingChallengesForUser(
            remoteReq.remoteUser.email,
            false
          );
          pendingChallenge =
            activeChallenges.find(challenge => challenge.challengeId === rawChallengeId) ??
            activeChallenges[0] ??
            null;
        }

        return response.json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: verification.reason ?? 'invalid_code',
          message: verification.message,
          challenge: buildChallengePayload(pendingChallenge),
        });
      } catch (error) {
        console.error('❌ [UserChat] Failed to verify two-factor code:', error);
        return response.status(500).json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: 'internal_error',
        });
      }
    })
  );

  apiRouter.get(
    AUTH_ROUTE,
    userChatSecurity,
    withMetrics('GET /chats/auth', async (req, res) => {
      const remoteReq = req as RemoteAccessRequest;
      const response = res as Response;

      try {
        if (!remoteReq.remoteUser?.email) {
          return response.status(401).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'challenge_required',
          });
        }

        const twoFactorRequired = await resolveTwoFactorRequirement();
        if (!twoFactorRequired) {
          return response.json({
            authenticated: true,
            requiresTwoFactor: false,
            sessionId: null,
            challenge: null,
          });
        }

        const remoteSessionService = container.resolve(RemoteSessionService);
        const { session, reason, token, source } = await validateSessionForRequest(
          remoteReq,
          remoteSessionService
        );

        if (session) {
          remoteReq.remoteSession = session;

          if (source === 'header' && token) {
            const host = req.get('Host') ?? undefined;
            RemoteAccessChatPageService.setRemoteSessionCookie(response, token, host);
          }

          return response.json({
            authenticated: true,
            requiresTwoFactor: false,
            sessionId: session.sessionId,
            challenge: null,
          });
        }

        const clientInstanceId = getClientInstanceId(remoteReq);
        const forceChallengeReset = shouldForceChallengeReset(remoteReq);
        const fingerprint = remoteSessionService.computeDeviceFingerprint(
          remoteReq.remoteUser.email,
          req.get('user-agent') ?? undefined,
          clientInstanceId
        );
        const clientIp = getClientIpAddress(req as Request);

        const pendingChallenge = await remoteSessionService.ensurePendingChallenge(
          {
            userEmail: remoteReq.remoteUser.email,
            deviceFingerprint: fingerprint,
            deviceLabel: getDeviceLabel(remoteReq),
            userAgent: req.get('user-agent') ?? undefined,
            ipAddress: clientIp,
          },
          { reset: forceChallengeReset || reason === 'invalid_session' }
        );

        return response.json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: 'challenge_required',
          sessionId: null,
          challenge: buildChallengePayload(pendingChallenge),
        });
      } catch (error) {
        console.error('❌ [UserChat] Failed to initiate two-factor flow:', error);
        return response.status(500).json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: 'internal_error',
        });
      }
    })
  );

  staticRouter.get('/', userChatSecurity, async (req: RemoteAccessRequest, res: Response) => {
    const host = req.get('Host');
    console.log(`💬 [UserChat] Chat page request from: ${host}`);

    try {
      const agentId = req.agentId!;
      const agent = req.agent!;
      const { chatConfig, fullAgentConfig } =
        await RemoteAccessChatPageService.loadChatResources(agentId);

      const hydratedConfig = chatConfig
        ? { ...chatConfig, requireApiKey: false }
        : { requireApiKey: false };
      if (hydratedConfig) {
        hydratedConfig.requireApiKey = false;
      }

      const renderAgent = fullAgentConfig ?? agent;
      await RemoteAccessChatPageService.renderChatPage({
        agentId,
        agent: renderAgent,
        chatConfig: hydratedConfig,
        res,
        scope: 'user',
      });
    } catch (error) {
      console.error('❌ [UserChat] Error serving chat page:', error);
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
  const handleStopChat = async (req: RemoteAccessRequest, res: Response) => {
    const { sessionId } = req.params ?? {};
    if (!sessionId) {
      return res.status(400).json({ success: false, error: 'Session ID is required' });
    }

    console.log(`🛑 [UserChat] Stopping chat session: ${sessionId}`);
    const { killProcessBySessionId } = await import(
      '../services/provider/provider-process-manager-service.js'
    );
    const killed = killProcessBySessionId(sessionId, 'SIGTERM');
    res.json({ success: killed });
  };

  // Stop endpoint
  apiRouter.post(
    '/chats/:sessionId/stop',
    userChatSecurity,
    requireTwoFactorSession,
    handleStopChat
  );

  // Initialize a new chat session - proxies to main server's /agents/:agentId/sessions/init
  apiRouter.post(
    '/chats/init',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('POST /chats/init', async (req: RemoteAccessRequest, res: Response) => {
      try {
        // Get agent ID from query param or resolved agent context
        const agentId =
          (typeof req.query?.agentId === 'string' && req.query.agentId.trim().length > 0
            ? req.query.agentId.trim()
            : null) || req.agentId;

        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'Agent ID is required for session initialization',
          });
        }

        const mainServerPort = process.env.SERVER_PORT || process.env.PORT || '49117';
        const targetPath = `/agents/${encodeURIComponent(agentId)}/sessions/init`;
        const targetUrl = `http://localhost:${mainServerPort}${targetPath}`;

        console.log(`🔄 [UserChat] Proxying session init to: ${targetUrl}`);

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
            `❌ [UserChat] Session init proxy failed: ${response.status} ${response.statusText}`,
            data
          );
          return res.status(response.status).json(data);
        }

        console.log(`✅ [UserChat] Session init succeeded: ${data?.sessionId ?? 'unknown'}`);
        res.json(data);
      } catch (error: any) {
        console.error('❌ [UserChat] Failed to proxy session init:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to initialize session',
        });
      }
    })
  );

  // Minimal queue endpoint to keep remote chat UI polling stable even if no queued work exists.
  apiRouter.get(
    '/chats/:sessionId/queue',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /chats/:sessionId/queue', async (req, res) => {
      const { sessionId } = req.params ?? {};
      if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
        return res.status(400).json({
          success: false,
          error: 'sessionId parameter is required',
        });
      }

      res.json({
        success: true,
        queued: [],
        pendingCount: 0,
      });
    })
  );

  // Session events stream proxy - forwards SSE to main server's chats router
  apiRouter.get(
    '/chats/:sessionId/events/stream',
    userChatSecurity,
    requireTwoFactorSession,
    async (req: RemoteAccessRequest, res: Response) => {
      const { sessionId } = req.params ?? {};
      if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
        return res.status(400).json({
          success: false,
          error: 'sessionId parameter is required',
        });
      }

      const mainServerPort = process.env.SERVER_PORT || process.env.PORT || '49117';
      const targetUrl = `http://localhost:${mainServerPort}/chats/${encodeURIComponent(sessionId)}/events/stream`;

      console.log(`🔄 [UserChat] Proxying session events stream: ${targetUrl}`);

      try {
        const response = await fetch(targetUrl, {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
          },
        });

        console.log(
          `📡 [UserChat] Session events stream response: ${response.status} ${response.statusText}`
        );

        if (!response.ok) {
          const errorText = await response.text().catch(() => 'Unknown error');
          console.error(
            `❌ [UserChat] Session events stream upstream error: ${response.status} - ${errorText}`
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
        res.flushHeaders();

        const reader = response.body?.getReader();
        if (!reader) {
          return res.status(502).json({ success: false, error: 'No response body' });
        }

        const decoder = new TextDecoder();
        const pump = async () => {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) {
                res.end();
                break;
              }
              const chunk = decoder.decode(value, { stream: true });
              res.write(chunk);
            }
          } catch (error) {
            console.warn('⚠️ [UserChat] Session events stream proxy error:', error);
            if (!res.writableEnded) {
              res.end();
            }
          }
        };

        req.on('close', () => {
          reader.cancel().catch(() => {});
        });

        await pump();
      } catch (error) {
        console.error('❌ [UserChat] Failed to proxy session events stream:', error);
        console.error('   Target URL was:', targetUrl);
        console.error('   SERVER_PORT:', process.env.SERVER_PORT, 'PORT:', process.env.PORT);
        if (!res.headersSent) {
          res.status(502).json({
            success: false,
            error: 'Failed to connect to upstream server',
            details: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  );

  // Search conversations endpoint - full-text search across conversation history
  apiRouter.get(
    '/chats/search',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /chats/search', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId;
        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'Agent context is required',
          });
        }

        const query = typeof req.query?.q === 'string' ? req.query.q.trim() : '';
        if (!query || query.length === 0) {
          return res.status(400).json({
            success: false,
            error: 'Search query parameter "q" is required',
          });
        }

        const parsedLimit =
          typeof req.query?.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
        const limit =
          Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 20;

        const searchService = container.resolve(ConversationSearchService);
        const allResults = await searchService.search(query, limit * 2); // Fetch more to filter

        // Filter results to only include sessions belonging to the current agent
        const filteredResults = allResults
          .filter(result => result.agentId === agentId)
          .slice(0, limit);

        res.json({
          success: true,
          results: filteredResults.map(result => ({
            sessionId: result.sessionId,
            agentId: result.agentId,
            title: result.title,
            snippet: result.snippet,
            lastActivity: result.lastActivity,
            score: result.score,
          })),
          query,
          total: filteredResults.length,
        });
      } catch (error: any) {
        console.error('❌ [UserChat] Failed to search conversations:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to search conversations',
        });
      }
    })
  );

  apiRouter.get(
    '/chats/:sessionId',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /chats/:sessionId', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId!;
        const { sessionId } = req.params ?? {};
        if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
          return res.status(400).json({
            success: false,
            error: 'sessionId parameter is required',
          });
        }

        const trimmedSessionId = sessionId.trim();
        const sessionsService = container.resolve(ChatHistoryService);
        let conversation = await sessionsService.getConversationById(trimmedSessionId, agentId);

        if (!conversation) {
          // Fallback to main server in case local reconstruction fails (e.g., tunnel timing or fs access)
          try {
            const mainServerUrl = `http://127.0.0.1:${process.env.SERVER_PORT || process.env.PORT || '49117'}`;
            const query = new URLSearchParams({
              agentId,
              includeMessages: 'true',
              includeToolExecutions: 'true',
            });
            const response = await fetch(
              `${mainServerUrl}/api/chats/${encodeURIComponent(trimmedSessionId)}?${query.toString()}`
            );
            if (response.ok) {
              const payload = (await response.json().catch(() => null)) as {
                conversation?: any;
              } | null;
              if (payload?.conversation) {
                conversation = payload.conversation as any;
              }
            }
          } catch (fallbackError) {
            console.warn('⚠️ [UserChat] Fallback fetch for session history failed:', fallbackError);
          }
        }

        if (!conversation) {
          // If the session directory exists (or even if it doesn't), return a minimal stub to avoid 404s
          const sessionPath = path.join(
            process.env.AGLIT_HOME || path.join(os.homedir(), '.aglit-ai'),
            'agents',
            agentId,
            'sessions',
            trimmedSessionId
          );

          const title = (() => {
            try {
              const configPath = path.join(sessionPath, 'session-config.json');
              if (fs.existsSync(configPath)) {
                const raw = fs.readFileSync(configPath, 'utf8');
                const parsed = JSON.parse(raw);
                if (parsed?.title && typeof parsed.title === 'string') {
                  return parsed.title;
                }
              }
            } catch {
              /* ignore title parse */
            }
            return `Session ${trimmedSessionId}`;
          })();

          const now = new Date();
          conversation = {
            id: trimmedSessionId,
            agentId,
            agentName: agentId,
            sessionPath: fs.existsSync(sessionPath) ? sessionPath : null,
            startTime: now,
            lastActivity: now,
            messages: [],
            toolExecutions: [],
            metadata: {},
            pausedAction: null,
            title,
          } as any;
        }

        res.json({
          success: true,
          conversation,
        });
      } catch (error) {
        console.error('❌ [UserChat] Failed to fetch session history:', error);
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

  apiRouter.patch(
    '/chats/:sessionId/title',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics(
      'PATCH /chats/:sessionId/title',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId!;
          const { sessionId } = req.params ?? {};
          const rawTitle = req.body?.title;
          const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';

          if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
            return res.status(400).json({
              success: false,
              error: 'sessionId parameter is required',
            });
          }

          if (!title) {
            return res.status(400).json({
              success: false,
              error: 'title is required',
            });
          }

          const sessionsService = container.resolve(ChatHistoryService);
          const updatedTitle = await sessionsService.updateSessionTitle(
            agentId,
            sessionId.trim(),
            title
          );

          res.json({
            success: true,
            title: updatedTitle,
          });
        } catch (error: any) {
          console.error('❌ [UserChat] Failed to update session title:', error);
          res.status(500).json({
            success: false,
            error: error?.message || 'Failed to update session title',
          });
        }
      }
    )
  );

  apiRouter.delete(
    '/chats/:sessionId',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('DELETE /chats/:sessionId', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId!;
        const { sessionId } = req.params ?? {};
        if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
          return res.status(400).json({
            success: false,
            error: 'sessionId parameter is required',
          });
        }

        const sessionsService = container.resolve(ChatHistoryService);
        const { deleted } = await sessionsService.deleteSession(agentId, sessionId.trim());

        if (!deleted) {
          return res.status(404).json({
            success: false,
            error: 'Session not found',
          });
        }

        res.json({
          success: true,
          deleted: true,
        });
      } catch (error: any) {
        console.error('❌ [UserChat] Failed to delete session:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to delete session',
        });
      }
    })
  );

  // Active chats/sessions stream handler - shared between legacy and new paths
  const handleActiveChatsStream = (req: RemoteAccessRequest, res: Response) => {
    // Agent filter is optional - if not provided, return all active sessions
    // This supports the mobile app which shows conversations across all agents
    const filterAgentId =
      (typeof req.agentId === 'string' && req.agentId.trim().length > 0
        ? req.agentId.trim()
        : null) ||
      (typeof req.headers['x-aglit-agent-id'] === 'string'
        ? (req.headers['x-aglit-agent-id'] as string).trim()
        : null);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }

    const safeWrite = (data: string): boolean => {
      if (res.writableEnded) {
        return false;
      }
      try {
        const ok = res.write(data);
        if (!ok && req.socket) {
          req.socket.once('drain', () => {
            console.log('💧 [UserChat] Backpressure drained for active sessions stream');
          });
        }
        return true;
      } catch (error) {
        console.warn('⚠️ [UserChat] Failed to write to active sessions stream:', error);
        return false;
      }
    };

    const formatSessions = (sessions: ActiveSessionSnapshot[]): ActiveSessionSnapshot[] => {
      if (filterAgentId) {
        return sessions.filter(session => session.agentId === filterAgentId);
      }
      return sessions;
    };

    safeWrite(
      `data: ${JSON.stringify({
        type: 'sessions',
        sessions: formatSessions(getActiveProviderInvocations()),
      })}\n\n`
    );

    const subscriber = (sessions: ActiveSessionSnapshot[], reason: ActiveSessionsChangeReason) => {
      if (
        !safeWrite(
          `data: ${JSON.stringify({ type: 'sessions', sessions: formatSessions(sessions) })}\n\n`
        )
      ) {
        return;
      }

      if (reason !== 'session-refresh') {
        safeWrite(
          `data: ${JSON.stringify({
            type: 'history_refresh',
            reason,
          })}\n\n`
        );
      }
    };

    activeSessionsStreamSubscribers.add(subscriber);

    const keepAlive = setInterval(() => {
      if (!safeWrite(': keep-alive\n\n')) {
        clearInterval(keepAlive);
        activeSessionsStreamSubscribers.delete(subscriber);
      }
    }, 30000);

    req.on('close', () => {
      clearInterval(keepAlive);
      activeSessionsStreamSubscribers.delete(subscriber);
    });
  };

  // Active chats stream endpoint
  apiRouter.get(
    '/chats/active/stream',
    userChatSecurity,
    requireTwoFactorSession,
    handleActiveChatsStream
  );

  // List chats/conversations - must be registered AFTER /chats/active/stream and /chats/:sessionId routes
  apiRouter.get(
    '/chats',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /chats', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId;
        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'Agent context is required',
          });
        }

        const requestedAgentId =
          typeof req.query?.agentId === 'string' && req.query.agentId.trim().length > 0
            ? req.query.agentId.trim()
            : null;
        if (requestedAgentId && requestedAgentId !== agentId) {
          console.warn(
            `⚠️ [UserChat] Agent ID mismatch on chats request (requested=${requestedAgentId}, resolved=${agentId})`
          );
        }

        const parsedLimit =
          typeof req.query?.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
        const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50;

        const query: SessionHistoryQuery = {
          agentId,
          limit,
          sortBy: 'lastActivity',
          sortOrder: 'desc',
          includeMessages: false,
          includeToolExecutions: false,
        };

        const sessionHistoryService = container.resolve(ChatHistoryService);
        const result = await sessionHistoryService.getRecentConversations(query);

        const summaries = result.conversations.map(conv => {
          const fullConv = conv as any;
          const hasPendingApproval = Boolean(
            (fullConv?.metadata && fullConv.metadata.hasPendingApproval) || false
          );
          const pausedAction = fullConv?.pausedAction ?? null;
          const metadata = fullConv?.metadata ?? undefined;
          const summary = {
            id: conv.id,
            agentId: conv.agentId,
            agentName: conv.agentName,
            title: conv.title,
            lastActivity: conv.lastActivity,
            messageCount: 0,
            toolExecutionCount: 0,
            hasErrors: false,
            hasPendingApproval,
            pausedAction,
            preview: undefined,
          } as ConversationSummary & { metadata?: Record<string, any> };

          if (metadata && typeof metadata === 'object') {
            summary.metadata = metadata;
          }
          return summary;
        });

        res.json({
          success: true,
          summaries,
          totalCount: result.totalCount,
          lastScanTime: result.lastScanTime,
        });
      } catch (error: any) {
        console.error('❌ [UserChat] Failed to get conversation summaries:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to load conversation summaries',
        });
      }
    })
  );

  // List agents - must be registered AFTER /agents/:agentId routes
  apiRouter.get(
    '/agents',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /agents', async (_req: RemoteAccessRequest, res: Response) => {
      try {
        const agentManagementSvc =
          container.resolve<AgentManagementService>('AgentManagementService');
        let remoteAccessSvc: RemoteAccessService | null = null;
        try {
          remoteAccessSvc = container.resolve<RemoteAccessService>('RemoteAccessService');
        } catch {
          // RemoteAccessService may not be available in all contexts
        }

        const agents = await agentManagementSvc.getAllAgents();
        const agentMapEntries = await Promise.all(
          agents.map(async agent => {
            if (!agent?.id) {
              return null;
            }
            const mapping = remoteAccessSvc
              ? await remoteAccessSvc.getRemoteAccessMapping(agent.id).catch(() => null)
              : null;
            const shortDescription =
              agent.shortDescription?.trim() || agent.description?.split('\n')[0]?.trim() || '';

            return {
              id: agent.id,
              name: agent.name || agent.id,
              shortDescription,
              description: agent.description || '',
              picture: agent.picture || null,
              remoteAccessEnabled: mapping?.enabled ?? false,
              remotePublicChatEnabled: mapping?.publicChatEnabled ?? false,
              remotePublicChatUrl: mapping?.publicChatUrl ?? null,
              remotePublicChatDomain: mapping?.domain ?? null,
            };
          })
        );

        const sanitized = agentMapEntries.filter(
          (entry): entry is NonNullable<typeof entry> => !!entry
        );
        res.json({ success: true, agents: sanitized });
      } catch (error: any) {
        console.error('❌ [UserChat] Failed to load user agents:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to load agents',
        });
      }
    })
  );

  // NOTE: /agents/:agentId and /agents/:agentId/chat-config routes are registered
  // directly on the remote-access-server app (not in this router) to avoid duplicate
  // route registration. See remote-access-server.ts lines 1314-1368.

  return { staticRouter, apiRouter };
}

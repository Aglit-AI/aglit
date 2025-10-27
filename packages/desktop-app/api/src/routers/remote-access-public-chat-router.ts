import { Request, Response, Router } from 'express';
import { container } from 'tsyringe';
import {
  RemoteAccessRequest,
  publicChatSecurity,
} from '../middleware/remote-api-access-security-middleware.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import {
  RemoteAccessService,
  RemoteAccessChatConfig,
  PUBLIC_CHAT_SESSION_COOKIE,
} from '../services/remote/remote-access-service.js';
import { SessionsService } from '../services/sessions-service.js';
import {
  clearPublicChatSessionCookie,
  loadChatResources,
  renderChatPage,
  setPublicChatSessionCookie,
} from './remote-access-chat-utils.js';
import { getRemoteInfraConfig } from '../config/remote-config.js';

const PUBLIC_CHAT_ENABLED = getRemoteInfraConfig().features.publicChatEnabled;

const getApiKeyService = () => container.resolve<ApiKeyService>('ApiKeyService');
const getRemoteAccessService = () => container.resolve<RemoteAccessService>('RemoteAccessService');
const getSessionsService = () => container.resolve(SessionsService);

async function resolveSessionApiKey(
  req: RemoteAccessRequest,
  res: Response
): Promise<{ apiKey: string | null; sessionId: string | null }> {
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

  if (!apiKey && cookieSessionId) {
    const session = remoteAccessService.validatePublicChatSession(agentId, cookieSessionId);
    if (session) {
      apiKey = session.apiKey;
      req.headers['x-api-key'] = apiKey;
      setPublicChatSessionCookie(res, cookieSessionId, host);
    } else {
      clearPublicChatSessionCookie(res, host);
    }
  }

  return { apiKey, sessionId: cookieSessionId };
}

const SESSION_ENDPOINTS = ['/chat/session', '/session'];
const API_PREFIXES = ['', '/chat'];

export function createRemoteAccessPublicChatRouter(): Router {
  const router = Router();

  if (!PUBLIC_CHAT_ENABLED) {
    router.use((_req, res) =>
      res.status(503).json({
        error: 'public_chat_disabled',
        message: 'Remote remote chat is disabled by configuration',
      })
    );
    return router;
  }

  const registerSessionRoute = (
    method: 'get' | 'post',
    handler: (req: RemoteAccessRequest, res: Response) => Promise<void | Response> | void
  ) => {
    for (const path of SESSION_ENDPOINTS) {
      router[method](path, publicChatSecurity, async (req, res) => {
        const start = Date.now();
        try {
          await handler(req, res);
        } catch (error) {
          console.error(
            `❌ [PublicChat] Session handler error (${method.toUpperCase()} ${path}):`,
            error
          );
          throw error;
        } finally {
          console.log(
            `📡 [PublicChat] ${method.toUpperCase()} ${req.path} responded in ${Date.now() - start}ms`
          );
        }
      });
    }
  };

  registerSessionRoute('post', async (req, res) => {
    try {
      const agentId = req.agentId!;
      const remoteAccessService = getRemoteAccessService();
      const { chatConfig } = await loadChatResources(agentId);

      const host = req.get('Host') ?? undefined;
      const allowLocalBypass =
        process.env.AGLIT_ALLOW_LOCAL_REMOTE_CHAT === '1' &&
        (host?.startsWith('localhost') ||
          host?.startsWith('127.0.0.1') ||
          host?.startsWith('::1'));

      const requireApiKey = allowLocalBypass ? false : chatConfig?.requireApiKey !== false;

      if (!requireApiKey) {
        clearPublicChatSessionCookie(res, host);
        return res.status(200).json({
          authenticated: true,
          requiresApiKey: false,
          expiresAt: null,
        });
      }

      const rawApiKey = (req.body as { apiKey?: string } | undefined)?.apiKey;
      const apiKey = typeof rawApiKey === 'string' ? rawApiKey.trim() : '';

      if (!apiKey) {
        return res.status(400).json({
          error: 'api_key_required',
          message: 'API key is required',
        });
      }

      const apiKeyService = getApiKeyService();
      const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
      if (!isValid) {
        return res.status(401).json({
          error: 'invalid_api_key',
          message: 'Invalid API key',
        });
      }

      const { sessionId, expiresAt } = remoteAccessService.createPublicChatSession(agentId, apiKey);
      setPublicChatSessionCookie(res, sessionId, host);

      res.status(201).json({
        authenticated: true,
        requiresApiKey: true,
        expiresAt,
      });
    } catch (error) {
      console.error('❌ [PublicChat] Failed to create session:', error);
      res.status(500).json({
        error: 'session_creation_failed',
        message: 'Failed to create remote chat session',
      });
    }
  });

  registerSessionRoute('get', async (req, res) => {
    try {
      const agentId = req.agentId!;
      const remoteAccessService = getRemoteAccessService();
      const { chatConfig } = await loadChatResources(agentId);
      const host = req.get('Host') ?? undefined;
      const allowLocalBypass =
        process.env.AGLIT_ALLOW_LOCAL_REMOTE_CHAT === '1' &&
        (host?.startsWith('localhost') ||
          host?.startsWith('127.0.0.1') ||
          host?.startsWith('::1'));

      const requireApiKey = allowLocalBypass ? false : chatConfig?.requireApiKey !== false;

      if (!requireApiKey) {
        clearPublicChatSessionCookie(res, host);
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
        clearPublicChatSessionCookie(res, host);
        return res.status(401).json({ authenticated: false, requiresApiKey: true });
      }

      const session = remoteAccessService.validatePublicChatSession(agentId, cookieSessionId);
      if (!session) {
        clearPublicChatSessionCookie(res, host);
        return res.status(401).json({ authenticated: false, requiresApiKey: true });
      }

      const apiKeyService = getApiKeyService();
      const isValid = await apiKeyService.validateApiKey(agentId, session.apiKey);
      if (!isValid) {
        remoteAccessService.revokePublicChatSession(agentId, cookieSessionId);
        clearPublicChatSessionCookie(res, host);
        return res.status(401).json({ authenticated: false, requiresApiKey: true });
      }

      setPublicChatSessionCookie(res, cookieSessionId, host);
      res.json({
        authenticated: true,
        requiresApiKey: true,
        expiresAt: session.expiresAt,
      });
    } catch (error) {
      console.error('❌ [PublicChat] Failed to validate session:', error);
      res.status(500).json({
        error: 'session_validation_failed',
        message: 'Failed to validate remote chat session',
      });
    }
  });

  router.get('/chat', publicChatSecurity, async (req: RemoteAccessRequest, res: Response) => {
    const host = req.get('Host');
    console.log(`💬 [PublicChat] Chat page request from: ${host}`);

    try {
      const agentId = req.agentId!;
      const agent = req.agent!;
      const host = req.get('Host') ?? undefined;
      const { chatConfig, fullAgentConfig } = await loadChatResources(agentId);
      const requireApiKey = chatConfig?.requireApiKey !== false;
      const apiKeyService = getApiKeyService();

      const { apiKey, sessionId } = await resolveSessionApiKey(req, res);

      if (requireApiKey && apiKey) {
        const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
        if (!isValid) {
          const remoteAccessService = getRemoteAccessService();
          if (sessionId) {
            remoteAccessService.revokePublicChatSession(agentId, sessionId);
          }
          clearPublicChatSessionCookie(res, host);
          return res.status(401).json({
            error: 'Unauthorized',
            message: 'Invalid API key',
          });
        }
      } else if (requireApiKey && !apiKey) {
        console.log('🔐 [PublicChat] No API key provided; page will render login prompt.');
      }

      if (sessionId && chatConfig) {
        (chatConfig as RemoteAccessChatConfig).activeSessionId = sessionId;
      }

      const renderAgent = fullAgentConfig ?? agent;
      await renderChatPage({
        agentId,
        agent: renderAgent,
        chatConfig,
        res,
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

  for (const prefix of API_PREFIXES) {
    router.post(
      `${prefix}/provider-invocations/streams/:streamId/cancel`,
      publicChatSecurity,
      async (req: RemoteAccessRequest, res: Response) => {
        const { streamId } = req.params ?? {};
        if (!streamId) {
          return res.status(400).json({ success: false, error: 'Stream ID is required' });
        }

        console.log(`🛑 [PublicChat] Cancelling stream: ${streamId}`);
        const { killProviderInvocation } = await import(
          '../services/provider/provider-invocation-service.js'
        );
        const killed = killProviderInvocation(streamId, 'SIGTERM');
        res.json({ success: killed });
      }
    );
    router.post(
      `${prefix}/provider-invocations/sessions/:sessionId/cancel`,
      publicChatSecurity,
      async (req: RemoteAccessRequest, res: Response) => {
        const { sessionId } = req.params ?? {};
        if (!sessionId) {
          return res.status(400).json({ success: false, error: 'Session ID is required' });
        }

        console.log(`🛑 [PublicChat] Cancelling session: ${sessionId}`);
        const { killProcessBySessionId } = await import(
          '../services/provider/provider-invocation-service.js'
        );
        const killed = killProcessBySessionId(sessionId, 'SIGTERM');
        res.json({ success: killed });
      }
    );
  }

  const CONVERSATION_ENDPOINTS = ['/chat/conversations/:sessionId', '/conversations/:sessionId'];

  for (const path of CONVERSATION_ENDPOINTS) {
    router.get(path, publicChatSecurity, async (req: RemoteAccessRequest, res: Response) => {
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
        const { chatConfig } = await loadChatResources(agentId);
        const requireApiKey = chatConfig?.requireApiKey !== false;

        if (requireApiKey) {
          const { apiKey, sessionId: cookieSessionId } = await resolveSessionApiKey(req, res);
          if (!apiKey) {
            return res.status(401).json({
              success: false,
              error: 'Authentication required',
            });
          }

          const apiKeyService = getApiKeyService();
          const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
          if (!isValid) {
            if (cookieSessionId) {
              remoteAccessService.revokePublicChatSession(agentId, cookieSessionId);
              clearPublicChatSessionCookie(res, host);
            }
            return res.status(401).json({
              success: false,
              error: 'Invalid API key',
            });
          }
        }

        const sessionsService = getSessionsService();
        const conversation = await sessionsService.getConversationById(trimmedSessionId, agentId);

        if (!conversation) {
          return res.status(404).json({
            success: false,
            error: 'Conversation not found',
          });
        }

        res.json({
          success: true,
          conversation,
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to fetch conversation history:', error);
        res.status(500).json({
          success: false,
          error:
            error instanceof Error && error.message
              ? error.message
              : 'Failed to retrieve conversation history',
        });
      }
    });
  }

  return router;
}

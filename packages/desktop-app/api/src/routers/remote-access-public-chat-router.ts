import { Request, Response, Router } from 'express';
import { container } from 'tsyringe';
import {
  RemoteAccessRequest,
  remoteChatSecurity,
} from '../middleware/remote-api-access-security-middleware.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import {
  RemoteAccessService,
  RemoteAccessChatConfig,
  PUBLIC_CHAT_SESSION_COOKIE,
} from '../services/remote/remote-access-service.js';
import { ChatHistoryService } from '../services/chat/chat-history-service.js';
import { RemoteAccessChatPageService } from './remote-access-chat-page-service.js';
import { getRemoteInfraConfig } from '../config/remote-config.js';

const PUBLIC_CHAT_ENABLED = getRemoteInfraConfig().features.publicChatEnabled;

const getApiKeyService = () => container.resolve<ApiKeyService>('ApiKeyService');
const getRemoteAccessService = () => container.resolve<RemoteAccessService>('RemoteAccessService');
const getChatHistoryService = () => container.resolve(ChatHistoryService);

export interface RemoteAccessPublicChatRouters {
  staticRouter: Router;
  apiRouter: Router;
}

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
      RemoteAccessChatPageService.setPublicChatSessionCookie(res, cookieSessionId, host);
    } else {
      RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
    }
  }

  return { apiKey, sessionId: cookieSessionId };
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

  const withMetrics =
    (
      label: string,
      handler: (req: RemoteAccessRequest, res: Response) => Promise<void | Response> | void
    ) =>
    async (req: RemoteAccessRequest, res: Response) => {
      const start = Date.now();
      try {
        await handler(req, res);
      } finally {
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

        const { sessionId, expiresAt } = remoteAccessService.createPublicChatSession(
          agentId,
          apiKey
        );
        RemoteAccessChatPageService.setPublicChatSessionCookie(res, sessionId, host);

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

        const apiKeyService = getApiKeyService();
        const isValid = await apiKeyService.validateApiKey(agentId, session.apiKey);
        if (!isValid) {
          remoteAccessService.revokePublicChatSession(agentId, cookieSessionId);
          RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
          return res.status(401).json({ authenticated: false, requiresApiKey: true });
        }

        RemoteAccessChatPageService.setPublicChatSessionCookie(res, cookieSessionId, host);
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
      const apiKeyService = getApiKeyService();

      const { apiKey, sessionId } = await resolveSessionApiKey(req, res);

      if (requireApiKey && apiKey) {
        const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
        if (!isValid) {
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
      } else if (requireApiKey && !apiKey) {
        console.log('🔐 [PublicChat] No API key provided; page will render login prompt.');
      }

      if (sessionId && chatConfig) {
        (chatConfig as RemoteAccessChatConfig).activeSessionId = sessionId;
      }

      const renderAgent = fullAgentConfig ?? agent;
      await RemoteAccessChatPageService.renderChatPage({
        agentId,
        agent: renderAgent,
        chatConfig,
        res,
        scope: 'public',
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
    async (req: RemoteAccessRequest, res: Response) => {
      const { sessionId } = req.params ?? {};
      if (!sessionId) {
        return res.status(400).json({ success: false, error: 'Session ID is required' });
      }

      console.log(`🛑 [PublicChat] Stopping chat session: ${sessionId}`);
      const { killProcessBySessionId } = await import(
        '../services/provider/provider-process-manager-service.js'
      );
      const killed = killProcessBySessionId(sessionId, 'SIGTERM');
      res.json({ success: killed });
    }
  );

  // Initialize a new chat session - proxies to main server's /agents/:agentId/sessions/init
  apiRouter.post(
    '/chats/init',
    remoteChatSecurity,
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

          const apiKeyService = getApiKeyService();
          const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
          if (!isValid) {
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
        const targetPath = `/agents/${encodeURIComponent(agentId)}/sessions/init`;
        const targetUrl = `http://localhost:${mainServerPort}${targetPath}`;

        console.log(`🔄 [PublicChat] Proxying session init to: ${targetUrl}`);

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
            `❌ [PublicChat] Session init proxy failed: ${response.status} ${response.statusText}`,
            data
          );
          return res.status(response.status).json(data);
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
    '/chats/:sessionId',
    remoteChatSecurity,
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

          const apiKeyService = getApiKeyService();
          const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
          if (!isValid) {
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

  apiRouter.patch(
    '/chats/:sessionId/title',
    remoteChatSecurity,
    withMetrics(
      'PATCH /chats/:sessionId/title',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId!;
          const { sessionId } = req.params ?? {};
          const host = req.get('Host') ?? undefined;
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

            const apiKeyService = getApiKeyService();
            const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
            if (!isValid) {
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

          const sessionsService = getChatHistoryService();
          const updatedTitle = await sessionsService.updateSessionTitle(
            agentId,
            sessionId.trim(),
            title
          );

          res.json({
            success: true,
            title: updatedTitle,
          });
        } catch (error) {
          console.error('❌ [PublicChat] Failed to update session title:', error);
          res.status(500).json({
            success: false,
            error:
              error instanceof Error && error.message
                ? error.message
                : 'Failed to update session title',
          });
        }
      }
    )
  );

  apiRouter.delete(
    '/chats/:sessionId',
    remoteChatSecurity,
    withMetrics('DELETE /chats/:sessionId', async (req: RemoteAccessRequest, res: Response) => {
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

          const apiKeyService = getApiKeyService();
          const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
          if (!isValid) {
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

        const sessionsService = getChatHistoryService();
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
      } catch (error) {
        console.error('❌ [PublicChat] Failed to delete session:', error);
        res.status(500).json({
          success: false,
          error:
            error instanceof Error && error.message ? error.message : 'Failed to delete session',
        });
      }
    })
  );

  // NOTE: /agents/:agentId and /agents/:agentId/chat-config routes are registered
  // directly on the remote-access-server app (not in this router) to avoid duplicate
  // route registration. See remote-access-server.ts lines 1314-1368.

  return { staticRouter, apiRouter };
}

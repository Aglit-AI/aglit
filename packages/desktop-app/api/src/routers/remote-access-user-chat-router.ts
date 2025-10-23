import { Response, Router } from 'express';
import { RemoteAccessRequest, userChatSecurity } from '../middleware/remote-api-access-security-middleware.js';
import { loadChatResources, renderChatPage } from './remote-access-chat-utils.js';

const SESSION_ENDPOINTS = ['/chat/session', '/session'];
const API_PREFIXES = ['', '/chat'];

export function createRemoteAccessUserChatRouter(): Router {
  const router = Router();

  const registerSessionRoute = (
    method: 'get' | 'post',
    handler: (req: RemoteAccessRequest, res: Response) => void | Promise<void | Response>
  ) => {
    for (const path of SESSION_ENDPOINTS) {
      router[method](path, userChatSecurity, async (req, res) => {
        const start = Date.now();
        try {
          await handler(req, res);
        } catch (error) {
          console.error(
            `❌ [UserChat] Session handler error (${method.toUpperCase()} ${path}):`,
            error
          );
          throw error;
        } finally {
          console.log(
            `📡 [UserChat] ${method.toUpperCase()} ${req.path} responded in ${Date.now() - start}ms`
          );
        }
      });
    }
  };

  registerSessionRoute('post', async (req, res) => {
    res.status(200).json({
      authenticated: true,
      requiresApiKey: false,
      expiresAt: null,
    });
  });

  registerSessionRoute('get', async (_req, res) => {
    res.json({
      authenticated: true,
      requiresApiKey: false,
      expiresAt: null,
    });
  });

  router.get('/chat', userChatSecurity, async (req: RemoteAccessRequest, res: Response) => {
    const host = req.get('Host');
    console.log(`💬 [UserChat] Chat page request from: ${host}`);

    try {
      const agentId = req.agentId!;
      const agent = req.agent!;
      const { chatConfig, fullAgentConfig } = await loadChatResources(agentId);

      const hydratedConfig = chatConfig ? { ...chatConfig, requireApiKey: false } : { requireApiKey: false };
      if (hydratedConfig) {
        hydratedConfig.requireApiKey = false;
      }

      const renderAgent = fullAgentConfig ?? agent;
      await renderChatPage({
        agentId,
        agent: renderAgent,
        chatConfig: hydratedConfig,
        res,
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

  for (const prefix of API_PREFIXES) {
    router.post(
      `${prefix}/provider-invocations/streams/:streamId/cancel`,
      userChatSecurity,
      async (req: RemoteAccessRequest, res: Response) => {
        const { streamId } = req.params ?? {};
        if (!streamId) {
          return res.status(400).json({ success: false, error: 'Stream ID is required' });
        }

        console.log(`🛑 [UserChat] Cancelling stream: ${streamId}`);
        const { killProviderInvocation } = await import('../services/provider/provider-invocation-service.js');
        const killed = killProviderInvocation(streamId, 'SIGTERM');
        res.json({ success: killed });
      }
    );
    router.post(
      `${prefix}/provider-invocations/sessions/:sessionId/cancel`,
      userChatSecurity,
      async (req: RemoteAccessRequest, res: Response) => {
        const { sessionId } = req.params ?? {};
        if (!sessionId) {
          return res.status(400).json({ success: false, error: 'Session ID is required' });
        }

        console.log(`🛑 [UserChat] Cancelling session: ${sessionId}`);
        const { killProcessBySessionId } = await import('../services/provider/provider-invocation-service.js');
        const killed = killProcessBySessionId(sessionId, 'SIGTERM');
        res.json({ success: killed });
      }
    );
  }

  return router;
}

import { Response, Router } from 'express';
import { RemoteAccessRequest, userChatSecurity } from '../middleware/remote-api-access-security-middleware.js';
import { loadChatResources, renderChatPage } from './remote-access-chat-utils.js';

export function createRemoteAccessUserChatRouter(): Router {
  const router = Router();

  router.post('/chat/session', userChatSecurity, async (req: RemoteAccessRequest, res: Response) => {
    res.status(200).json({
      authenticated: true,
      requiresApiKey: false,
      expiresAt: null,
    });
  });

  router.get('/chat/session', userChatSecurity, async (_req: RemoteAccessRequest, res: Response) => {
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

  router.post(
    '/provider-invocations/streams/:streamId/cancel',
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

  return router;
}

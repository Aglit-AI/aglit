import { Request, Response, Router } from 'express';
import { container } from 'tsyringe';
import { clearAgentConfigCache } from '../middleware/remote-api-access-security-middleware.js';
import type {
  ChatStreamPreferences,
  PersistedStreamSnapshot,
  StreamSnapshotUpdates,
} from '../services/remote/remote-access-service.js';
import {
  RateLimitError,
  RegistrationError,
  RemoteAccessService,
  TunnelError,
} from '../services/remote/remote-access-service.js';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router.js';
import { RemoteAccessChatPageService } from './remote-access-chat-page-service.js';
import { getMCPRouterManager } from './remote-access-mcp-router.js';

export interface RemoteAccessManagementRouterConfig extends BaseRouterConfig {}

export function createRemoteAccessManagementRouter(
  config?: RemoteAccessManagementRouterConfig
): Router {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'remote-access',
  });

  const router = Router();

  const registerRoute = (path: string, method: 'GET' | 'POST' | 'PUT', handler: any) => {
    baseRouter.registerRoute({ path, method, handler });
  };

  const configureRemoteAccess = async (req: Request, res: Response) => {
    try {
      const { agentId, accessToken, type } = req.body as {
        agentId: string;
        accessToken?: string;
        type?: 'mcp' | 'chat' | 'public-chat';
      };

      console.log(
        `\n🚀 [RemoteAccess] Configure request received - agentId: ${agentId}, type: ${type}`
      );

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      const normalizedType = type === 'chat' ? 'public-chat' : (type ?? 'public-chat');
      if (!['mcp', 'public-chat'].includes(normalizedType)) {
        return res.status(400).json({
          success: false,
          error: 'type is required and must be "mcp" or "public-chat"',
        });
      }

      console.log(`🔧 [RemoteAccess] Enabling ${normalizedType} for agent ${agentId}...`);
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      let mapping;
      if (normalizedType === 'mcp') {
        mapping = await remoteAccessService.enableRemoteMCP(agentId, accessToken);
      } else {
        mapping = await remoteAccessService.enableRemotePublicChat(agentId, accessToken);
      }
      console.log(
        `✅ [RemoteAccess] Successfully enabled ${normalizedType} - subdomain: ${mapping.subdomainHash}`
      );

      clearAgentConfigCache(agentId);

      const appPublicKey = await remoteAccessService.getAppPublicKey();
      res.json({
        success: true,
        subdomain: mapping.subdomainHash,
        publicKey: appPublicKey,
        domain: mapping.domain,
        message: `Agent ${normalizedType} published successfully.`,
      });
    } catch (error) {
      console.error('\n❌ [RemoteAccess] Configure remote failed:', error);
      console.error('Error stack:', error instanceof Error ? error.stack : 'No stack trace');

      if (error instanceof RateLimitError) {
        return res.status(429).json({
          success: false,
          error: 'rate_limit',
          message: error.message,
          retryAfter: error.retryAfter,
          userMessage: 'Too many requests. Please wait before trying again.',
        });
      }

      if (error instanceof RegistrationError) {
        return res.status(error.isTemporary ? 503 : 400).json({
          success: false,
          error: 'registration_failed',
          message: error.message,
          isTemporary: error.isTemporary,
          userMessage: error.isTemporary
            ? 'Service temporarily unavailable. Please try again later.'
            : 'Registration failed. Please check your configuration.',
        });
      }

      if (error instanceof TunnelError) {
        return res.status(500).json({
          success: false,
          error: 'tunnel_failed',
          message: error.message,
          agentId: error.agentId,
          userMessage:
            'Tunnel setup failed. The agent may still be published but not accessible externally.',
        });
      }

      const message = error instanceof Error ? error.message : 'Unknown error';
      res.status(500).json({
        success: false,
        error: 'unknown',
        message,
        userMessage: `An unexpected error occurred: ${message}`,
      });
    }
  };

  registerRoute('/configure', 'POST', configureRemoteAccess);

  const getChatConfig = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const config = await remoteAccessService.getChatConfig(agentId);

      res.json({
        success: true,
        config: RemoteAccessChatPageService.sanitizeChatConfigForClient(config),
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to fetch chat config:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  registerRoute('/agent/:agentId/chat-config', 'GET', getChatConfig);

  const updateChatConfig = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');

      const preferenceUpdates: Partial<ChatStreamPreferences> = {};
      let hasPreferences = false;

      if (typeof req.body?.showBrowserStream === 'boolean') {
        preferenceUpdates.showBrowserStream = req.body.showBrowserStream;
        hasPreferences = true;
      }
      if (typeof req.body?.showDesktopStream === 'boolean') {
        preferenceUpdates.showBrowserStream = req.body.showDesktopStream;
        hasPreferences = true;
      }
      if (typeof req.body?.showTerminalStream === 'boolean') {
        preferenceUpdates.showTerminalStream = req.body.showTerminalStream;
        hasPreferences = true;
      }
      if (typeof req.body?.hideToolUse === 'boolean') {
        preferenceUpdates.hideToolUse = req.body.hideToolUse;
        hasPreferences = true;
      }

      const requireApiKeyUpdate =
        typeof req.body?.requireApiKey === 'boolean' ? req.body.requireApiKey : undefined;
      const authModeUpdate =
        req.body?.authMode === 'api_key' || req.body?.authMode === 'email'
          ? req.body.authMode
          : undefined;
      const allowedEmailPatternsUpdate = Array.isArray(req.body?.allowedEmailPatterns)
        ? req.body.allowedEmailPatterns
        : undefined;
      const initialMessageUpdate =
        typeof req.body?.initialMessage === 'string' ? req.body.initialMessage : undefined;
      const customThemeCssUpdate =
        typeof req.body?.customThemeCss === 'string' ? req.body.customThemeCss : undefined;

      const config = await remoteAccessService.updateChatSettings(agentId, {
        preferences: hasPreferences ? preferenceUpdates : undefined,
        requireApiKey: requireApiKeyUpdate,
        authMode: authModeUpdate,
        allowedEmailPatterns: allowedEmailPatternsUpdate,
        initialMessage: initialMessageUpdate,
        customThemeCss: customThemeCssUpdate,
      });

      if (!config) {
        return res.status(404).json({
          success: false,
          error: 'not_found',
          message: 'Remote access is not configured for this agent',
        });
      }

      res.json({ success: true, config });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to update chat config:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  registerRoute('/agent/:agentId/chat-config', 'PUT', updateChatConfig);

  const updateSnapshots = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const rawBrowserSnapshots =
        typeof req.body?.browserSnapshots === 'object' && req.body.browserSnapshots
          ? (req.body.browserSnapshots as Record<
              string,
              PersistedStreamSnapshot | null | undefined
            >)
          : undefined;
      const rawTerminalSnapshots =
        typeof req.body?.terminalSnapshots === 'object' && req.body.terminalSnapshots
          ? (req.body.terminalSnapshots as Record<
              string,
              PersistedStreamSnapshot | null | undefined
            >)
          : undefined;

      const sessionId =
        typeof req.body?.sessionId === 'string' && req.body.sessionId.trim().length > 0
          ? req.body.sessionId.trim()
          : undefined;

      const updates: StreamSnapshotUpdates = {};
      if (sessionId) {
        updates.sessionId = sessionId;
      }
      if (rawBrowserSnapshots) {
        updates.browserSnapshots = rawBrowserSnapshots;
      }

      if (rawTerminalSnapshots) {
        updates.terminalSnapshots = rawTerminalSnapshots;
      }

      const config = await remoteAccessService.updateStreamSnapshots(agentId, updates);
      res.json({ success: true, config });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to update chat snapshots:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  registerRoute('/agent/:agentId/snapshots', 'POST', updateSnapshots);

  const unpublishRemoteAccess = async (req: Request, res: Response) => {
    console.log('Unpublish');
    try {
      const { agentId, accessToken, type } = req.body as {
        agentId: string;
        accessToken?: string;
        type?: 'mcp' | 'public-chat' | 'chat';
      };

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      const normalizedType = type === 'chat' ? 'public-chat' : (type ?? 'public-chat');
      if (!['mcp', 'public-chat'].includes(normalizedType)) {
        return res.status(400).json({
          success: false,
          error: 'type must be "mcp" or "public-chat"',
        });
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      console.log('Normlaized type: ' + normalizedType);
      if (normalizedType === 'public-chat') {
        await remoteAccessService.disableRemotePublicChat(agentId);
        clearAgentConfigCache(agentId);
        return res.json({
          success: true,
          agentId,
          message: 'Remote remote chat disabled successfully.',
        });
      }
      const mapping = await remoteAccessService.getRemoteAccessMapping(agentId);
      const subdomainHash = mapping?.subdomainHash;

      await remoteAccessService.disableRemoteAccess(agentId, false, accessToken);
      console.log('Destroying?!?!?');
      await getMCPRouterManager().destroyMCPRouter(agentId);
      clearAgentConfigCache(agentId);

      if (subdomainHash) {
        try {
          const managementServiceUrl = process.env.AGLIT_DOMAIN_URL;
          const revokeUrl = `${managementServiceUrl}/api/subdomains/revoke-chat`;

          const response = await fetch(revokeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ subdomainHash }),
          });

          if (!response.ok) {
            console.error(
              `❌ [RemoteAccess] Subdomain revocation failed: ${response.status} ${response.statusText}`
            );
          }
        } catch (error) {
          console.error('❌ [RemoteAccess] Subdomain revocation error:', error);
        }
      }

      res.json({
        success: true,
        agentId,
        message: 'Remote MCP access disabled successfully.',
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Unpublish remote access failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to unpublish agent',
      });
    }
  };

  registerRoute('/unpublish', 'POST', unpublishRemoteAccess);

  const lastCloudflareRequest = new Map<string, number>();
  const CLOUDFLARE_REQUEST_COOLDOWN = 2000;

  const getTempUrl = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      const now = Date.now();
      const lastRequest = lastCloudflareRequest.get(agentId) || 0;
      if (now - lastRequest < CLOUDFLARE_REQUEST_COOLDOWN) {
        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const mapping = await remoteAccessService.getRemoteAccessMapping(agentId);
        return res.json({
          success: true,
          mapping: mapping || null,
          status: 'cached',
        });
      }

      lastCloudflareRequest.set(agentId, now);
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const mapping = await remoteAccessService.getRemoteAccessMapping(agentId);
      if (!mapping) {
        return res.status(404).json({
          success: false,
          error: 'Agent not found or not published',
        });
      }

      res.json({
        success: true,
        agentId,
        tunnelUrl: mapping.tunnelUrl || null,
        isActive: mapping.isActive || false,
        tunnelStatus: mapping.tunnelStatus || null,
        message: mapping.tunnelUrl ? 'Temporary URL available' : 'Temporary URL not ready yet',
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to get temporary Cloudflare URL:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get temporary Cloudflare URL',
      });
    }
  };

  registerRoute('/agent/:agentId/temp-url', 'GET', getTempUrl);

  router.use(baseRouter.getRawRouter());
  return router;
}

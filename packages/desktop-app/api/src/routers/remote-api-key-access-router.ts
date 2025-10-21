/**
 * Unified Remote Access Router
 *
 * Consolidates MCP and Chat remote access with consistent security enforcement.
 *
 * Security guarantees:
 * - Runtime flag validation on every request (remoteMcpEnabled/remotePublicChatEnabled)
 * - Unified API key authentication
 * - Per-agent MCP router lifecycle management
 * - Defense in depth architecture
 */

import { Request, Response, Router } from 'express';
import { container } from 'tsyringe';
import {
  chatSecurity,
  clearAgentConfigCache,
  createRemoteAccessSecurityMiddleware,
  RemoteAccessRequest,
} from '../middleware/remote-api-access-security-middleware.js';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import { killProviderInvocation } from '../services/provider/provider-invocation-service.js';
import {
  PersistedStreamSnapshot,
  RateLimitError,
  RegistrationError,
  RemoteAccessService,
  TunnelError,
  PUBLIC_CHAT_SESSION_COOKIE,
  PUBLIC_CHAT_SESSION_TTL_MS,
} from '../services/remote/remote-access-service.js';
import type {
  ChatStreamPreferences,
  StreamSnapshotUpdates,
} from '../services/remote/remote-access-service.js';
import { BaseRouter } from '../utils/base-router.js';
import { resolveDesktopIndexHtmlPath } from '../utils/dist-path-resolver.js';

export interface RemoteAccessRouterConfig {
  enableMCP?: boolean;
  enableChat?: boolean;
}

const PUBLIC_CHAT_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict' as const,
  path: '/',
};

/**
 * MCP Router Manager
 *
 * Manages per-agent MCP router instances with proper lifecycle:
 * - Lazy creation on first request
 * - Automatic cleanup on agent disable
 * - Security validation before routing
 */
class MCPRouterManager {
  private mcpRouters = new Map<string, Router>();
  private remoteAccessService?: RemoteAccessService;

  constructor() {
    // Lazy-load RemoteAccessService to avoid DI errors when remote access is not initialized
    try {
      this.remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
    } catch {
      // Remote access not initialized - this is normal for CLI usage
    }
  }

  /**
   * Get or create MCP router for an agent
   * Security: Re-validates remoteMcpEnabled flag before returning
   */
  async getOrCreateMCPRouter(agentId: string): Promise<Router | null> {
    // Critical security check: verify agent still has MCP enabled
    const agentService = container.resolve<AgentManagementService>('AgentManagementService');
    const agent = await agentService.getAgent(agentId);

    if (!agent || !agent.remoteMcpEnabled) {
      console.warn(`🚫 [MCPRouterMgr] Agent ${agentId} does not have MCP enabled`);
      // Destroy router if it exists
      await this.destroyMCPRouter(agentId);
      return null;
    }

    // Return existing router if available
    if (this.mcpRouters.has(agentId)) {
      console.log(`♻️ [MCPRouterMgr] Reusing existing MCP router for agent: ${agentId}`);
      return this.mcpRouters.get(agentId)!;
    }

    // Create new MCP router instance
    console.log(`🔧 [MCPRouterMgr] Creating new MCP router for agent: ${agentId}`);
    const router = await this.createMCPRouterInstance(agentId);

    if (!router) {
      console.error(`❌ [MCPRouterMgr] Failed to create MCP router for agent: ${agentId}`);
      return null;
    }

    this.mcpRouters.set(agentId, router);
    console.log(`✅ [MCPRouterMgr] MCP router created for agent: ${agentId}`);

    return router;
  }

  /**
   * Create a new MCP router instance for an agent
   */
  private async createMCPRouterInstance(agentId: string): Promise<Router | null> {
    try {
      await this.ensureOAuthProvider();
      // Use the existing remote-access-mcp-http-router factory
      const { createRemoteAccessMCPHttpRouter } = await import(
        './remote-access-mcp-http-router.js'
      );
      const router = await createRemoteAccessMCPHttpRouter({
        enableToolExecution: true,
      });

      return router;
    } catch (error) {
      console.error(`❌ [MCPRouterMgr] Error creating MCP router for ${agentId}:`, error);
      return null;
    }
  }

  /**
   * Ensure ApiKeyOAuthProvider is registered before creating MCP router instances.
   * Some headless deployments start the remote access server without the full Electron bootstrap.
   */
  private async ensureOAuthProvider(): Promise<void> {
    if (container.isRegistered('ApiKeyOAuthProvider')) {
      return;
    }

    try {
      const { ApiKeyOAuthProvider } = await import('../services/auth/api-key-oauth-provider.js');
      const { DynamicClientRegistry } = await import('../services/remote/dynamic-client-registry.js');
      const { FileStorageManager } = await import('../services/core/file-storage-manager.js');

      // Ensure shared dependencies exist in the DI container
      const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');

      let dynamicClientRegistry: any;
      if (container.isRegistered('DynamicClientRegistry')) {
        dynamicClientRegistry = container.resolve('DynamicClientRegistry');
      } else {
        dynamicClientRegistry = container.resolve(DynamicClientRegistry);
        container.registerInstance('DynamicClientRegistry', dynamicClientRegistry);
      }

      let storageManager: any;
      if (container.isRegistered('StorageManager')) {
        storageManager = container.resolve('StorageManager');
      } else {
        storageManager = container.resolve(FileStorageManager);
        container.registerInstance('StorageManager', storageManager);
      }

      const oauthProvider = new ApiKeyOAuthProvider(apiKeyService, dynamicClientRegistry, storageManager);
      if (typeof (oauthProvider as any).initialize === 'function') {
        await oauthProvider.initialize();
      }

      container.registerInstance('ApiKeyOAuthProvider', oauthProvider);
      console.log('✅ [MCPRouterMgr] Registered fallback ApiKeyOAuthProvider singleton');
    } catch (error) {
      console.error('❌ [MCPRouterMgr] Failed to register ApiKeyOAuthProvider fallback:', error);
      throw error;
    }
  }

  /**
   * Destroy MCP router for an agent
   */
  async destroyMCPRouter(agentId: string): Promise<void> {
    if (this.mcpRouters.has(agentId)) {
      console.log(`🗑️ [MCPRouterMgr] Destroying MCP router for agent: ${agentId}`);
      this.mcpRouters.delete(agentId);
      console.log(`✅ [MCPRouterMgr] MCP router destroyed for agent: ${agentId}`);
    }
  }

  /**
   * Get all active MCP router agent IDs
   */
  getActiveMCPRouters(): string[] {
    return Array.from(this.mcpRouters.keys());
  }

  /**
   * Destroy all MCP routers
   */
  async destroyAllMCPRouters(): Promise<void> {
    console.log(`🗑️ [MCPRouterMgr] Destroying all MCP routers (${this.mcpRouters.size} active)`);
    this.mcpRouters.clear();
    console.log(`✅ [MCPRouterMgr] All MCP routers destroyed`);
  }
}

// Singleton MCP router manager
const mcpRouterManager = new MCPRouterManager();

/**
 * Create unified remote access router
 */
export function createRemoteAccessRouter(config: RemoteAccessRouterConfig = {}) {
  const router = Router({ mergeParams: true });
  const baseRouter = new BaseRouter({
    prefix: 'remote-access',
  });
  const enableMCP = config.enableMCP !== false;
  const enableChat = config.enableChat !== false;

  console.log(
    `🔧 [RemoteAccessRouter] Creating unified router (MCP: ${enableMCP}, Chat: ${enableChat})`
  );

  // ============================================================================
  // ADMIN/CONFIGURATION ENDPOINTS
  // ============================================================================

  /**
   * Configure remote access for an agent (MCP or Chat)
   * POST /remote-access/configure
   */
  const configureAgentRemoteHandler = async (req: Request, res: Response) => {
    try {
      const { agentId, accessToken, type } = req.body as {
        agentId: string;
        accessToken?: string;
        type?: 'mcp' | 'chat' | 'public-chat' | 'user-chat';
      };

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      const normalizedType = type === 'chat' ? 'public-chat' : type ?? 'public-chat';

      if (!['mcp', 'public-chat', 'user-chat'].includes(normalizedType)) {
        return res.status(400).json({
          success: false,
          error: 'type is required and must be "mcp", "public-chat", or "user-chat"',
        });
      }

      console.log(
        `🔐 [RemoteAccess] Configure agent remote access requested for: ${agentId} (type: ${normalizedType})`
      );

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');

      // Call the appropriate enable method based on type
      let remoteAccessConfig;
      if (normalizedType === 'mcp') {
        remoteAccessConfig = await remoteAccessService.enableRemoteMCP(agentId, accessToken);
      } else if (normalizedType === 'public-chat') {
        remoteAccessConfig = await remoteAccessService.enableRemotePublicChat(agentId, accessToken);
      } else {
        remoteAccessConfig = await remoteAccessService.enableRemoteUserChat(agentId, accessToken);
      }

      // Clear agent config cache to ensure fresh security checks
      clearAgentConfigCache(agentId);

      console.log(`✅ [RemoteAccess] Remote ${normalizedType} configured for agent: ${agentId}`);
      console.log(`🔗 [RemoteAccess] Subdomain verified: ${remoteAccessConfig.domain}`);

      const appPublicKey = await remoteAccessService.getAppPublicKey();

      res.json({
        success: true,
        subdomain: remoteAccessConfig.subdomainHash,
        publicKey: appPublicKey,
        domain: remoteAccessConfig.domain,
        message: `Agent ${normalizedType} published successfully.`,
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Configure agent remote failed:', error);

      // Provide specific error handling for different failure types
      if (error instanceof RateLimitError) {
        res.status(429).json({
          success: false,
          error: 'rate_limit',
          message: error.message,
          retryAfter: error.retryAfter,
          userMessage: 'Too many requests. Please wait before trying again.',
        });
      } else if (error instanceof RegistrationError) {
        res.status(error.isTemporary ? 503 : 400).json({
          success: false,
          error: 'registration_failed',
          message: error.message,
          isTemporary: error.isTemporary,
          userMessage: error.isTemporary
            ? 'Service temporarily unavailable. Please try again later.'
            : 'Registration failed. Please check your configuration.',
        });
      } else if (error instanceof TunnelError) {
        res.status(500).json({
          success: false,
          error: 'tunnel_failed',
          message: error.message,
          agentId: error.agentId,
          userMessage:
            'Tunnel setup failed. The agent may still be published but not accessible externally.',
        });
      } else {
        const errorMessage = error instanceof Error ? error.message : String(error);
        res.status(500).json({
          success: false,
          error: 'unknown',
          message: errorMessage,
          userMessage: `An unexpected error occurred: ${errorMessage}`,
        });
      }
    }
  };

  router.post('/configure', configureAgentRemoteHandler);

  baseRouter.registerRoute({
    path: '/configure',
    method: 'POST',
    handler: configureAgentRemoteHandler,
  });

  const getChatConfigHandler = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const [config, mapping] = await Promise.all([
        remoteAccessService.getChatConfig(agentId),
        remoteAccessService.getRemoteAccessMapping(agentId),
      ]);

      if (mapping?.userChatEnabled && config && config.remoteUserChatEnabled !== true) {
        config.remoteUserChatEnabled = true;
        config.remoteUserChatUrl = mapping.userChatUrl ?? null;
      }

      res.json({ success: true, config });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to fetch chat config:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  router.get('/agent/:agentId/chat-config', getChatConfigHandler);
  baseRouter.registerRoute({
    path: '/agent/:agentId/chat-config',
    method: 'GET',
    handler: getChatConfigHandler,
  });

  const updateChatConfigHandler = async (req: Request, res: Response) => {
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
      let hasPreferenceUpdates = false;

      if (typeof req.body?.showBrowserStream === 'boolean') {
        preferenceUpdates.showBrowserStream = req.body.showBrowserStream;
        hasPreferenceUpdates = true;
      }
      if (typeof req.body?.showDesktopStream === 'boolean') {
        preferenceUpdates.showBrowserStream = req.body.showDesktopStream;
        hasPreferenceUpdates = true;
      }
      if (typeof req.body?.showTerminalStream === 'boolean') {
        preferenceUpdates.showTerminalStream = req.body.showTerminalStream;
        hasPreferenceUpdates = true;
      }
      if (typeof req.body?.hideToolUse === 'boolean') {
        preferenceUpdates.hideToolUse = req.body.hideToolUse;
        hasPreferenceUpdates = true;
      }

      const requireApiKeyUpdate =
        typeof req.body?.requireApiKey === 'boolean' ? req.body.requireApiKey : undefined;
      const customThemeCssUpdate =
        typeof req.body?.customThemeCss === 'string'
          ? req.body.customThemeCss
          : req.body?.customThemeCss === null
            ? null
            : undefined;
      const initialMessageUpdate =
        typeof req.body?.initialMessage === 'string'
          ? req.body.initialMessage
          : req.body?.initialMessage === null
            ? null
            : undefined;

      const config = await remoteAccessService.updateChatSettings(agentId, {
        preferences: hasPreferenceUpdates ? preferenceUpdates : undefined,
        requireApiKey: requireApiKeyUpdate,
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

  router.put('/agent/:agentId/chat-config', updateChatConfigHandler);
  baseRouter.registerRoute({
    path: '/agent/:agentId/chat-config',
    method: 'PUT',
    handler: updateChatConfigHandler,
  });

  const updateSnapshotHandler = async (req: Request, res: Response) => {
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

      const legacyBrowserSnapshot = req.body?.browserSnapshot as
        | PersistedStreamSnapshot
        | null
        | undefined;
      const legacyTerminalSnapshot = req.body?.terminalSnapshot as
        | PersistedStreamSnapshot
        | null
        | undefined;

      const snapshotUpdates: StreamSnapshotUpdates = {};
      if (rawBrowserSnapshots) {
        snapshotUpdates.browserSnapshots = rawBrowserSnapshots;
      } else if (typeof legacyBrowserSnapshot !== 'undefined') {
        snapshotUpdates.browserSnapshots = {
          default: legacyBrowserSnapshot,
        };
      }

      if (rawTerminalSnapshots) {
        snapshotUpdates.terminalSnapshots = rawTerminalSnapshots;
      } else if (typeof legacyTerminalSnapshot !== 'undefined') {
        snapshotUpdates.terminalSnapshots = {
          default: legacyTerminalSnapshot,
        };
      }

      const config = await remoteAccessService.updateStreamSnapshots(agentId, snapshotUpdates);

      res.json({ success: true, config });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to update chat snapshots:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  router.post('/agent/:agentId/snapshots', updateSnapshotHandler);
  baseRouter.registerRoute({
    path: '/agent/:agentId/snapshots',
    method: 'POST',
    handler: updateSnapshotHandler,
  });

  /**
   * Unpublish agent and clean up resources
   * POST /remote-access/unpublish
   */
  const unpublishAgentHandler = async (req: Request, res: Response) => {
    try {
      const { agentId, accessToken, type } = req.body as {
        agentId: string;
        accessToken?: string;
        type?: 'mcp' | 'public-chat' | 'user-chat' | 'chat';
      };

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      const normalizedType = type === 'chat' ? 'public-chat' : type ?? 'public-chat';

      if (!['mcp', 'public-chat', 'user-chat'].includes(normalizedType)) {
        return res.status(400).json({
          success: false,
          error: 'type must be \"mcp\", \"public-chat\", or \"user-chat\"',
        });
      }

      console.log(
        `🔒 [RemoteAccess] Unpublish agent requested for: ${agentId} (type: ${normalizedType})`
      );

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');

      if (normalizedType === 'public-chat') {
        await remoteAccessService.disableRemotePublicChat(agentId);
        clearAgentConfigCache(agentId);
        return res.json({
          success: true,
          agentId,
          message: 'Remote public chat disabled successfully.',
        });
      }

      if (normalizedType === 'user-chat') {
        await remoteAccessService.disableRemoteUserChat(agentId);
        clearAgentConfigCache(agentId);
        return res.json({
          success: true,
          agentId,
          message: 'Remote user chat disabled successfully.',
        });
      }

      // Disable remote MCP access
      const remoteAccessMapping = await remoteAccessService.getRemoteAccessMapping(agentId);
      const subdomainHash = remoteAccessMapping?.subdomainHash;

      await remoteAccessService.disableRemoteAccess(agentId, false, accessToken);

      await mcpRouterManager.destroyMCPRouter(agentId);
      clearAgentConfigCache(agentId);

      console.log(
        `✅ [RemoteAccess] Agent ${agentId} remote MCP access disabled and mapping preserved`
      );

      if (subdomainHash) {
        try {
          const managementServiceUrl =
            process.env.AGLIT_DOMAIN_URL || 'https://subdomain-manager.aglit-ai.workers.dev';
          const revokeUrl = `${managementServiceUrl}/api/subdomains/revoke`;

          console.log(`🔄 [RemoteAccess] Attempting to revoke subdomain hash: ${subdomainHash}`);

          const response = await fetch(revokeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ subdomainHash }),
          });

          if (response.ok) {
            const responseData = await response.json();
            console.log(
              `✅ [RemoteAccess] Subdomain ${subdomainHash} successfully revoked from Cloudflare`
            );
          } else {
            const errorText = await response.text();
            console.error(
              `❌ [RemoteAccess] Subdomain revocation failed: ${response.status} ${response.statusText}`
            );
            console.warn(`⚠️ [RemoteAccess] Continuing with unpublish despite revocation failure`);
          }
        } catch (revokeError) {
          console.error(`❌ [RemoteAccess] Subdomain revocation network error:`, revokeError);
          console.warn(`⚠️ [RemoteAccess] Continuing with unpublish despite revocation error`);
        }
      }

      console.log(`✅ [RemoteAccess] Agent ${agentId} unpublished successfully`);

      res.json({
        success: true,
        agentId: agentId,
        message: 'Remote MCP access disabled successfully. All tunnels cleaned up.',
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Unpublish agent failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to unpublish agent',
      });
    }
  };

  router.post('/unpublish', unpublishAgentHandler);

  baseRouter.registerRoute({
    path: '/unpublish',
    method: 'POST',
    handler: unpublishAgentHandler,
  });

  /**
   * Get temporary Cloudflare URL for an agent
   * GET /remote-access/agent/:agentId/temp-url
   */
  const lastCloudflareRequest = new Map<string, number>();
  const CLOUDFLARE_REQUEST_COOLDOWN = 2000; // 2 seconds

  const getTempUrlHandler = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      // Rate limiting to prevent spam
      const now = Date.now();
      const lastRequest = lastCloudflareRequest.get(agentId) || 0;
      const timeSinceLastRequest = now - lastRequest;

      if (timeSinceLastRequest < CLOUDFLARE_REQUEST_COOLDOWN) {
        // Too frequent - just return existing mapping without logging
        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const mapping = await remoteAccessService.getRemoteAccessMapping(agentId);
        return res.json({
          success: true,
          mapping: mapping || null,
          status: 'cached',
        });
      }

      lastCloudflareRequest.set(agentId, now);
      console.log(`🌐 [RemoteAccess] Getting temporary cloudflare URL for agent: ${agentId}`);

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
      console.error('❌ [RemoteAccess] Failed to get temporary cloudflare URL:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get temporary cloudflare URL',
      });
    }
  };

  router.get('/agent/:agentId/temp-url', getTempUrlHandler);

  baseRouter.registerRoute({
    path: '/agent/:agentId/temp-url',
    method: 'GET',
    handler: getTempUrlHandler,
  });

  // ============================================================================
  // MCP ENDPOINTS (at root level with subdomain routing)
  // ============================================================================

  if (enableMCP) {
    // MCP security middleware
    const mcpSecurityMiddleware = createRemoteAccessSecurityMiddleware({
      requiredType: 'mcp',
      requireApiKey: true,
    });
    const mcpPublicSecurityMiddleware = createRemoteAccessSecurityMiddleware({
      requiredType: 'mcp',
      requireApiKey: false,
    });

    // OAuth endpoints first (they need to pass through before MCP)
    router.use('/', async (req: any, res: any, next: any) => {
      const agentId = req.resolvedAgent?.agentId;
      if (!agentId) {
        return next(); // Continue to other routes if no agent resolved
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const handled = remoteAccessService.handleOAuthRequest(agentId, req, res, next);
      if (!handled) {
        next(); // Continue to other routes if OAuth not configured
      }
    });

    // MCP protocol endpoints
    const mcpRoutes = [
      '/',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-authorization-server',
    ];

    router.use('/', async (req: RemoteAccessRequest, res: any, next: any) => {
      // Only handle MCP protocol requests – everything else (e.g. /chat) should bypass MCP auth
      if (!mcpRoutes.includes(req.path)) {
        return next();
      }

      const isWellKnownRequest = req.path.startsWith('/.well-known/');
      const isPreflight = req.method === 'OPTIONS';
      const securityMiddleware =
        isWellKnownRequest || isPreflight ? mcpPublicSecurityMiddleware : mcpSecurityMiddleware;

      // Run MCP security middleware just-in-time so chat/public routes avoid API key enforcement
      securityMiddleware(req, res, async (securityError?: any) => {
        if (securityError) {
          return next(securityError);
        }

        const agentId = req.agentId;
        if (!agentId) {
          return res.status(400).json({ error: 'Agent ID not resolved' });
        }

        // Get or create MCP router for this agent
        const mcpRouter = await mcpRouterManager.getOrCreateMCPRouter(agentId);
        if (!mcpRouter) {
          return res.status(500).json({
            error: 'MCP router unavailable',
            message: 'Failed to initialize MCP router for this agent',
          });
        }

        // Route to agent-specific MCP router
        mcpRouter(req, res, next);
      });
    });
  }

  // ============================================================================
  // CHAT ENDPOINTS
  // ============================================================================

  if (enableChat) {
    router.post('/chat/session', chatSecurity, async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId!;
        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const [chatConfig, mapping] = await Promise.all([
          remoteAccessService.getChatConfig(agentId),
          remoteAccessService.getRemoteAccessMapping(agentId),
        ]);

        if (mapping?.userChatEnabled && chatConfig && chatConfig.remoteUserChatEnabled !== true) {
          chatConfig.remoteUserChatEnabled = true;
          chatConfig.remoteUserChatUrl = mapping.userChatUrl ?? chatConfig.remoteUserChatUrl ?? null;
        }
        const requireApiKey = chatConfig?.requireApiKey !== false;

        if (!requireApiKey) {
          return res.status(200).json({
            authenticated: true,
            requiresApiKey: false,
            expiresAt: null,
          });
        }

        const { apiKey } = (req.body ?? {}) as { apiKey?: string };
        const trimmedApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';

        if (!trimmedApiKey) {
          return res.status(400).json({
            error: 'api_key_required',
            message: 'API key is required',
          });
        }

        const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
        const isValid = await apiKeyService.validateApiKey(agentId, trimmedApiKey);
        if (!isValid) {
          return res.status(401).json({
            error: 'invalid_api_key',
            message: 'Invalid API key',
          });
        }

        const { sessionId, expiresAt } = remoteAccessService.createPublicChatSession(
          agentId,
          trimmedApiKey
        );

        res.cookie(PUBLIC_CHAT_SESSION_COOKIE, sessionId, {
          ...PUBLIC_CHAT_COOKIE_OPTIONS,
          maxAge: PUBLIC_CHAT_SESSION_TTL_MS,
        });

        res.status(201).json({
          authenticated: true,
          requiresApiKey: true,
          expiresAt,
        });
      } catch (error) {
        console.error('❌ [ChatSession] Failed to create public chat session:', error);
        res.status(500).json({
          error: 'session_creation_failed',
          message: 'Failed to create public chat session',
        });
      }
    });

    router.get('/chat/session', chatSecurity, async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId!;
        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const chatConfig = await remoteAccessService.getChatConfig(agentId);
        const requireApiKey = chatConfig?.requireApiKey !== false;

        if (!requireApiKey) {
          res.clearCookie(PUBLIC_CHAT_SESSION_COOKIE, PUBLIC_CHAT_COOKIE_OPTIONS);
          return res.json({
            authenticated: true,
            requiresApiKey: false,
            expiresAt: null,
          });
        }

        const sessionId = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];

        if (typeof sessionId !== 'string' || !sessionId.trim()) {
          res.clearCookie(PUBLIC_CHAT_SESSION_COOKIE, PUBLIC_CHAT_COOKIE_OPTIONS);
          return res.status(401).json({ authenticated: false, requiresApiKey: true });
        }

        const session = remoteAccessService.validatePublicChatSession(agentId, sessionId.trim());
        if (!session) {
          res.clearCookie(PUBLIC_CHAT_SESSION_COOKIE, PUBLIC_CHAT_COOKIE_OPTIONS);
          return res.status(401).json({ authenticated: false, requiresApiKey: true });
        }

        const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
        const isValid = await apiKeyService.validateApiKey(agentId, session.apiKey);
        if (!isValid) {
          remoteAccessService.revokePublicChatSession(agentId, sessionId.trim());
          res.clearCookie(PUBLIC_CHAT_SESSION_COOKIE, PUBLIC_CHAT_COOKIE_OPTIONS);
          return res.status(401).json({ authenticated: false, requiresApiKey: true });
        }

        res.cookie(PUBLIC_CHAT_SESSION_COOKIE, sessionId.trim(), {
          ...PUBLIC_CHAT_COOKIE_OPTIONS,
          maxAge: PUBLIC_CHAT_SESSION_TTL_MS,
        });

        res.json({ authenticated: true, requiresApiKey: true, expiresAt: session.expiresAt });
      } catch (error) {
        console.error('❌ [ChatSession] Failed to validate public chat session:', error);
        res.status(500).json({
          error: 'session_validation_failed',
          message: 'Failed to validate public chat session',
        });
      }
    });

    /**
     * Public chat interface
     * GET /chat
     */
    router.get('/chat', chatSecurity, async (req: RemoteAccessRequest, res: Response) => {
      const host = req.get('Host');
      console.log(`💬 [ChatPage] Chat page request from: ${host}`);

      try {
        const agentId = req.agentId!; // Set by chatSecurity middleware
        const agent = req.agent!; // Set by chatSecurity middleware

        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const chatConfig = await remoteAccessService.getChatConfig(agentId);
        const agentService = container.resolve<AgentManagementService>('AgentManagementService');
        const fullAgentConfig = await agentService.getAgent(agentId);
        const requireApiKey = chatConfig?.requireApiKey !== false;

        let apiKey = typeof req.headers['x-api-key'] === 'string' ? (req.headers['x-api-key'] as string) : undefined;
        const cookieSessionId = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];

        if (!apiKey && typeof cookieSessionId === 'string' && cookieSessionId.trim()) {
          const session = remoteAccessService.validatePublicChatSession(agentId, cookieSessionId.trim());
          if (session) {
            apiKey = session.apiKey;
            req.headers['x-api-key'] = apiKey;
            res.cookie(PUBLIC_CHAT_SESSION_COOKIE, cookieSessionId.trim(), {
              ...PUBLIC_CHAT_COOKIE_OPTIONS,
              maxAge: PUBLIC_CHAT_SESSION_TTL_MS,
            });
          } else {
            res.clearCookie(PUBLIC_CHAT_SESSION_COOKIE, PUBLIC_CHAT_COOKIE_OPTIONS);
          }
        }

        if (requireApiKey) {
          if (!apiKey) {
            console.log(
              '🔐 [ChatPage] No API key provided; public chat will prompt for authentication.'
            );
          } else {
            const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
            const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
            if (!isValid) {
              if (typeof cookieSessionId === 'string') {
                remoteAccessService.revokePublicChatSession(agentId, cookieSessionId.trim());
                res.clearCookie(PUBLIC_CHAT_SESSION_COOKIE, PUBLIC_CHAT_COOKIE_OPTIONS);
              }
              return res.status(401).json({
                error: 'Unauthorized',
                message: 'Invalid API key',
              });
            }
          }
        } else if (apiKey) {
          const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
          const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
          if (!isValid) {
            if (typeof cookieSessionId === 'string') {
              remoteAccessService.revokePublicChatSession(agentId, cookieSessionId.trim());
              res.clearCookie(PUBLIC_CHAT_SESSION_COOKIE, PUBLIC_CHAT_COOKIE_OPTIONS);
            }
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'Invalid API key',
            });
          }
        }

        const serializedChatConfig = JSON.stringify(chatConfig ?? null).replace(/</g, '\\u003c');

        // Serve the HTML that loads the React app in public chat mode
        const fs = await import('fs');
        const distIndexPath = resolveDesktopIndexHtmlPath();

        const baseAgent = fullAgentConfig ?? agent;
        const agentPayload = {
          id: agentId,
          name: typeof baseAgent?.name === 'string' ? baseAgent.name : agentId,
          shortDescription:
            typeof baseAgent?.shortDescription === 'string'
              ? baseAgent.shortDescription
              : typeof agent.shortDescription === 'string'
                ? agent.shortDescription
                : null,
          description:
            typeof baseAgent?.description === 'string'
              ? baseAgent.description
              : typeof agent.description === 'string'
                ? agent.description
                : null,
          examplePhrases: Array.isArray(baseAgent?.examplePhrases)
            ? baseAgent.examplePhrases
            : Array.isArray(agent.examplePhrases)
              ? agent.examplePhrases
              : [],
          toolIds: Array.isArray(baseAgent?.toolIds)
            ? baseAgent.toolIds
            : Array.isArray(agent.toolIds)
              ? agent.toolIds
              : [],
          remotePublicChatEnabled: baseAgent?.remotePublicChatEnabled ?? agent.remotePublicChatEnabled ?? true,
          isPublicChat: true,
        };
        const serializedAgentPayload = JSON.stringify(agentPayload).replace(/</g, '\\u003c');
        let html: string;
        try {
          html = fs.readFileSync(distIndexPath, 'utf-8');

          // Inject agent-specific data before the closing body tag
          const injectedScript = `
    <script>
      // Set flags so the React app knows to render in public chat mode
      window.__PUBLIC_CHAT_MODE__ = true;
      window.__AGENT_ID__ = '${agentId}';
      // Override API config to use relative URLs (same origin as chat page)
      window.__API_BASE_URL__ = '';
      // Provide standalone agent config to avoid /agents API calls
      window.__AGENT_CONFIG__ = ${serializedAgentPayload};
      window.__PUBLIC_CHAT_CONFIG__ = ${serializedChatConfig};
    </script>
  </body>`;

          html = html.replace('</body>', injectedScript);

          // Update the title and description
          html = html.replace(/<title>.*?<\/title>/, `<title>${agent.name || 'AI Chat'}</title>`);
          if (html.includes('<meta name="description"')) {
            html = html.replace(
              /<meta name="description" content=".*?"/,
              `<meta name="description" content="Chat with ${agent.name}"`
            );
          } else {
            html = html.replace(
              '</head>',
              `    <meta name="description" content="Chat with ${agent.name}" />\n  </head>`
            );
          }
        } catch (readError) {
          console.error('❌ [ChatPage] Failed to read dist/index.html:', readError);
          console.error('❌ [ChatPage] Attempted path:', distIndexPath);
          return res.status(500).send('Failed to load chat interface');
        }

        res.setHeader('Content-Type', 'text/html');
        res.send(html);
      } catch (error) {
        console.error('❌ [ChatPage] Error serving chat page:', error);
        res.status(500).send('Failed to load chat interface');
      }
    });

    /**
     * Cancel provider invocation stream
     * POST /provider-invocations/streams/:streamId/cancel
     */
    router.post('/provider-invocations/streams/:streamId/cancel', chatSecurity, async (req: RemoteAccessRequest, res: Response) => {
      const { streamId } = req.params ?? {};
      if (!streamId) {
        return res.status(400).json({ success: false, error: 'Stream ID is required' });
      }

      console.log(`🛑 [ChatCancel] Cancelling stream: ${streamId}`);
      const killed = killProviderInvocation(streamId, 'SIGTERM');
      res.json({ success: killed });
    });

  }

  router.use(baseRouter.getRouter());

  return router;
}

/**
 * Get the MCP router manager instance (for external access)
 */
export function getMCPRouterManager(): MCPRouterManager {
  return mcpRouterManager;
}

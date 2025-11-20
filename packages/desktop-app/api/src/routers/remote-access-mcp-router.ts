import { Router } from 'express';
import { container } from 'tsyringe';
import {
  RemoteAccessRequest,
  mcpOAuthSecurity,
} from '../middleware/remote-api-access-security-middleware.js';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { RemoteAccessService } from '../services/remote/remote-access-service.js';

export interface RemoteAccessMcpRouterConfig {
  enableOauth?: boolean;
}

class MCPRouterManager {
  private mcpRouters = new Map<string, Router>();
  private remoteAccessService?: RemoteAccessService;

  constructor() {
    try {
      this.remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
    } catch {
      // Remote access not initialized - acceptable in limited environments
    }
  }

  async getOrCreateMCPRouter(agentId: string): Promise<Router | null> {
    const agentService = container.resolve<AgentManagementService>('AgentManagementService');
    const agent = await agentService.getAgent(agentId);

    if (!agent || agent.remoteMcpEnabled !== true) {
      await this.destroyMCPRouter(agentId);
      console.warn(`🚫 [MCPRouterMgr] Agent ${agentId} does not have MCP enabled`);
      return null;
    }

    if (this.mcpRouters.has(agentId)) {
      return this.mcpRouters.get(agentId)!;
    }

    try {
      const { createRemoteAccessMCPHttpRouter } = await import(
        './remote-access-mcp-http-router.js'
      );
      const router = await createRemoteAccessMCPHttpRouter({
        enableToolExecution: true,
      });
      this.mcpRouters.set(agentId, router);
      console.log(`✅ [MCPRouterMgr] Created MCP router for agent ${agentId}`);
      return router;
    } catch (error) {
      console.error(`❌ [MCPRouterMgr] Failed to create MCP router for ${agentId}:`, error);
      return null;
    }
  }

  async destroyMCPRouter(agentId: string): Promise<void> {
    if (this.mcpRouters.has(agentId)) {
      this.mcpRouters.delete(agentId);
      console.log(`🗑️ [MCPRouterMgr] Destroyed MCP router for agent ${agentId}`);
    }
  }

  async destroyAll(): Promise<void> {
    this.mcpRouters.clear();
    console.log('🗑️ [MCPRouterMgr] Destroyed all MCP routers');
  }
}

const mcpRouterManager = new MCPRouterManager();

const getRemoteAccessService = (): RemoteAccessService | null => {
  try {
    return container.resolve<RemoteAccessService>('RemoteAccessService');
  } catch {
    return null;
  }
};

const respondGatewayInitializing = (res: any): boolean => {
  const remoteAccessService = getRemoteAccessService();
  if (remoteAccessService && !remoteAccessService.isRemoteGatewayReady()) {
    res.set('Retry-After', '5');
    res.status(503).json({
      error: 'remote_gateway_initializing',
      message: 'Remote MCP gateway is restarting. Please retry in a few seconds.',
    });
    return true;
  }

  return false;
};

export function getMCPRouterManager(): MCPRouterManager {
  return mcpRouterManager;
}

export function createRemoteAccessMcpRouter(config: RemoteAccessMcpRouterConfig = {}): Router {
  const router = Router();

  /**
   * Top-level OAuth handler for browser flows.
   *
   * IMPORTANT: we now explicitly skip the .well-known endpoints here so that
   * the agent-specific MCP router (createRemoteAccessMCPHttpRouter) can own
   * the OAuth metadata responses and return token_endpoint_auth_methods_supported=["none"].
   */
  if (config.enableOauth !== false) {
    router.use('/', async (req: any, res: any, next: any) => {
      const path = req.path || req.url || '';

      // 🚫 DO NOT handle OAuth metadata here.
      // Let the MCP HTTP router own:
      //   /.well-known/oauth-authorization-server
      //   /.well-known/oauth-protected-resource
      if (
        path.startsWith('/.well-known/oauth-authorization-server') ||
        path.startsWith('/.well-known/oauth-protected-resource')
      ) {
        // Debug log so you can confirm this guard is working
        console.log(
          '➡️ [RemoteAccessMcpRouter] Skipping handleOAuthRequest for .well-known path:',
          path
        );
        return next();
      }

      if (respondGatewayInitializing(res)) {
        return;
      }

      const agentId = req.resolvedAgent?.agentId;
      if (!agentId) {
        return next();
      }

      const remoteAccessService = getRemoteAccessService();
      if (!remoteAccessService) {
        return next();
      }
      const handled = await remoteAccessService.handleOAuthRequest(agentId, req, res, next);
      if (!handled) {
        next();
      }
    });
  }

  const normalizeMcpPath = (path: string): string => {
    if (!path) {
      return '/';
    }

    if (path === '/oauth') {
      return '/';
    }

    if (path.startsWith('/oauth/')) {
      const trimmed = path.slice('/oauth'.length);
      return trimmed ? trimmed : '/';
    }

    return path;
  };

  const stripOauthPrefixFromUrl = (url: string): string => {
    if (!url.startsWith('/oauth')) {
      return url;
    }

    const stripped = url.replace(/^\/oauth(?=\/|$)/, '');
    if (!stripped) {
      return '/';
    }
    return stripped.startsWith('/') ? stripped : `/${stripped}`;
  };

  const mcpRouteMatchers = [
    (path: string) => path === '/' || path === '',
    (path: string) => path.startsWith('/authorize'),
    (path: string) => path.startsWith('/token'),
    (path: string) => path.startsWith('/register'),
    (path: string) => path.startsWith('/revoke'),
    (path: string) => path.startsWith('/.well-known/oauth-authorization-server'),
    (path: string) => path.startsWith('/.well-known/oauth-protected-resource'),
    (path: string) => path.startsWith('/mcp'),
    (path: string) => path.startsWith('/tools'),
    (path: string) => path.startsWith('/resources'),
    (path: string) => path.startsWith('/prompts'),
  ];

  const oauthPathMatchers = [
    (path: string) => path.startsWith('/authorize'),
    (path: string) => path.startsWith('/token'),
    (path: string) => path.startsWith('/register'),
    (path: string) => path.startsWith('/revoke'),
  ];

  router.use('/', async (req: RemoteAccessRequest, res: any, next: any) => {
    const originalPath = req.path;
    const normalizedPath = normalizeMcpPath(originalPath);

    if (!mcpRouteMatchers.some(matcher => matcher(normalizedPath))) {
      return next();
    }

    const securityMiddleware = mcpOAuthSecurity;

    securityMiddleware(req, res, async (securityError?: any) => {
      if (securityError) {
        return next(securityError);
      }

      if (respondGatewayInitializing(res)) {
        return;
      }

      const agentId = req.agentId;
      if (!agentId) {
        return res.status(400).json({ error: 'Agent ID not resolved' });
      }

      // For the actual OAuth endpoints (/authorize, /token, /register, /revoke)
      // we still allow RemoteAccessService to handle browser/flow details.
      if (oauthPathMatchers.some(matcher => matcher(normalizedPath))) {
        const remoteAccessService = getRemoteAccessService();
        if (!remoteAccessService) {
          return res.status(503).json({
            error: 'remote_gateway_unavailable',
            message: 'Remote MCP gateway is not available on this host.',
          });
        }
        const handled = await remoteAccessService.handleOAuthRequest(agentId, req, res, next);
        if (handled) {
          return;
        }
      }

      const agentRouter = await mcpRouterManager.getOrCreateMCPRouter(agentId);
      if (!agentRouter) {
        return res.status(500).json({
          error: 'MCP router unavailable',
          message: 'Failed to initialize MCP router for this agent',
        });
      }

      const needsOauthRewrite = normalizedPath !== originalPath;
      const originalUrl = req.url;
      const restoreUrl = (() => {
        let restored = false;
        return () => {
          if (restored) {
            return;
          }
          restored = true;
          if (needsOauthRewrite) {
            req.url = originalUrl;
          }
        };
      })();

      const nextAfterRouter = (err?: any) => {
        if (needsOauthRewrite) {
          restoreUrl();
        }
        next(err);
      };

      if (needsOauthRewrite) {
        req.url = stripOauthPrefixFromUrl(originalUrl);
        res.once('finish', restoreUrl);
        res.once('close', restoreUrl);
      }

      agentRouter(req, res, nextAfterRouter);
    });
  });

  return router;
}

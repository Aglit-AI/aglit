import { Router, Response } from 'express';
import { container } from 'tsyringe';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { MCPOAuthProvider } from '../services/auth/mcp-oauth-provider.js';
import { MCPClientStore } from '../services/auth/mcp-client-store.js';
import { AgentService } from '../services/core/agent-service.js';
import { DynamicClientRegistry } from '../services/remote/dynamic-client-registry.js';
import { RemoteAccessService } from '../services/remote/remote-access-service.js';

// Re-use the existing types but this is a simplified router that uses MCP SDK for OAuth
export interface MCPRouterConfig {
  enableFullLogging?: boolean;
  enableDebugEndpoints?: boolean;
}

interface SubdomainRequest extends Request {
  agentId?: string;
}

/**
 * Extract agent ID from request (using existing subdomain resolution)
 */
async function getResolvedAgentId(req: any): Promise<string> {
  // This will use the existing agent resolution logic
  return req.agentId || req.params.agentId || 'browser-explorer';
}

export async function createMCPHttpRouter(config: MCPRouterConfig) {
  const router = Router({ mergeParams: true });

  // Set up dependency injection for our custom OAuth provider
  const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
  const apiKeyService = container.resolve('ApiKeyService');
  const dynamicClientRegistry = container.resolve<DynamicClientRegistry>('DynamicClientRegistry');

  // Create MCP SDK client store
  const clientStore = new MCPClientStore(dynamicClientRegistry);
  container.registerInstance('OAuthRegisteredClientsStore', clientStore);

  // Create MCP SDK OAuth provider
  const oauthProvider = new MCPOAuthProvider(
    remoteAccessService,
    apiKeyService,
    clientStore
  );

  // Set up MCP SDK OAuth router with proper configuration
  const setupMCPAuth = async (agentId: string, requestHost?: string): Promise<Router> => {
    const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agentId);

    let issuerUrl: URL;
    let baseUrl: URL;

    if (remoteMapping?.enabled && remoteMapping.subdomainHash) {
      // Use stable aglit.ai domain for issuer
      issuerUrl = new URL(`https://${remoteMapping.subdomainHash}.aglit.ai/`);
      baseUrl = issuerUrl;
    } else if (requestHost?.includes('.aglit.ai')) {
      // Use aglit.ai subdomain if available
      issuerUrl = new URL(`https://${requestHost}/`);
      baseUrl = issuerUrl;
    } else {
      // Fallback to localhost for development
      issuerUrl = new URL('https://localhost:8081/');
      baseUrl = issuerUrl;
    }

    return mcpAuthRouter({
      provider: oauthProvider,
      issuerUrl,
      baseUrl,
      serviceDocumentationUrl: new URL('https://docs.aglit.ai/mcp'),
      scopesSupported: ['mcp:read', 'mcp:execute', 'openid', 'profile', 'email'],
      resourceName: `Aglit AI MCP Server - ${agentId}`
    });
  };

  // Use MCP SDK OAuth router for all OAuth endpoints
  router.use('/', async (req, res, next) => {
    try {
      const agentId = await getResolvedAgentId(req);
      const authRouter = await setupMCPAuth(agentId, req.get('host'));

      // Attach the auth router to handle OAuth requests
      authRouter(req, res, next);
    } catch (error) {
      console.error('[MCP OAuth Router] Error setting up auth:', error);
      next(error);
    }
  });

  // MCP Server discovery endpoint (non-OAuth)
  router.get('/.well-known/mcp-server', async (req: SubdomainRequest, res: Response) => {
    try {
      const agentId = await getResolvedAgentId(req);
      const agentService = container.resolve<AgentService>('AgentService');

      const agent = await agentService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({
          error: 'Agent not found',
          error_description: `Agent ${agentId} is not configured`
        });
      }

      const tools = await agentService.getAgentTools(agentId);
      const baseUrl = `${req.protocol}://${req.get('host')}`;

      const serverMetadata = {
        name: `aglit-ai-mcp-${agentId}`,
        version: '1.0.0',
        description: `MCP Server for ${agent.name} with specialized tools`,

        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
          logging: {}
        },

        tools: tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema || { type: 'object', properties: {} }
        })),

        oauth: {
          authorization_endpoint: `${baseUrl}/oauth/authorize`,
          token_endpoint: `${baseUrl}/oauth/token`,
          registration_endpoint: `${baseUrl}/register`,
          discovery_endpoint: `${baseUrl}/.well-known/oauth-authorization-server`
        }
      };

      res.set({
        'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'none'",
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });

      console.log(`🔍 [MCP Discovery] Served metadata for agent ${agentId} with ${tools.length} tools`);
      res.json(serverMetadata);
    } catch (error) {
      console.error('MCP server discovery error:', error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Failed to generate server metadata'
      });
    }
  });

  // MCP protocol endpoints (tools, resources, etc.) - reuse existing implementation
  // TODO: Copy over the MCP protocol handlers from the original router

  // Health check endpoint
  router.get('/health', async (req, res) => {
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      oauth: 'mcp-sdk',
      version: '1.0.0'
    });
  });

  // Debug endpoints
  if (config.enableDebugEndpoints) {
    router.get('/debug/oauth/clients', async (req, res) => {
      try {
        const agentId = await getResolvedAgentId(req);
        const clients = await clientStore.listClients(agentId);
        res.json({ agentId, clients });
      } catch (error) {
        res.status(500).json({ error: 'Failed to list clients' });
      }
    });

    router.get('/debug/routes', (req, res) => {
      res.json({
        message: 'OAuth endpoints now handled by MCP SDK',
        endpoints: [
          'GET /.well-known/oauth-authorization-server',
          'GET /.well-known/oauth-protected-resource',
          'GET /.well-known/openid-configuration',
          'GET /.well-known/jwks.json',
          'GET /.well-known/mcp-server',
          'GET /oauth/authorize',
          'POST /oauth/authorize',
          'POST /oauth/token',
          'POST /oauth/revoke',
          'POST /register',
          'GET /health'
        ],
        timestamp: new Date().toISOString()
      });
    });
  }

  return router;
}

// Export the enhanced OAuth provider for external use
export { MCPOAuthProvider, MCPClientStore };
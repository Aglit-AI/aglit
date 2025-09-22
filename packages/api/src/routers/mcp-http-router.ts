import { Router, Request, Response, NextFunction } from 'express';
import { container } from 'tsyringe';
import { z } from 'zod';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import {
  CallToolRequest,
  CallToolResult,
  GetPromptRequest,
  GetPromptResult,
  ListPromptsRequest,
  ListPromptsResult,
  ListResourcesRequest,
  ListResourcesResult,
  ListToolsRequest,
  ListToolsResult,
  ServerCapabilities
} from '@modelcontextprotocol/sdk/types.js';

// Import our custom MCP SDK OAuth implementation
import { MCPOAuthProvider } from '../services/auth/mcp-oauth-provider.js';
import { MCPClientStore } from '../services/auth/mcp-client-store.js';

// Import existing services we still need
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { RemoteAccessService } from '../services/remote/remote-access-service.js';
import { DynamicClientRegistry } from '../services/remote/dynamic-client-registry.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import { ChatService } from '../services/legacy/chat-service.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { OAuthManager } from '../tools/auth/oauth-manager.js';

// Import middleware
import { getResolvedAgentId } from '../middleware/subdomain-resolver.js';

// Types
export interface MCPRouterConfig {
  google?: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  };
  chatService?: ChatService;
  enableToolExecution?: boolean;
}

interface SubdomainRequest extends Request {
  agentId?: string;
}

/**
 * Enhanced MCP HTTP Router using MCP SDK for OAuth
 * Replaces custom OAuth implementation with standards-compliant MCP SDK
 */
export async function createMCPHttpRouter(config: MCPRouterConfig = {}) {
  const router = Router({ mergeParams: true });

  // Server info
  const SERVER_INFO = {
    name: 'aglit-ai-mcp',
    version: '2.0.0', // Incremented for MCP SDK integration
    description: 'MCP Server for Aglit AI with MCP SDK OAuth integration',
  } as const;

  const HTTP_CAPABILITIES: ServerCapabilities = {
    tools: { listChanged: false },
    resources: { subscribe: false, listChanged: false },
    prompts: { listChanged: false },
    logging: {}
  };

  // Set up dependency injection for MCP SDK OAuth
  const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
  const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
  const dynamicClientRegistry = container.resolve<DynamicClientRegistry>('DynamicClientRegistry');
  const agentService = container.resolve<AgentManagementService>('AgentManagementService');
  const toolRegistry = container.resolve<ToolRegistry>('ToolRegistry');

  // Create MCP SDK client store
  const clientStore = new MCPClientStore(dynamicClientRegistry);
  container.registerInstance('OAuthRegisteredClientsStore', clientStore);

  // Create MCP SDK OAuth provider
  const oauthProvider = new MCPOAuthProvider(
    remoteAccessService,
    apiKeyService,
    clientStore
  );

  /**
   * Set up MCP SDK OAuth router with agent-specific configuration
   */
  const setupAgentAuthRouter = async (agentId: string, requestHost?: string) => {
    const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agentId);

    let issuerUrl: URL;
    let baseUrl: URL;

    // Determine URLs using same logic as old implementation but with trailing slash consistency
    if (process.env.OAUTH_BASE_URL) {
      issuerUrl = new URL(process.env.OAUTH_BASE_URL);
      baseUrl = issuerUrl;
    } else if (remoteMapping?.enabled && remoteMapping.subdomainHash) {
      // Use stable aglit.ai domain with trailing slash
      issuerUrl = new URL(`https://${remoteMapping.subdomainHash}.aglit.ai/`);
      baseUrl = issuerUrl;
    } else if (requestHost?.includes('.aglit.ai')) {
      issuerUrl = new URL(`https://${requestHost}/`);
      baseUrl = issuerUrl;
    } else {
      // Development fallback
      issuerUrl = new URL('https://localhost:8081/');
      baseUrl = issuerUrl;
    }

    console.log(`🔐 [MCP SDK OAuth] Setting up auth for agent ${agentId} with issuer: ${issuerUrl.toString()}`);

    return mcpAuthRouter({
      provider: oauthProvider,
      issuerUrl,
      baseUrl,
      serviceDocumentationUrl: new URL('https://docs.aglit.ai/mcp'),
      scopesSupported: ['mcp:read', 'mcp:execute', 'openid', 'profile', 'email'],
      resourceName: `Aglit AI MCP Server - ${agentId}`
    });
  };

  /**
   * Agent-aware OAuth middleware
   * Dynamically sets up OAuth routes for each agent
   */
  router.use('/', async (req: SubdomainRequest, res: Response, next: NextFunction) => {
    try {
      // Skip non-OAuth routes
      const isOAuthRoute = req.path.startsWith('/.well-known/') ||
                          req.path.startsWith('/oauth/') ||
                          req.path.startsWith('/register');

      if (!isOAuthRoute) {
        return next();
      }

      const agentId = await getResolvedAgentId(req);
      const authRouter = await setupAgentAuthRouter(agentId, req.get('host'));

      // Execute the MCP SDK auth router
      authRouter(req, res, next);
    } catch (error) {
      console.error('[MCP OAuth Router] Error setting up agent auth:', error);
      next(error);
    }
  });

  /**
   * Create MCP Server instance for protocol handling
   */
  const createMCPServer = async (agentId: string): Promise<Server> => {
    const server = new Server(
      {
        name: `aglit-ai-mcp-${agentId}`,
        version: '2.0.0'
      },
      {
        capabilities: HTTP_CAPABILITIES
      }
    );

    // Register tools
    const agent = await agentService.getAgent(agentId);
    const tools = agent?.tools || [];

    for (const tool of tools) {
      server.setRequestHandler(
        { method: 'tools/call', params: { name: tool.name } },
        async (request: CallToolRequest): Promise<CallToolResult> => {
          try {
            console.log(`🔧 [MCP Tool] Executing ${tool.name} for agent ${agentId}`);

            // Execute tool using existing tool registry
            const result = await toolRegistry.executeTool(tool.name, request.params.arguments || {}, {
              agentId,
              chatId: 'mcp-session',
              userId: 'mcp-user'
            });

            return {
              content: [
                {
                  type: 'text',
                  text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
                }
              ]
            };
          } catch (error) {
            console.error(`❌ [MCP Tool] Error executing ${tool.name}:`, error);
            return {
              content: [
                {
                  type: 'text',
                  text: `Error executing tool: ${error.message}`
                }
              ],
              isError: true
            };
          }
        }
      );
    }

    // List tools handler
    server.setRequestHandler(
      { method: 'tools/list' },
      async (request: ListToolsRequest): Promise<ListToolsResult> => {
        const agent = await agentService.getAgent(agentId);
        const tools = agent?.tools || [];
        return {
          tools: tools.map(tool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema || { type: 'object', properties: {} }
          }))
        };
      }
    );

    // Resources handlers (placeholder)
    server.setRequestHandler(
      { method: 'resources/list' },
      async (request: ListResourcesRequest): Promise<ListResourcesResult> => {
        return { resources: [] };
      }
    );

    // Prompts handlers (placeholder)
    server.setRequestHandler(
      { method: 'prompts/list' },
      async (request: ListPromptsRequest): Promise<ListPromptsResult> => {
        return { prompts: [] };
      }
    );

    return server;
  };

  /**
   * MCP Server discovery endpoint
   */
  router.get('/.well-known/mcp-server', async (req: SubdomainRequest, res: Response) => {
    try {
      const agentId = await getResolvedAgentId(req);
      const agent = await agentService.getAgent(agentId);

      if (!agent) {
        return res.status(404).json({
          error: 'Agent not found',
          error_description: `Agent ${agentId} is not configured`
        });
      }

      const agent = await agentService.getAgent(agentId);
      const tools = agent?.tools || [];
      const baseUrl = `${req.protocol}://${req.get('host')}`;

      const serverMetadata = {
        ...SERVER_INFO,
        name: `${SERVER_INFO.name}-${agentId}`,
        description: `MCP Server for ${agent.name} with MCP SDK OAuth`,

        capabilities: HTTP_CAPABILITIES,

        tools: tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema || { type: 'object', properties: {} }
        })),

        oauth: {
          authorization_endpoint: `${baseUrl}/oauth/authorize`,
          token_endpoint: `${baseUrl}/oauth/token`,
          registration_endpoint: `${baseUrl}/register`,
          discovery_endpoint: `${baseUrl}/.well-known/oauth-authorization-server`,
          openid_configuration_endpoint: `${baseUrl}/.well-known/openid-configuration`,
          jwks_endpoint: `${baseUrl}/.well-known/jwks.json`
        }
      };

      res.set({
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*'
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

  /**
   * MCP protocol handler via HTTP transport
   */
  router.post('/mcp', async (req: SubdomainRequest, res: Response) => {
    try {
      const agentId = await getResolvedAgentId(req);
      const server = await createMCPServer(agentId);

      // Process MCP request
      const mcpRequest = req.body;
      console.log(`📨 [MCP Protocol] Processing ${mcpRequest.method} for agent ${agentId}`);

      // Handle the MCP request
      const response = await server.request(mcpRequest, {
        meta: { agentId, source: 'http' }
      });

      res.set({
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Pragma': 'no-cache'
      });

      res.json(response);
    } catch (error) {
      console.error('MCP protocol error:', error);
      res.status(500).json({
        jsonrpc: '2.0',
        id: req.body.id || null,
        error: {
          code: -32603,
          message: 'Internal error',
          data: error.message
        }
      });
    }
  });

  /**
   * Health check endpoint
   */
  router.get('/health', async (req, res) => {
    try {
      const agentId = await getResolvedAgentId(req);
      const agent = await agentService.getAgent(agentId);

      res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        oauth: 'mcp-sdk',
        version: SERVER_INFO.version,
        agent: agent ? {
          id: agentId,
          name: agent.name,
          enabled: agent.enabled
        } : null
      });
    } catch (error) {
      res.status(500).json({
        status: 'unhealthy',
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });

  /**
   * Debug endpoint for OAuth clients
   */
  router.get('/debug/oauth/clients', async (req, res) => {
    try {
      const agentId = await getResolvedAgentId(req);
      const clients = await clientStore.listClients(agentId);

      res.json({
        agentId,
        clients: clients.map(client => ({
          client_id: client.client_id,
          client_name: client.client_name,
          redirect_uris: client.redirect_uris,
          grant_types: client.grant_types,
          scope: client.scope
        }))
      });
    } catch (error) {
      res.status(500).json({ error: 'Failed to list clients' });
    }
  });

  /**
   * Debug endpoint for available routes
   */
  router.get('/debug/routes', (req, res) => {
    res.json({
      message: 'MCP Router with MCP SDK OAuth integration',
      version: SERVER_INFO.version,
      oauth_implementation: 'MCP SDK',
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
        'POST /mcp',
        'GET /health',
        'GET /debug/oauth/clients',
        'GET /debug/routes'
      ],
      timestamp: new Date().toISOString()
    });
  });

  console.log(`🚀 [MCP Router] Created router with MCP SDK OAuth integration`);
  return router;
}

// Export the original interface for backward compatibility
export interface MCPRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
  mcpServer: Server;
}

// Export new OAuth implementations
export { MCPOAuthProvider, MCPClientStore };
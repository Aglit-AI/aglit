import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { Router } from 'express';
import { container } from 'tsyringe';
import { getResolvedAgentId } from '../middleware/subdomain-resolver.js';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { ApiKeyOAuthProvider } from '../services/auth/api-key-oauth-provider.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import { DynamicClientRegistry } from '../services/remote/dynamic-client-registry.js';
import { ToolRegistry } from '../tools/tool-registry.js';

// Simple configuration interface
export interface MCPRouterConfig {
  chatService?: any; // For compatibility
  enableToolExecution?: boolean;
}

// Session storage for MCP transports
interface MCPSession {
  transport: StreamableHTTPServerTransport;
  mcpServer: Server;
  agentId: string;
  version?: string;
  createdAt: Date;
}

// In-memory session storage
const mcpSessions = new Map<string, MCPSession>();


/**
 * Clean MCP HTTP Router with OAuth 2.1 authentication using MCP SDK
 */
export async function createMCPHttpRouter(config: MCPRouterConfig = {}) {
  console.log('🚀 [MCP Router] Creating MCP router with OAuth 2.1 authentication using MCP SDK');

  // Resolve services from DI container
  const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
  const dynamicClientRegistry = container.resolve<DynamicClientRegistry>('DynamicClientRegistry');
  const agentService = container.resolve<AgentManagementService>('AgentManagementService');
  const toolRegistry = container.resolve<ToolRegistry>('ToolRegistry');

  // Create OAuth provider that uses API keys as underlying authentication
  const oauthProvider = new ApiKeyOAuthProvider(apiKeyService, dynamicClientRegistry);

  // Get default issuer URL (will be dynamic per request)
  const defaultIssuerUrl = new URL('https://aglit.ai');

  // Create Express router
  const router = Router({ mergeParams: true });

  // Note: OAuth endpoints should be mounted at app level using mcpAuthRouter
  // The authHandler is not mounted here to avoid conflicts

  // Add request/response logging middleware
  router.use((req: any, res: any, next: any) => {
    const startTime = Date.now();
    const agentId = req.agentId || 'unknown';
    const requestId = Math.random().toString(36).substr(2, 9);

    console.log(`📥 [MCP Request] [${requestId}] ${req.method} ${req.path} - Agent: ${agentId}`);
    console.log(`📥 [MCP Request] [${requestId}] Query:`, req.query);
    // Log all request headers, but mask authorization
    const allHeaders = { ...req.headers };
    if (allHeaders.authorization) {
      allHeaders.authorization = `Bearer ${allHeaders.authorization.slice(7, 20)}...`;
    }
    console.log(`📥 [MCP Request] [${requestId}] All Headers:`, allHeaders);

    if (req.body && Object.keys(req.body).length > 0) {
      // For MCP protocol requests, log the method being called
      if (req.body.method) {
        console.log(`📥 [MCP Request] [${requestId}] MCP Method: ${req.body.method}, ID: ${req.body.id}`);
        if (req.body.params) {
          console.log(`📥 [MCP Request] [${requestId}] MCP Params:`, req.body.params);
        }
      } else {
        console.log(`📥 [MCP Request] [${requestId}] Body:`, req.body);
      }
    }

    // Store request ID for response logging
    req.requestId = requestId;

    // Capture original res.json and res.status methods
    const originalJson = res.json;
    const originalStatus = res.status;
    const originalSend = res.send;
    let statusCode = 200;
    let responseData: any = null;

    res.status = function(code: number) {
      statusCode = code;
      return originalStatus.call(this, code);
    };

    res.json = function(data: any) {
      responseData = data;
      const duration = Date.now() - startTime;
      console.log(`📤 [MCP Response] [${requestId}] ${req.method} ${req.path} - Status: ${statusCode}, Duration: ${duration}ms`);
      console.log(`📤 [MCP Response] [${requestId}] All Response Headers:`, this.getHeaders());

      // For MCP protocol responses, log the result/error
      if (data && (data.result !== undefined || data.error !== undefined)) {
        console.log(`📤 [MCP Response] [${requestId}] MCP Result:`, data.result ? 'Success' : `Error: ${data.error?.message}`);
        if (data.error) {
          console.log(`📤 [MCP Response] [${requestId}] MCP Error Details:`, data.error);
        }
        if (data.result) {
          console.log(`📤 [MCP Response] [${requestId}] MCP Success Data:`, data.result);
        }
      } else {
        console.log(`📤 [MCP Response] [${requestId}] Response Data:`, data);
      }

      // Log full response body for correlation
      console.log(`📤 [MCP Response] [${requestId}] Full Response Body:`, JSON.stringify(data, null, 2));

      return originalJson.call(this, data);
    };

    res.send = function(data: any) {
      const duration = Date.now() - startTime;
      console.log(`📤 [MCP Response] [${requestId}] ${req.method} ${req.path} - Status: ${statusCode}, Duration: ${duration}ms`);
      console.log(`📤 [MCP Response] [${requestId}] All Response Headers:`, this.getHeaders());

      if (typeof data === 'string') {
        console.log(`📤 [MCP Response] [${requestId}] Full String Response:`, data);
      } else {
        console.log(`📤 [MCP Response] [${requestId}] Full Response Data:`, data);
      }

      console.log(`📤 [MCP Response] [${requestId}] Full Response Body:`, JSON.stringify(data, null, 2));
      return originalSend.call(this, data);
    };

    next();
  });

  // Note: OAuth endpoints (/authorize, /token, etc.) are handled by mcpAuthRouter automatically

  // OAuth token authentication middleware
  const authenticateRequest = async (req: any, res: any, next: any) => {
    const startTime = Date.now();
    const agentId = req.agentId || 'unknown';

    console.log(`🔐 [MCP Auth] Starting authentication for ${req.method} ${req.path} - Agent: ${agentId}`);
    // Log all auth request headers, but mask authorization
    const authHeaders = { ...req.headers };
    if (authHeaders.authorization) {
      authHeaders.authorization = `Bearer ${authHeaders.authorization.slice(7, 20)}...`;
    }
    console.log(`🔐 [MCP Auth] All Headers:`, authHeaders);

    try {
      const resolvedAgentId = req.agentId || await getResolvedAgentId(req);
      const authHeader = req.headers.authorization;

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        console.log(`❌ [MCP Auth] No Bearer token found - Agent: ${resolvedAgentId}`);
        const remoteAccessService = container.resolve('RemoteAccessService') as any;
        const baseUrl = await remoteAccessService.getStableSubdomainUrl(req);
        console.log(`🔗 [MCP Auth] Sending WWW-Authenticate header with resource: ${baseUrl}/.well-known/oauth-protected-resource`);

        res.set('WWW-Authenticate', `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`);
        return res.status(401).json({
          error: 'authentication_required',
          message: 'Bearer token required in Authorization header'
        });
      }

      // Extract access token from header
      const accessToken = authHeader.slice(7);
      const tokenPreview = accessToken.slice(0, 20) + '...';
      console.log(`🔍 [MCP Auth] Validating token ${tokenPreview} for agent: ${resolvedAgentId}`);

      // Validate access token using OAuth provider
      const authInfo = await oauthProvider.verifyAccessToken(accessToken);
      console.log(`✅ [MCP Auth] Token validated successfully - Client: ${authInfo.clientId}, Scopes: ${authInfo.scopes.join(', ')}`);

      // Set auth context for MCP
      req.auth = {
        token: accessToken,
        clientId: authInfo.clientId,
        scopes: authInfo.scopes
      };

      req.agentId = resolvedAgentId;

      const authDuration = Date.now() - startTime;
      console.log(`🔐 [MCP Auth] Authentication completed for agent ${resolvedAgentId} in ${authDuration}ms`);
      next();
    } catch (error: any) {
      const authDuration = Date.now() - startTime;
      console.error(`❌ [MCP Auth] OAuth token verification failed after ${authDuration}ms:`, {
        error: error.message,
        agent: agentId,
        method: req.method,
        path: req.path
      });

      if (error.message?.includes('expired') || error.message?.includes('invalid')) {
        console.log(`⏰ [MCP Auth] Token expired or invalid - sending 401 response`);
        return res.status(401).json({
          error: 'invalid_token',
          message: error.message
        });
      }

      console.log(`🚨 [MCP Auth] Authentication error - sending 500 response`);
      res.status(500).json({
        error: 'authentication_error',
        message: 'Authentication failed'
      });
    }
  };

  // Agent middleware - resolves subdomain to agent for all requests
  router.use(async (req: any, res: any, next: any) => {
    try {
      const agentId = await getResolvedAgentId(req);
      req.agentId = agentId;
      req.agentVersion = 'latest';
      console.log(`✅ [MCP] Resolved agent: ${agentId} for host: ${req.get('host')}`);
      next();
    } catch (error) {
      console.error('❌ [MCP Middleware] Agent resolution error:', error);
      // For OAuth endpoints, fail with proper OAuth error format
      if (req.path.startsWith('/oauth') || req.path.startsWith('/.well-known/oauth')) {
        return res.status(400).json({
          error: 'invalid_request',
          error_description: 'Unable to resolve agent from subdomain. Use the correct Cloudflare subdomain URL.'
        });
      }
      next();
    }
  });

  // Health check endpoint (no auth required)
  router.get('/health', (req: any, res: any) => {
    const agentId = req.agentId || 'unknown';
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      implementation: 'mcp-sdk-clean',
      version: '1.0.0',
      agentId
    });
  });

  // OAuth Protected Resource Metadata (PRM) endpoint - RFC 9728
  router.get('/.well-known/oauth-protected-resource', async (req: any, res: any) => {
    try {
      const agentId = req.agentId;
      if (!agentId) {
        return res.status(400).json({
          error: 'agent_required',
          message: 'Agent ID is required'
        });
      }

      // Get the stable subdomain URL using RemoteAccessService
      const remoteAccessService = container.resolve('RemoteAccessService') as any;
      const resourceUrl = await remoteAccessService.getStableSubdomainUrl(req);
      const stableAuthServer = `${resourceUrl}/oauth`;
      console.log(`🔑 [OAuth PRM] Resource: ${resourceUrl}, Auth Server: ${stableAuthServer}`);

      const prm = {
        resource: resourceUrl,
        authorization_servers: [stableAuthServer],
        scopes_supported: ["mcp:read", "mcp:execute"],
        bearer_methods_supported: ["header"]
      };

      res.set({
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*'
      });

      console.log(`🔍 [OAuth PRM] Served Protected Resource Metadata for agent ${agentId}`);
      console.log(`🔍 [OAuth PRM] Resource: ${resourceUrl}, Auth Server: ${stableAuthServer}`);
      res.json(prm);
    } catch (error) {
      console.error('OAuth PRM error:', error);
      res.status(500).json({
        error: 'server_error',
        message: 'Failed to generate protected resource metadata'
      });
    }
  });

  // MCP server discovery endpoint (no auth required)
  router.get('/.well-known/mcp-server', async (req: any, res: any) => {
    try {
      const agentId = req.agentId;
      if (!agentId) {
        return res.status(400).json({
          error: 'agent_required',
          message: 'Agent ID is required'
        });
      }

      const agent = await agentService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({
          error: 'agent_not_found',
          message: `Agent ${agentId} not found`
        });
      }

      // Get stable subdomain URL using RemoteAccessService
      const remoteAccessService = container.resolve('RemoteAccessService') as any;
      const baseUrl = await remoteAccessService.getStableSubdomainUrl(req);

      const availableTools = toolRegistry.getAllTools();
      const agentTools = availableTools.filter((tool: any) =>
        (agent.toolIds || []).includes(tool.name)
      );

      const serverMetadata = {
        name: `aglit-mcp-${agentId}`,
        version: '1.0.0',
        description: `MCP Server for ${agent.name}`,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
          logging: {}
        },
        tools: agentTools.map((tool: any) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema || { type: 'object', properties: {} }
        })),
        links: {
          resource_metadata: `${baseUrl}/.well-known/oauth-protected-resource`,
          authorization_server: `${baseUrl}/oauth/.well-known/oauth-authorization-server`
        }
      };

      res.set({
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*'
      });

      console.log(`🔍 [MCP Discovery] Served metadata for agent ${agentId} with ${agentTools.length} tools`);
      res.json(serverMetadata);
    } catch (error) {
      console.error('MCP server discovery error:', error);
      res.status(500).json({
        error: 'server_error',
        message: 'Failed to generate server metadata'
      });
    }
  });

  // HEAD / for reachability checks (no auth required)
  router.head('/', (req: any, res: any) => {
    res.status(200).end();
  });

  // MCP server info endpoint (GET /) - no auth required
  router.get('/', async (req: any, res: any) => {
    try {
      const agentId = req.agentId;

      // Get the stable subdomain for OAuth endpoints using RemoteAccessService
      const remoteAccessService = container.resolve('RemoteAccessService') as any;
      const stableBaseUrl = await remoteAccessService.getStableSubdomainUrl(req);

      res.json({
        name: `aglit-mcp-${agentId || 'server'}`,
        version: '1.0.0',
        description: 'MCP Server with OAuth 2.1 authentication',
        protocol: 'mcp',
        endpoints: {
          mcp: `${stableBaseUrl}/`,
          oauth_metadata: `${stableBaseUrl}/oauth/.well-known/oauth-authorization-server`,
          resource_metadata: `${stableBaseUrl}/.well-known/oauth-protected-resource`,
          server_info: `${stableBaseUrl}/.well-known/mcp-server`
        },
        authentication: {
          type: 'oauth2',
          required: true,
          flows: ['authorization_code'],
          scopes: ['mcp:read', 'mcp:execute']
        }
      });
    } catch (error) {
      console.error('MCP server info error:', error);
      res.status(500).json({
        error: 'server_error',
        message: 'Failed to generate server info'
      });
    }
  });

  // MCP protocol endpoint (POST /) - requires authentication
  router.post('/', authenticateRequest, async (req: any, res: any) => {
    try {
      const agentId = req.agentId;
      const mcpRequest = req.body;

      console.log(`📨 [MCP Protocol] ${mcpRequest.method} for agent ${agentId}`);

      // Create or get MCP session
      const sessionKey = `${agentId}-${req.auth.token.slice(-8)}`;
      let session = mcpSessions.get(sessionKey);

      if (!session) {
        // Create new MCP server instance
        const mcpServer = new Server({
          name: `aglit-mcp-${agentId}`,
          version: '1.0.0'
        }, {
          capabilities: {
            tools: {},
            resources: {},
            prompts: {}
          }
        });

        // Create transport
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => sessionKey,
          enableJsonResponse: true
        });

        await mcpServer.connect(transport);

        // Register tool handlers
        const agent = await agentService.getAgent(agentId);
        const agentTools = agent?.toolIds || [];

        mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
          const availableTools = toolRegistry.getAllTools();
          const tools = availableTools
            .filter((tool: any) => agentTools.includes(tool.name))
            .map((tool: any) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema || { type: 'object', properties: {} }
            }));

          return { tools };
        });

        mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
          const { name, arguments: args } = request.params;

          try {
            const result = await toolRegistry.executeTool(name, args || {}, {
              agentId,
              chatId: 'mcp-session',
              userId: 'mcp-user'
            } as any);

            return {
              content: [{
                type: 'text',
                text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
              }]
            };
          } catch (error) {
            return {
              content: [{
                type: 'text',
                text: `Error executing tool: ${(error as Error).message}`
              }],
              isError: true
            };
          }
        });

        session = {
          transport,
          mcpServer,
          agentId,
          version: 'latest',
          createdAt: new Date()
        };

        mcpSessions.set(sessionKey, session);
        console.log(`✅ [MCP Session] Created new session for agent ${agentId}`);
      }

      // Handle the MCP request
      await session.transport.handleRequest(req, res, mcpRequest);

    } catch (error) {
      console.error('MCP protocol error:', error);
      res.status(500).json({
        jsonrpc: '2.0',
        id: req.body.id || null,
        error: {
          code: -32603,
          message: 'Internal error',
          data: (error as Error).message
        }
      });
    }
  });

  // Clean up old sessions periodically
  setInterval(() => {
    const now = new Date();
    for (const [key, session] of mcpSessions.entries()) {
      const age = now.getTime() - session.createdAt.getTime();
      if (age > 24 * 60 * 60 * 1000) { // 24 hours
        mcpSessions.delete(key);
        console.log(`🧹 [MCP Session] Cleaned up old session: ${key}`);
      }
    }
  }, 60 * 60 * 1000); // Check every hour

  // Add comprehensive 404 handler for debugging missing routes
  router.use('*', (req: any, res: any) => {
    const agentId = req.agentId || 'unknown';
    const requestId = req.requestId || Math.random().toString(36).substr(2, 9);

    console.log(`❌ [MCP 404] [${requestId}] Route not found - Agent: ${agentId}`);
    console.log(`❌ [MCP 404] [${requestId}] Request Details:`, {
      method: req.method,
      path: req.path,
      originalUrl: req.originalUrl,
      baseUrl: req.baseUrl,
      url: req.url,
      protocol: req.protocol,
      secure: req.secure
    });
    console.log(`❌ [MCP 404] [${requestId}] Query Parameters:`, req.query);
    console.log(`❌ [MCP 404] [${requestId}] Headers:`, {
      host: req.get('host'),
      'user-agent': req.get('user-agent'),
      'content-type': req.get('content-type'),
      'content-length': req.get('content-length'),
      authorization: req.get('authorization') ? `Bearer ${req.get('authorization').slice(7, 20)}...` : 'none',
      origin: req.get('origin'),
      referer: req.get('referer'),
      'accept': req.get('accept'),
      'x-forwarded-for': req.get('x-forwarded-for'),
      'x-real-ip': req.get('x-real-ip'),
      'cf-connecting-ip': req.get('cf-connecting-ip'),
      'cf-ray': req.get('cf-ray')
    });

    if (req.body && Object.keys(req.body).length > 0) {
      console.log(`❌ [MCP 404] [${requestId}] Request Body:`, req.body);
    }

    // Log available routes for debugging
    console.log(`❌ [MCP 404] [${requestId}] Available MCP routes:`, [
      'GET /',
      'HEAD /',
      'GET /health',
      'GET /.well-known/mcp-server',
      'GET /.well-known/oauth-protected-resource',
      'POST /'
    ]);

    const errorResponse = {
      error: 'not_found',
      message: `Route not found: ${req.method} ${req.path}`,
      agentId,
      requestId,
      availableRoutes: [
        'GET / - Server info',
        'HEAD / - Reachability check',
        'GET /health - Health check',
        'GET /.well-known/mcp-server - MCP server discovery',
        'GET /.well-known/oauth-protected-resource - OAuth resource metadata',
        'POST / - MCP protocol endpoint (requires authentication)'
      ],
      debugInfo: {
        timestamp: new Date().toISOString(),
        path: req.path,
        method: req.method,
        host: req.get('host')
      }
    };

    console.log(`❌ [MCP 404] [${requestId}] Sending 404 response:`, errorResponse);

    res.status(404).json(errorResponse);
  });

  console.log('✅ [MCP Router] Clean MCP router created with API key authentication');
  return router;
}

/**
 * Create OAuth auth handler for mounting at app level
 */
// DEPRECATED: createMCPAuthHandler removed - replaced by per-agent Express apps with OAuth
// OAuth endpoints are now handled by RemoteAccessService per-agent Express apps
// Each agent gets its own dedicated Express app with proper OAuth configuration

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, InitializeRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { Router } from 'express';
import { container } from 'tsyringe';
import { getResolvedAgentId } from '../middleware/subdomain-resolver.js';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { ToolRegistry } from '../tools/tool-registry.js';

// Simple configuration interface
export interface MCPRouterConfig {
  chatService?: any; // For compatibility
  enableToolExecution?: boolean;
}

// Session-based MCP transport storage (following MCP specification)
interface MCPSessionTransport {
  transport: StreamableHTTPServerTransport;
  server: Server;
  sessionId: string;
  agentId: string;
  createdAt: Date;
  lastUsed: Date;
}

// In-memory transport sessions
const sessionTransports = new Map<string, MCPSessionTransport>();


/**
 * Clean MCP HTTP Router with OAuth 2.1 authentication using MCP SDK
 */
export async function createMCPHttpRouter(config: MCPRouterConfig = {}) {
  console.log('🚀 [MCP Router] Creating MCP router with OAuth 2.1 authentication using MCP SDK');

  // Resolve services from DI container
  const agentService = container.resolve<AgentManagementService>('AgentManagementService');
  const toolRegistry = container.resolve<ToolRegistry>('ToolRegistry');

  // Use singleton OAuth provider from DI container
  const oauthProvider = container.resolve('ApiKeyOAuthProvider') as any;

  // Get default issuer URL (will be dynamic per request)
  const defaultIssuerUrl = new URL('https://aglit.ai');

  // Create Express router
  const router = Router({ mergeParams: true });

  // Helper function to set CORS headers on responses
  const setCORSHeaders = (res: any, req?: any) => {
    const origin = req?.headers.origin;
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version, Mcp-Session-Id, x-requested-with, accept',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, HEAD, DELETE',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, mcp-protocol-version',
      'Access-Control-Allow-Credentials': 'false',
      'Vary': 'Origin'
    });
  };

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

  // CORS preflight handler for OPTIONS requests
  router.options('*', (req: any, res: any) => {
    const origin = req.headers.origin;
    console.log(`🌐 [CORS] OPTIONS request from origin: ${origin || 'none'}`);

    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version, Mcp-Session-Id, x-requested-with, accept',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, HEAD, DELETE',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, mcp-protocol-version',
      'Access-Control-Max-Age': '86400',
      'Access-Control-Allow-Credentials': 'false',
      'Vary': 'Origin'
    });
    res.status(200).end();
  });

  // OAuth token authentication middleware
  const authenticateRequest = async (req: any, res: any, next: any) => {
    const startTime = Date.now();
    const agentId = req.agentId || 'unknown';

    console.log(`🔐 [MCP Auth] Starting authentication for ${req.method} ${req.path} - Agent: ${agentId}`);
    console.log(`🔐 [MCP Auth] Request body:`, req.body);
    console.log(`🔐 [MCP Auth] Session ID header:`, req.headers['mcp-session-id']);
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
        console.log(`🔗 [MCP Auth] Sending WWW-Authenticate header with resource: ${baseUrl}.well-known/oauth-protected-resource`);

        res.set('WWW-Authenticate', `Bearer resource_metadata="${baseUrl}.well-known/oauth-protected-resource"`);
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

      if (error.message?.includes('expired') || error.message?.includes('invalid') || error.message?.includes('Invalid access token')) {
        console.log(`⏰ [MCP Auth] Token expired or invalid - sending 401 response`);

        // Set WWW-Authenticate header to trigger re-authentication
        const remoteAccessService = container.resolve('RemoteAccessService') as any;
        const baseUrl = await remoteAccessService.getStableSubdomainUrl(req);
        console.log(`🔗 [MCP Auth] Sending WWW-Authenticate header with resource: ${baseUrl}.well-known/oauth-protected-resource`);

        res.set('WWW-Authenticate', `Bearer resource_metadata="${baseUrl}.well-known/oauth-protected-resource"`);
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
    setCORSHeaders(res, req);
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
      const stableAuthServer = `${resourceUrl}`;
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
      console.log(`🔍 [OAuth PRM] Resource: ${prm.resource}, Auth Server: ${stableAuthServer}`);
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

      console.log(`🔧 [MCP Discovery] Getting available tools for agent ${agentId}`);
      const availableTools = toolRegistry.getAllTools();
      console.log(`🔧 [MCP Discovery] Available tools count: ${availableTools.length}`);
      console.log(`🔧 [MCP Discovery] Available tool names: ${availableTools.map(t => t.name).join(', ')}`);
      console.log(`🔧 [MCP Discovery] Agent configured tools: ${(agent.toolIds || []).join(', ')}`);

      const agentTools = availableTools.filter((tool: any) =>
        (agent.toolIds || []).includes(tool.id)
      );
      console.log(`🔧 [MCP Discovery] Filtered agent tools count: ${agentTools.length}`);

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
        tools: [
          // Include actual agent tools
          ...agentTools.map((tool: any) => ({
            name: tool.id, // Use tool ID instead of display name for MCP calls
            description: tool.description,
            inputSchema: tool.inputSchema || { type: 'object', properties: {} }
          }))
        ],
        endpoints: {
          http: {
            url: baseUrl
          }
        },
        links: {
          resource_metadata: `${baseUrl}.well-known/oauth-protected-resource`,
          authorization_server: `${baseUrl}.well-known/oauth-authorization-server`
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

  // HEAD / for reachability checks (no auth required) - same as GET but no body
  router.head('/', async (req: any, res: any) => {
    try {
      const agentId = req.agentId;
      if (!agentId) {
        return res.status(400).end();
      }

      const agent = await agentService.getAgent(agentId);
      if (!agent) {
        return res.status(404).end();
      }

      // Set same headers as GET but no body
      res.setHeader('Content-Type', 'application/json');
      res.status(200).end();
    } catch (error) {
      console.error('MCP HEAD error:', error);
      res.status(500).end();
    }
  });

  // GET / for discovery (no auth required)
  router.get('/', async (req: any, res: any) => {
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

      // Return basic MCP server info
      res.json({
        name: `aglit-mcp-${agentId}`,
        version: '1.0.0',
        description: `MCP Server for ${agent.name}`,
        agentId,
        protocol: 'mcp',
        endpoints: {
          initialize: 'POST /',
          tools: 'GET /.well-known/mcp-server',
          oauth: 'GET /.well-known/oauth-protected-resource'
        }
      });
    } catch (error) {
      console.error('MCP discovery error:', error);
      res.status(500).json({
        error: 'server_error',
        message: 'Failed to get server info'
      });
    }
  });


  // DELETE / for session cleanup (requires authentication)
  router.delete('/', authenticateRequest, async (req: any, res: any) => {
    try {
      const agentId = req.agentId;
      console.log(`🗑️ [MCP Session] Delete request for agent ${agentId}`);

      // Clean up all sessions for this agent
      const agentSessions = Array.from(sessionTransports.entries())
        .filter(([_, session]) => session.agentId === agentId);

      if (agentSessions.length > 0) {
        for (const [sessionId, sessionTransport] of agentSessions) {
          try {
            await sessionTransport.transport.close();
            await sessionTransport.server.close();
          } catch (e) {
            console.warn(`Warning: Failed to close transport/server for session ${sessionId}:`, e);
          }
          sessionTransports.delete(sessionId);
        }
        console.log(`🧹 [MCP Session] Cleaned up ${agentSessions.length} sessions for agent ${agentId}`);
      }

      res.status(200).json({
        success: true,
        message: `Cleaned up ${agentSessions.length} sessions for agent ${agentId}`
      });
    } catch (error) {
      console.error('MCP session cleanup error:', error);
      res.status(500).json({
        error: 'cleanup_error',
        message: 'Failed to cleanup sessions'
      });
    }
  });

  // MCP protocol endpoint (POST /) - requires authentication
  router.post('/', authenticateRequest, async (req: any, res: any) => {
    try {
      const agentId = req.agentId;
      const mcpRequest = req.body;

      // Ensure Mcp-Session-Id header is present (required by transport)
      if (!req.headers['mcp-session-id']) {
        // Generate a default session ID if not provided by client
        const crypto = require('crypto');
        const defaultSessionId = `${agentId}-${crypto.randomBytes(8).toString('hex')}`;
        req.headers['mcp-session-id'] = defaultSessionId;
        console.log(`🔧 [MCP Session] Generated default session ID: ${defaultSessionId}`);
      }

      console.log(`📨 [MCP Protocol] ${mcpRequest.method} for agent ${agentId}`);
      console.log(`📨 [MCP Protocol] Full request body:`, JSON.stringify(mcpRequest, null, 2));

      // Implement proper MCP session management following the specification
      const sessionId = req.headers['mcp-session-id'];
      const isInitializeRequest = mcpRequest.method === 'initialize';

      console.log(`🔍 [MCP Session] Session ID: ${sessionId || 'none'}, Initialize: ${isInitializeRequest}`);
      console.log(`🔍 [MCP Session] Current sessions: ${Array.from(sessionTransports.keys()).join(', ')}`);
      console.log(`🔍 [MCP Session] Request headers:`, Object.keys(req.headers).filter(h => h.toLowerCase().includes('session') || h.toLowerCase().includes('mcp')));

      let sessionTransport: MCPSessionTransport;

      if (isInitializeRequest) {
        // Handle all initialize request scenarios
        let newSessionId: string;

        if (sessionId && sessionTransports.has(sessionId)) {
          // Initialize request with existing session ID - reuse existing session
          sessionTransport = sessionTransports.get(sessionId)!;
          sessionTransport.lastUsed = new Date();
          console.log(`🔄 [MCP Session] Initialize request reusing existing session: ${sessionId}`);
        } else {
          // Initialize request with no session ID OR unknown session ID - create new session
          const crypto = require('crypto');

          if (sessionId) {
            // Client provided session ID but it doesn't exist - create new one with different ID
            newSessionId = `${agentId}-${crypto.randomBytes(16).toString('hex')}`;
            console.log(`🆕 [MCP Session] Initialize with unknown session ID ${sessionId}, creating new session: ${newSessionId}`);
          } else {
            // No session ID provided - create new one
            newSessionId = `${agentId}-${crypto.randomBytes(16).toString('hex')}`;
            console.log(`🆕 [MCP Session] Initialize without session ID, creating new session: ${newSessionId}`);
          }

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

          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => newSessionId,
            enableJsonResponse: true
          });

          // Register tool handlers BEFORE connecting
          const agent = await agentService.getAgent(agentId);
          const agentTools = agent?.toolIds || [];

          // Add initialization handler
          mcpServer.setRequestHandler(InitializeRequestSchema, async (request) => {
            console.log(`🔄 [MCP Init] Initialize request received for agent ${agentId}:`, request.params);
            return {
              protocolVersion: "2024-11-05",
              capabilities: {
                tools: {},
                resources: {},
                prompts: {}
              },
              serverInfo: {
                name: `aglit-mcp-${agentId}`,
                version: "1.0.0"
              }
            };
          });

          mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
            const availableTools = toolRegistry.getAllTools();
            console.log(`🔧 [MCP Tools] Agent ${agentId} has ${agentTools.length} configured tools: ${agentTools.join(', ')}`);

            const tools = availableTools
              .filter((tool: any) => agentTools.includes(tool.id))
              .map((tool: any) => ({
                name: tool.id,
                description: tool.description,
                inputSchema: tool.inputSchema || { type: 'object', properties: {} }
              }));

            console.log(`🔧 [MCP Tools] Returning ${tools.length} filtered tools for agent ${agentId}`);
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

          // Connect server to transport
          await mcpServer.connect(transport);

          sessionTransport = {
            transport,
            server: mcpServer,
            sessionId: newSessionId,
            agentId,
            createdAt: new Date(),
            lastUsed: new Date()
          };

          sessionTransports.set(newSessionId, sessionTransport);
          console.log(`✅ [MCP Session] Created session: ${newSessionId}`);

          // Set session ID header for the response (critical for MCP spec compliance)
          res.setHeader('Mcp-Session-Id', newSessionId);
          res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
        }

      } else if (sessionId && sessionTransports.has(sessionId)) {
        // Use existing session
        sessionTransport = sessionTransports.get(sessionId)!;
        sessionTransport.lastUsed = new Date();
        console.log(`🔍 [MCP Session] Using existing session: ${sessionId}`);

      } else {
        // Invalid request - no session and not initialize
        console.log(`❌ [MCP Session] Invalid request: no valid session for ${mcpRequest.method}`);
        console.log(`❌ [MCP Session] This should only happen for non-initialize requests without valid sessions`);
        setCORSHeaders(res, req);
        return res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Bad Request: Server not initialized'
          },
          id: mcpRequest.id || null
        });
      }

      try {
        console.log(`🚀 [MCP Session] Handling ${mcpRequest.method} with session: ${sessionTransport.sessionId}`);

        // Ensure CORS headers are set before delegating to transport
        setCORSHeaders(res, req);

        await sessionTransport.transport.handleRequest(req, res, mcpRequest);
      } catch (error: any) {
        console.error(`❌ [MCP Server] Error handling ${mcpRequest.method} request:`, error);
        setCORSHeaders(res, req);
        res.status(500).json({
          jsonrpc: '2.0',
          id: mcpRequest.id || null,
          error: {
            code: -32603,
            message: 'Internal error',
            data: error.message
          }
        });
      }

    } catch (error) {
      console.error('MCP protocol error:', error);
      setCORSHeaders(res, req);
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

  // Cleanup old session transports (more than 1 hour idle)
  const cleanupOldTransports = async () => {
    const oneHourAgo = Date.now() - (60 * 60 * 1000);
    for (const [sessionId, sessionTransport] of sessionTransports.entries()) {
      if (sessionTransport.lastUsed.getTime() < oneHourAgo) {
        console.log(`🧹 [MCP Session] Cleaning up idle session: ${sessionId}`);
        try {
          await sessionTransport.transport.close();
          await sessionTransport.server.close();
        } catch (e) {
          console.warn(`Warning: Failed to close transport/server for session ${sessionId}:`, e);
        }
        sessionTransports.delete(sessionId);
      }
    }
  };

  // Clean up every 30 minutes
  setInterval(async () => {
    try {
      await cleanupOldTransports();
    } catch (e) {
      console.error('Error during session cleanup:', e);
    }
  }, 30 * 60 * 1000);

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
      'POST /',
      'DELETE /',
      'GET /health',
      'GET /.well-known/mcp-server',
      'GET /.well-known/oauth-protected-resource'
    ]);

    const errorResponse = {
      error: 'not_found',
      message: `Route not found: ${req.method} ${req.path}`,
      agentId,
      requestId,
      availableRoutes: [
        'GET / - MCP server info',
        'HEAD / - Reachability check',
        'POST / - MCP protocol endpoint (requires authentication)',
        'DELETE / - Session cleanup (requires authentication)',
        'GET /health - Health check',
        'GET /.well-known/mcp-server - MCP server discovery',
        'GET /.well-known/oauth-protected-resource - OAuth resource metadata'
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

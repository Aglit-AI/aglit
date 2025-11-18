import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  InitializeRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { Router } from 'express';
import { container } from 'tsyringe';
import { getRemoteInfraConfig } from '../config/remote-config.js';
import { getResolvedAgentId } from '../middleware/subdomain-resolver-middleware.js';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { LiveStreamControllerService } from '../services/live-stream/live-stream-controller-service.js';
import { ToolsProviderService } from '../services/tool/tools-provider-service.js';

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

const remoteInfraConfig = getRemoteInfraConfig();
const DOMAIN_ROOT = remoteInfraConfig.domainRoot;
const DOMAIN_SUFFIX = `.${DOMAIN_ROOT}`;
const TUNNEL_PROVIDER = remoteInfraConfig.tunnelProviderId;
const TUNNELS_ENABLED = remoteInfraConfig.features.tunnelsEnabled;

function isManagedTunnelHost(hostname: string): boolean {
  if (!TUNNELS_ENABLED) {
    return false;
  }

  switch (TUNNEL_PROVIDER) {
    case 'trycloudflare':
      return hostname.endsWith('.trycloudflare.com');
    default:
      return false;
  }
}

/**
 * Clean MCP HTTP Router with OAuth 2.1 authentication using MCP SDK
 */
export async function createRemoteAccessMCPHttpRouter(config: MCPRouterConfig = {}) {
  console.log('🚀 [MCP Router] Creating MCP router with OAuth 2.1 authentication using MCP SDK');

  // Resolve services from DI container
  const agentService = container.resolve<AgentManagementService>('AgentManagementService');
  const toolsProviderService = container.resolve(ToolsProviderService);

  // Use singleton OAuth provider from DI container
  const oauthProvider = container.resolve('ApiKeyOAuthProvider') as any;

  // Get default issuer URL (will be dynamic per request)
  const defaultIssuerUrl = new URL(`https://${DOMAIN_ROOT}`);

  // Create Express router
  const router = Router({ mergeParams: true });

  // Helper function to set CORS headers on responses
  const setCORSHeaders = (res: any, req?: any) => {
    const origin = req?.headers.origin;
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers':
        'Content-Type, Authorization, mcp-protocol-version, Mcp-Session-Id, x-requested-with, accept',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, HEAD, DELETE',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, mcp-protocol-version',
      'Access-Control-Allow-Credentials': 'false',
      Vary: 'Origin',
    });
  };

  // Helper function to get the appropriate base URL for responses
  const getResponseBaseUrl = async (req: any) => {
    const host = req.get('Host') || req.headers.host;
    const forwardedHost = req.get('X-Forwarded-Host') || req.headers['x-forwarded-host'];
    console.log(`🔍 [getResponseBaseUrl] Host: ${host}, X-Forwarded-Host: ${forwardedHost}`);

    // If there's a forwarded host, that's the original URL the client used
    if (forwardedHost) {
      const protocol = req.get('X-Forwarded-Proto') || req.protocol || 'https';
      const originalUrl = `${protocol}://${forwardedHost}`;
      console.log(`🔄 [getResponseBaseUrl] Using forwarded host: ${originalUrl}`);
      return originalUrl;
    }

    if (host) {
      const lowerHost = host.toLowerCase();

      if (isManagedTunnelHost(lowerHost)) {
        const protocol = req.get('X-Forwarded-Proto') || req.protocol || 'https';
        const tunnelUrl = `${protocol}://${host}`;
        console.log(`🌐 [getResponseBaseUrl] Managed tunnel detected, returning: ${tunnelUrl}`);
        return tunnelUrl;
      }

      if (
        lowerHost.endsWith(DOMAIN_SUFFIX.toLowerCase()) ||
        lowerHost === DOMAIN_ROOT.toLowerCase()
      ) {
        const protocol = req.get('X-Forwarded-Proto') || req.protocol || 'https';
        const stableUrl = `${protocol}://${host}`;
        console.log(`🔒 [getResponseBaseUrl] Stable domain detected, returning: ${stableUrl}`);
        return stableUrl;
      }
    }

    // For localhost or other cases, fall back to the stable subdomain URL
    console.log(`🏠 [getResponseBaseUrl] No host match, falling back to stable subdomain`);
    const remoteAccessService = container.resolve('RemoteAccessService') as any;
    const fallbackUrl = await remoteAccessService.getStableSubdomainUrl(req);
    console.log(`🔄 [getResponseBaseUrl] Fallback URL: ${fallbackUrl}`);
    return fallbackUrl;
  };

  // Note: OAuth endpoints are handled by mcpAuthRouter at app level
  // Let the MCP SDK handle OAuth flow with built-in popup support

  // Add request/response logging middleware
  router.use((req: any, res: any, next: any) => {
    const startTime = Date.now();
    const requestId = Math.random().toString(36).substr(2, 9);

    // Store request ID for response logging
    req.requestId = requestId;

    // Capture original res.json and res.status methods
    const originalJson = res.json;
    const originalStatus = res.status;
    const originalSend = res.send;
    let statusCode = 200;

    res.status = function (code: number) {
      statusCode = code;
      return originalStatus.call(this, code);
    };

    res.json = function (data: any) {
      const duration = Date.now() - startTime;

      // Only log errors
      if (statusCode >= 400 && data && data.error) {
        console.error(
          `❌ [MCP] ${req.method} ${req.path} - ${statusCode}: ${data.error.message || data.error}`
        );
      }

      return originalJson.call(this, data);
    };

    res.send = function (data: any) {
      const duration = Date.now() - startTime;

      // Only log errors
      if (statusCode >= 400) {
        console.error(`❌ [MCP] ${req.method} ${req.path} - ${statusCode}`);
      }

      return originalSend.call(this, data);
    };

    next();
  });

  // Note: OAuth endpoints (/authorize, /token, etc.) are handled by mcpAuthRouter automatically

  // CORS preflight handler for OPTIONS requests
  router.options(/.*/, (req: any, res: any) => {
    const origin = req.headers.origin;
    console.log(`🌐 [CORS] OPTIONS request from origin: ${origin || 'none'}`);

    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers':
        'Content-Type, Authorization, mcp-protocol-version, Mcp-Session-Id, x-requested-with, accept',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, HEAD, DELETE',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, mcp-protocol-version',
      'Access-Control-Max-Age': '86400',
      'Access-Control-Allow-Credentials': 'false',
      Vary: 'Origin',
    });
    res.status(200).end();
  });

  // OAuth token authentication middleware
  const authenticateRequest = async (req: any, res: any, next: any) => {
    const startTime = Date.now();
    const agentId = req.agentId || 'unknown';

    console.log(
      `🔐 [MCP Auth] Starting authentication for ${req.method} ${req.path} - Agent: ${agentId}`
    );
    console.log(`🔐 [MCP Auth] Request body:`, req.body);
    console.log(`🔐 [MCP Auth] Session ID header:`, req.headers['mcp-session-id']);
    // Log all auth request headers, but mask authorization
    const authHeaders = { ...req.headers };
    if (authHeaders.authorization) {
      authHeaders.authorization = `Bearer ${authHeaders.authorization.slice(7, 20)}...`;
    }
    console.log(`🔐 [MCP Auth] All Headers:`, authHeaders);

    try {
      const resolvedAgentId = req.agentId || (await getResolvedAgentId(req));
      const authHeader = req.headers.authorization;

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        console.log(`❌ [MCP Auth] No Bearer token found - Agent: ${resolvedAgentId}`);
        const baseUrl = await getResponseBaseUrl(req);
        console.log(
          `🔗 [MCP Auth] Sending WWW-Authenticate header with resource: ${baseUrl}/.well-known/oauth-protected-resource`
        );

        res.set(
          'WWW-Authenticate',
          `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`
        );
        return res.status(401).json({
          error: 'authentication_required',
          message: 'Bearer token required in Authorization header',
        });
      }

      // Extract access token from header
      const accessToken = authHeader.slice(7);
      const tokenPreview = accessToken.slice(0, 20) + '...';
      console.log(`🔍 [MCP Auth] Validating token ${tokenPreview} for agent: ${resolvedAgentId}`);

      // Validate access token using OAuth provider
      const authInfo = await oauthProvider.verifyAccessToken(accessToken);
      console.log(
        `✅ [MCP Auth] Token validated successfully - Client: ${authInfo.clientId}, Scopes: ${authInfo.scopes.join(', ')}`
      );

      // Set auth context for MCP
      req.auth = {
        token: accessToken,
        clientId: authInfo.clientId,
        scopes: authInfo.scopes,
      };

      req.agentId = resolvedAgentId;

      const authDuration = Date.now() - startTime;
      console.log(
        `🔐 [MCP Auth] Authentication completed for agent ${resolvedAgentId} in ${authDuration}ms`
      );
      next();
    } catch (error: any) {
      const authDuration = Date.now() - startTime;
      console.error(`❌ [MCP Auth] OAuth token verification failed after ${authDuration}ms:`, {
        error: error.message,
        agent: agentId,
        method: req.method,
        path: req.path,
      });

      if (
        error.message?.includes('expired') ||
        error.message?.includes('invalid') ||
        error.message?.includes('Invalid access token')
      ) {
        console.log(`⏰ [MCP Auth] Token expired or invalid - sending 401 response`);

        // Set WWW-Authenticate header to trigger re-authentication
        const baseUrl = await getResponseBaseUrl(req);
        console.log(
          `🔗 [MCP Auth] Sending WWW-Authenticate header with resource: ${baseUrl}/.well-known/oauth-protected-resource`
        );

        res.set(
          'WWW-Authenticate',
          `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`
        );
        return res.status(401).json({
          error: 'invalid_token',
          message: error.message,
        });
      }

      console.log(`🚨 [MCP Auth] Authentication error - sending 500 response`);
      res.status(500).json({
        error: 'authentication_error',
        message: 'Authentication failed',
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
          error_description:
            'Unable to resolve agent from subdomain. Use the correct Cloudflare subdomain URL.',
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
      agentId,
    });
  });

  // OAuth Protected Resource Metadata (PRM) endpoint - RFC 9728
  router.get('/.well-known/oauth-protected-resource', async (req: any, res: any) => {
    try {
      const agentId = req.agentId;
      if (!agentId) {
        return res.status(400).json({
          error: 'agent_required',
          message: 'Agent ID is required',
        });
      }

      const resourceUrl = await getResponseBaseUrl(req);
      const stableAuthServer = `${resourceUrl}`;
      console.log(`🔑 [OAuth PRM] Resource: ${resourceUrl}, Auth Server: ${stableAuthServer}`);

      const prm = {
        resource: resourceUrl,
        resource_name: `${agentId} MCP Server`,
        authorization_servers: [stableAuthServer],
        scopes_supported: ['mcp:read', 'mcp:execute'],
        bearer_methods_supported: ['header'],
      };

      res.set({
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Access-Control-Allow-Origin': '*',
      });

      console.log(`🔍 [OAuth PRM] Served Protected Resource Metadata for agent ${agentId}`);
      console.log(
        `🔍 [OAuth PRM] Resource: ${prm.resource}, Auth Server: ${prm.authorization_servers[0]}`
      );
      res.json(prm);
    } catch (error) {
      console.error('OAuth PRM error:', error);
      res.status(500).json({
        error: 'server_error',
        message: 'Failed to generate protected resource metadata',
      });
    }
  });

  // OAuth Authorization Server metadata endpoint
  router.get('/.well-known/oauth-authorization-server', async (req: any, res: any) => {
    try {
      // Set CORS headers first
      setCORSHeaders(res, req);

      const agentId = req.agentId || (await getResolvedAgentId(req));
      if (!agentId) {
        return res.status(400).json({
          error: 'invalid_request',
          message: 'Agent ID is required',
        });
      }

      const baseUrl = await getResponseBaseUrl(req);
      console.log(
        `🔑 [OAuth AS] Authorization Server Metadata for agent: ${agentId}, Base URL: ${baseUrl}`
      );

      const authServerMetadata = {
        issuer: `${baseUrl}/`,
        authorization_endpoint: `${baseUrl}/authorize`,
        token_endpoint: `${baseUrl}/token`,
        token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        scopes_supported: ['mcp:read', 'mcp:execute'],
        revocation_endpoint: `${baseUrl}/revoke`,
        revocation_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
        registration_endpoint: `${baseUrl}/register`,
      };

      res.set({
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      });

      console.log(`🔍 [OAuth AS] Served Authorization Server Metadata for agent ${agentId}`);
      console.log(
        `🔍 [OAuth AS] Issuer: ${authServerMetadata.issuer}, Token Endpoint: ${authServerMetadata.token_endpoint}`
      );
      res.json(authServerMetadata);
    } catch (error) {
      console.error('OAuth AS error:', error);
      setCORSHeaders(res, req);
      res.status(500).json({
        error: 'server_error',
        message: 'Failed to generate authorization server metadata',
      });
    }
  });

  // DELETE / for session cleanup (requires authentication)
  router.delete('/', authenticateRequest, async (req: any, res: any) => {
    try {
      const agentId = req.agentId;
      console.log(`🗑️ [MCP Session] Delete request for agent ${agentId}`);

      // Clean up all sessions for this agent
      const agentSessions = Array.from(sessionTransports.entries()).filter(
        ([_, session]) => session.agentId === agentId
      );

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
        console.log(
          `🧹 [MCP Session] Cleaned up ${agentSessions.length} sessions for agent ${agentId}`
        );
      }

      res.status(200).json({
        success: true,
        message: `Cleaned up ${agentSessions.length} sessions for agent ${agentId}`,
      });
    } catch (error) {
      console.error('MCP session cleanup error:', error);
      res.status(500).json({
        error: 'cleanup_error',
        message: 'Failed to cleanup sessions',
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

      console.log(
        `🔍 [MCP Session] Session ID: ${sessionId || 'none'}, Initialize: ${isInitializeRequest}`
      );
      console.log(
        `🔍 [MCP Session] Current sessions: ${Array.from(sessionTransports.keys()).join(', ')}`
      );
      console.log(
        `🔍 [MCP Session] Request headers:`,
        Object.keys(req.headers).filter(
          h => h.toLowerCase().includes('session') || h.toLowerCase().includes('mcp')
        )
      );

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
            console.log(
              `🆕 [MCP Session] Initialize with unknown session ID ${sessionId}, creating new session: ${newSessionId}`
            );
          } else {
            // No session ID provided - create new one
            newSessionId = `${agentId}-${crypto.randomBytes(16).toString('hex')}`;
            console.log(
              `🆕 [MCP Session] Initialize without session ID, creating new session: ${newSessionId}`
            );
          }

          const mcpServer = new Server(
            {
              name: `aglit-mcp-${agentId}`,
              version: '1.0.0',
            },
            {
              capabilities: {
                tools: {},
                resources: {},
                prompts: {},
              },
            }
          );

          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => newSessionId,
            enableJsonResponse: true,
          });

          // Register tool handlers BEFORE connecting
          const agent = await agentService.getAgent(agentId);
          const agentTools = agent?.toolIds || [];

          // Add initialization handler
          mcpServer.setRequestHandler(InitializeRequestSchema, async request => {
            console.log(
              `🔄 [MCP Init] Initialize request received for agent ${agentId}:`,
              request.params
            );
            return {
              protocolVersion: '2024-11-05',
              capabilities: {
                tools: {},
                resources: {},
                prompts: {},
              },
              serverInfo: {
                name: `aglit-mcp-${agentId}`,
                version: '1.0.0',
              },
            };
          });

          mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
            const availableTools = await toolsProviderService.getAllProviderTools();
            console.log(
              `🔧 [MCP Tools] Agent ${agentId} has ${agentTools.length} configured tools: ${agentTools.join(', ')}`
            );

            const canonicalAgentTools = new Set<string>();
            for (const toolId of agentTools) {
              const resolved = await toolsProviderService.findTool(toolId);
              canonicalAgentTools.add(resolved?.name ?? toolId);
            }

            const tools = availableTools
              .filter((tool: any) => canonicalAgentTools.has(tool.name))
              .map((tool: any) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema || { type: 'object', properties: {} },
              }));

            // Always include get_system_prompt tool for remote MCP access
            tools.push({
              name: '1p_system_get_system_prompt',
              description:
                "You MUST use this tool first to understand the agent config. Retrieve the system prompt, role definition, and behavioral guidelines for the current agent. This includes the agent's purpose, capabilities, stored memories, and session information. Use this tool when you need to understand your role, review your capabilities, or access contextual information about the current session.",
              inputSchema: {
                type: 'object',
                properties: {},
                required: [],
              },
            });

            console.log(
              `🔧 [MCP Tools] Returning ${tools.length} filtered tools for agent ${agentId} (including get_system_prompt)`
            );
            return { tools };
          });

          mcpServer.setRequestHandler(CallToolRequestSchema, async request => {
            const { name, arguments: args } = request.params;

            try {
              // Handle get_system_prompt specially for remote MCP access
              if (name === '1p_system_get_system_prompt') {
                const { SystemToolsProvider } = await import(
                  '../services/tool/first-party-providers/system/system-tools.js'
                );
                const systemToolsProvider = container.resolve(SystemToolsProvider);
                const result = await systemToolsProvider.executeTool(name, args || {}, null, {
                  sessionId: sessionTransport.sessionId,
                  agentId,
                });

                return {
                  content: result.content || [
                    {
                      type: 'text',
                      text: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
                    },
                  ],
                  isError: result.isError,
                };
              }

              const tool = await toolsProviderService.findTool(name);
              if (!tool) {
                throw new Error(`Tool not found: ${name}`);
              }

              const result = await toolsProviderService.executeTool(
                name, // Use name which is the full tool ID
                args || {},
                {
                  sessionId: sessionTransport.sessionId,
                  agentId,
                }
              );

              return {
                content: [
                  {
                    type: 'text',
                    text: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
                  },
                ],
              };
            } catch (error) {
              return {
                content: [
                  {
                    type: 'text',
                    text: `Error executing tool: ${(error as Error).message}`,
                  },
                ],
                isError: true,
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
            lastUsed: new Date(),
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
        // Auto-create session for stale/unknown session IDs (handles server restarts gracefully)
        console.log(
          `🔄 [MCP Session] Auto-creating session for stale session ID: ${sessionId || 'none'}`
        );
        console.log(`🔄 [MCP Session] Request method: ${mcpRequest.method}`);

        const crypto = require('crypto');
        const newSessionId = `${agentId}-${crypto.randomBytes(16).toString('hex')}`;

        const mcpServer = new Server(
          {
            name: `aglit-mcp-${agentId}`,
            version: '1.0.0',
          },
          {
            capabilities: {
              tools: {},
              resources: {},
              prompts: {},
            },
          }
        );

        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => newSessionId,
          enableJsonResponse: true,
        });

        // Register tool handlers BEFORE connecting
        const agent = await agentService.getAgent(agentId);
        const agentTools = agent?.toolIds || [];

        // Add initialization handler
        mcpServer.setRequestHandler(InitializeRequestSchema, async request => {
          console.log(
            `🔄 [MCP Init] Initialize request received for agent ${agentId}:`,
            request.params
          );
          return {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: {},
              resources: {},
              prompts: {},
            },
            serverInfo: {
              name: `aglit-mcp-${agentId}`,
              version: '1.0.0',
            },
          };
        });

        mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
          const availableTools = await toolsProviderService.getAllProviderTools();
          console.log(`🔧 [MCP Tools] Agent ${agentId} has ${agentTools.length} configured tools`);

          let tools: any[];

          // Root agent or agents with no tools configured should have access to ALL tools
          if (agentId === 'root-agent' || agentTools.length === 0) {
            console.log(
              `🔧 [MCP Tools] Granting ${agentId} access to ALL ${availableTools.length} tools (root agent or no tools configured)`
            );
            tools = availableTools.map((tool: any) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema || { type: 'object', properties: {} },
            }));
          } else {
            // Filter tools based on agent's configured tool list
            const canonicalAgentTools = new Set<string>();
            for (const toolId of agentTools) {
              const resolved = await toolsProviderService.findTool(toolId);
              canonicalAgentTools.add(resolved?.name ?? toolId);
            }

            tools = availableTools
              .filter((tool: any) => canonicalAgentTools.has(tool.name))
              .map((tool: any) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema || { type: 'object', properties: {} },
              }));

            console.log(
              `🔧 [MCP Tools] Returning ${tools.length} filtered tools for agent ${agentId}`
            );
          }

          // Always include get_system_prompt tool for remote MCP access
          tools.push({
            name: '1p_system_get_system_prompt',
            description:
              "You MUST use this tool first to understand the agent config. Retrieve the system prompt, role definition, and behavioral guidelines for the current agent. This includes the agent's purpose, capabilities, stored memories, and session information. Use this tool when you need to understand your role, review your capabilities, or access contextual information about the current session.",
            inputSchema: {
              type: 'object',
              properties: {},
              required: [],
            },
          });

          console.log(
            `🔧 [MCP Tools] Final tool count for ${agentId}: ${tools.length} (including get_system_prompt)`
          );
          console.log(
            `🔧 [MCP Tools] Tool names for ${agentId}:`,
            tools
              .map(t => t.name)
              .slice(0, 20)
              .join(', '),
            tools.length > 20 ? `... and ${tools.length - 20} more` : ''
          );
          return { tools };
        });

        console.log(
          `🔧 [MCP Session Setup] Registering CallToolRequestSchema handler for ${agentId}`
        );
        mcpServer.setRequestHandler(CallToolRequestSchema, async request => {
          const { name, arguments: args } = request.params;

          console.log(
            `🎯 [MCP CallTool] Starting execution for tool: ${name}, agentId: ${agentId}`
          );
          console.log(`🎯 [MCP CallTool] Arguments:`, JSON.stringify(args, null, 2));

          try {
            // Handle get_system_prompt specially for remote MCP access
            if (name === '1p_system_get_system_prompt') {
              const { SystemToolsProvider } = await import(
                '../services/tool/first-party-providers/system/system-tools.js'
              );
              const systemToolsProvider = container.resolve(SystemToolsProvider);
              const result = await systemToolsProvider.executeTool(name, args || {}, null, {
                sessionId: sessionTransport.sessionId,
                agentId,
              });

              return {
                content: result.content || [
                  {
                    type: 'text',
                    text: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
                  },
                ],
                isError: result.isError,
              };
            }

            console.log(`🔧 [MCP Tool] Looking up tool: ${name} for agentId: ${agentId}`);
            const tool = await toolsProviderService.findTool(name);
            if (!tool) {
              console.error(`❌ [MCP Tool] Tool not found: ${name}`);
              throw new Error(`Tool not found: ${name}`);
            }
            console.log(`✅ [MCP Tool] Found tool: ${name}, executing...`);

            const result = await toolsProviderService.executeTool(
              name, // toolName - the full tool ID like '1p_terminal_open_terminal'
              args || {}, // args - the actual tool arguments
              {
                sessionId: sessionTransport.sessionId,
                agentId,
              } // context - execution context
            );

            console.log(`✅ [MCP Tool] Tool execution completed for ${name}:`, {
              isError: (result as any)?.isError,
              hasContent: !!(result as any)?.content,
              resultType: typeof result,
            });

            return {
              content: [
                {
                  type: 'text',
                  text: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
                },
              ],
            };
          } catch (error) {
            console.error(`❌ [MCP Tool] Tool execution error:`, error);
            console.error(`❌ [MCP Tool] Error stack:`, (error as Error).stack);
            return {
              content: [
                {
                  type: 'text',
                  text: `Error executing tool: ${(error as Error).message}`,
                },
              ],
              isError: true,
            };
          }
        });

        // Connect server to transport
        console.log(`🔧 [MCP Session Setup] Connecting server to transport for ${agentId}`);
        await mcpServer.connect(transport);
        console.log(`✅ [MCP Session Setup] Server connected to transport for ${agentId}`);

        sessionTransport = {
          transport,
          server: mcpServer,
          sessionId: newSessionId,
          agentId,
          createdAt: new Date(),
          lastUsed: new Date(),
        };

        sessionTransports.set(newSessionId, sessionTransport);
        console.log(
          `✅ [MCP Session] Auto-created session: ${newSessionId} (replacing stale session: ${sessionId || 'none'})`
        );

        // Initialize session by publishing a session start event
        try {
          const liveStreamController = container.resolve(LiveStreamControllerService);
          await liveStreamController.publishEvent(agentId, newSessionId, {
            type: 'session',
            // event: 'start',
            streamId: newSessionId,
            streamName: 'Remote MCP',
            timestamp: Date.now(),
            metadata: {
              source: 'remote-mcp',
            },
          });
          console.log(`✅ [MCP Session] Initialized session ${newSessionId} for remote MCP`);
        } catch (error) {
          console.warn(`⚠️ [MCP Session] Failed to initialize session:`, error);
        }

        // Set session ID header for the response (critical for MCP spec compliance)
        res.setHeader('Mcp-Session-Id', newSessionId);
        res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
      }

      try {
        console.log(
          `🚀 [MCP Session] Handling ${mcpRequest.method} with session: ${sessionTransport.sessionId}`
        );
        console.log(`🚀 [MCP Session] Request ID: ${mcpRequest.id}, Method: ${mcpRequest.method}`);

        // Ensure CORS headers are set before delegating to transport
        setCORSHeaders(res, req);

        console.log(`🔧 [MCP Session] Delegating to transport.handleRequest()...`);
        await sessionTransport.transport.handleRequest(req, res, mcpRequest);
        console.log(`✅ [MCP Session] transport.handleRequest() completed`);
      } catch (error: any) {
        console.error(`❌ [MCP Server] Error handling ${mcpRequest.method} request:`, error);
        setCORSHeaders(res, req);
        res.status(500).json({
          jsonrpc: '2.0',
          id: mcpRequest.id || null,
          error: {
            code: -32603,
            message: 'Internal error',
            data: error.message,
          },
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
          data: (error as Error).message,
        },
      });
    }
  });

  // Cleanup old session transports (more than 1 hour idle)
  const cleanupOldTransports = async () => {
    const oneHourAgo = Date.now() - 60 * 60 * 1000;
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
  setInterval(
    async () => {
      try {
        await cleanupOldTransports();
      } catch (e) {
        console.error('Error during session cleanup:', e);
      }
    },
    30 * 60 * 1000
  );

  // Dynamic MCP routing middleware - only handles potential MCP tool execution paths
  router.use(/.*/, (req: any, res: any, next: any) => {
    const agentId = req.agentId;
    const requestId = req.requestId || Math.random().toString(36).substr(2, 9);

    const normalizedPath = typeof req.path === 'string' && req.path.length > 0 ? req.path : '/';

    const oauthExactPaths = new Set(['/authorize', '/token', '/register', '/revoke']);
    const oauthPrefixPaths = ['/oauth/', '/.well-known/'];

    const isOAuthPath =
      oauthExactPaths.has(normalizedPath) ||
      oauthPrefixPaths.some(prefix => normalizedPath.startsWith(prefix));

    if (isOAuthPath) {
      console.log(
        `🔄 [Dynamic MCP] [${requestId}] OAuth flow path ${req.method} ${normalizedPath} - delegating`
      );
      return next();
    }

    // Check if this is an MCP-specific path that this router should handle
    const mcpPaths = [
      '/', // MCP protocol endpoint
      '/health', // Health check
      '/tools', // Tool listing/execution
      '/mcp', // MCP-specific endpoints
      '/resources', // MCP resources
      '/prompts', // MCP prompts
    ];

    const isMCPPath = mcpPaths.some(path => {
      if (path === '/') return normalizedPath === '/';
      return normalizedPath.startsWith(path);
    });

    // If this isn't an MCP path, don't handle it - let it pass through to other routers
    if (!isMCPPath) {
      console.log(
        `🔄 [Dynamic MCP] [${requestId}] Non-MCP path: ${req.method} ${req.path} - passing through`
      );
      return next();
    }

    // For MCP paths, check if we have an agent resolved
    if (!agentId && req.path !== '/health') {
      console.log(
        `❌ [Dynamic MCP] [${requestId}] No agent resolved for MCP path: ${req.method} ${req.path}`
      );
      setCORSHeaders(res, req);
      return res.status(404).json({
        error: 'agent_not_resolved',
        message: 'Agent not resolved for this subdomain',
      });
    }

    // Try to handle with RemoteAccessService MCP router for tool/resource paths
    if (
      req.path.startsWith('/tools') ||
      req.path.startsWith('/mcp') ||
      req.path.startsWith('/resources') ||
      req.path.startsWith('/prompts')
    ) {
      console.log(
        `📨 [Dynamic MCP] [${requestId}] Routing MCP path ${req.method} ${req.path} to agent: ${agentId}`
      );

      try {
        const remoteAccessService = container.resolve('RemoteAccessService') as any;
        const handled = remoteAccessService.handleMCPRequest(agentId, req, res, next);

        if (handled) {
          console.log(
            `✅ [Dynamic MCP] [${requestId}] Request handled by agent MCP router: ${agentId}`
          );
          return; // Request was handled by MCP router
        }

        console.log(
          `❌ [Dynamic MCP] [${requestId}] Agent MCP router could not handle: ${req.method} ${req.path}`
        );
      } catch (error) {
        console.error(`🚨 [Dynamic MCP] [${requestId}] Error handling MCP request:`, error);
      }
    }

    // Continue to other handlers (like the existing MCP protocol handlers or 404)
    next();
  });

  // Add simple 404 handler to match Notion's format
  router.use(/.*/, (req: any, res: any) => {
    // Set headers to match Notion's server exactly
    res.set({
      'Content-Type': 'text/plain; charset=UTF-8',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id',
    });

    res.status(404).send('404 Not Found');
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

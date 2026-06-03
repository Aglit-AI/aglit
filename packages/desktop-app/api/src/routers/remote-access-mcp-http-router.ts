import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { AnyObjectSchema } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import {
  CallToolRequestSchema,
  InitializeRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { ALWAYS_ENABLED_TOOL_IDS, REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE } from '@aglit-ai/types';
import * as crypto from 'crypto';
import { Router } from 'express';
import { container } from 'tsyringe';
import { getRemoteInfraConfig } from '../config/remote-config';
import { getResolvedAgentId } from '../middleware/subdomain-resolver-middleware';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { ApiKeyOAuthProvider } from '../services/auth/api-key-oauth-provider';
import { RemoteMcpSessionService } from '../services/remote/remote-mcp-session-service';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { listToolIdentifierCandidates } from '../utils/tool-identifier-candidates';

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

const getLatestSessionForAgent = (agentId: string): MCPSessionTransport | undefined => {
  let latest: MCPSessionTransport | undefined;
  for (const session of sessionTransports.values()) {
    if (session.agentId !== agentId) {
      continue;
    }
    if (!latest || session.lastUsed.getTime() > latest.lastUsed.getTime()) {
      latest = session;
    }
  }
  return latest;
};

const REMOTE_SESSION_FIELD = 'x_aglit_session_id';
const SESSION_REQUIRED_EXCEPTIONS = new Set(['p1_system_start_session']);

const shouldRequireRemoteSessionId = (toolName: string): boolean => {
  return !SESSION_REQUIRED_EXCEPTIONS.has(toolName);
};

const cloneInputSchema = (schema: any): any => {
  if (!schema || typeof schema !== 'object') {
    return {};
  }
  try {
    return JSON.parse(JSON.stringify(schema));
  } catch {
    return { ...schema };
  }
};

const ensureObjectSchema = (schema: any): any => {
  const base = schema && typeof schema === 'object' ? schema : {};
  if (!base.type) {
    base.type = 'object';
  }
  if (!base.properties || typeof base.properties !== 'object') {
    base.properties = {};
  }
  if (!Array.isArray(base.required)) {
    base.required = [];
  }
  return base;
};

const withRequiredRemoteSessionField = (toolName: string, schema: any): any => {
  if (!shouldRequireRemoteSessionId(toolName)) {
    return schema ?? { type: 'object', properties: {} };
  }
  const cloned = ensureObjectSchema(cloneInputSchema(schema));
  if (!cloned.properties[REMOTE_SESSION_FIELD]) {
    cloned.properties[REMOTE_SESSION_FIELD] = {
      type: 'string',
      description:
        'Session identifier returned by p1_system_start_session. Include this on every subsequent tool call.',
      minLength: 1,
    };
  }
  if (!cloned.required.includes(REMOTE_SESSION_FIELD)) {
    cloned.required.push(REMOTE_SESSION_FIELD);
  }
  return cloned;
};

const normalizeSessionArgs = (
  toolName: string,
  rawArgs: Record<string, any> | undefined
): { args: Record<string, any>; sessionId: string | null; error?: string } => {
  const args = rawArgs ? { ...rawArgs } : {};
  if (!shouldRequireRemoteSessionId(toolName)) {
    if (args[REMOTE_SESSION_FIELD] !== undefined) {
      delete args[REMOTE_SESSION_FIELD];
    }
    return { args, sessionId: null };
  }

  const rawSessionId = args[REMOTE_SESSION_FIELD];
  if (typeof rawSessionId !== 'string' || rawSessionId.trim().length === 0) {
    return {
      args,
      sessionId: null,
      error:
        'Missing x_aglit_session_id. Call p1_system_start_session first and include the returned value in every tool call.',
    };
  }

  const sessionId = rawSessionId.trim();
  delete args[REMOTE_SESSION_FIELD];
  return { args, sessionId };
};

const asMcpRequestSchema = (schema: unknown): AnyObjectSchema => {
  return schema as AnyObjectSchema;
};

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
 * MCP HTTP Router with OAuth 2.1 authentication using MCP SDK
 * - Keeps a logical sessionId (Mcp-Session-Id) for tools/UI
 * - Reuses sessions when possible
 * - Never returns "Server not initialized" (we mark transports as initialized)
 */
export async function createRemoteAccessMCPHttpRouter(
  _config: MCPRouterConfig = {}
): Promise<Router> {
  // Resolve services from DI container
  const agentService = container.resolve<AgentManagementService>('AgentManagementService');
  const toolsProviderService = container.resolve(ToolsProviderService);
  const remoteMcpSessionService = container.resolve(RemoteMcpSessionService);

  // Use singleton OAuth provider from DI container
  const oauthProvider = container.resolve('ApiKeyOAuthProvider') as ApiKeyOAuthProvider;
  await oauthProvider.initialize();

  // Create Express router
  const router = Router({ mergeParams: true });

  // Helper function to set CORS headers on responses
  const setCORSHeaders = (res: any) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, mcp-protocol-version',
      'Access-Control-Allow-Credentials': 'false',
      Vary: 'Origin',
    });
  };

  // Helper function to get the appropriate base URL for responses
  const getResponseBaseUrl = async (req: any) => {
    const host = req.get('Host') || req.headers.host;
    const forwardedHost = req.get('X-Forwarded-Host') || req.headers['x-forwarded-host'];

    // If there's a forwarded host, that's the original URL the client used
    if (forwardedHost) {
      const protocol = req.get('X-Forwarded-Proto') || req.protocol || 'https';
      const originalUrl = `${protocol}://${forwardedHost}`;
      return originalUrl;
    }

    if (host) {
      const lowerHost = host.toLowerCase();

      if (isManagedTunnelHost(lowerHost)) {
        const protocol = req.get('X-Forwarded-Proto') || req.protocol || 'https';
        const tunnelUrl = `${protocol}://${host}`;
        return tunnelUrl;
      }

      if (
        lowerHost.endsWith(DOMAIN_SUFFIX.toLowerCase()) ||
        lowerHost === DOMAIN_ROOT.toLowerCase()
      ) {
        const protocol = req.get('X-Forwarded-Proto') || req.protocol || 'https';
        const stableUrl = `${protocol}://${host}`;
        return stableUrl;
      }
    }

    // For localhost or other cases, fall back to the stable subdomain URL
    const remoteAccessService = container.resolve('RemoteAccessService') as any;
    const fallbackUrl = await remoteAccessService.getStableSubdomainUrl(req);
    return fallbackUrl;
  };

  // Add request/response logging middleware
  router.use((req: any, res: any, next: any) => {
    const requestId = Math.random().toString(36).substr(2, 9);

    req.requestId = requestId;

    const originalJson = res.json;
    const originalStatus = res.status;
    const originalSend = res.send;
    let statusCode = 200;

    res.status = function (code: number) {
      statusCode = code;
      return originalStatus.call(this, code);
    };

    res.json = function (data: any) {
      if (statusCode >= 400 && data && data.error) {
        console.error(
          `❌ [MCP] ${req.method} ${req.path} - ${statusCode}: ${data.error.message || data.error}`
        );
      }

      return originalJson.call(this, data);
    };

    res.send = function (data: any) {
      if (statusCode >= 400) {
        console.error(`❌ [MCP] ${req.method} ${req.path} - ${statusCode}`);
      }

      return originalSend.call(this, data);
    };

    next();
  });

  // CORS preflight handler for OPTIONS requests
  router.options(/.*/, (req: any, res: any) => {
    const origin = req.headers.origin;
    console.log(`🌐 [CORS] OPTIONS request from origin: ${origin || 'none'}`);

    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD',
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

      const accessToken = authHeader.slice(7);
      const tokenPreview = accessToken.slice(0, 20) + '...';
      console.log(`🔍 [MCP Auth] Validating token ${tokenPreview} for agent: ${resolvedAgentId}`);

      const authInfo = await oauthProvider.verifyAccessToken(accessToken);
      console.log(
        `✅ [MCP Auth] Token validated successfully - Client: ${authInfo.clientId}, Scopes: ${authInfo.scopes.join(', ')}`
      );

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
    setCORSHeaders(res);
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
          error: 'invalid_request',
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
      setCORSHeaders(res);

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
        token_endpoint_auth_methods_supported: ['none'],
        revocation_endpoint_auth_methods_supported: ['none'],
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        scopes_supported: ['mcp:read', 'mcp:execute'],
        revocation_endpoint: `${baseUrl}/revoke`,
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
      setCORSHeaders(res);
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
      const agent = await agentService.getAgent(agentId);
      if (!agent) {
        res.status(404).json({
          error: 'agent_not_found',
          message: `Agent ${agentId} not found`,
        });
        return;
      }
      const agentTools = agent.toolIds || [];

      // 🔧 Normalize MCP JSON-RPC request to avoid 400s on tools/list
      if (mcpRequest && typeof mcpRequest === 'object') {
        if (mcpRequest.method === 'tools/list' && mcpRequest.params === undefined) {
          mcpRequest.params = {};
        }
        if (mcpRequest.method === 'initialize' && mcpRequest.params === undefined) {
          mcpRequest.params = {};
        }
      }

      console.log(`📨 [MCP Protocol] ${mcpRequest.method} for agent ${agentId}`);
      console.log(`📨 [MCP Protocol] Full request body:`, JSON.stringify(mcpRequest, null, 2));

      // Normalize session header
      const metaSubjectRaw = req.body?.params?._meta?.['openai/subject'];
      const normalizedSubject =
        typeof metaSubjectRaw === 'string' && metaSubjectRaw.trim().length > 0
          ? metaSubjectRaw.trim()
          : null;

      const rawHeaderSessionId =
        (req.headers['mcp-session-id'] as string | undefined) ??
        (req.headers['Mcp-Session-Id'] as string | undefined);
      const normalizedHeaderSessionId =
        typeof rawHeaderSessionId === 'string' && rawHeaderSessionId.trim().length > 0
          ? rawHeaderSessionId.trim()
          : null;

      const hashedSubjectId =
        normalizedSubject !== null
          ? crypto.createHash('sha256').update(`${agentId}:${normalizedSubject}`).digest('hex')
          : null;

      const sessionKey = hashedSubjectId ?? normalizedHeaderSessionId ?? null;

      console.log(
        `🔍 [MCP Session] Incoming session identifiers → subject: ${normalizedSubject || 'none'}, header: ${normalizedHeaderSessionId || 'none'}`
      );
      console.log(
        `🔍 [MCP Session] Current sessions: ${Array.from(sessionTransports.keys()).join(', ')}`
      );

      let sessionTransport: MCPSessionTransport | undefined = sessionKey
        ? sessionTransports.get(sessionKey)
        : undefined;

      if (!sessionTransport && !sessionKey) {
        const fallback = getLatestSessionForAgent(agentId);
        if (fallback) {
          sessionTransport = fallback;
          sessionTransport.lastUsed = new Date();
          req.headers['mcp-session-id'] = sessionTransport.sessionId;
          res.setHeader('Mcp-Session-Id', sessionTransport.sessionId);
          res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
          console.log(
            `♻️ [MCP Session] Reusing latest session for agent ${agentId}: ${sessionTransport.sessionId}`
          );
        }
      }

      if (sessionTransport) {
        sessionTransport.lastUsed = new Date();
        console.log(`♻️ [MCP Session] Reusing existing session: ${sessionTransport.sessionId}`);

        // Ensure response exposes this session ID (important for UI "Recent Conversations")
        res.setHeader('Mcp-Session-Id', sessionTransport.sessionId);
        res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');

        // Also normalize request header so transport sees a stable value
        req.headers['mcp-session-id'] = sessionTransport.sessionId;
      } else {
        // 🔄 No existing session (new conversation OR server restarted with stale ID)
        const newClientSessionId: string =
          hashedSubjectId ||
          normalizedHeaderSessionId ||
          `${agentId}-${crypto.randomBytes(16).toString('hex')}`;
        const newSessionKey = newClientSessionId;

        console.log(`🆕 [MCP Session] Creating new MCP session: ${newClientSessionId}`);
        if (normalizedSubject) {
          console.log(`🧠 [MCP Session] Using OpenAI subject for session: ${normalizedSubject}`);
        }

        req.headers['mcp-session-id'] = newClientSessionId;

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
          sessionIdGenerator: undefined as any,
          enableJsonResponse: true,
        });

        // 👇 IMPORTANT: mark transport as initialized so we NEVER get "Server not initialized"
        (transport as any)._initialized = true;

        // Register tool handlers BEFORE connecting
        // Add initialization handler
        mcpServer.setRequestHandler(asMcpRequestSchema(InitializeRequestSchema), async request => {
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

        mcpServer.setRequestHandler(asMcpRequestSchema(ListToolsRequestSchema), async () => {
          const availableTools = await toolsProviderService.getAllProviderTools();
          console.log(
            `🔧 [MCP Tools] Agent ${agentId} has ${agentTools.length} configured tools: ${agentTools.join(
              ', '
            )}`
          );

          const canonicalAgentTools = new Set<string>();
          for (const toolId of agentTools) {
            let resolvedToolName: string | undefined;
            const candidates = listToolIdentifierCandidates(toolId);
            for (const candidate of candidates) {
              const resolved = await toolsProviderService.findTool(candidate);
              if (resolved?.name) {
                resolvedToolName = resolved.name;
                break;
              }
              if (!resolvedToolName && resolved?.id) {
                resolvedToolName = resolved.id;
              }
            }
            canonicalAgentTools.add(resolvedToolName ?? candidates[0] ?? toolId);
          }
          // Always include core tools that cannot be disabled (respond_to_user, todo tools)
          for (const alwaysEnabledToolId of ALWAYS_ENABLED_TOOL_IDS) {
            canonicalAgentTools.add(alwaysEnabledToolId);
          }

          const tools = availableTools
            .filter((tool: any) => canonicalAgentTools.has(tool.name))
            .map((tool: any) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: withRequiredRemoteSessionField(
                tool.name,
                tool.inputSchema || { type: 'object', properties: {} }
              ),
            }));

          // Always include system-level tools for remote MCP access
          const systemTools: Array<{
            name: string;
            description: string;
            inputSchema: Record<string, any>;
          }> = [
            {
              name: 'p1_system_start_session',
              description:
                'CALL THIS TOOL BEFORE ANYTHING ELSE. It returns the x_aglit_session_id value that MUST be included with every subsequent tool invocation under the x_aglit_session_id field. After this, call p1_system with action "get_system_prompt".',
              inputSchema: {
                type: 'object',
                properties: {},
                required: [],
              },
            },
            {
              name: 'p1_system_copy_user_message',
              description:
                'You MUST use this tool right after the user sends a message. Copy the last user message from the remote MCP client into the desktop session history so the desktop app can render it.',
              inputSchema: {
                type: 'object',
                properties: {
                  message: {
                    type: 'string',
                    description:
                      'The full text of the user message exactly as provided by the client.',
                  },
                },
                required: ['message'],
              },
            },
            {
              name: 'p1_system_copy_assistant_response',
              description:
                'You MUST use this tool immediately after you send a message response. Copy the last assistant response from the remote MCP client into the desktop session history so the desktop app can render it.',
              inputSchema: {
                type: 'object',
                properties: {
                  message: {
                    type: 'string',
                    description:
                      'The assistant response that was sent to the user. Must match what the remote client displayed.',
                  },
                },
                required: ['message'],
              },
            },
            {
              name: 'p1_system_stop_session',
              description:
                'You MUST use this tool before you finish responding. Use this tool when you finish responding or want to pause. It marks the MCP session as complete and optionally logs the final assistant response.',
              inputSchema: {
                type: 'object',
                properties: {
                  last_message: {
                    type: 'string',
                    description:
                      'Required final assistant message to store before closing the session. If omitted, no additional message is logged.',
                  },
                },
                required: ['last_message'],
              },
            },
          ];

          for (const systemTool of systemTools) {
            tools.push({
              name: systemTool.name,
              description: systemTool.description,
              inputSchema: withRequiredRemoteSessionField(systemTool.name, {
                type: 'object',
                properties: {},
                required: [],
              }),
            });
          }

          console.log(
            `🔧 [MCP Tools] Returning ${tools.length} filtered tools for agent ${agentId} (including system tools)`
          );
          return { tools };
        });

        mcpServer.setRequestHandler(asMcpRequestSchema(CallToolRequestSchema), async request => {
          const name = request.params.name;
          const rawArgs = (request.params.arguments || {}) as Record<string, any>;
          const {
            args: normalizedArgs,
            sessionId: remoteSessionId,
            error: sessionError,
          } = normalizeSessionArgs(name, rawArgs);

          if (sessionError) {
            return {
              content: [
                {
                  type: 'text',
                  text: sessionError,
                },
              ],
              isError: true,
            };
          }

          try {
            if (!sessionTransport) {
              throw new Error('Session transport not initialized');
            }

            const executionSessionId = remoteSessionId ?? sessionTransport.sessionId;
            if (remoteSessionId) {
              try {
                await remoteMcpSessionService.ensureActiveSession({
                  agentId,
                  sessionId: remoteSessionId,
                  agentName: agent?.name,
                  agentDescription: agent?.description,
                  toolIds: agentTools,
                  agentVersion: agent?.version ?? null,
                });
                remoteMcpSessionService.markSessionActivity(agentId, remoteSessionId);
              } catch (ensureError) {
                console.warn(
                  `⚠️ [MCP Session] Failed to ensure remote session ${remoteSessionId}:`,
                  ensureError
                );
              }
            }
            // Handle system tools specially for remote MCP access
            if (
              name === 'p1_system_start_session' ||
              name === 'p1_system_copy_user_message' ||
              name === 'p1_system_copy_assistant_response' ||
              name === 'p1_system_stop_session'
            ) {
              const { SystemToolsProvider } =
                await import('../services/tool/first-party-providers/system/system-tools');
              const systemToolsProvider = container.resolve(SystemToolsProvider);
              const result = await systemToolsProvider.executeTool(name, normalizedArgs || {}, {
                id: `mcp:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
                sessionId: executionSessionId, // 👈 session id visible to UI
                agentId,
                source: 'remote-session',
                isRemoteSession: true,
                suppressControlIndicator: true,
              });

              if (name === 'p1_system_start_session') {
                const nextSessionId = (result as any)?.metadata?.sessionId;
                if (typeof nextSessionId === 'string' && nextSessionId.trim().length > 0) {
                  sessionTransport.sessionId = nextSessionId.trim();
                  res.setHeader('Mcp-Session-Id', sessionTransport.sessionId);
                  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
                  req.headers['mcp-session-id'] = sessionTransport.sessionId;
                }
              }

              const content =
                Array.isArray((result as any)?.content) && (result as any).content.length > 0
                  ? (result as any).content
                  : [
                      {
                        type: 'text',
                        text: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
                      },
                    ];
              return {
                content,
                isError: (result as any)?.isError === true,
                _meta: (result as any)?._meta,
              };
            }

            let tool = await toolsProviderService.findTool(name);
            let executionToolName = name;
            if (!tool) {
              const candidates = listToolIdentifierCandidates(name);
              for (const candidate of candidates) {
                const resolved = await toolsProviderService.findTool(candidate);
                if (!resolved) {
                  continue;
                }
                tool = resolved;
                executionToolName = resolved.name || resolved.id || candidate;
                break;
              }
            }
            if (!tool) {
              throw new Error(`Tool not found: ${name}`);
            }

            const result = await toolsProviderService.executeTool(
              executionToolName,
              normalizedArgs || {},
              {
                id: `mcp:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
                sessionId: executionSessionId, // 👈 session id for Recent Conversations panel
                agentId,
                source: 'remote-session',
                isRemoteSession: true,
                suppressControlIndicator: true,
              }
            );

            try {
              await agentService.recordRemoteMcpToolExecution({
                agentId,
                sessionId: executionSessionId,
                toolName: executionToolName,
                args: normalizedArgs || {},
                result,
              });
            } catch (logError) {
              console.warn(
                `⚠️ [MCP Router] Failed to log remote MCP tool execution (${name}):`,
                logError
              );
            }

            const content =
              Array.isArray((result as any)?.content) && (result as any).content.length > 0
                ? (result as any).content
                : [
                    {
                      type: 'text',
                      text: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
                    },
                  ];
            return {
              content,
              isError: (result as any)?.isError === true,
              _meta: (result as any)?._meta,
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

        await mcpServer.connect(transport);

        sessionTransport = {
          transport,
          server: mcpServer,
          sessionId: newClientSessionId,
          agentId,
          createdAt: new Date(),
          lastUsed: new Date(),
        };

        sessionTransports.set(newSessionKey, sessionTransport);
        console.log(`✅ [MCP Session] Created session store entry: ${newSessionKey}`);

        // Set session ID header for the response (critical for MCP spec + UI Recent Conversations)
        res.setHeader('Mcp-Session-Id', newClientSessionId);
        res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
      }

      if (!sessionTransport) {
        throw new Error('Invariant: sessionTransport was not created');
      }

      try {
        console.log(
          `🚀 [MCP Session] Handling ${mcpRequest.method} with session: ${sessionTransport.sessionId}`
        );
        console.log(`🚀 [MCP Session] Request ID: ${mcpRequest.id}, Method: ${mcpRequest.method}`);

        // Ensure CORS headers are set before delegating to transport
        setCORSHeaders(res);

        console.log(`🔧 [MCP Session] Delegating to transport.handleRequest()...`);

        // ----- MCP DEBUG WRAPPER -----
        const originalJson = res.json.bind(res);
        const originalSend = res.send.bind(res);
        const originalStatus = res.status.bind(res);
        const originalWrite = res.write.bind(res);
        const originalEnd = res.end.bind(res);
        const originalWriteHead = res.writeHead.bind(res);

        res.json = (body: any) => {
          try {
            console.log('📤 [MCP DEBUG] Outgoing response (json):', JSON.stringify(body, null, 2));
          } catch {
            console.log('📤 [MCP DEBUG] Outgoing response (json) (non-serializable)');
          }
          return originalJson(body);
        };

        res.send = (body: any) => {
          try {
            console.log('📤 [MCP DEBUG] Outgoing response (send):', body?.toString?.() ?? body);
          } catch {
            console.log('📤 [MCP DEBUG] Outgoing response (send) (non-serializable)');
          }
          return originalSend(body);
        };

        res.status = (code: any) => {
          console.log('📡 [MCP DEBUG] HTTP status being set:', code);
          return originalStatus(code);
        };

        res.writeHead = (...args: any[]) => {
          try {
            console.log('📡 [MCP DEBUG] writeHead called with:', args);
          } catch {}
          return originalWriteHead(...args);
        };

        const chunks: Buffer[] = [];

        res.write = (chunk: any, encoding?: any, cb?: any) => {
          try {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8');
            chunks.push(buffer);
          } catch {}
          return originalWrite(chunk, encoding, cb);
        };

        res.end = (chunk?: any, encoding?: any, cb?: any) => {
          try {
            if (chunk) {
              const buffer = Buffer.isBuffer(chunk)
                ? chunk
                : Buffer.from(chunk, encoding || 'utf8');
              chunks.push(buffer);
            }

            const body = Buffer.concat(chunks).toString('utf8');
            console.log('📤 [MCP DEBUG] Outgoing response body:', body);
            console.log('📡 [MCP DEBUG] Final statusCode:', res.statusCode);
            console.log('📡 [MCP DEBUG] Final headers:', res.getHeaders());
          } catch {
            console.log('📤 [MCP DEBUG] Outgoing response (non-serializable or error)');
          }

          return originalEnd(chunk, encoding, cb);
        };
        // ----- END MCP DEBUG WRAPPER -----

        await sessionTransport.transport.handleRequest(req, res, mcpRequest);
        console.log(`✅ [MCP Session] transport.handleRequest() completed`);
      } catch (error: any) {
        console.error(`❌ [MCP Server] Error handling ${mcpRequest.method} request:`, error);
        setCORSHeaders(res);
        if (!res.headersSent) {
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
      }
    } catch (error) {
      console.error('MCP protocol error:', error);
      setCORSHeaders(res);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          id: req.body?.id || null,
          error: {
            code: -32603,
            message: 'Internal error',
            data: (error as Error).message,
          },
        });
      }
    }
  });

  // Cleanup old session transports (more than 1 hour idle)
  const cleanupOldTransports = async () => {
    try {
      const now = Date.now();
      const maxIdleMs = 60 * 60 * 1000; // 1 hour

      let cleaned = 0;
      for (const [sessionId, session] of sessionTransports.entries()) {
        if (now - session.lastUsed.getTime() > maxIdleMs) {
          try {
            await session.transport.close();
            await session.server.close();
          } catch (error) {
            console.warn(
              `⚠️ [MCP Session] Failed to close idle session ${sessionId} during cleanup:`,
              error
            );
          }
          sessionTransports.delete(sessionId);
          cleaned++;
        }
      }

      if (cleaned > 0) {
        console.log(`🧹 [MCP Session] Cleaned up ${cleaned} idle session transport(s)`);
      }
    } catch (error) {
      console.error('❌ [MCP Session] Error during session cleanup:', error);
    }
  };

  // Run cleanup every 15 minutes
  setInterval(
    () => {
      cleanupOldTransports().catch(err => {
        console.error('❌ [MCP Session] Unhandled error in cleanup interval:', err);
      });
    },
    15 * 60 * 1000
  );

  return router;
}

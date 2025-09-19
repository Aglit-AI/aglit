import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  LATEST_PROTOCOL_VERSION,
  ServerCapabilities,
  isInitializeRequest,
} from '@modelcontextprotocol/sdk/types.js';
import { Request, Response, Router } from 'express';
import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import * as crypto from 'crypto';

import { ChatService } from '../services/chat-service';
import { StorageManager } from '../services/storage-manager';
import { OAuthManager } from '../tools/auth/oauth-manager';
import { AgentBuilderProvider } from '../tools/providers/agent-builder/agent-builder-provider';
import { ClaudeCodeToolProvider } from '../tools/providers/anthropic/claude-code-tool';
import { BrowserProvider } from '../tools/providers/browser/browser-provider';
import { GitHubProvider } from '../tools/providers/github/github-provider';
import { GoogleAuthProvider } from '../tools/providers/google/google-auth';
import { googleDriveListTool } from '../tools/providers/google/google-drive-list';
import { googleDriveReadTool } from '../tools/providers/google/google-drive-read';
import { gmailListTool } from '../tools/providers/google/google-gmail-list';
import { gmailSendTool } from '../tools/providers/google/google-gmail-send';
import { SystemToolsProvider3P } from '../tools/providers/system/system-tools-3p';
import { TerminalProvider } from '../tools/providers/terminal/terminal-provider';
import { ToolRegistry } from '../tools/tool-registry';
import { AgentManagementService } from '../services/agent-management-service';
import { UserToolsService } from '../services/user-tools-service';
import { createSubdomainResolver, getResolvedAgentId, SubdomainRequest } from '../middleware/subdomain-resolver';
import { DynamicClientRegistry, ClientRegistrationRequest } from '../services/dynamic-client-registry';
import { RemoteAccessService } from '../services/remote-access-service';
import { OAuthCredentialService } from '../services/oauth-credential-service';

// Generate OAuth completion page with app-consistent styling
function generateOAuthCompletePage(provider: string, success: boolean, error?: string): string {
  const providerName = provider.charAt(0).toUpperCase() + provider.slice(1);
  const title = success ? 'Authentication Successful' : 'Authentication Failed';
  const statusIcon = success
    ? '<svg class="w-16 h-16 text-green-500 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"></path></svg>'
    : '<svg class="w-16 h-16 text-red-500 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>';

  const message = success
    ? `You have successfully connected your ${providerName} account. You can now close this window and return to the application.`
    : `Failed to connect your ${providerName} account. ${error || 'Please try again.'}`;

  const bgColor = success ? 'bg-green-50' : 'bg-red-50';
  const borderColor = success ? 'border-green-200' : 'border-red-200';
  const textColor = success ? 'text-green-800' : 'text-red-800';
  const buttonColor = success ? 'bg-green-600 hover:bg-green-700' : 'bg-red-600 hover:bg-red-700';

  return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${title} - Aglit AI</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <script>
        tailwind.config = {
            theme: {
                extend: {
                    colors: {
                        'warm': {
                            25: '#fefdfb',
                            50: '#fdf7f0',
                            100: '#faeee1',
                            200: '#f4dac3',
                            300: '#ebc094',
                            400: '#dfa071',
                            500: '#d08854',
                            600: '#c27948',
                            700: '#a1603e',
                            800: '#825038',
                            900: '#6b4330'
                        }
                    }
                }
            }
        }
    </script>
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
        body { font-family: 'Inter', sans-serif; }

        .fade-in {
            animation: fadeIn 0.5s ease-in;
        }

        @keyframes fadeIn {
            from '{ opacity: 0'; transform: translateY(20px)'; }
            to { opacity: 1; transform: translateY(0); }
        }

        .pulse-once {
            animation: pulseOnce 0.6s ease-in-out;
        }

        @keyframes pulseOnce {
            0%, 100% { transform: scale(1); }
            50% { transform: scale(1.05); }
        }
    </style>
</head>
<body class="min-h-screen bg-warm-25 flex items-center justify-center p-4">
    <div class="max-w-md w-full">
        <div class="bg-white rounded-xl shadow-lg border border-warm-200 overflow-hidden fade-in">
            <!-- Header -->
            <div class="bg-warm-50 px-6 py-4 border-b border-warm-200">
                <div class="flex items-center space-x-3">
                    <div class="w-8 h-8 bg-warm-600 rounded-lg flex items-center justify-center">
                        <svg class="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-4m-5 0H3m2 0h-2m8-14v12"></path>
                        </svg>
                    </div>
                    <div>
                        <h1 class="text-lg font-semibold text-warm-900">Aglit AI</h1>
                        <p class="text-sm text-warm-600">${providerName} Authentication</p>
                    </div>
                </div>
            </div>

            <!-- Content -->
            <div class="p-6 text-center">
                <div class="pulse-once">
                    ${statusIcon}
                </div>

                <h2 class="text-xl font-semibold ${textColor} mb-3">${title}</h2>
                <p class="text-warm-700 mb-6 leading-relaxed">${message}</p>

                <div class="space-y-3">
                    <button onclick="window.close()" class="w-full ${buttonColor} text-white px-4 py-3 rounded-lg font-medium transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-opacity-50">
                        Close Window
                    </button>
                    ${!success
      ? `
                    <button onclick="window.history.back()" class="w-full bg-warm-100 hover:bg-warm-200 text-warm-800 px-4 py-3 rounded-lg font-medium transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-warm-500 focus:ring-offset-2 focus:ring-opacity-50">
                        Try Again
                    </button>
                    `
      : ''
    }
                </div>
            </div>

            <!-- Footer -->
            <div class="bg-warm-50 px-6 py-3 border-t border-warm-200">
                <p class="text-xs text-warm-500 text-center">
                    ${success ? 'Return to Aglit AI to continue.' : 'If you continue to have issues, please contact support.'}
                </p>
            </div>
        </div>
    </div>

    <script>
        // Auto-close after 5 seconds on success
        ${success
      ? `
        let countdown = 5;
        const button = document.querySelector('button');
        const originalText = button.textContent;

        function updateCountdown() {
            button.textContent = \`Close Window (\${countdown}s)\`;
            countdown--;

            if (countdown < 0) {
                window.close();
            } else {
                setTimeout(updateCountdown, 1000);
            }
        }

        setTimeout(() => {
            updateCountdown();
        }, 2000);
        `
      : ''
    }

        // Handle keyboard shortcuts
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape' || e.key === 'Enter') {
                window.close();
            }
        });
    </script>
</body>
</html>`;
}

export interface MCPRouterConfig {
  google?: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  };
  chatService?: ChatService;
  enableToolExecution?: boolean; // Enable tool execution for MCP mode
}

export interface MCPRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
  mcpServer: Server;
}

// Session storage for MCP transports
interface MCPSession {
  transport: StreamableHTTPServerTransport;
  mcpServer: McpServer;
  agentId: string;
  version?: string;
  createdAt: Date;
}

// OAuth-related interfaces
interface AuthorizationCode {
  code: string;
  agentId: string;
  clientId: string;
  userEmail?: string; // Store user email for access token
  redirectUri?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  resource?: string; // RFC 8707 Resource Indicators
  scope?: string;
  expiresAt: Date;
}

interface AccessToken {
  token: string;
  agentId: string;
  clientId: string;
  userEmail?: string;
  resource?: string; // RFC 8707 Resource Indicators
  scope?: string;
  audience?: string[]; // Token audience for validation
  expiresAt: Date;
}

// In-memory stores for OAuth (consider Redis for production)
const authorizationCodes = new Map<string, AuthorizationCode>();
const accessTokens = new Map<string, AccessToken>();

/**
 * Generate HTML for the OAuth authorization page
 */
function generateAuthorizationPage(params: {
  agentId: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource?: string; // RFC 8707 Resource Indicators
}): string {
  return `
<!DOCTYPE html>
<html>
<head>
    <title>Authorize Access to ${params.agentId}</title>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 0; padding: 20px; background: #f5f5f5; }
        .container { max-width: 500px; margin: 0 auto; background: white; padding: 30px; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
        h1 { color: #333; margin-bottom: 20px; }
        .agent-info { background: #f8f9fa; padding: 15px; border-radius: 4px; margin-bottom: 20px; }
        .scope-list { list-style: none; padding: 0; }
        .scope-list li { padding: 5px 0; }
        .scope-list li:before { content: "✓ "; color: #28a745; font-weight: bold; }
        .form-group { margin-bottom: 15px; }
        label { display: block; margin-bottom: 5px; font-weight: 500; }
        input[type="email"] { width: 100%; padding: 8px; border: 1px solid #ddd; border-radius: 4px; font-size: 14px; }
        .button-group { display: flex; gap: 10px; margin-top: 20px; }
        .btn { padding: 10px 20px; border: none; border-radius: 4px; cursor: pointer; font-size: 14px; }
        .btn-primary { background: #007bff; color: white; }
        .btn-secondary { background: #6c757d; color: white; }
        .btn:hover { opacity: 0.9; }
        .warning { color: #dc3545; font-size: 12px; margin-top: 5px; }
    </style>
</head>
<body>
    <div class="container">
        <h1>🔐 Authorization Request</h1>

        <div class="agent-info">
            <strong>Agent:</strong> ${params.agentId}<br>
            <strong>Client:</strong> ${params.clientId}<br>
            <strong>Redirect:</strong> ${params.redirectUri}
        </div>

        <p>This application is requesting access to your <strong>${params.agentId}</strong> agent with the following permissions:</p>

        <ul class="scope-list">
            <li>Read available tools and resources</li>
            <li>Execute tools on your behalf</li>
        </ul>

        <form method="POST" action="/oauth/authorize">
            <input type="hidden" name="client_id" value="${params.clientId}">
            <input type="hidden" name="redirect_uri" value="${params.redirectUri}">
            <input type="hidden" name="scope" value="${params.scope}">
            <input type="hidden" name="state" value="${params.state}">
            <input type="hidden" name="code_challenge" value="${params.codeChallenge}">
            <input type="hidden" name="code_challenge_method" value="${params.codeChallengeMethod}">
            ${params.resource ? `<input type="hidden" name="resource" value="${params.resource}">` : ''}

            <div class="form-group">
                <label for="user_email">Your Email Address:</label>
                <input type="email" id="user_email" name="user_email" required
                       placeholder="Enter your email to verify access">
                <div class="warning">Only authorized email addresses can access this agent.</div>
            </div>

            <div class="button-group">
                <button type="submit" name="decision" value="allow" class="btn btn-primary">
                    ✅ Allow Access
                </button>
                <button type="submit" name="decision" value="deny" class="btn btn-secondary">
                    ❌ Deny Access
                </button>
            </div>
        </form>
    </div>
</body>
</html>
  `;
}

/**
 * Clean up expired authorization codes and access tokens
 */
function cleanupExpiredCodes(): void {
  const now = new Date();

  for (const [code, data] of authorizationCodes.entries()) {
    if (data.expiresAt < now) {
      authorizationCodes.delete(code);
    }
  }

  for (const [token, data] of accessTokens.entries()) {
    if (data.expiresAt < now) {
      accessTokens.delete(token);
    }
  }
}

export async function createMCPHttpRouter(config: MCPRouterConfig) {
  const router = Router({ mergeParams: true });

  // Add subdomain resolution middleware for multi-tenant routing
  router.use(createSubdomainResolver({
    allowLocalhost: true
    // No fallback - force proper subdomain resolution
  }));

  // Note: JSON body parsing is handled by the main Express app

  const SERVER_INFO = {
    name: 'aglit-ai-mcp',
    version: '1.0.0',
    description: 'MCP Server for Aglit AI with Google and Microsoft integrations',
  } as const;

  const HTTP_CAPABILITIES: ServerCapabilities = {
    tools: {
      listChanged: true,
    },
  };

  /**
   * Validate request origin for external requests
   * Checks Cloudflare headers and registered tunnel URLs
   */
  function validateRequestOrigin(req: any, agentId: string): { valid: boolean; reason: string } {
    try {
      // Get domain configuration from environment variables
      const allowedDomain = process.env.CLOUDFLARE_DOMAIN || process.env.AGLIT_DOMAIN || 'aglit.ai';
      const allowDevTunnels = process.env.ALLOW_DEV_TUNNELS !== 'false'; // Default true for development

      // Check for Cloudflare headers that indicate request came through Cloudflare
      const cfRay = req.headers['cf-ray'];
      const cfConnectingIp = req.headers['cf-connecting-ip'];
      const cfIpCountry = req.headers['cf-ipcountry'];

      // If request has Cloudflare headers, it came through Cloudflare infrastructure
      if (cfRay || cfConnectingIp || cfIpCountry) {
        console.log(`✅ [Origin Validation] Request has Cloudflare headers (CF-Ray: ${cfRay || 'none'})`);
        return { valid: true, reason: 'Valid Cloudflare tunnel request' };
      }

      // Check if the request hostname matches expected subdomain pattern for configured domain
      const hostname = req.hostname || req.headers.host;
      if (hostname && hostname.endsWith(`.${allowedDomain}`)) {
        const subdomain = hostname.split('.')[0];
        if (/^[a-f0-9]{40}$/i.test(subdomain)) {
          console.log(`✅ [Origin Validation] Request from valid ${allowedDomain} subdomain: ${hostname}`);
          return { valid: true, reason: `Valid ${allowedDomain} subdomain` };
        }
      }

      // For development/testing, allow requests from development tunnels if enabled
      if (allowDevTunnels && hostname && hostname.includes('trycloudflare.com')) {
        console.log(`✅ [Origin Validation] Request from development tunnel: ${hostname}`);
        return { valid: true, reason: 'Valid development tunnel' };
      }

      // Check for additional allowed domains from environment
      const additionalDomains = process.env.ALLOWED_TUNNEL_DOMAINS?.split(',') || [];
      for (const domain of additionalDomains) {
        if (hostname && hostname.endsWith(`.${domain.trim()}`)) {
          console.log(`✅ [Origin Validation] Request from allowed domain: ${hostname}`);
          return { valid: true, reason: `Valid allowed domain: ${domain}` };
        }
      }

      // Reject requests that don't have proper origin indicators
      console.log(`❌ [Origin Validation] Invalid origin - hostname: ${hostname}, CF-Ray: ${cfRay || 'none'}, allowed domain: ${allowedDomain}`);
      return {
        valid: false,
        reason: `Request must come from a registered tunnel on ${allowedDomain} or have valid Cloudflare headers. Direct access not allowed.`
      };

    } catch (error) {
      console.error(`❌ [Origin Validation] Error validating origin:`, error);
      return {
        valid: false,
        reason: 'Origin validation failed due to internal error'
      };
    }
  }

  // Router-level middleware to capture agentId and version (supports both subdomain and URL patterns)
  router.use(async (req: any, res: any, next: any) => {
    try {
      // Try to use subdomain-resolved agent (will throw error if not resolved)
      const resolvedAgentId = getResolvedAgentId(req as SubdomainRequest);

      if (resolvedAgentId) {
        req.agentId = resolvedAgentId;
        req.agentVersion = 'latest'; // Subdomain routing defaults to latest version
        console.log(`🔍 [MCP Middleware] Using subdomain-resolved agent: ${req.agentId}`);

        // Check if this is an external request (not localhost) and verify publication status
        const isExternalRequest = !req.hostname.includes('localhost') &&
                                  !req.hostname.includes('127.0.0.1') &&
                                  !req.hostname.includes('0.0.0.0');

        if (isExternalRequest) {
          console.log(`🔒 [MCP Middleware] External request detected for agent: ${req.agentId}`);

          // Validate request origin for external requests
          const originValidation = validateRequestOrigin(req, resolvedAgentId);
          if (!originValidation.valid) {
            console.log(`❌ [MCP Middleware] Origin validation failed: ${originValidation.reason}`);
            return res.status(403).json({
              error: 'Invalid request origin',
              message: originValidation.reason,
              agentId: resolvedAgentId,
              timestamp: new Date().toISOString()
            });
          }

          try {
            const remoteAccessService = container.resolve(RemoteAccessService);

            if (!remoteAccessService.isRemoteAccessEnabled(resolvedAgentId)) {
              console.log(`❌ [MCP Middleware] Agent ${resolvedAgentId} not published for external access`);
              return res.status(403).json({
                error: 'Agent not published',
                message: 'This agent is not available for external access. Only published agents can be accessed via external URLs.',
                agentId: resolvedAgentId,
                published: false,
                timestamp: new Date().toISOString()
              });
            }

            console.log(`✅ [MCP Middleware] Agent ${resolvedAgentId} is published and accessible externally`);
          } catch (agentCheckError) {
            console.error(`❌ [MCP Middleware] Error checking agent publication status:`, agentCheckError);
            return res.status(500).json({
              error: 'Agent verification failed',
              message: 'Could not verify agent publication status',
              agentId: resolvedAgentId,
              timestamp: new Date().toISOString()
            });
          }
        } else {
          console.log(`🔓 [MCP Middleware] Local request detected, allowing access to agent: ${req.agentId}`);
        }
      } else {
        // Fallback to URL pattern matching for backward compatibility
        const urlPath = req.originalUrl || req.url;

        // Check for versioned URL pattern: /agent-id/versions/version-id/mcp
        const versionedMatches = urlPath.match(/\/([^\/]+)\/versions\/([^\/]+)\/mcp/);
        if (versionedMatches) {
          req.agentId = versionedMatches[1];
          req.agentVersion = versionedMatches[2];
          console.log(`🔍 [MCP Middleware] Captured versioned route - Agent: ${req.agentId}, Version: ${req.agentVersion}`);
        } else {
          // Legacy URL pattern: /agent-id/mcp
          const legacyMatches = urlPath.match(/\/([^\/]+)\/mcp/);
          if (legacyMatches) {
            req.agentId = legacyMatches[1];
            req.agentVersion = req.agentVersion || 'latest';
            console.log(`🔍 [MCP Middleware] Captured legacy route - Agent: ${req.agentId}, Version: ${req.agentVersion}`);
          }
        }
      }
      next();
    } catch (error) {
      console.error('❌ [MCP Middleware] Unexpected error:', error);
      next(); // Continue processing even if middleware fails
    }
  });

  const sendRootStatus = (req: Request, res: Response) => {
    const agentId = (req as any).agentId || req.params.agentId;
    const version = (req as any).agentVersion || 'latest';

    if (!agentId) {
      return res.status(404).json({
        error: 'Agent not found',
        message: 'No agent could be resolved for this request. Ensure you are accessing a valid agent subdomain.',
        timestamp: new Date().toISOString()
      });
    }

    res.json({
      status: 'ok',
      message: 'Aglit AI MCP endpoint ready',
      agentId,
      version,
      endpoints: {
        health: `${req.baseUrl}/health`,
        tools: `${req.baseUrl}/tools`,
        versions: `${req.baseUrl}/versions`
      },
      timestamp: new Date().toISOString()
    });
  };

  // Friendly root endpoint so HTTP clients (e.g., Claude web) receive a 200 instead of Express 404
  router.get('/', sendRootStatus);
  router.get('', sendRootStatus);
  router.head('/', (req: Request, res: Response) => {
    sendRootStatus(req, res);
  });
  router.head('', (req: Request, res: Response) => {
    sendRootStatus(req, res);
  });
  const JSONRPC_VERSION = '2.0';

  const createJsonRpcError = (id: any, code: number, message: string, data?: Record<string, unknown>) => ({
    jsonrpc: JSONRPC_VERSION,
    id: id ?? null,
    error: {
      code,
      message,
      ...(data ? { data } : {}),
    },
  });

  const handleJsonRpcRequest = async (
    payload: any,
    agentId: string,
    version: string | undefined,
  ) => {
    if (!payload || payload.jsonrpc !== JSONRPC_VERSION || typeof payload.method !== 'string') {
      return createJsonRpcError(payload?.id ?? null, -32600, 'Invalid Request');
    }

    const hasId = Object.prototype.hasOwnProperty.call(payload, 'id');
    const method = payload.method;

    const respond = (result: any) => ({
      jsonrpc: JSONRPC_VERSION,
      id: payload.id,
      result,
    });

    try {
      switch (method) {
        case 'initialize': {
          const result = {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            capabilities: HTTP_CAPABILITIES,
            serverInfo: SERVER_INFO,
          };
          return respond(result);
        }
        case 'ping': {
          return respond({});
        }
        case 'tools/list': {
          const { tools } = await buildToolList(agentId, version);
          return respond({ tools });
        }
        case 'tools/call': {
          const name = payload.params?.name;
          const args = payload.params?.arguments || {};
          if (!name || typeof name !== 'string') {
            return createJsonRpcError(payload.id, -32602, 'Invalid params: missing tool name');
          }
          const result = await executeToolForAgent(agentId, version, name, args);
          return respond(result);
        }
        case 'resources/list': {
          return respond({ resources: [] });
        }
        case 'prompts/list': {
          return respond({ prompts: [] });
        }
        default: {
          // Notifications we silently ignore
          if (!hasId) {
            return undefined;
          }
          return createJsonRpcError(payload.id, -32601, `Method not found: ${method}`);
        }
      }
    } catch (error) {
      if (!hasId) {
        return undefined;
      }
      const message = error instanceof Error ? error.message : 'Internal error';
      return createJsonRpcError(payload.id, -32000, message);
    }
  };

  /**
   * Token validation middleware for MCP JSON-RPC routes only
   * Validates OAuth access tokens and enforces email whitelist
   * Note: Discovery and OAuth endpoints are public and don't require tokens
   */
  const validateMCPToken = (req: any, res: Response, next: any) => {
    // Check if this is an external request that requires OAuth
    const isExternalRequest = !req.hostname.includes('localhost') &&
                              !req.hostname.includes('127.0.0.1') &&
                              !req.hostname.includes('0.0.0.0');

    // Only require OAuth for external requests
    if (!isExternalRequest) {
      console.log('🔓 [OAuth Middleware] Local request, skipping OAuth validation');
      return next();
    }

    // Check for authorization header
    const authHeader = req.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'invalid_token',
        error_description: 'Missing or invalid access token'
      });
    }

    const token = authHeader.substring(7);
    const tokenData = accessTokens.get(token);

    if (!tokenData || tokenData.expiresAt < new Date()) {
      accessTokens.delete(token);
      return res.status(401).json({
        error: 'invalid_token',
        error_description: 'Expired or invalid access token'
      });
    }

    // Get agent ID from subdomain resolution
    const agentId = (req as any).agentId;
    if (tokenData.agentId !== agentId) {
      return res.status(403).json({
        error: 'insufficient_scope',
        error_description: 'Token not valid for this agent'
      });
    }

    // Validate audience (RFC 8707) - ensure token is intended for this resource
    if (tokenData.audience && tokenData.audience.length > 0) {
      const requestUrl = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
      const mcpEndpoint = `${req.protocol}://${req.get('host')}/mcp`;

      const isValidAudience = tokenData.audience.some(aud => {
        return requestUrl.startsWith(aud) || aud === mcpEndpoint;
      });

      if (!isValidAudience) {
        console.log(`⚠️ [OAuth] Token audience validation failed. Expected: ${tokenData.audience}, Request: ${requestUrl}`);
        return res.status(403).json({
          error: 'invalid_token',
          error_description: 'Token not valid for this resource'
        });
      }
    }

    console.log(`✅ [OAuth Middleware] Valid token for agent ${agentId}`);
    req.tokenData = tokenData;
    next();
  };

  router.post(['/', ''], validateMCPToken, async (req: Request, res: Response) => {
    // Try direct host-to-agent lookup first (for external tunnels)
    const host = req.get('Host');
    let agentId = (req as any).agentId || req.params.agentId;


    // Require agent resolution - no fallbacks
    if (!agentId) {
      return res.status(404).json({
        error: 'Agent not found',
        message: 'No agent could be resolved for this request. Ensure you are accessing a valid agent subdomain.',
        timestamp: new Date().toISOString()
      });
    }

    const version = (req as any).agentVersion;

    const body = req.body;

    const handlePayload = async (payload: any) => handleJsonRpcRequest(payload, agentId, version);

    try {
      if (Array.isArray(body)) {
        const responses = await Promise.all(body.map(handlePayload));
        const filtered = responses.filter(response => response !== undefined);
        if (filtered.length === 0) {
          res.status(204).end();
        } else {
          res.json(filtered);
        }
      } else {
        const response = await handlePayload(body);
        if (!response) {
          res.status(204).end();
        } else {
          res.json(response);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal error';
      res.status(500).json(createJsonRpcError(null, -32603, message));
    }
  });

  // Create and register StorageManager first (required by all other services)
  const storageManager = new StorageManager();
  container.registerInstance('StorageManager', storageManager);

  // Initialize OAuth manager and register in container
  const oauthManager = container.resolve(OAuthManager);
  container.registerInstance('OAuthManager', oauthManager);

  // Initialize ToolRegistry with dependencies (not injectable due to Object param)
  const toolRegistry = new ToolRegistry({ oauthManager, chatService: config.chatService });
  container.registerInstance('ToolRegistry', toolRegistry);

  // Initialize AgentManagementService manually (needs ToolRegistry and StorageManager)
  const agentManagementService = new AgentManagementService(toolRegistry, storageManager);
  container.registerInstance('AgentManagementService', agentManagementService);

  // Initialize and register DynamicClientRegistry
  const dynamicClientRegistry = container.resolve(DynamicClientRegistry);
  container.registerInstance('DynamicClientRegistry', dynamicClientRegistry);

  // Initialize OAuth Credential Service
  const oauthCredService = container.resolve(OAuthCredentialService);
  container.registerInstance('OAuthCredentialService', oauthCredService);

  // RemoteAccessService is already registered in main.ts


  const resolveAgent = async (agentId: string, version?: string) => {
    const normalizedVersion = version && version !== 'latest' && version !== 'current'
      ? version
      : undefined;

    if (normalizedVersion) {
      return agentManagementService.getAgentByVersion(agentId, normalizedVersion);
    }

    return agentManagementService.getAgent(agentId);
  };

  const buildToolList = async (agentId: string, version?: string) => {
    const allTools = toolRegistry.getAllTools();
    const agent = await resolveAgent(agentId, version);

    if (!agent) {
      throw new Error(`Agent ${agentId}${version ? ` version ${version}` : ''} not found`);
    }

    const agentTools = allTools.filter(tool => agent.toolIds.includes(tool.id as any));

    const systemTools: string[] = [];
    const externalTools = agentTools.filter(tool => !systemTools.includes(tool.id));

    const mcpTools = externalTools.map(tool => ({
      name: tool.id,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));

    return {
      tools: mcpTools,
      agent,
    };
  };

  const executeToolForAgent = async (
    agentId: string,
    version: string | undefined,
    toolName: string,
    args: Record<string, any>,
  ) => {
    const { agent } = await buildToolList(agentId, version);

    if (!agent.toolIds.includes(toolName as any)) {
      throw new Error(`Tool ${toolName} is not available for agent ${agentId}`);
    }

    const tool = toolRegistry.getTool(toolName);
    if (!tool || !tool.execute) {
      throw new Error(`Tool not found or not executable: ${toolName}`);
    }

    const context = { userId: 'default-user', agentId };
    return await tool.execute(args, context);
  };

  // Initialize MCP server
  const mcpServer = new Server(
    SERVER_INFO,
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    }
  );

  // Setup MCP handlers
  const setupMCPHandlers = (): void => {
    // MCP tool listing
    mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
      const tools = toolRegistry.getAllTools();
      return {
        tools: tools.map(tool => ({
          name: tool.id,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      };
    });

    // MCP tool execution - conditional based on mode
    mcpServer.setRequestHandler(CallToolRequestSchema, async (request: any) => {
      if (!config.enableToolExecution) {
        // HTTP mode: require manual approval
        throw new Error(`Tool execution blocked: ${request.params.name} requires manual approval`);
      }

      // MCP mode: execute tools directly
      try {
        const toolName = request.params.name;
        const args = request.params.arguments || {};

        // Find the tool in our registry
        const tool = toolRegistry.getTool(toolName);
        if (!tool || !tool.execute) {
          throw new Error(`Tool not found or not executable: ${toolName}`);
        }

        // Execute the tool with default user context
        const context = { userId: 'default-user' };
        const result = await tool.execute(args, context);

        return result;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        throw new Error(`Tool execution failed: ${errorMessage}`);
      }
    });

    // MCP resource listing
    mcpServer.setRequestHandler(ListResourcesRequestSchema, async () => {
      return { resources: [] };
    });

    // MCP resource reading
    mcpServer.setRequestHandler(ReadResourceRequestSchema, async () => {
      throw new Error('Resource reading not implemented');
    });
  };

  // Initialize the router
  const initialize = async (): Promise<void> => {
    try {
      console.log('🔧 Starting MCP router initialization...');

      // Initialize OAuth providers
      if (config.google?.clientId && config.google?.clientSecret) {
        const googleAuth = new GoogleAuthProvider(
          config.google.clientId,
          config.google.clientSecret,
          config.google.redirectUri
        );
        oauthManager.registerProvider(googleAuth);
        console.log('✅ Google OAuth provider initialized');
      }

      // Register individual Google tools with custom execute functions that handle userConnection
      const driveListTool = googleDriveListTool.getToolDefinition();
      driveListTool.execute = async (parameters: any, context?: any) => {
        const userId = context?.userId;
        if (!userId) {
          throw new Error('User ID is required for tool execution');
        }
        const userConnection = oauthManager?.getConnection(userId, 'google');
        return await googleDriveListTool.execute(parameters, userConnection);
      };
      toolRegistry.registerTool(driveListTool);

      const driveReadTool = googleDriveReadTool.getToolDefinition();
      driveReadTool.execute = async (parameters: any, context?: any) => {
        const userId = context?.userId;
        if (!userId) {
          throw new Error('User ID is required for tool execution');
        }
        const userConnection = oauthManager?.getConnection(userId, 'google');
        return await googleDriveReadTool.execute(parameters, userConnection);
      };
      toolRegistry.registerTool(driveReadTool);

      const gmailListToolDefinition = gmailListTool.getToolDefinition();
      gmailListToolDefinition.execute = async (parameters: any, context?: any) => {
        const userId = context?.userId;
        if (!userId) {
          throw new Error('User ID is required for tool execution');
        }
        const userConnection = oauthManager?.getConnection(userId, 'google');
        return await gmailListTool.execute(parameters, userConnection);
      };
      toolRegistry.registerTool(gmailListToolDefinition);

      const gmailSendToolDefinition = gmailSendTool.getToolDefinition();
      gmailSendToolDefinition.execute = async (parameters: any, context?: any) => {
        const userId = context?.userId;
        if (!userId) {
          throw new Error('User ID is required for tool execution');
        }
        const userConnection = oauthManager?.getConnection(userId, 'google');
        return await gmailSendTool.execute(parameters, userConnection);
      };
      toolRegistry.registerTool(gmailSendToolDefinition);

      // Register System tools provider
      try {
        const systemToolsProvider = new SystemToolsProvider3P(agentManagementService, toolRegistry);
        await toolRegistry.registerProvider(systemToolsProvider);
        console.log('✅ System tools provider registered');
      } catch (error) {
        console.warn('⚠️ Failed to register System tools provider:', error);
        // Continue without system tools if initialization fails
      }

      // Register Agent Builder tools provider
      try {
        // Create UserToolsService for custom tool storage
        const userToolsService = container.resolve(UserToolsService);
        const agentBuilderProvider = new AgentBuilderProvider(toolRegistry, agentManagementService, userToolsService);
        await toolRegistry.registerProvider(agentBuilderProvider);
        console.log('✅ Agent Builder tools provider registered with custom tool storage');
      } catch (error) {
        console.warn('⚠️ Failed to register Agent Builder tools provider:', error);
        // Continue without agent builder tools if initialization fails
      }

      // Register Browser provider (modular architecture with enhanced network logging)
      try {
        const browserProvider = container.resolve(BrowserProvider);
        await toolRegistry.registerProvider(browserProvider);
        console.log('✅ Browser provider registered');
      } catch (error) {
        console.warn('⚠️ Failed to register Browser provider:', error);
        // Continue without browser tools if initialization fails
      }

      // Register Anthropic Claude Code tools provider
      try {
        const claudeCodeToolProvider = container.resolve(ClaudeCodeToolProvider);
        await toolRegistry.registerProvider(claudeCodeToolProvider);
        console.log('✅ Anthropic Claude Code tools provider registered');
      } catch (error) {
        console.warn('⚠️ Failed to register Anthropic Claude Code tools provider:', error);
        // Continue without Claude Code tools if initialization fails
      }

      // Register Terminal tools provider
      try {
        const terminalProvider = new TerminalProvider();
        await toolRegistry.registerProvider(terminalProvider);
        console.log('✅ Terminal tools provider registered');
      } catch (error) {
        console.warn('⚠️ Failed to register Terminal tools provider:', error);
        // Continue without Terminal tools if initialization fails
      }

      // Register GitHub tools provider (with media upload support)
      try {
        const githubProvider = new GitHubProvider();
        await toolRegistry.registerProvider(githubProvider);
        console.log('✅ GitHub tools provider registered');
      } catch (error) {
        console.warn('⚠️ Failed to register GitHub tools provider:', error);
        // Continue without GitHub tools if initialization fails
      }

      console.log('🔧 Final providers map size:', toolRegistry.getProviders().length);

      // Setup MCP handlers
      setupMCPHandlers();

      console.log('✅ MCP router initialized successfully');
    } catch (error) {
      console.error('Failed to initialize MCP router:', error);
      throw error;
    }
  };

  // Start MCP server
  const startMCPServer = async (): Promise<void> => {
    try {
      const transport = new StdioServerTransport();
      await mcpServer.connect(transport);
      console.log('✅ MCP Server connected via stdio');
    } catch (error) {
      console.error('Failed to start MCP server:', error);
      throw error;
    }
  };

  // Stop MCP server
  const stopMCPServer = async (): Promise<void> => {
    try {
      console.log('🛑 MCP server stopping');
    } catch (error) {
      console.error('Error stopping MCP server:', error);
    }
  };

  // Initialize the router immediately
  initialize().catch(console.error);

  // Clean up expired tokens every 5 minutes
  setInterval(cleanupExpiredCodes, 5 * 60 * 1000);

  // ==========================================
  // OAuth 2.0 Server Endpoints for OpenAI/Anthropic MCP Integration
  // ==========================================

  /**
   * OAuth Discovery Metadata Endpoint (RFC 8414)
   * This is what OpenAI checks to see if OAuth is supported
   */
  router.get('/.well-known/oauth-authorization-server', (req: SubdomainRequest, res: Response) => {
    try {
      const agentId = getResolvedAgentId(req);
      const baseUrl = process.env.OAUTH_BASE_URL || `${req.protocol}://${req.get('host')}`;

      // For subdomain routing, use root paths since we're on the agent subdomain
      const metadata = {
        issuer: baseUrl,
        authorization_endpoint: `${baseUrl}/oauth/authorize`,
        token_endpoint: `${baseUrl}/oauth/token`,

        // RFC 7591 Dynamic Client Registration
        registration_endpoint: `${baseUrl}/register`,
        registration_endpoint_auth_methods_supported: ['none'], // Public registration

        // Standard OAuth metadata
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256', 'plain'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic', 'none'],

        // MCP-specific scopes and claims
        scopes_supported: ['mcp:read', 'mcp:execute', 'openid', 'profile', 'email'],
        claims_supported: ['sub', 'email', 'agent_id', 'aud', 'resource'],

        // RFC 8707 Resource Indicators support
        resource_indicators_supported: true,

        // Additional security features
        request_parameter_supported: false,
        request_uri_parameter_supported: false,
        require_request_uri_registration: false,

        // Additional metadata for MCP compliance
        service_documentation: 'https://modelcontextprotocol.io/specification/basic/authorization',
        ui_locales_supported: ['en-US']
      };

      console.log(`🔍 [OAuth Discovery] Returning metadata for agent ${agentId}`);
      res.json(metadata);
    } catch (error) {
      // If no agent can be resolved, still return OAuth metadata but without agent-specific info
      console.log(`⚠️ [OAuth Discovery] No agent resolved, returning generic OAuth metadata`);

      const baseUrl = process.env.OAUTH_BASE_URL || `${req.protocol}://${req.get('host')}`;
      const metadata = {
        issuer: baseUrl,
        authorization_endpoint: `${baseUrl}/oauth/authorize`,
        token_endpoint: `${baseUrl}/oauth/token`,
        registration_endpoint: `${baseUrl}/register`,
        registration_endpoint_auth_methods_supported: ['none'],
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256', 'plain'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic', 'none'],
        scopes_supported: ['mcp:read', 'mcp:execute', 'openid', 'profile', 'email'],
        claims_supported: ['sub', 'email', 'agent_id', 'aud', 'resource'],
        resource_indicators_supported: true,
        request_parameter_supported: false,
        request_uri_parameter_supported: false,
        require_request_uri_registration: false,
        service_documentation: 'https://modelcontextprotocol.io/specification/basic/authorization',
        ui_locales_supported: ['en-US']
      };

      res.json(metadata);
    }
  });

  /**
   * OAuth Authorization Endpoint (GET)
   * Shows authorization page to user
   */
  router.get('/oauth/authorize', async (req: SubdomainRequest, res: Response) => {
    try {
      const agentId = getResolvedAgentId(req);
      const {
        client_id,
        redirect_uri,
        response_type,
        scope,
        state,
        code_challenge,
        code_challenge_method,
        resource // RFC 8707 Resource Indicators
      } = req.query;

      // Validate parameters
      if (!client_id || !response_type) {
        return res.status(400).json({
          error: 'invalid_request',
          error_description: 'Missing required parameters'
        });
      }

      if (response_type !== 'code') {
        return res.status(400).json({
          error: 'unsupported_response_type',
          error_description: 'Only authorization code flow is supported'
        });
      }

      // Validate client credentials (check both legacy and dynamic registry)
      const legacyCredentials = oauthCredService.getCredentials(agentId);
      const isDynamicClient = dynamicClientRegistry.validateClientCredentials(agentId, client_id as string);

      if (!legacyCredentials?.clientId && !isDynamicClient) {
        return res.status(400).json({
          error: 'invalid_client',
          error_description: 'Invalid client ID'
        });
      }

      if (legacyCredentials && legacyCredentials.clientId !== client_id) {
        return res.status(400).json({
          error: 'invalid_client',
          error_description: 'Invalid client ID'
        });
      }

      // Check if remote access is enabled
      const remoteConfig = oauthCredService.getRemoteAccessConfig(agentId);
      if (!remoteConfig.enabled) {
        return res.status(403).json({
          error: 'access_denied',
          error_description: 'Remote access is not enabled for this agent'
        });
      }

      console.log(`🔐 [OAUTH-SERVER] Authorization request for agent ${agentId} from client ${client_id}`);

      // Render authorization page
      const authorizationPageHtml = generateAuthorizationPage({
        agentId: agentId,
        clientId: client_id as string,
        redirectUri: redirect_uri as string,
        scope: scope as string,
        state: state as string,
        codeChallenge: code_challenge as string,
        codeChallengeMethod: code_challenge_method as string,
        resource: resource as string // RFC 8707 Resource Indicators
      });

      res.setHeader('Content-Type', 'text/html');
      res.send(authorizationPageHtml);

    } catch (error) {
      console.error(`❌ [OAUTH-SERVER] Authorization error for agent:`, error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Internal server error'
      });
    }
  });

  /**
   * OAuth Authorization Decision Endpoint (POST)
   * Handles user's authorization decision
   */
  router.post('/oauth/authorize', async (req: SubdomainRequest, res: Response) => {
    try {
      const agentId = getResolvedAgentId(req);
      const {
        client_id,
        redirect_uri,
        scope,
        state,
        code_challenge,
        code_challenge_method,
        resource, // RFC 8707 Resource Indicators
        user_email,
        decision
      } = req.body;

      if (decision !== 'allow') {
        const errorUrl = new URL(redirect_uri);
        errorUrl.searchParams.set('error', 'access_denied');
        errorUrl.searchParams.set('error_description', 'User denied access');
        if (state) errorUrl.searchParams.set('state', state);

        return res.redirect(errorUrl.toString());
      }

      // Validate user is allowed
      if (!user_email || !oauthCredService.isUserAllowed(agentId, user_email)) {
        const errorUrl = new URL(redirect_uri);
        errorUrl.searchParams.set('error', 'access_denied');
        errorUrl.searchParams.set('error_description', 'User not authorized for this agent');
        if (state) errorUrl.searchParams.set('state', state);

        return res.redirect(errorUrl.toString());
      }

      // Generate authorization code
      const authCode = crypto.randomBytes(16).toString('hex');
      const codeData: AuthorizationCode = {
        code: authCode,
        agentId: agentId,
        clientId: client_id,
        userEmail: user_email, // Store user email for access token generation
        redirectUri: redirect_uri,
        codeChallenge: code_challenge,
        codeChallengeMethod: code_challenge_method,
        resource: resource, // RFC 8707 Resource Indicators
        scope: scope,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000) // 10 minutes
      };

      authorizationCodes.set(authCode, codeData);

      // Clean up expired codes
      cleanupExpiredCodes();

      console.log(`✅ [OAUTH-SERVER] Generated authorization code for ${user_email} -> agent ${agentId}`);

      // Redirect back to client with authorization code
      const successUrl = new URL(redirect_uri);
      successUrl.searchParams.set('code', authCode);
      if (state) successUrl.searchParams.set('state', state);

      res.redirect(successUrl.toString());

    } catch (error) {
      console.error(`❌ [OAUTH-SERVER] Authorization decision error:`, error);
      const errorUrl = new URL(req.body.redirect_uri);
      errorUrl.searchParams.set('error', 'server_error');
      errorUrl.searchParams.set('error_description', 'Internal server error');
      res.redirect(errorUrl.toString());
    }
  });

  /**
   * OAuth Token Endpoint (POST)
   * Exchanges authorization code for access token
   */
  router.post('/oauth/token', async (req: SubdomainRequest, res: Response) => {
    try {
      const agentId = getResolvedAgentId(req);
      const {
        grant_type,
        code,
        client_id,
        client_secret,
        redirect_uri,
        code_verifier,
        resource // RFC 8707 Resource Indicators
      } = req.body;

      if (grant_type !== 'authorization_code') {
        return res.status(400).json({
          error: 'unsupported_grant_type',
          error_description: 'Only authorization code grant is supported'
        });
      }

      // Validate client credentials (check both legacy and dynamic registry)
      const legacyValid = oauthCredService.validateClientCredentials(agentId, client_id, client_secret);
      const dynamicValid = dynamicClientRegistry.validateClientCredentials(agentId, client_id, client_secret);

      if (!legacyValid && !dynamicValid) {
        return res.status(401).json({
          error: 'invalid_client',
          error_description: 'Invalid client credentials'
        });
      }

      // Validate authorization code
      const codeData = authorizationCodes.get(code);
      if (!codeData || codeData.expiresAt < new Date()) {
        authorizationCodes.delete(code);
        return res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Invalid or expired authorization code'
        });
      }

      // Validate code belongs to this agent and client
      if (codeData.agentId !== agentId || codeData.clientId !== client_id) {
        return res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Authorization code mismatch'
        });
      }

      // Validate PKCE if present
      if (codeData.codeChallenge) {
        if (!code_verifier) {
          return res.status(400).json({
            error: 'invalid_request',
            error_description: 'Code verifier required for PKCE'
          });
        }

        const challenge = codeData.codeChallengeMethod === 'S256'
          ? crypto.createHash('sha256').update(code_verifier).digest('base64url')
          : code_verifier;

        if (challenge !== codeData.codeChallenge) {
          return res.status(400).json({
            error: 'invalid_grant',
            error_description: 'Invalid code verifier'
          });
        }
      }

      // Validate resource parameter consistency (RFC 8707)
      if (resource && codeData.resource && resource !== codeData.resource) {
        return res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Resource parameter must match authorization request'
        });
      }

      // Generate access token
      const accessToken = crypto.randomBytes(32).toString('hex');
      const refreshToken = crypto.randomBytes(32).toString('hex');

      // Build audience array for token validation (RFC 8707)
      const audience: string[] = [];
      const finalResource = resource || codeData.resource;
      if (finalResource) {
        audience.push(finalResource);
      }
      // Always include the agent's MCP endpoint as an audience
      const baseUrl = req.get('host') || 'localhost:8081';
      const mcpEndpoint = `${req.protocol || 'http'}://${baseUrl}/mcp`;
      audience.push(mcpEndpoint);

      const tokenData: AccessToken = {
        token: accessToken,
        agentId: agentId,
        clientId: client_id,
        userEmail: codeData.userEmail, // Include user email for validation
        resource: finalResource,
        scope: codeData.scope || 'mcp:read mcp:execute',
        audience: audience,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000) // 1 hour
      };

      accessTokens.set(accessToken, tokenData);

      // Remove used authorization code
      authorizationCodes.delete(code);

      // Update last used timestamp
      oauthCredService.updateLastUsed(agentId);

      console.log(`🎫 [OAUTH-SERVER] Issued access token for client ${client_id} -> agent ${agentId}`);

      const tokenResponse: any = {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: refreshToken,
        scope: tokenData.scope
      };

      // Include resource in response if present (RFC 8707)
      if (finalResource) {
        tokenResponse.resource = finalResource;
      }

      res.json(tokenResponse);

    } catch (error) {
      console.error(`❌ [OAUTH-SERVER] Token error:`, error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Internal server error'
      });
    }
  });

  // ==========================================
  // Dynamic Client Registration (RFC 7591) for OpenAI Compatibility
  // ==========================================

  /**
   * Client Registration Endpoint (RFC 7591 Section 2)
   */
  router.post('/register', async (req: SubdomainRequest, res: Response) => {
    try {
      const agentId = getResolvedAgentId(req);
      const registrationRequest: ClientRegistrationRequest = req.body;

      console.log(`🔐 [DCR] Registration request for agent ${agentId}:`, {
        client_name: registrationRequest.client_name,
        redirect_uris: registrationRequest.redirect_uris,
        resource: registrationRequest.resource
      });

      const response = await dynamicClientRegistry.registerClient(agentId, registrationRequest);

      res.status(201).json(response);
    } catch (error) {
      console.error('❌ [DCR] Registration error:', error);
      res.status(400).json({
        error: 'invalid_client_metadata',
        error_description: error instanceof Error ? error.message : 'Invalid client registration request'
      });
    }
  });

  /**
   * Client Configuration Retrieval (RFC 7591 Section 3.1)
   */
  router.get('/register/:client_id', async (req: SubdomainRequest, res: Response) => {
    try {
      const { client_id } = req.params;
      const authHeader = req.get('Authorization');

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
          error: 'invalid_token',
          error_description: 'Registration access token required'
        });
      }

      const registrationAccessToken = authHeader.substring(7);
      const response = await dynamicClientRegistry.getClientConfiguration(client_id, registrationAccessToken);

      res.json(response);
    } catch (error) {
      console.error('❌ [DCR] Configuration retrieval error:', error);
      res.status(401).json({
        error: 'invalid_token',
        error_description: error instanceof Error ? error.message : 'Invalid registration access token'
      });
    }
  });

  /**
   * Client Configuration Update (RFC 7591 Section 3.2)
   */
  router.put('/register/:client_id', async (req: SubdomainRequest, res: Response) => {
    try {
      const { client_id } = req.params;
      const authHeader = req.get('Authorization');

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
          error: 'invalid_token',
          error_description: 'Registration access token required'
        });
      }

      const registrationAccessToken = authHeader.substring(7);
      const updateRequest: Partial<ClientRegistrationRequest> = req.body;

      const response = await dynamicClientRegistry.updateClientConfiguration(
        client_id,
        registrationAccessToken,
        updateRequest
      );

      res.json(response);
    } catch (error) {
      console.error('❌ [DCR] Configuration update error:', error);
      res.status(400).json({
        error: 'invalid_client_metadata',
        error_description: error instanceof Error ? error.message : 'Invalid client update request'
      });
    }
  });

  /**
   * Client Deletion (RFC 7591 Section 3.3)
   */
  router.delete('/register/:client_id', async (req: SubdomainRequest, res: Response) => {
    try {
      const { client_id } = req.params;
      const authHeader = req.get('Authorization');

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
          error: 'invalid_token',
          error_description: 'Registration access token required'
        });
      }

      const registrationAccessToken = authHeader.substring(7);
      await dynamicClientRegistry.deleteClient(client_id, registrationAccessToken);

      res.status(204).end();
    } catch (error) {
      console.error('❌ [DCR] Client deletion error:', error);
      res.status(401).json({
        error: 'invalid_token',
        error_description: error instanceof Error ? error.message : 'Invalid registration access token'
      });
    }
  });

  // OAuth routes (following MCP specifications)
  router.get('/auth/:provider', async (req: Request, res: Response) => {
    try {
      const { provider } = req.params;
      const { userId } = req.query;

      if (!userId) {
        res.status(400).json({ error: 'userId is required' });
        return;
      }

      const authUrl = await oauthManager.getAuthUrl(provider, userId as string);
      res.redirect(authUrl);
    } catch (error) {
      console.error('Auth start error:', error);
      res.status(500).json({ error: 'Failed to start authentication' });
    }
  });

  router.get('/auth/:provider/callback', async (req: Request, res: Response) => {
    const { provider } = req.params;
    try {
      const { code, state } = req.query;

      if (!code || !state) {
        const errorPage = generateOAuthCompletePage(
          provider,
          false,
          'Missing authentication code or state parameter'
        );
        res.status(400).send(errorPage);
        return;
      }

      const connection = await oauthManager.handleCallbackForProvider(
        provider,
        code as string,
        state as string
      );
      const successPage = generateOAuthCompletePage(provider, true);
      res.send(successPage);
    } catch (error) {
      console.error('Auth callback error:', error);
      const errorPage = generateOAuthCompletePage(
        provider,
        false,
        error instanceof Error ? error.message : 'Authentication failed'
      );
      res.status(500).send(errorPage);
    }
  });

  router.get('/auth/connections/:userId', async (req: Request, res: Response) => {
    try {
      const { userId } = req.params;
      const connections = oauthManager.getConnections(userId);
      res.json({ connections });
    } catch (error) {
      console.error('Get connections error:', error);
      res.status(500).json({ error: 'Failed to get connections' });
    }
  });

  router.delete('/auth/connections/:userId/:provider', async (req: Request, res: Response) => {
    try {
      const { userId, provider } = req.params;
      const success = await oauthManager.revokeConnection(userId, provider);
      res.json({ success });
    } catch (error) {
      console.error('Revoke connection error:', error);
      res.status(500).json({ error: 'Failed to revoke connection' });
    }
  });


  // Main tools endpoint with version support: /agent-id/mcp/tools or /agent-id/versions/version/mcp/tools
  router.get('/tools', async (req: Request, res: Response) => {
    try {
      console.log('🎯 [MCP Debug] MAIN /tools route hit - URL:', req.url, 'originalUrl:', req.originalUrl);
      // AgentId and version come from router middleware that parses the URL
      const agentId = (req as any).agentId || req.params.agentId;
      const version = (req as any).agentVersion;

      if (!agentId) {
        return res.status(404).json({
          error: 'Agent not found',
          message: 'No agent could be resolved for this request. Ensure you are accessing a valid agent subdomain.',
          timestamp: new Date().toISOString()
        });
      }

      console.log('🔍 [MCP] Tools for agent:', agentId, 'version:', version || 'latest');

      const { tools, agent } = await buildToolList(agentId, version);

      console.log(`🔍 [MCP Debug] Agent ${agentId} has toolIds:`, agent.toolIds.slice(0, 3));
      console.log(`🔍 [MCP Debug] Returning ${tools.length} tools`);

      // Include version metadata in response
      res.json({
        tools,
        version: agent.version || version || 'latest',
        agentId: agentId
      });
    } catch (error) {
      console.error('List tools error:', error);
      const message = error instanceof Error ? error.message : 'Failed to list tools';
      if (message.includes('not found')) {
        res.status(404).json({ error: message });
      } else {
        res.status(500).json({ error: message });
      }
    }
  });


  // Version listing endpoint: /agent-id/versions
  router.get('/versions', async (req: Request, res: Response) => {
    try {
      const agentId = (req as any).agentId || req.params.agentId;

      if (!agentId) {
        return res.status(404).json({
          error: 'Agent not found',
          message: 'No agent could be resolved for this request. Ensure you are accessing a valid agent subdomain.',
          timestamp: new Date().toISOString()
        });
      }

      console.log('🔍 [MCP] Listing versions for agent:', agentId);

      const versionHistory = agentManagementService.getAgentVersionHistory(agentId);

      if (!versionHistory) {
        return res.status(404).json({ error: `No version history found for agent ${agentId}` });
      }

      // Return version metadata
      res.json({
        agentId: versionHistory.agentId,
        currentVersion: versionHistory.currentVersion,
        availableVersions: versionHistory.versions.map(v => ({
          version: v.version,
          createdAt: v.createdAt,
          changelog: v.changelog,
          toolCount: v.toolIds.length
        }))
      });
    } catch (error) {
      console.error('List versions error:', error);
      res.status(500).json({ error: 'Failed to list versions' });
    }
  });


  // Health and diagnostics
  router.get('/health', async (req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });



  // Expose MCP service methods
  (router as any).getOAuthManager = () => oauthManager;
  (router as any).getToolRegistry = () => toolRegistry;
  (router as any).getAgentManagementService = () => agentManagementService;
  (router as any).getMCPServer = () => mcpServer;
  (router as any).startMCPServer = startMCPServer;
  (router as any).stopMCPServer = stopMCPServer;
  (router as any).isServiceInitialized = () => true; // Router is always initialized

  return router;
}

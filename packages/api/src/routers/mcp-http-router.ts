import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  LATEST_PROTOCOL_VERSION,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  ServerCapabilities
} from '@modelcontextprotocol/sdk/types.js';
import * as crypto from 'crypto';
import { Request, Response, Router } from 'express';
import React from 'react';
import { container } from 'tsyringe';

import { OAuthAuthorizationPage } from '../components/OAuthAuthorizationPage';
import { renderToHtml } from '../utils/ssr';

import { getResolvedAgentId, SubdomainRequest } from '../middleware/subdomain-resolver';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { StorageManager } from '../services/core/storage-manager';
import { ChatService } from '../services/legacy/chat-service';
import { OAuthCredentialService } from '../services/remote/oauth-credential-service';
import { ClientRegistrationRequest, DynamicClientRegistry } from '../services/remote/dynamic-client-registry';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import { UserToolsService } from '../services/tool/user-tools-service';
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
  apiKey?: string; // Store API key for access token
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
  apiKey?: string;
  resource?: string; // RFC 8707 Resource Indicators
  scope?: string;
  audience?: string[]; // Token audience for validation
  expiresAt: Date;
}

// In-memory stores for OAuth (consider Redis for production)
const authorizationCodes = new Map<string, AuthorizationCode>();
const accessTokens = new Map<string, AccessToken>();
const refreshTokens = new Map<string, {
  clientId: string;
  agentId: string;
  scope: string;
  expiresAt: Date;
  resource?: string;
}>();

/**
 * Handle refresh token requests
 */
async function handleRefreshToken(req: any, res: any, refresh_token: string, client_id: string, client_secret: string) {
  console.log(`🔄 [TOKEN REFRESH] Processing refresh token request:`, {
    client_id,
    tokenPrefix: refresh_token ? refresh_token.substring(0, 8) + '...' : 'none',
    timestamp: new Date().toISOString()
  });

  const agentId = await getResolvedAgentId(req);

  // Validate refresh token
  const refreshData = refreshTokens.get(refresh_token);
  if (!refreshData || refreshData.expiresAt < new Date()) {
    console.log(`🔄 [TOKEN REFRESH] Invalid or expired refresh token:`, {
      tokenExists: !!refreshData,
      isExpired: refreshData ? refreshData.expiresAt < new Date() : 'N/A'
    });
    refreshTokens.delete(refresh_token);
    return res.status(400).json({
      error: 'invalid_grant',
      error_description: 'Invalid or expired refresh token'
    });
  }

  // Validate client matches
  if (refreshData.clientId !== client_id || refreshData.agentId !== agentId) {
    console.log(`🔄 [TOKEN REFRESH] Client/agent mismatch:`, {
      expectedClient: refreshData.clientId,
      providedClient: client_id,
      expectedAgent: refreshData.agentId,
      providedAgent: agentId
    });
    return res.status(400).json({
      error: 'invalid_grant',
      error_description: 'Refresh token client mismatch'
    });
  }

  // Generate new access token
  const newAccessToken = crypto.randomBytes(32).toString('hex');
  const newRefreshToken = crypto.randomBytes(32).toString('hex');

  // Build audience for the new token
  const baseUrl = req.get('host') || 'localhost:8081';
  const audience = [
    `${req.protocol || 'http'}://${baseUrl}/mcp`,
    `${req.protocol || 'http'}://${baseUrl}/tools`,
    `${req.protocol || 'http'}://${baseUrl}/`
  ];
  if (refreshData.resource) {
    audience.push(refreshData.resource);
  }

  const tokenData: AccessToken = {
    token: newAccessToken,
    agentId: refreshData.agentId,
    clientId: refreshData.clientId,
    resource: refreshData.resource,
    scope: refreshData.scope,
    audience: audience,
    expiresAt: new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000) // 100 years (effectively never expires)
  };

  // Store new tokens
  accessTokens.set(newAccessToken, tokenData);
  refreshTokens.set(newRefreshToken, {
    clientId: refreshData.clientId,
    agentId: refreshData.agentId,
    scope: refreshData.scope,
    expiresAt: new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000), // 100 years (effectively never expires)
    resource: refreshData.resource
  });

  // Remove old refresh token
  refreshTokens.delete(refresh_token);

  console.log(`🔄 [TOKEN REFRESH] Successfully refreshed token:`, {
    client_id,
    agentId: refreshData.agentId,
    newTokenPrefix: newAccessToken.substring(0, 8) + '...',
    newRefreshPrefix: newRefreshToken.substring(0, 8) + '...',
    expiresAt: tokenData.expiresAt.toISOString()
  });

  return res.json({
    access_token: newAccessToken,
    token_type: 'Bearer',
    expires_in: 3153600000, // 100 years (effectively never expires)
    refresh_token: newRefreshToken,
    scope: refreshData.scope
  });
}

/**
 * Check if an API key is valid for the given agent
 */
async function isValidApiKey(agentId: string, apiKey: string): Promise<boolean> {
  try {
    const apiKeyService = container.resolve('ApiKeyService') as any;
    return await apiKeyService.validateApiKey(agentId, apiKey);
  } catch (error) {
    console.error('Error validating API key:', error);
    return false;
  }
}

/**
 * Generate HTML for the OAuth authorization page using React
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
  const props = {
    agentId: params.agentId,
    clientId: params.clientId,
    redirectUri: params.redirectUri,
    scope: params.scope,
    state: params.state,
    codeChallenge: params.codeChallenge,
    codeChallengeMethod: params.codeChallengeMethod,
    resource: params.resource,
    formAction: '/oauth/authorize'
  };

  return renderToHtml(React.createElement(OAuthAuthorizationPage, props));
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

  for (const [token, data] of refreshTokens.entries()) {
    if (data.expiresAt < now) {
      refreshTokens.delete(token);
    }
  }
}

export async function createMCPHttpRouter(config: MCPRouterConfig) {
  const router = Router({ mergeParams: true });

  // Subdomain resolution middleware is now mounted at Express app level

  // Note: JSON body parsing is handled by the main Express app

  const SERVER_INFO = {
    name: 'aglit-ai-mcp',
    version: '1.0.0',
    description: 'MCP Server for Aglit AI with Google and Microsoft integrations',
  } as const;

  const HTTP_CAPABILITIES: ServerCapabilities = {
    tools: {
      listChanged: false,  // Static tool list for this agent
    },
    resources: {
      subscribe: false,     // Resources not yet implemented
      listChanged: false
    },
    prompts: {
      listChanged: false    // Prompts not yet implemented
    },
    logging: {}             // Basic logging support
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
      const resolvedAgentId = await getResolvedAgentId(req as SubdomainRequest);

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
            const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');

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

  // HEAD requests for connection checking (return minimal response)
  router.head('/', (req: Request, res: Response) => {
    res.status(200).end();
  });
  router.head('', (req: Request, res: Response) => {
    res.status(200).end();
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
          const result = await agentManagementService.executeToolForAgent(agentId, name, args, version);
          return respond(result);
        }
        case 'resources/list': {
          return respond({ resources: [] });
        }
        case 'prompts/list': {
          return respond({ prompts: [] });
        }
        case 'logging/setLevel': {
          // Accept but ignore logging level changes (MCP Inspector compatibility)
          const level = payload.params?.level || 'info';
          console.log(`🔍 [MCP] Logging level set to: ${level} (ignored for compatibility)`);
          return respond({});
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
  const validateMCPToken = async (req: any, res: Response, next: any) => {
    // Allow initialize method without authentication (MCP spec requirement)
    if (req.body?.method === 'initialize') {
      console.log('🔓 [MCP] Allowing unauthenticated initialize method');
      return next();
    }

    // Check if this is an external request that requires OAuth
    const isExternalRequest = !req.hostname.includes('localhost') &&
                              !req.hostname.includes('127.0.0.1') &&
                              !req.hostname.includes('0.0.0.0');

    console.log(`🔍 [OAuth Middleware] Request details:`, {
      hostname: req.hostname,
      host: req.get('Host'),
      origin: req.get('Origin'),
      userAgent: req.get('User-Agent'),
      isExternalRequest,
      url: req.originalUrl,
      method: req.method,
      headers: {
        authorization: req.get('Authorization') ? 'Bearer [REDACTED]' : 'None',
        contentType: req.get('Content-Type')
      }
    });

    // Only require OAuth for external requests
    if (!isExternalRequest) {
      console.log('🔓 [OAuth Middleware] Local request, skipping OAuth validation');
      return next();
    }

    console.log('🔒 [OAuth Middleware] External request detected, validating OAuth token');

    // Check for authorization header
    const authHeader = req.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      console.log('❌ [OAuth Middleware] Missing or invalid authorization header:', {
        hasHeader: !!authHeader,
        headerStart: authHeader ? authHeader.substring(0, 10) + '...' : 'None'
      });
      // Add WWW-Authenticate header for OAuth auto-detection
      const agentId = await getResolvedAgentId(req);
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agentId);

      let baseUrl = process.env.OAUTH_BASE_URL;
      if (!baseUrl) {
        if (remoteMapping && remoteMapping.enabled && remoteMapping.subdomainHash) {
          baseUrl = `https://${remoteMapping.subdomainHash}.aglit.ai`;
        } else {
          const host = req.get('host') || 'localhost:8081';
          const protocol = host.includes('.aglit.ai') ? 'https' : (req.protocol || 'http');
          baseUrl = `${protocol}://${host}`;
        }
      }

      res.set('WWW-Authenticate', `Bearer realm="MCP Server", authorization_uri="${baseUrl}/oauth/authorize", token_endpoint="${baseUrl}/oauth/token", registration_endpoint="${baseUrl}/register"`);
      return res.status(401).json({
        error: 'invalid_token',
        error_description: 'Missing or invalid access token'
      });
    }

    const token = authHeader.substring(7);
    const tokenData = accessTokens.get(token);

    console.log(`🔍 [OAuth Middleware] Token validation:`, {
      tokenExists: !!tokenData,
      tokenPrefix: token.substring(0, 8) + '...',
      availableTokenCount: accessTokens.size,
      isExpired: tokenData ? tokenData.expiresAt < new Date() : 'N/A'
    });

    if (!tokenData || tokenData.expiresAt < new Date()) {
      if (tokenData) {
        console.log('❌ [OAuth Middleware] Token expired:', {
          expiresAt: tokenData.expiresAt,
          currentTime: new Date(),
          agentId: tokenData.agentId
        });
        accessTokens.delete(token);
      } else {
        console.log('❌ [OAuth Middleware] Token not found in store');
      }

      // Get baseUrl for WWW-Authenticate header
      const agentId = await getResolvedAgentId(req);
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agentId);

      let baseUrl = process.env.OAUTH_BASE_URL;
      if (!baseUrl) {
        if (remoteMapping && remoteMapping.enabled && remoteMapping.subdomainHash) {
          baseUrl = `https://${remoteMapping.subdomainHash}.aglit.ai`;
        } else {
          const host = req.get('host') || 'localhost:8081';
          const protocol = host.includes('.aglit.ai') ? 'https' : (req.protocol || 'http');
          baseUrl = `${protocol}://${host}`;
        }
      }

      res.set('WWW-Authenticate', `Bearer realm="MCP Server", authorization_uri="${baseUrl}/oauth/authorize", token_endpoint="${baseUrl}/oauth/token", registration_endpoint="${baseUrl}/register"`);
      return res.status(401).json({
        error: 'invalid_token',
        error_description: 'Expired or invalid access token'
      });
    }

    // Get agent ID from subdomain resolution
    const agentId = (req as any).agentId;
    console.log(`🔍 [OAuth Middleware] Agent validation:`, {
      requestAgentId: agentId,
      tokenAgentId: tokenData.agentId,
      match: tokenData.agentId === agentId
    });

    if (tokenData.agentId !== agentId) {
      console.log('❌ [OAuth Middleware] Agent ID mismatch:', {
        expected: agentId,
        tokenAgent: tokenData.agentId
      });
      return res.status(403).json({
        error: 'insufficient_scope',
        error_description: 'Token not valid for this agent'
      });
    }

    // Validate audience (RFC 8707) - ensure token is intended for this resource
    if (tokenData.audience && tokenData.audience.length > 0) {
      const requestUrl = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
      const mcpEndpoint = `${req.protocol}://${req.get('host')}/mcp`;

      console.log(`🔍 [OAuth Middleware] Audience validation:`, {
        requestUrl,
        mcpEndpoint,
        tokenAudience: tokenData.audience,
        protocol: req.protocol,
        host: req.get('host')
      });

      const isValidAudience = tokenData.audience.some(aud => {
        // Check if the request URL starts with the audience URL
        const startsWithMatch = requestUrl.startsWith(aud);
        // Check if the audience covers the current endpoint (more permissive)
        const baseUrlMatch = requestUrl.startsWith(aud.replace(/\/[^\/]*$/, ''));
        // Check if it's the exact MCP endpoint
        const mcpMatch = aud === mcpEndpoint;

        const match = startsWithMatch || baseUrlMatch || mcpMatch;
        console.log(`🔍 [OAuth Middleware] Checking audience: ${aud}, requestUrl: ${requestUrl}, match: ${match} (starts: ${startsWithMatch}, base: ${baseUrlMatch}, mcp: ${mcpMatch})`);
        return match;
      });

      if (!isValidAudience) {
        console.log(`❌ [OAuth Middleware] Token audience validation failed:`, {
          expectedAudiences: tokenData.audience,
          requestUrl,
          mcpEndpoint
        });
        return res.status(403).json({
          error: 'invalid_token',
          error_description: 'Token not valid for this resource'
        });
      }

      // console.log(`✅ [OAuth Middleware] Audience validation passed`);
    } else {
      // console.log(`🔍 [OAuth Middleware] No audience validation required (token has no audience)`);
    }

    // console.log(`✅ [OAuth Middleware] Valid token for agent ${agentId}`);
    req.tokenData = tokenData;
    next();
  };

  // GET endpoint for SSE connection establishment (Claude Web MCP protocol)
  router.get(['/', ''], validateMCPToken, async (req: Request, res: Response) => {
    const connectionId = `sse_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const userAgent = req.get('User-Agent') || 'unknown';
    const clientIP = req.ip || req.connection.remoteAddress || 'unknown';

    // Log Claude Web SSE connection specifically
    if (userAgent.includes('claude') || userAgent.includes('Claude')) {
      console.log(`🟢 [CLAUDE-WEB] SSE connection request from Claude Web:`, {
        connectionId,
        agentId: (req as any).agentId,
        userAgent: userAgent.substring(0, 50),
        host: req.get('Host')
      });
    }

    console.log(`🔗 [SSE CONNECTION] ${connectionId} - SSE connection initiated for MCP protocol`);

    // Resolve agent ID
    let agentId = (req as any).agentId || req.params.agentId;
    if (!agentId) {
      console.log(`🔗 [SSE CONNECTION] ${connectionId} - Connection terminated: No agent found`);
      return res.status(404).json({
        error: 'Agent not found',
        message: 'No agent could be resolved for this request. Ensure you are accessing a valid agent subdomain.',
        timestamp: new Date().toISOString()
      });
    }

    try {
      // Set proper SSE headers
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Cache-Control');

      console.log(`🔗 [SSE CONNECTION] ${connectionId} - SSE headers set for agent: ${agentId}`);

      // Send initial connection established event
      res.write(`event: connection\n`);
      res.write(`data: ${JSON.stringify({
        type: 'connection_established',
        connectionId,
        agentId,
        timestamp: new Date().toISOString(),
        protocol: 'mcp',
        version: LATEST_PROTOCOL_VERSION
      })}\n\n`);

      // Send MCP initialization event
      res.write(`event: initialize\n`);
      res.write(`data: ${JSON.stringify({
        jsonrpc: '2.0',
        method: 'initialize',
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {
            tools: {},
            resources: {},
            prompts: {},
            experimental: {}
          },
          clientInfo: {
            name: 'AGLIT AI MCP Server',
            version: '1.0.0'
          }
        }
      })}\n\n`);

      console.log(`🔗 [SSE CONNECTION] ${connectionId} - MCP initialization sent for agent: ${agentId}`);

      // Keep connection alive with periodic heartbeat
      const heartbeatInterval = setInterval(() => {
        try {
          res.write(`event: heartbeat\n`);
          res.write(`data: ${JSON.stringify({
            type: 'heartbeat',
            timestamp: new Date().toISOString(),
            connectionId
          })}\n\n`);
        } catch (error) {
          console.log(`🔗 [SSE CONNECTION] ${connectionId} - Heartbeat failed, cleaning up`);
          clearInterval(heartbeatInterval);
        }
      }, 30000); // 30 second heartbeat

      // Handle client disconnect
      req.on('close', () => {
        console.log(`🔗 [SSE CONNECTION] ${connectionId} - Client disconnected, cleaning up`);
        clearInterval(heartbeatInterval);
      });

      req.on('error', (error) => {
        console.log(`🔗 [SSE CONNECTION] ${connectionId} - Connection error:`, error);
        clearInterval(heartbeatInterval);
      });

      console.log(`🔗 [SSE CONNECTION] ${connectionId} - SSE connection established successfully for agent: ${agentId}`);

    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal error';
      console.log(`🔗 [SSE CONNECTION] ${connectionId} - Connection terminated with error:`, {
        error: message,
        stack: error instanceof Error ? error.stack : undefined
      });
      res.status(500).json({
        error: 'SSE connection failed',
        message,
        timestamp: new Date().toISOString()
      });
    }
  });

  router.post(['/', ''], validateMCPToken, async (req: Request, res: Response) => {
    const connectionId = `conn_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const userAgent = req.get('User-Agent') || 'unknown';
    const clientIP = req.ip || req.connection.remoteAddress || 'unknown';

    // Log Claude Web requests specifically for debugging
    if (userAgent.includes('claude') || userAgent.includes('Claude')) {
      console.log(`🟢 [CLAUDE-WEB] MCP request from Claude Web:`, {
        method: req.body?.method || 'unknown',
        agentId: (req as any).agentId,
        userAgent: userAgent.substring(0, 50)
      });
    }

    // Verbose connection logging disabled - uncomment for debugging
    // console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - MCP connection initiated:`, {
    //   userAgent, clientIP, host: req.get('Host'), url: req.originalUrl, method: req.method, timestamp: new Date().toISOString()
    // });

    // Try direct host-to-agent lookup first (for external tunnels)
    const host = req.get('Host');
    let agentId = (req as any).agentId || req.params.agentId;

    // console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - Agent resolution:`, {
    //   agentId, host, resolvedFrom: (req as any).agentId ? 'middleware' : 'params'
    // });

    // Require agent resolution - no fallbacks
    if (!agentId) {
      console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - Connection terminated: No agent found`);
      return res.status(404).json({
        error: 'Agent not found',
        message: 'No agent could be resolved for this request. Ensure you are accessing a valid agent subdomain.',
        timestamp: new Date().toISOString()
      });
    }

    const version = (req as any).agentVersion;

    const body = req.body;
    // console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - Processing request:`, {
    //   agentId, version, bodyType: Array.isArray(body) ? 'array' : typeof body,
    //   requestCount: Array.isArray(body) ? body.length : 1, method: body?.method || 'unknown', hasTokenData: !!(req as any).tokenData
    // });

    const handlePayload = async (payload: any) => {
      // console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - Handling payload:`, {
      //   method: payload?.method, id: payload?.id, hasParams: !!payload?.params
      // });
      return handleJsonRpcRequest(payload, agentId, version);
    };

    try {
      let responseData;
      if (Array.isArray(body)) {
        const responses = await Promise.all(body.map(handlePayload));
        const filtered = responses.filter(response => response !== undefined);
        responseData = filtered;
        if (filtered.length === 0) {
          // console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - Sending 204 No Content (array, no responses)`);
          res.status(204).end();
        } else {
          // console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - Sending JSON response (array):`, { responseCount: filtered.length });
          res.json(filtered);
        }
      } else {
        const response = await handlePayload(body);
        responseData = response;
        if (!response) {
          // console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - Sending 204 No Content (single, no response)`);
          res.status(204).end();
        } else {
          // console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - Sending JSON response (single):`, {
          //   responseType: typeof response, hasResult: 'result' in response, hasError: 'error' in response
          // });
          res.json(response);
        }
      }

      // console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - Connection completed successfully`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal error';
      console.log(`🔗 [CONNECTION LIFECYCLE] ${connectionId} - Connection terminated with error:`, {
        error: message,
        stack: error instanceof Error ? error.stack : undefined
      });
      res.status(500).json(createJsonRpcError(null, -32603, message));
    }
  });

  // Create and register StorageManager first (required by all other services)
  const storageManager = new StorageManager();
  container.registerInstance('StorageManager', storageManager);

  // Initialize OAuth manager and register in container
  const oauthManager = container.resolve(OAuthManager);
  container.registerInstance('OAuthManager', oauthManager);

  // Use existing ToolRegistry from container (created in main.ts)
  const toolRegistry = container.resolve('ToolRegistry') as ToolRegistry;

  // Use existing AgentManagementService from container (created in main.ts)
  const agentManagementService = container.resolve('AgentManagementService') as AgentManagementService;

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
        const terminalProvider = container.resolve(TerminalProvider);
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
  router.get('/.well-known/oauth-authorization-server', async (req: SubdomainRequest, res: Response) => {
    const userAgent = req.get('User-Agent') || 'unknown';
    console.log(`🔍 [OAuth Discovery] Request from: ${userAgent.substring(0, 60)}`);

    try {
      const agentId = await getResolvedAgentId(req);

      // Get the proper subdomain hash from remote access service
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agentId);

      let baseUrl = process.env.OAUTH_BASE_URL;
      if (!baseUrl) {
        if (remoteMapping && remoteMapping.enabled && remoteMapping.subdomainHash) {
          // Use the proper hashed subdomain URL
          baseUrl = `https://${remoteMapping.subdomainHash}.aglit.ai`;
        } else {
          // Fallback to request-based URL, but ensure HTTPS for aglit.ai domains
          const host = req.get('host') || 'localhost:8081';
          const protocol = host.includes('.aglit.ai') ? 'https' : (req.protocol || 'http');
          baseUrl = `${protocol}://${host}`;
        }
      }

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
      // If no agent can be resolved, we cannot provide OAuth metadata since it's agent-specific
      console.log(`❌ [OAuth Discovery] No agent resolved, cannot provide OAuth metadata`);
      res.status(404).json({ error: 'Agent not found' });
      return;
    }
  });

  /**
   * OAuth Protected Resource Metadata Endpoint (RFC 8707)
   * Provides information about OAuth protected resources and their required scopes
   */
  router.get('/.well-known/oauth-protected-resource', async (req: SubdomainRequest, res: Response) => {
    const userAgent = req.get('User-Agent') || 'unknown';
    console.log(`🔍 [OAuth Protected Resource] Request from: ${userAgent.substring(0, 60)}`);

    try {
      const agentId = await getResolvedAgentId(req);

      // Get the proper subdomain hash from remote access service
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agentId);

      let baseUrl = process.env.OAUTH_BASE_URL;
      if (!baseUrl) {
        if (remoteMapping && remoteMapping.enabled && remoteMapping.subdomainHash) {
          // Use the proper hashed subdomain URL
          baseUrl = `https://${remoteMapping.subdomainHash}.aglit.ai`;
        } else {
          // Fallback to request-based URL, but ensure HTTPS for aglit.ai domains
          const host = req.get('host') || 'localhost:8081';
          const protocol = host.includes('.aglit.ai') ? 'https' : (req.protocol || 'http');
          baseUrl = `${protocol}://${host}`;
        }
      }

      console.log(`🔍 [OAuth Protected Resource] Returning metadata for agent ${agentId}`);

      const protectedResourceMetadata = {
        resource: baseUrl,
        scopes_supported: ['mcp:read', 'mcp:execute'],
        bearer_methods_supported: ['header'],
        resource_documentation: `${baseUrl}/.well-known/mcp-server`,
        authorization_servers: [`${baseUrl}/.well-known/oauth-authorization-server`]
      };

      res.header('Access-Control-Allow-Origin', '*');
      res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.header('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.header('Content-Type', 'application/json');

      res.json(protectedResourceMetadata);
    } catch (error) {
      console.error(`❌ [OAuth Protected Resource] Error for agent resolution:`, error);
      res.status(500).json({
        error: 'Agent resolution failed',
        message: 'Could not resolve agent for OAuth protected resource metadata'
      });
    }
  });

  /**
   * OAuth Authorization Server Discovery (Duplicate Path Handler)
   * Handles Claude Web's URL duplication bug: /.well-known/oauth-authorization-server/.well-known/oauth-authorization-server
   */
  router.get('/.well-known/oauth-authorization-server/.well-known/oauth-authorization-server', async (req: SubdomainRequest, res: Response) => {
    const userAgent = req.get('User-Agent') || 'unknown';
    console.log(`🔍 [OAuth Discovery Duplicate] Claude Web URL duplication detected from: ${userAgent.substring(0, 60)}`);

    // Redirect to the correct OAuth discovery endpoint
    res.redirect(301, '/.well-known/oauth-authorization-server');
  });

  /**
   * MCP Server Discovery Endpoint (RFC-compliant)
   * Required by Claude and other MCP clients for server discovery
   */
  router.get('/.well-known/mcp-server', async (req: SubdomainRequest, res: Response) => {
    const userAgent = req.get('User-Agent') || 'unknown';
    console.log(`🔍 [MCP Discovery] Request from: ${userAgent.substring(0, 60)}`);

    try {
      const agentId = await getResolvedAgentId(req);

      // Get agent information for server metadata
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({
          error: 'Agent not found',
          agentId
        });
      }

      // Get the proper subdomain hash from remote access service
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agentId);

      let baseUrl = process.env.OAUTH_BASE_URL;
      if (!baseUrl) {
        if (remoteMapping && remoteMapping.enabled && remoteMapping.subdomainHash) {
          // Use the proper hashed subdomain URL
          baseUrl = `https://${remoteMapping.subdomainHash}.aglit.ai`;
        } else {
          // Fallback to request-based URL, but ensure HTTPS for aglit.ai domains
          const host = req.get('host') || 'localhost:8081';
          const protocol = host.includes('.aglit.ai') ? 'https' : (req.protocol || 'http');
          baseUrl = `${protocol}://${host}`;
        }
      }

      // Build tools list to determine capabilities
      const { tools } = await buildToolList(agentId);

      const serverMetadata = {
        name: `${agent.name || agentId}-mcp-server`,
        version: agent.version || '1.0.0',
        description: agent.systemPrompt || `MCP Server for ${agent.name || agentId} with integrated tools and capabilities`,

        // MCP Protocol version (latest supported)
        protocolVersion: LATEST_PROTOCOL_VERSION,

        // Server capabilities
        capabilities: {
          tools: {
            listChanged: false  // Static tool list for now
          },
          resources: {
            subscribe: false,   // Resources not implemented yet
            listChanged: false
          },
          prompts: {
            listChanged: false  // Prompts not implemented yet
          }
        },

        // Server info (duplicate for compatibility)
        serverInfo: {
          name: `${agent.name || agentId}-mcp-server`,
          version: agent.version || '1.0.0'
        },

        // Additional metadata
        agentId,
        toolCount: tools.length,
        supportedFeatures: [
          'tools',
          'oauth-authentication',
          'dynamic-client-registration'
        ],

        // Endpoints for discovery
        endpoints: {
          tools: '/tools',
          mcp: '/',
          oauth: '/oauth/authorize'
        },

        // OAuth discovery links for Claude.ai compatibility
        oauth: {
          authorization_endpoint: `${baseUrl}/oauth/authorize`,
          token_endpoint: `${baseUrl}/oauth/token`,
          registration_endpoint: `${baseUrl}/register`,
          discovery_endpoint: `${baseUrl}/.well-known/oauth-authorization-server`
        }
      };

      console.log(`🔍 [MCP Discovery] Served metadata for agent ${agentId} with ${tools.length} tools`);

      res.json(serverMetadata);
    } catch (error) {
      console.error('MCP server discovery error:', error);
      res.status(500).json({
        error: 'Failed to generate MCP server metadata',
        message: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  /**
   * OAuth Authorization Endpoint (GET)
   * Shows authorization page to user
   */

  router.get('/oauth/authorize', async (req: SubdomainRequest, res: Response) => {
    const userAgent = req.get('User-Agent') || 'unknown';
    console.log(`🔐 [OAuth Authorize] Request from: ${userAgent.substring(0, 60)}`);
    console.log(`🔍 [OAUTH-DEBUG] Entering OAuth authorization handler`);
    try {
      console.log(`🔍 [OAUTH-DEBUG] Starting OAuth authorization request`);

      // Try getResolvedAgentId first, fallback to URL path extraction for localhost
      let agentId: string;
      try {
        agentId = await getResolvedAgentId(req);
        console.log(`🔍 [OAUTH-DEBUG] Resolved agent ID via subdomain: ${agentId}`);
      } catch (error) {
        // Fallback for localhost: extract from URL path
        agentId = req.params.agentId || 'unknown';
        console.log(`🔍 [OAUTH-DEBUG] Fallback agent ID from URL path: ${agentId}`);

        if (agentId === 'unknown') {
          console.error(`❌ [OAUTH-DEBUG] Could not resolve agent ID from subdomain or URL path`);
          throw new Error('Agent ID could not be resolved');
        }
      }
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

      // Validate client credentials using dynamic registry
      console.log(`🔍 [OAUTH-DEBUG] Checking credentials for agent: ${agentId}, client_id: ${client_id}`);
      const isDynamicClient = dynamicClientRegistry.validateClientCredentials(agentId, client_id as string);
      console.log(`🔍 [OAUTH-DEBUG] Dynamic client validation: ${isDynamicClient}`);

      // TEMPORARY: Allow failed validation due to in-memory storage reset issue
      // TODO: Implement persistent storage for DynamicClientRegistry
      if (!isDynamicClient) {
        console.log(`⚠️ [OAUTH-DEBUG] Client validation failed for client_id: ${client_id}, but allowing for now due to in-memory storage limitation`);
        console.log(`🔍 [OAUTH-DEBUG] Client follows expected format: ${(client_id as string).startsWith('mcp_')}`);

        // Basic format validation - client_id should start with 'mcp_' and contain agent ID
        if (!(client_id as string).startsWith('mcp_') || !(client_id as string).includes(agentId)) {
          console.log(`❌ [OAUTH-DEBUG] Client ID format validation failed for: ${client_id}`);
          return res.status(400).json({
            error: 'invalid_client',
            error_description: 'The client credentials are invalid'
          });
        }
      }

      // Check if remote access is enabled
      console.log(`🔍 [OAUTH-DEBUG] Getting remote access config for agent: ${agentId}`);
      try {
        const remoteConfig = await oauthCredService.getRemoteAccessConfig(agentId);
        console.log(`🔍 [OAUTH-DEBUG] Remote config: ${JSON.stringify(remoteConfig)}`);
        if (!remoteConfig.enabled) {
          console.log(`🔍 [OAUTH-DEBUG] Remote access not enabled, proceeding anyway for debug`);
        }
      } catch (error) {
        console.error(`❌ [OAUTH-DEBUG] Error getting remote config:`, error);
        console.log(`🔍 [OAUTH-DEBUG] Proceeding anyway for debug`);
      }

      // Check if this is an approval/denial action
      const action = req.query.action;

      if (action === 'approve') {
        console.log(`✅ [OAUTH-SERVER] User approved authorization for agent ${agentId} from client ${client_id}`);

        // Validate API key
        const api_key = req.query.api_key as string;
        if (!api_key || !(await isValidApiKey(agentId, api_key))) {
          const callbackUrl = new URL(redirect_uri as string);
          callbackUrl.searchParams.set('error', 'access_denied');
          callbackUrl.searchParams.set('error_description', 'Invalid API key for this agent');
          if (state) callbackUrl.searchParams.set('state', state as string);

          console.log(`❌ [OAUTH-SERVER] Invalid API key for agent ${agentId}`);
          res.redirect(callbackUrl.toString());
          return;
        }

        // Generate authorization code
        const authCode = crypto.randomBytes(32).toString('hex');
        console.log(`✅ [OAUTH-SERVER] Generated authorization code for approved request`);

        // Store the authorization code for token exchange
        authorizationCodes.set(authCode, {
          code: authCode,
          clientId: client_id as string,
          agentId: agentId,
          scope: scope as string,
          redirectUri: redirect_uri as string,
          codeChallenge: code_challenge as string,
          codeChallengeMethod: code_challenge_method as string,
          expiresAt: new Date(Date.now() + (10 * 60 * 1000)), // 10 minutes
          resource: resource as string
        });

        // Redirect to callback with authorization code
        const callbackUrl = new URL(redirect_uri as string);
        callbackUrl.searchParams.set('code', authCode);
        if (state) callbackUrl.searchParams.set('state', state as string);

        console.log(`🔄 [OAUTH-SERVER] Redirecting to callback: ${callbackUrl.toString()}`);
        res.redirect(callbackUrl.toString());
        return;
      }

      if (action === 'deny') {
        console.log(`❌ [OAUTH-SERVER] User denied authorization for agent ${agentId} from client ${client_id}`);

        // Redirect to callback with error
        const callbackUrl = new URL(redirect_uri as string);
        callbackUrl.searchParams.set('error', 'access_denied');
        callbackUrl.searchParams.set('error_description', 'User denied the authorization request');
        if (state) callbackUrl.searchParams.set('state', state as string);

        console.log(`🔄 [OAUTH-SERVER] Redirecting to callback with denial: ${callbackUrl.toString()}`);
        res.redirect(callbackUrl.toString());
        return;
      }

      // Show authorization form (no action parameter)
      console.log(`📋 [OAUTH-SERVER] Showing authorization form for agent ${agentId} from client ${client_id}`);

      const authForm = `
        <!DOCTYPE html>
        <html>
        <head>
          <title>Authorize Application</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 50px auto; padding: 20px; }
            .auth-form { background: #f9f9f9; padding: 20px; border-radius: 8px; border: 1px solid #ddd; }
            .app-info { background: #e8f4fd; padding: 15px; border-radius: 6px; margin-bottom: 20px; }
            .scopes { background: #fff; padding: 15px; border-radius: 6px; margin: 15px 0; }
            .scope-item { margin: 5px 0; }
            .api-key-input { margin: 15px 0; }
            .api-key-input label { display: block; margin-bottom: 5px; font-weight: bold; }
            .api-key-input input { width: 100%; padding: 10px; border: 1px solid #ddd; border-radius: 4px; font-family: monospace; }
            .buttons { margin-top: 20px; text-align: center; }
            .btn { padding: 12px 24px; margin: 0 10px; border: none; border-radius: 6px; cursor: pointer; font-size: 14px; }
            .btn-approve { background: #007bff; color: white; }
            .btn-deny { background: #6c757d; color: white; }
            .btn:hover { opacity: 0.9; }
            .btn:disabled { opacity: 0.5; cursor: not-allowed; }
          </style>
          <script>
            function handleApprove() {
              const apiKey = document.getElementById('api_key').value.trim();
              if (!apiKey) {
                alert('Please enter your API key');
                return;
              }

              // Use GET request with API key as parameter to avoid CSP form-action issues
              const currentUrl = new URL(window.location.href);
              currentUrl.searchParams.set('action', 'approve');
              currentUrl.searchParams.set('api_key', apiKey);
              window.location.href = currentUrl.toString();
            }

            function handleDeny() {
              const currentUrl = new URL(window.location.href);
              currentUrl.searchParams.set('action', 'deny');
              window.location.href = currentUrl.toString();
            }
          </script>
        </head>
        <body>
          <div class="auth-form">
            <h2>Authorize Application</h2>
            <div class="app-info">
              <strong>Application:</strong> ${client_id}<br>
              <strong>Agent:</strong> ${agentId}<br>
              <strong>Redirect URI:</strong> ${redirect_uri}
            </div>
            <div class="scopes">
              <strong>Requested permissions:</strong>
              <div class="scope-item">• Read MCP tools and resources</div>
              <div class="scope-item">• Execute MCP tools</div>
            </div>
            <div class="api-key-input">
              <label for="api_key">API Key for ${agentId}:</label>
              <input type="password" id="api_key" name="api_key" placeholder="Enter your API key" required>
            </div>
            <div class="buttons">
              <button onclick="handleApprove()" class="btn btn-approve">Approve</button>
              <button onclick="handleDeny()" class="btn btn-deny">Deny</button>
            </div>
          </div>
        </body>
        </html>
      `;

      res.send(authForm);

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
    // Helper function to safely create URL and handle errors
    const createSafeRedirectUrl = (redirectUri: string, errorType: string, errorDescription: string, state?: string) => {
      try {
        if (!redirectUri || typeof redirectUri !== 'string') {
          throw new Error('Invalid redirect URI');
        }
        const url = new URL(redirectUri);
        url.searchParams.set('error', errorType);
        url.searchParams.set('error_description', errorDescription);
        if (state) url.searchParams.set('state', state);
        return url.toString();
      } catch (error) {
        console.error(`❌ [OAUTH-SERVER] Failed to create redirect URL for ${redirectUri}:`, error);
        // Return a JSON error response instead of redirect
        return null;
      }
    };

    try {
      const agentId = await getResolvedAgentId(req);
      const {
        client_id,
        redirect_uri,
        scope,
        state,
        code_challenge,
        code_challenge_method,
        resource, // RFC 8707 Resource Indicators
        api_key,
        decision
      } = req.body;

      if (decision !== 'allow') {
        const redirectUrl = createSafeRedirectUrl(redirect_uri, 'access_denied', 'User denied access', state);
        if (redirectUrl) {
          return res.redirect(redirectUrl);
        } else {
          return res.status(400).json({
            error: 'access_denied',
            error_description: 'User denied access - invalid redirect URI'
          });
        }
      }

      // Validate API key
      if (!api_key || !(await isValidApiKey(agentId, api_key))) {
        const redirectUrl = createSafeRedirectUrl(redirect_uri, 'access_denied', 'Invalid API key for this agent', state);
        if (redirectUrl) {
          return res.redirect(redirectUrl);
        } else {
          return res.status(400).json({
            error: 'access_denied',
            error_description: 'Invalid API key for this agent - invalid redirect URI'
          });
        }
      }

      // Generate authorization code
      const authCode = crypto.randomBytes(16).toString('hex');
      const codeData: AuthorizationCode = {
        code: authCode,
        agentId: agentId,
        clientId: client_id,
        apiKey: api_key, // Store API key for access token generation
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

      console.log(`✅ [OAUTH-SERVER] Generated authorization code for API key -> agent ${agentId}`);

      // Redirect back to client with authorization code
      try {
        if (!redirect_uri || typeof redirect_uri !== 'string') {
          throw new Error('Invalid redirect URI');
        }

        // Safe URL construction with comprehensive validation
        let successUrl;
        try {
          successUrl = new URL(redirect_uri);
        } catch (urlError) {
          console.error(`❌ [OAUTH-SERVER] Invalid redirect URI format: ${redirect_uri}`, urlError);
          throw new Error(`Invalid redirect URI format: ${redirect_uri}`);
        }

        successUrl.searchParams.set('code', authCode);
        if (state) successUrl.searchParams.set('state', state);

        res.redirect(successUrl.toString());
      } catch (urlError) {
        console.error(`❌ [OAUTH-SERVER] Invalid redirect URI for success case:`, urlError);
        return res.status(400).json({
          error: 'invalid_request',
          error_description: 'Invalid redirect URI provided'
        });
      }

    } catch (error) {
      console.error(`❌ [OAUTH-SERVER] Authorization decision error:`, error);

      // Safely handle redirect URI in error case
      try {
        if (req.body.redirect_uri && typeof req.body.redirect_uri === 'string') {
          // Safe URL construction with comprehensive validation
          let errorUrl;
          try {
            errorUrl = new URL(req.body.redirect_uri);
          } catch (urlError) {
            console.error(`❌ [OAUTH-SERVER] Invalid redirect URI format in error handler: ${req.body.redirect_uri}`, urlError);
            // Fallback to JSON error response
            return res.status(400).json({
              error: 'invalid_request',
              error_description: 'Invalid redirect URI format'
            });
          }

          errorUrl.searchParams.set('error', 'server_error');
          errorUrl.searchParams.set('error_description', 'Internal server error');
          res.redirect(errorUrl.toString());
        } else {
          // No valid redirect URI, return JSON error
          res.status(400).json({
            error: 'server_error',
            error_description: 'Internal server error - invalid redirect URI'
          });
        }
      } catch (urlError) {
        console.error(`❌ [OAUTH-SERVER] Invalid redirect URI in error handler:`, urlError);
        res.status(400).json({
          error: 'server_error',
          error_description: 'Internal server error - malformed redirect URI'
        });
      }
    }
  });

  /**
   * OAuth Token Endpoint (POST)
   * Exchanges authorization code for access token
   */
  router.post('/oauth/token', async (req: SubdomainRequest, res: Response) => {
    try {
      const agentId = (req as any).agentId;
      if (!agentId) {
        return res.status(400).json({
          error: 'invalid_request',
          error_description: 'Agent ID could not be resolved from request'
        });
      }
      let {
        grant_type,
        code,
        client_id,
        client_secret,
        redirect_uri,
        code_verifier,
        refresh_token,
        resource // RFC 8707 Resource Indicators
      } = req.body;

      // Extract client credentials from Authorization header if not in body (RFC 6749 Section 2.3.1)
      if (!client_id || !client_secret) {
        const authHeader = req.get('Authorization');
        if (authHeader && authHeader.startsWith('Basic ')) {
          try {
            const credentials = Buffer.from(authHeader.slice(6), 'base64').toString('utf-8');
            const [extractedClientId, extractedClientSecret] = credentials.split(':', 2);
            if (extractedClientId && extractedClientSecret) {
              client_id = client_id || extractedClientId;
              client_secret = client_secret || extractedClientSecret;
            }
          } catch (error) {
            console.log(`🔄 [TOKEN REFRESH] Failed to parse Authorization header:`, error);
          }
        }
      }

      console.log(`🔄 [TOKEN REFRESH] Token request received:`, {
        grant_type,
        client_id,
        hasCode: !!code,
        hasRefreshToken: !!refresh_token,
        agentId,
        timestamp: new Date().toISOString()
      });

      if (grant_type === 'refresh_token') {
        return await handleRefreshToken(req, res, refresh_token, client_id, client_secret);
      }

      if (grant_type !== 'authorization_code') {
        console.log(`🔄 [TOKEN REFRESH] Unsupported grant type: ${grant_type}`);
        return res.status(400).json({
          error: 'unsupported_grant_type',
          error_description: 'Only authorization_code and refresh_token grants are supported'
        });
      }

      // Validate client credentials (check both legacy and dynamic registry)
      const legacyValid = oauthCredService.validateClientCredentials(agentId, client_id, client_secret);
      const dynamicValid = dynamicClientRegistry.validateClientCredentials(agentId, client_id, client_secret);

      console.log(`🔄 [TOKEN VALIDATION] Credential validation:`, {
        agentId,
        client_id,
        legacyValid,
        dynamicValid,
        hasClientSecret: !!client_secret
      });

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
      // Always include the agent's MCP endpoints as audience
      const baseUrl = req.get('host') || 'localhost:8081';
      const mcpEndpoint = `${req.protocol || 'http'}://${baseUrl}/mcp`;
      const toolsEndpoint = `${req.protocol || 'http'}://${baseUrl}/tools`;
      const rootEndpoint = `${req.protocol || 'http'}://${baseUrl}/`;
      audience.push(mcpEndpoint);
      audience.push(toolsEndpoint);
      audience.push(rootEndpoint);

      const tokenData: AccessToken = {
        token: accessToken,
        agentId: agentId,
        clientId: client_id,
        apiKey: codeData.apiKey, // Include API key for validation
        resource: finalResource,
        scope: codeData.scope || 'mcp:read mcp:execute',
        audience: audience,
        expiresAt: new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000) // 100 years (effectively never expires)
      };

      accessTokens.set(accessToken, tokenData);

      // Store refresh token
      refreshTokens.set(refreshToken, {
        clientId: client_id,
        agentId: agentId,
        scope: tokenData.scope || 'mcp:read mcp:execute',
        expiresAt: new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000), // 100 years (effectively never expires)
        resource: finalResource
      });

      // Remove used authorization code
      authorizationCodes.delete(code);

      // Update last used timestamp
      oauthCredService.updateLastUsed(agentId);

      console.log(`🎫 [OAUTH-SERVER] Issued access token for client ${client_id} -> agent ${agentId}:`, {
        tokenPrefix: accessToken.substring(0, 8) + '...',
        expiresAt: tokenData.expiresAt.toISOString(),
        expiresInYears: 100,
        audienceCount: audience.length,
        audience: audience
      });

      const tokenResponse: any = {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3153600000, // 100 years in seconds (effectively never expires)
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
    const userAgent = req.get('User-Agent') || 'unknown';
    console.log(`🔐 [Client Registration] Request from: ${userAgent.substring(0, 60)}`);

    try {
      const agentId = await getResolvedAgentId(req);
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
  router.get('/tools', validateMCPToken, async (req: Request, res: Response) => {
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
  router.get('/versions', validateMCPToken, async (req: Request, res: Response) => {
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


  // Health endpoint removed - consolidated with the more comprehensive one below



  // Token revocation endpoint
  router.post('/oauth/revoke', async (req: SubdomainRequest, res: Response) => {
    try {
      const { token, token_type_hint } = req.body;
      const agentId = await getResolvedAgentId(req);

      console.log(`🔐 [TOKEN REVOCATION] Revoking token:`, {
        agentId,
        tokenPrefix: token ? token.substring(0, 8) + '...' : 'none',
        tokenTypeHint: token_type_hint,
        timestamp: new Date().toISOString()
      });

      let revoked = false;

      // Try to revoke as access token
      if (accessTokens.has(token)) {
        const tokenData = accessTokens.get(token);
        if (tokenData && tokenData.agentId === agentId) {
          accessTokens.delete(token);
          revoked = true;
          console.log(`🔐 [TOKEN REVOCATION] Access token revoked successfully for agent ${agentId}`);
        }
      }

      // Try to revoke as refresh token
      if (refreshTokens.has(token)) {
        const tokenData = refreshTokens.get(token);
        if (tokenData && tokenData.agentId === agentId) {
          refreshTokens.delete(token);
          revoked = true;
          console.log(`🔐 [TOKEN REVOCATION] Refresh token revoked successfully for agent ${agentId}`);
        }
      }

      if (revoked) {
        console.log(`🔐 [TOKEN REVOCATION] Token revocation completed for agent ${agentId}`);
      } else {
        console.log(`🔐 [TOKEN REVOCATION] Token not found or access denied for agent ${agentId}`);
      }

      // Always return 200 OK per RFC 7009 (don't leak token existence)
      res.status(200).json({ revoked: true });

    } catch (error) {
      console.error(`🔐 [TOKEN REVOCATION] Error:`, error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Token revocation failed'
      });
    }
  });

  // Health/connection monitoring endpoint
  router.get('/health', validateMCPToken, async (req: Request, res: Response) => {
    const stats = {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      connections: {
        activeTokens: accessTokens.size,
        refreshTokens: refreshTokens.size,
        authCodes: authorizationCodes.size
      },
      uptime: process.uptime(),
      version: '1.0.0'
    };

    // console.log(`💓 [HEALTH CHECK] MCP health check requested:`, stats);
    res.json(stats);
  });

  // Expose MCP service methods
  (router as any).getOAuthManager = () => oauthManager;
  (router as any).getToolRegistry = () => toolRegistry;
  (router as any).getAgentManagementService = () => agentManagementService;
  (router as any).getMCPServer = () => mcpServer;
  (router as any).startMCPServer = startMCPServer;
  (router as any).stopMCPServer = stopMCPServer;
  (router as any).isServiceInitialized = () => true; // Router is always initialized

  // Expose token management for API key integration
  (router as any).revokeTokensForAgent = (agentId: string) => {
    console.log(`🔐 [TOKEN REVOCATION] Revoking all tokens for agent ${agentId} (API key deleted)`);
    let revokedCount = 0;

    // Revoke all access tokens for this agent
    for (const [token, data] of accessTokens.entries()) {
      if (data.agentId === agentId) {
        accessTokens.delete(token);
        revokedCount++;
      }
    }

    // Revoke all refresh tokens for this agent
    for (const [token, data] of refreshTokens.entries()) {
      if (data.agentId === agentId) {
        refreshTokens.delete(token);
        revokedCount++;
      }
    }

    console.log(`🔐 [TOKEN REVOCATION] Revoked ${revokedCount} tokens for agent ${agentId}`);
    return revokedCount;
  };

  // Catch-all route for logging unmatched requests (must be last)
  router.use('*', (req: Request, res: Response) => {
    const userAgent = req.get('User-Agent') || 'unknown';
    const method = req.method;
    const path = req.originalUrl || req.url;
    const agentId = (req as any).agentId || 'unknown';

    console.log(`🚫 [MCP 404] Unmatched route - Agent: ${agentId}, Method: ${method}, Path: ${path}, User-Agent: ${userAgent.substring(0, 60)}`);

    // Return a helpful error with available endpoints
    res.status(404).json({
      error: 'Route not found',
      method,
      path,
      agentId,
      availableEndpoints: [
        'GET /.well-known/oauth-authorization-server',
        'GET /.well-known/oauth-authorization-server/.well-known/oauth-authorization-server (duplicate path handler)',
        'GET /.well-known/oauth-protected-resource',
        'GET /.well-known/mcp-server',
        'GET /oauth/authorize',
        'POST /oauth/token',
        'POST /register',
        'GET /mcp (SSE connection)',
        'POST /mcp (JSON-RPC)',
        'GET /tools',
        'GET /versions',
        'GET /health'
      ],
      timestamp: new Date().toISOString()
    });
  });

  return router;
}

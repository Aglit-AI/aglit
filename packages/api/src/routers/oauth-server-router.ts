import * as crypto from 'crypto';
import { Response, Router } from 'express';
import { container } from 'tsyringe';
import { createSubdomainResolver, getResolvedAgentId, SubdomainRequest } from '../middleware/subdomain-resolver';
import { ClientRegistrationRequest, DynamicClientRegistry } from '../services/dynamic-client-registry';
import { OAuthCredentialService } from '../services/oauth-credential-service';
import { RemoteAccessService } from '../services/remote-access-service';

interface OAuthRequest extends SubdomainRequest {
  agentId?: string;
}

interface ResourceIndicator {
  resource: string;
  scope?: string;
}

interface AuthorizationCode {
  code: string;
  agentId: string;
  clientId: string;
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

// In-memory stores (consider Redis for production)
const authorizationCodes = new Map<string, AuthorizationCode>();
const accessTokens = new Map<string, AccessToken>();

/**
 * Middleware to restrict client management endpoints on public deployments
 * Only allows registration (POST /register), blocks update/delete operations
 */
function restrictPublicClientManagement(req: OAuthRequest, res: Response, next: any) {
  const host = req.get('Host') || '';

  // Check if this is a public external deployment (e.g., *.aglit.ai domains)
  const isPublicDeployment = host.includes('.aglit.ai') && !host.includes('localhost');

  if (isPublicDeployment) {
    return res.status(403).json({
      error: 'access_denied',
      error_description: 'Client management operations are not available on public deployments'
    });
  }

  next();
}

export function createOAuthServerRouter(): Router {
  const router = Router();
  const oauthCredService = container.resolve(OAuthCredentialService);
  const dynamicClientRegistry = container.resolve(DynamicClientRegistry);

  // Add subdomain resolution middleware for multi-tenant routing
  router.use(createSubdomainResolver({
    allowLocalhost: true,
    fallbackAgentId: 'executive-assistant-default'
  }));

  // RFC 7591 Dynamic Client Registration Endpoints

  // Client Registration Endpoint (RFC 7591 Section 2)
  router.post('/register', async (req: OAuthRequest, res: Response) => {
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

  // Client Configuration Retrieval (RFC 7591 Section 3.1)
  router.get('/register/:client_id', restrictPublicClientManagement, async (req: OAuthRequest, res: Response) => {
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

  // Client Configuration Update (RFC 7591 Section 3.2)
  router.put('/register/:client_id', restrictPublicClientManagement, async (req: OAuthRequest, res: Response) => {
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

  // Client Deletion (RFC 7591 Section 3.3)
  router.delete('/register/:client_id', restrictPublicClientManagement, async (req: OAuthRequest, res: Response) => {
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

  // OAuth Discovery Metadata Endpoint (supports both :agentId and subdomain routing)
  router.get(['/.well-known/oauth-authorization-server', '/:agentId/.well-known/oauth-authorization-server'], async (req: OAuthRequest, res: Response) => {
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
        const protocol = host.includes('.aglit.ai') ? 'https' : req.protocol;
        baseUrl = `${protocol}://${host}`;
      }
    }

    // For subdomain routing, use root paths; for :agentId routing, use /external paths
    const isSubdomainRouting = req.resolvedAgent && req.resolvedAgent.isVerified;
    const basePath = isSubdomainRouting ? '' : `/external/${agentId}`;

    const metadata = {
      issuer: `${baseUrl}${basePath}`,
      authorization_endpoint: `${baseUrl}${basePath}/oauth/authorize`,
      token_endpoint: `${baseUrl}${basePath}/oauth/token`,

      // RFC 7591 Dynamic Client Registration
      registration_endpoint: `${baseUrl}${basePath}/register`,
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

    res.json(metadata);
  });

  // OAuth Authorization Endpoint (supports both :agentId and subdomain routing)
  router.get(['/oauth/authorize', '/:agentId/oauth/authorize'], async (req: OAuthRequest, res: Response) => {
    try {
      const agentId = await getResolvedAgentId(req);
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

      // Validate resource parameter (RFC 8707)
      if (resource && typeof resource === 'string') {
        try {
          const resourceUrl = new URL(resource);
          // Ensure resource matches the intended MCP server
          const expectedHost = req.get('host');
          if (resourceUrl.host !== expectedHost) {
            console.log(`⚠️ [OAuth] Resource mismatch: ${resourceUrl.host} vs ${expectedHost}`);
            // Allow but log for now - strict validation can be enabled later
          }
        } catch (error) {
          return res.status(400).json({
            error: 'invalid_request',
            error_description: 'Invalid resource parameter format'
          });
        }
      }

      // Check if remote access is enabled
      const remoteConfig = await oauthCredService.getRemoteAccessConfig(agentId!);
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
      console.error(`❌ [OAUTH-SERVER] Authorization error for agent ${req.params.agentId}:`, error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Internal server error'
      });
    }
  });

  // OAuth Authorization Decision Endpoint (POST from authorization page)
  router.post(['/oauth/authorize', '/:agentId/oauth/authorize'], async (req: OAuthRequest, res: Response) => {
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
      if (!user_email || !oauthCredService.isUserAllowed(agentId!, user_email)) {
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
      console.error(`❌ [OAUTH-SERVER] Authorization decision error for agent ${req.params.agentId}:`, error);
      const errorUrl = new URL(req.body.redirect_uri);
      errorUrl.searchParams.set('error', 'server_error');
      errorUrl.searchParams.set('error_description', 'Internal server error');
      res.redirect(errorUrl.toString());
    }
  });

  // OAuth Token Endpoint (supports both :agentId and subdomain routing)
  router.post(['/oauth/token', '/:agentId/oauth/token'], async (req: OAuthRequest, res: Response) => {
    try {
      const agentId = await getResolvedAgentId(req);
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
        resource: finalResource,
        scope: codeData.scope || 'mcp:read mcp:execute',
        audience: audience,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000) // 1 hour
      };

      accessTokens.set(accessToken, tokenData);

      // Remove used authorization code
      authorizationCodes.delete(code);

      // Update last used timestamp
      oauthCredService.updateLastUsed(agentId!);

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
      console.error(`❌ [OAUTH-SERVER] Token error for agent ${req.params.agentId}:`, error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Internal server error'
      });
    }
  });

  // Token validation middleware for MCP routes (supports both routing methods)
  router.use(['/mcp/*', '/:agentId/mcp/*'], async (req: OAuthRequest, res: Response, next: any) => {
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

    // Get agent ID from subdomain resolution or URL parameter
    const agentId = await getResolvedAgentId(req);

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

    req.agentId = tokenData.agentId;
    next();
  });

  return router;
}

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
<html lang="en">
<head>
    <title>Authorize Access - Aglit AI</title>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link href="https://fonts.googleapis.com/css2?family=Manrope:wght@300;400;500;600;700;800&family=Sora:wght@400;500;600;700&display=swap" rel="stylesheet">
    <script src="https://cdn.tailwindcss.com"></script>
    <script>
        tailwind.config = {
            theme: {
                extend: {
                    fontFamily: {
                        'sans': ['Manrope', 'ui-sans-serif', 'system-ui'],
                        'heading': ['Sora', 'ui-sans-serif', 'system-ui']
                    },
                    colors: {
                        primary: '#2563eb',
                        'primary-foreground': '#ffffff',
                        accent: '#f1f5f9',
                        'accent-foreground': '#0f172a',
                        muted: '#f8fafc',
                        'muted-foreground': '#64748b',
                        border: '#e2e8f0',
                        destructive: '#dc2626'
                    }
                }
            }
        }
    </script>
    <style>
        .glass-card {
            background: rgba(255, 255, 255, 0.8);
            backdrop-filter: blur(12px);
            border: 1px solid rgba(255, 255, 255, 0.4);
            box-shadow: 0 35px 60px -25px rgba(15, 23, 42, 0.35);
        }
        .accent-button {
            background: linear-gradient(135deg, #0ea5e9 0%, #3b82f6 35%, #8b5cf6 100%);
            color: white;
            border: none;
            box-shadow: 0 4px 14px 0 rgba(59, 130, 246, 0.39);
            transition: all 0.3s ease;
            background-size: 200% 200%;
            animation: gradient-shift 8s ease-in-out infinite;
        }
        .accent-button:hover {
            box-shadow: 0 6px 20px rgba(59, 130, 246, 0.6);
            transform: translateY(-1px);
        }
        .accent-gradient-text {
            background: linear-gradient(135deg, #0369a1 0%, #1e40af 35%, #7c3aed 100%);
            background-clip: text;
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-size: 200% 200%;
            animation: gradient-shift 8s ease-in-out infinite;
        }
        @keyframes gradient-shift {
            0%, 100% { background-position: 0% 50%; }
            50% { background-position: 100% 50%; }
        }
        body {
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            min-height: 100vh;
        }
    </style>
</head>
<body class="font-sans antialiased">
    <div class="min-h-screen flex items-center justify-center p-4">
        <div class="w-full max-w-md">
            <!-- Main Card -->
            <div class="glass-card rounded-3xl p-8 space-y-6">
                <!-- Header -->
                <div class="text-center space-y-2">
                    <div class="inline-flex items-center justify-center w-16 h-16 bg-gradient-to-br from-blue-500 to-purple-600 rounded-2xl shadow-lg mb-4">
                        <svg class="w-8 h-8 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path>
                        </svg>
                    </div>
                    <h1 class="text-2xl font-heading font-bold text-slate-800">Authorization Request</h1>
                    <p class="text-slate-600">Connect to your Aglit AI agent</p>
                </div>

                <!-- Agent Info -->
                <div class="bg-gradient-to-r from-blue-50 to-indigo-50 rounded-xl p-4 border border-blue-100">
                    <div class="space-y-2 text-sm">
                        <div class="flex justify-between">
                            <span class="text-slate-500 font-medium">Agent:</span>
                            <span class="text-slate-700 font-semibold">${params.agentId}</span>
                        </div>
                        <div class="flex justify-between">
                            <span class="text-slate-500 font-medium">Client:</span>
                            <span class="text-slate-700 font-mono text-xs">${params.clientId}</span>
                        </div>
                    </div>
                </div>

                <!-- Permissions -->
                <div class="space-y-3">
                    <p class="text-slate-700 font-medium">This application is requesting access to:</p>
                    <div class="space-y-2">
                        <div class="flex items-center space-x-3">
                            <div class="w-2 h-2 bg-emerald-500 rounded-full"></div>
                            <span class="text-slate-600 text-sm">Read available tools and resources</span>
                        </div>
                        <div class="flex items-center space-x-3">
                            <div class="w-2 h-2 bg-emerald-500 rounded-full"></div>
                            <span class="text-slate-600 text-sm">Execute tools on your behalf</span>
                        </div>
                    </div>
                </div>

                <!-- Form -->
                <form method="POST" action="/oauth/authorize" class="space-y-4">
                    <input type="hidden" name="client_id" value="${params.clientId}">
                    <input type="hidden" name="redirect_uri" value="${params.redirectUri}">
                    <input type="hidden" name="scope" value="${params.scope}">
                    <input type="hidden" name="state" value="${params.state}">
                    <input type="hidden" name="code_challenge" value="${params.codeChallenge}">
                    <input type="hidden" name="code_challenge_method" value="${params.codeChallengeMethod}">
                    ${params.resource ? `<input type="hidden" name="resource" value="${params.resource}">` : ''}

                    <div class="space-y-2">
                        <label for="user_email" class="block text-sm font-semibold text-slate-700">
                            Email Address
                        </label>
                        <input
                            type="email"
                            id="user_email"
                            name="user_email"
                            required
                            placeholder="Enter your email address"
                            class="w-full px-4 py-3 bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all duration-200 placeholder-slate-400 text-slate-700"
                        >
                        <p class="text-xs text-amber-600 bg-amber-50 px-3 py-2 rounded-lg border border-amber-200">
                            ⚠️ Only authorized email addresses can access this agent
                        </p>
                    </div>

                    <!-- Buttons -->
                    <div class="flex space-x-3 pt-2">
                        <button
                            type="submit"
                            name="decision"
                            value="allow"
                            class="accent-button flex-1 py-3 px-6 rounded-xl font-semibold text-white text-sm"
                        >
                            ✅ Allow Access
                        </button>
                        <button
                            type="submit"
                            name="decision"
                            value="deny"
                            class="flex-1 py-3 px-6 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl font-semibold text-sm transition-colors duration-200"
                        >
                            ❌ Deny
                        </button>
                    </div>
                </form>

                <!-- Footer -->
                <div class="text-center pt-4 border-t border-slate-200">
                    <p class="text-xs text-slate-500">
                        Powered by <span class="accent-gradient-text font-semibold">Aglit AI</span>
                    </p>
                </div>
            </div>
        </div>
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

// Clean up expired tokens every 5 minutes
setInterval(cleanupExpiredCodes, 5 * 60 * 1000);

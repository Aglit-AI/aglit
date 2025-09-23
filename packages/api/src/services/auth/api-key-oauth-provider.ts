// Note: Using any for Response to avoid Express type conflicts between packages
import { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import {
  AuthorizationParams,
  OAuthServerProvider
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens
} from '@modelcontextprotocol/sdk/shared/auth.js';
import * as crypto from 'crypto';
import { inject, injectable } from 'tsyringe';
import { getResolvedAgentId } from '../../middleware/subdomain-resolver.js';
import { DynamicClientRegistry } from '../remote/dynamic-client-registry.js';
import { ApiKeyService } from './api-key-service.js';

// Configuration for OAuth debugging
export interface OAuthConfig {
  /**
   * Whether to log detailed OAuth debugging information
   */
  enableDebugLogging: boolean;
}

// Default OAuth configuration
const DEFAULT_OAUTH_CONFIG: OAuthConfig = {
  enableDebugLogging: true
};

// In-memory storage for authorization codes and tokens
interface AuthCodeData {
  clientId: string;
  agentId: string;
  apiKey: string;
  codeChallenge: string;
  redirectUri: string;
  expiresAt: Date;
}

interface TokenData {
  apiKey: string;
  agentId: string;
  clientId: string;
  scopes: string[];
  expiresAt: Date;
}

@injectable()
export class ApiKeyOAuthProvider implements OAuthServerProvider {
  private authCodes = new Map<string, AuthCodeData>();
  private accessTokens = new Map<string, TokenData>();
  private refreshTokens = new Map<string, TokenData>();
  private _clientsStore: OAuthRegisteredClientsStore;
  private oauthConfig: OAuthConfig;

  constructor(
    @inject('ApiKeyService') private apiKeyService: ApiKeyService,
    @inject('DynamicClientRegistry') private dynamicClientRegistry: DynamicClientRegistry,
    oauthConfig?: Partial<OAuthConfig>
  ) {
    // Merge provided config with defaults
    this.oauthConfig = { ...DEFAULT_OAUTH_CONFIG, ...oauthConfig };

    if (this.oauthConfig.enableDebugLogging) {
      console.log('🔍 [OAuth Provider] Initialized with config:', this.oauthConfig);
      console.log('🔍 [OAuth Provider] PKCE validation handled by MCP SDK');
    }
    // Simple in-memory client store for MCP SDK compatibility
    // We'll use the existing dynamic client registry for persistence later
    this._clientsStore = {
      getClient: async (clientId: string) => {
        // For now, return a default client configuration
        // Claude Desktop and ChatGPT Desktop will register their clients dynamically
        return {
          client_id: clientId,
          client_name: 'MCP Client',
          redirect_uris: [
            'http://localhost:8080/callback',
            'com.anthropic.claude://oauth/callback',
            'https://claude.ai/api/mcp/auth_callback',
            // Claude MCP connector callback pattern
            'https://claude.ai/connect/mcp/callback',
            // Support any Claude connector name
            'https://claude.ai/connect/*/callback'
          ],
          scope: 'mcp:read mcp:execute',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none', // Public client
        };
      },
      registerClient: async (clientInfo: any) => {
        // Generate a new client ID
        const clientId = crypto.randomUUID();
        console.log(`🔑 [OAuth] Registered new MCP client: ${clientId}`);
        return {
          client_id: clientId,
          client_name: clientInfo.client_name || 'MCP Client',
          redirect_uris: clientInfo.redirect_uris || ['http://localhost:8080/callback'],
          scope: clientInfo.scope || 'mcp:read mcp:execute',
          grant_types: clientInfo.grant_types || ['authorization_code', 'refresh_token'],
          response_types: clientInfo.response_types || ['code'],
          token_endpoint_auth_method: 'none'
        };
      }
    };
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return this._clientsStore;
  }

  /**
   * Extract agent ID from request using subdomain resolution
   */
  private async getAgentFromRequest(req: any): Promise<string> {
    try {
      // Try to get pre-resolved agent ID first
      if (req.agentId) {
        return req.agentId;
      }

      // Fall back to resolving from host header
      const agentId = await getResolvedAgentId(req);
      console.log(`🔍 [OAuth] Resolved agent ${agentId} from host: ${req.get('host')}`);
      return agentId;
    } catch (error) {
      console.error('❌ [OAuth] Failed to resolve agent from request:', error);
      throw new Error('Unable to resolve agent from subdomain. Ensure you are using the correct Cloudflare subdomain URL.');
    }
  }

  /**
   * Shows API key input form for OAuth authorization
   */
  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: any
  ): Promise<void> {
    try {
      // Resolve agent from subdomain in the request
      const agentId = await this.getAgentFromRequest(res.req || res);
      const req = res.req || res;

      console.log(`🔑 [OAuth] Authorization request for agent: ${agentId}, method: ${req.method}`);

      // Check if this is a POST request (form submission)
      if (req.method === 'POST' && req.body && req.body.api_key) {
        console.log(`🔑 [OAuth] Processing form submission for agent: ${agentId}`);
        console.log(`🔑 [OAuth] Form data:`, {
          client_id: req.body.client_id,
          state: req.body.state,
          redirect_uri: req.body.redirect_uri,
          resource: req.body.resource,
          scope: req.body.scope,
          has_api_key: !!req.body.api_key
        });

        // Process the form submission
        const redirectUrl = await this.processAuthorizationForm(req.body, req);
        console.log(`🔑 [OAuth] About to redirect to: ${redirectUrl}`);
        console.log(`🔑 [OAuth] Redirect response status will be: 302`);

        res.redirect(redirectUrl);
        console.log(`🔑 [OAuth] Redirect response sent`);
        return;
      }

      // Otherwise, show the authorization form (GET request)
      console.log(`🔑 [OAuth] Showing authorization form for agent: ${agentId}`);

      // Generate state for CSRF protection
      const state = params.state || crypto.randomUUID();

      // Set resource to stable subdomain URL if not provided
      if (!params.resource) {
        try {
          // Get stable subdomain URL using RemoteAccessService
          const { container } = await import('tsyringe');
          const remoteAccessService = container.resolve('RemoteAccessService') as any;
          const resourceUrl = await remoteAccessService.getStableSubdomainUrl(req);
          params.resource = new URL(resourceUrl);
          console.log(`🔑 [OAuth] Set resource to stable subdomain: ${resourceUrl}`);
        } catch (error) {
          console.warn(`🔑 [OAuth] Could not resolve stable subdomain for agent ${agentId}, using current host`);
          const currentProtocol = req.get('x-forwarded-proto') || req.protocol || 'https';
          const currentHost = req.get('host');
          const resourceUrl = `${currentProtocol}://${currentHost}/`;
          params.resource = new URL(resourceUrl);
          console.log(`🔑 [OAuth] Set resource to current host: ${resourceUrl}`);
        }
      }

      // Create authorization form HTML
      const authFormHtml = `
        <!DOCTYPE html>
        <html>
        <head>
          <title>Authorize MCP Access</title>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 40px; background: #f5f5f5; }
            .container { max-width: 400px; margin: 0 auto; background: white; padding: 30px; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
            h1 { color: #333; margin-bottom: 20px; }
            .form-group { margin-bottom: 20px; }
            label { display: block; margin-bottom: 8px; font-weight: 500; color: #555; }
            input[type="password"], input[type="text"] { width: 100%; padding: 12px; border: 1px solid #ddd; border-radius: 4px; font-size: 16px; }
            button { width: 100%; background: #007AFF; color: white; padding: 12px; border: none; border-radius: 4px; font-size: 16px; cursor: pointer; }
            button:hover { background: #0051D0; }
            .info { background: #f0f8ff; border: 1px solid #bee5eb; padding: 15px; border-radius: 4px; margin-bottom: 20px; font-size: 14px; }
            .client-info { background: #f8f9fa; padding: 15px; border-radius: 4px; margin-bottom: 20px; font-size: 14px; }
          </style>
        </head>
        <body>
          <div class="container">
            <h1>Authorize MCP Access</h1>

            <div class="client-info">
              <strong>Client:</strong> ${client.client_name || client.client_id}<br>
              <strong>Scopes:</strong> ${params.scopes?.join(', ') || 'mcp:read, mcp:execute'}
            </div>

            <div class="info">
              Please enter your API key to authorize this MCP client to access your agent.
            </div>

            <form method="POST" action="/authorize">
              <input type="hidden" name="client_id" value="${client.client_id}">
              <input type="hidden" name="state" value="${state}">
              <input type="hidden" name="response_type" value="code">
              ${params.codeChallenge ? `<input type="hidden" name="code_challenge" value="${params.codeChallenge}">` : ''}
              ${params.codeChallenge ? `<input type="hidden" name="code_challenge_method" value="S256">` : ''}
              <input type="hidden" name="redirect_uri" value="${params.redirectUri}">
              <input type="hidden" name="scope" value="${params.scopes?.join(' ') || 'mcp:read mcp:execute'}">
              <input type="hidden" name="resource" value="${params.resource?.toString() || ''}">

              <div class="form-group">
                <label for="api_key">API Key:</label>
                <input type="password" id="api_key" name="api_key" required placeholder="Enter your API key">
              </div>

              <button type="submit">Authorize</button>
            </form>
          </div>
        </body>
        </html>
      `;

      res.setHeader('Content-Type', 'text/html');
      res.send(authFormHtml);
    } catch (error) {
      console.error('[OAuth] Authorization error:', error);
      const errorUrl = `${params.redirectUri}?error=server_error&state=${params.state || ''}`;
      res.redirect(errorUrl);
    }
  }

  /**
   * Returns the code challenge for authorization code validation
   */
  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    const authData = this.authCodes.get(authorizationCode);
    if (!authData) {
      throw new Error('Invalid authorization code');
    }
    return authData.codeChallenge;
  }

  /**
   * Exchanges authorization code for access token after API key validation
   */
  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    codeVerifier?: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    try {
      // 🔍 DEBUG: Log all incoming parameters from MCP SDK
      console.log('🔍 [OAuth Debug] exchangeAuthorizationCode called with parameters:');
      console.log('🔍 [OAuth Debug] - client.client_id:', client.client_id);
      console.log('🔍 [OAuth Debug] - authorizationCode:', authorizationCode ? `${authorizationCode.substring(0, 10)}...` : 'undefined');
      console.log('🔍 [OAuth Debug] - codeVerifier:', codeVerifier ? `${codeVerifier.substring(0, 10)}... (length: ${codeVerifier.length})` : 'undefined');
      console.log('🔍 [OAuth Debug] - redirectUri:', redirectUri);
      console.log('🔍 [OAuth Debug] - resource:', resource?.toString());
      // Get authorization data first to extract agentId for resource URL
      const authData = this.authCodes.get(authorizationCode);
      if (authData && !resource) {
        try {
          // Get the stable subdomain URL for the resource field
          const { container } = await import('tsyringe');
          const remoteAccessService = container.resolve('RemoteAccessService') as any;
          const resourceUrl = await remoteAccessService.getSubdomainURLFromAgentId(authData.agentId);
          resource = new URL(resourceUrl);
          console.log(`✅ [OAuth] Set resource URL for agent ${authData.agentId}: ${resourceUrl}`);
        } catch (error) {
          console.warn(`⚠️ [OAuth] Failed to get stable subdomain for agent ${authData.agentId}:`, error);
        }
      }

      if (!authData) {
        throw new Error('Invalid authorization code');
      }

      // Check if code is expired
      if (authData.expiresAt < new Date()) {
        this.authCodes.delete(authorizationCode);
        throw new Error('Authorization code expired');
      }

      // Validate client
      if (authData.clientId !== client.client_id) {
        throw new Error('Client mismatch');
      }

      // Skip redirect URI validation to allow Claude callback patterns
      // Per user request: "Just let it work for any URIs for now"

      // 🔍 DEBUG: Log stored authorization data for analysis (if debug enabled)
      if (this.oauthConfig.enableDebugLogging) {
        console.log('🔍 [OAuth Debug] Stored authData:', {
          clientId: authData.clientId,
          agentId: authData.agentId,
          hasCodeChallenge: !!authData.codeChallenge,
          codeChallengeLength: authData.codeChallenge?.length,
          codeChallenge: authData.codeChallenge ? `${authData.codeChallenge.substring(0, 10)}...` : 'undefined',
          expiresAt: authData.expiresAt
        });
      }

      // PKCE validation is handled by MCP SDK before this method is called
      // The SDK validates PKCE internally using the pkce-challenge library
      if (authData.codeChallenge) {
        console.log('✅ [OAuth] PKCE validation completed by MCP SDK');
        if (this.oauthConfig.enableDebugLogging) {
          console.log('🔍 [OAuth Debug] MCP SDK handled PKCE validation internally');
          console.log('🔍 [OAuth Debug] Challenge was present, validation passed before reaching provider');
        }
      } else {
        if (this.oauthConfig.enableDebugLogging) {
          console.log('ℹ️ [OAuth] No PKCE challenge - proceeding with basic OAuth flow');
        }
      }

      // Validate API key
      const isValidApiKey = await this.apiKeyService.validateApiKey(authData.agentId, authData.apiKey);
      if (!isValidApiKey) {
        throw new Error('Invalid API key');
      }

      // Generate tokens
      const accessToken = 'ak_' + crypto.randomBytes(32).toString('hex');
      const refreshToken = 'rt_' + crypto.randomBytes(32).toString('hex');
      const expiresIn = 3600; // 1 hour
      const expiresAt = new Date(Date.now() + expiresIn * 1000);

      // Store token data
      const tokenData: TokenData = {
        apiKey: authData.apiKey,
        agentId: authData.agentId,
        clientId: client.client_id,
        scopes: ['mcp:read', 'mcp:execute'],
        expiresAt
      };

      this.accessTokens.set(accessToken, tokenData);
      this.refreshTokens.set(refreshToken, { ...tokenData, expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) }); // 30 days

      // Clean up authorization code
      this.authCodes.delete(authorizationCode);

      console.log(`✅ [OAuth] Issued access token for agent ${authData.agentId}`);

      // Get the stable subdomain URL for the resource field
      const { container } = await import('tsyringe');
      const remoteAccessService = container.resolve('RemoteAccessService') as any;
      let resourceUrl: string | undefined;

      try {
        resourceUrl = await remoteAccessService.getSubdomainURLFromAgentId(authData.agentId);
        console.log(`✅ [OAuth] Resource URL for agent ${authData.agentId}: ${resourceUrl}`);
      } catch (error) {
        console.warn(`⚠️ [OAuth] Failed to get stable subdomain for agent ${authData.agentId}:`, error);
      }

      const response: any = {
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: expiresIn,
        token_type: 'Bearer',
        scope: tokenData.scopes.join(' ')
      };

      if (resourceUrl) {
        response.resource = resourceUrl;
      }

      return response;
    } catch (error) {
      console.error('[OAuth] Token exchange error:', error);
      throw error;
    }
  }

  /**
   * Exchanges refresh token for new access token
   */
  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL
  ): Promise<OAuthTokens> {
    const tokenData = this.refreshTokens.get(refreshToken);
    if (!tokenData) {
      throw new Error('Invalid refresh token');
    }

    if (tokenData.expiresAt < new Date()) {
      this.refreshTokens.delete(refreshToken);
      throw new Error('Refresh token expired');
    }

    if (tokenData.clientId !== client.client_id) {
      throw new Error('Client mismatch');
    }

    // Validate API key is still valid
    const isValidApiKey = await this.apiKeyService.validateApiKey(tokenData.agentId, tokenData.apiKey);
    if (!isValidApiKey) {
      throw new Error('API key no longer valid');
    }

    // Generate new access token
    const accessToken = 'ak_' + crypto.randomBytes(32).toString('hex');
    const expiresIn = 3600;
    const expiresAt = new Date(Date.now() + expiresIn * 1000);

    const newTokenData: TokenData = {
      ...tokenData,
      scopes: scopes || tokenData.scopes,
      expiresAt
    };

    this.accessTokens.set(accessToken, newTokenData);

    console.log(`✅ [OAuth] Refreshed access token for agent ${tokenData.agentId}`);

    return {
      access_token: accessToken,
      expires_in: expiresIn,
      token_type: 'Bearer',
      scope: newTokenData.scopes.join(' ')
    };
  }

  /**
   * Verifies access token and returns auth info
   */
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const tokenData = this.accessTokens.get(token);
    if (!tokenData) {
      throw new Error('Invalid access token');
    }

    if (tokenData.expiresAt < new Date()) {
      this.accessTokens.delete(token);
      throw new Error('Access token expired');
    }

    // Validate underlying API key is still valid
    const isValidApiKey = await this.apiKeyService.validateApiKey(tokenData.agentId, tokenData.apiKey);
    if (!isValidApiKey) {
      this.accessTokens.delete(token);
      throw new Error('Underlying API key no longer valid');
    }

    return {
      token,
      clientId: tokenData.clientId,
      scopes: tokenData.scopes,
      expiresAt: Math.floor(tokenData.expiresAt.getTime() / 1000)
    };
  }

  /**
   * Revokes access or refresh token
   */
  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest
  ): Promise<void> {
    const token = request.token;

    // Try to revoke as access token
    const accessTokenData = this.accessTokens.get(token);
    if (accessTokenData && accessTokenData.clientId === client.client_id) {
      this.accessTokens.delete(token);
      console.log(`✅ [OAuth] Revoked access token for agent ${accessTokenData.agentId}`);
      return;
    }

    // Try to revoke as refresh token
    const refreshTokenData = this.refreshTokens.get(token);
    if (refreshTokenData && refreshTokenData.clientId === client.client_id) {
      this.refreshTokens.delete(token);
      console.log(`✅ [OAuth] Revoked refresh token for agent ${refreshTokenData.agentId}`);
      return;
    }

    // Token not found or doesn't belong to client - silently succeed per OAuth spec
  }

  /**
   * Process authorization form submission
   */
  async processAuthorizationForm(formData: {
    client_id: string;
    api_key: string;
    state: string;
    response_type: string;
    code_challenge: string;
    code_challenge_method: string;
    redirect_uri: string;
    scope?: string;
    resource?: string;
  }, req: any): Promise<string> {
    try {
      // Resolve agent from request
      const agentId = await this.getAgentFromRequest(req);
      console.log(`🔑 [OAuth] Processing authorization form for agent: ${agentId}`);

      // Validate API key
      console.log(`🔑 [OAuth] Validating API key for agent: ${agentId}, key starts with: ${formData.api_key.substring(0, 10)}...`);
      const isValidApiKey = await this.apiKeyService.validateApiKey(agentId, formData.api_key);
      console.log(`🔑 [OAuth] API key validation result: ${isValidApiKey}`);
      if (!isValidApiKey) {
        throw new Error('Invalid API key');
      }

      // Generate authorization code
      const authCode = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

      // Store authorization data
      this.authCodes.set(authCode, {
        clientId: formData.client_id,
        agentId,
        apiKey: formData.api_key,
        codeChallenge: formData.code_challenge || '', // Handle missing code_challenge
        redirectUri: formData.redirect_uri,
        expiresAt
      });

      // Return success redirect URL
      const params = new URLSearchParams({
        code: authCode,
        state: formData.state,
        scope: formData.scope || 'mcp:read mcp:execute'
      });

      const redirectUrl = `${formData.redirect_uri}?${params.toString()}`;
      console.log(`✅ [OAuth] Generated redirect URL: ${redirectUrl}`);
      return redirectUrl;
    } catch (error) {
      console.error('[OAuth] Authorization form processing error:', error);
      const params = new URLSearchParams({
        error: 'access_denied',
        error_description: (error as Error).message,
        state: formData.state
      });
      return `${formData.redirect_uri}?${params.toString()}`;
    }
  }
}

// Note: Using any for Response to avoid Express type conflicts between packages
import { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import * as crypto from 'crypto';
import { inject, singleton } from 'tsyringe';
import { getResolvedAgentId } from '../../middleware/subdomain-resolver-middleware.js';
import { FileStorageManager } from '../core/file-storage-manager.js';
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
  enableDebugLogging: true,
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

@singleton()
export class ApiKeyOAuthProvider implements OAuthServerProvider {
  private authCodes = new Map<string, AuthCodeData>();
  private accessTokens = new Map<string, TokenData>();
  private refreshTokens = new Map<string, TokenData>();
  private _clientsStore: OAuthRegisteredClientsStore;
  private oauthConfig: OAuthConfig;

  constructor(
    @inject('ApiKeyService') private apiKeyService: ApiKeyService,
    @inject('DynamicClientRegistry') private dynamicClientRegistry: DynamicClientRegistry,
    @inject('StorageManager') private storageManager: FileStorageManager,
    oauthConfig?: Partial<OAuthConfig>
  ) {
    // Merge provided config with defaults
    this.oauthConfig = { ...DEFAULT_OAUTH_CONFIG, ...oauthConfig };

    if (this.oauthConfig.enableDebugLogging) {
      console.log('🔍 [OAuth Provider] Initialized with config:', this.oauthConfig);
      console.log('🔍 [OAuth Provider] PKCE validation handled by MCP SDK');
    }

    /**
     * OAuth client store
     *
     * - First tries to load clients from DynamicClientRegistry
     *   (which has the Cloudflare / dynamic redirect_uris that were registered).
     * - Falls back to a static config for dev / legacy clients.
     * - registerClient persists dynamic clients via DynamicClientRegistry,
     *   which means **any redirect_uri they register** will be allowed later.
     */
    this._clientsStore = {
      getClient: async (clientId: string) => {
        // 1️⃣ Try dynamic client registry (backed by your persisted DCR)
        try {
          const fromRegistry = await this.dynamicClientRegistry.getClient(clientId);
          if (fromRegistry) {
            if (this.oauthConfig.enableDebugLogging) {
              console.log(
                '🔍 [OAuth] getClient(fromRegistry)',
                clientId,
                'redirect_uris:',
                fromRegistry.redirect_uris
              );
            }
            return fromRegistry;
          }
        } catch (err) {
          console.warn('⚠️ [OAuth] DynamicClientRegistry.getClient failed:', err);
        }

        // 2️⃣ Fallback: pre-registered / legacy clients that never used DCR
        const redirectUris = [
          // Cloudflare Playground generic fallback (for old-style setups)
          'https://playground.ai.cloudflare.com/oauth/callback',
          'https://playground.ai.cloudflare.com/agents/playground/Cloudflare-AI-Playground-miI0nad9MJMyRa3jS5ocb',
          'https://claude.ai/api/mcp/auth_callback',
          'https://claude.ai/connect/mcp/callback',
          'https://chatgpt.com/connector_platform_oauth_redirect',
          'https://openai.com/connector_platform_oauth_redirect',
          'http://localhost:8080/callback',
          'http://localhost:3000/callback',
          'http://localhost:8000/callback',
          'http://127.0.0.1:8080/callback',
        ];

        const fallbackClient: OAuthClientInformationFull = {
          client_id: clientId,
          client_name: 'MCP Client (fallback)',
          redirect_uris: redirectUris,
          scope: 'mcp:read mcp:execute',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none', // Public client
        };

        if (this.oauthConfig.enableDebugLogging) {
          console.log(`🔍 [OAuth] getClient(fallback) ${clientId} - redirect_uris:`, redirectUris);
        }

        // Optionally cache this fallback client in DCR so future lookups are consistent
        try {
          await this.dynamicClientRegistry.saveClient(fallbackClient);
        } catch (err) {
          console.warn('⚠️ [OAuth] Failed to save fallback client to DCR:', err);
        }

        return fallbackClient;
      },

      /**
       * Dynamic client registration
       *
       * MCP clients (Cloudflare AI Playground, ChatGPT, etc.) can register with arbitrary
       * redirect_uris. We:
       *  - generate a client_id (if not provided),
       *  - normalize the client metadata,
       *  - persist it via DynamicClientRegistry.saveClient,
       *  - and return it.
       *
       * Later, getClient(client_id) will return these exact redirect_uris, so the SDK’s
       * redirect_uri validation passes even for dynamic callback paths.
       */
      registerClient: async (clientInfo: OAuthClientInformationFull) => {
        const clientId = clientInfo.client_id || crypto.randomUUID();

        const client: OAuthClientInformationFull = {
          client_id: clientId,
          client_name: clientInfo.client_name || 'MCP Client',
          redirect_uris: clientInfo.redirect_uris || [],
          scope: clientInfo.scope || 'mcp:read mcp:execute',
          grant_types: clientInfo.grant_types || ['authorization_code', 'refresh_token'],
          response_types: clientInfo.response_types || ['code'],
          token_endpoint_auth_method: clientInfo.token_endpoint_auth_method || 'none',
        };

        if (this.oauthConfig.enableDebugLogging) {
          console.log('🔑 [OAuth] registerClient:', {
            client_id: client.client_id,
            redirect_uris: client.redirect_uris,
          });
        }

        try {
          await this.dynamicClientRegistry.saveClient(client);
          console.log(`🔑 [OAuth] Registered & saved MCP client: ${clientId}`);
        } catch (err) {
          console.error('❌ [OAuth] Failed to persist registered client:', err);
        }

        return client;
      },
    };
  }

  /**
   * Initialize the OAuth provider by loading persisted tokens
   * Must be called after construction and awaited
   */
  async initialize(): Promise<void> {
    if (this.accessTokens.size == 0) {
      console.log('🔄 [OAuth Provider] Initializing and loading persisted tokens...');
      await this.loadPersistedTokens();
      console.log('✅ [OAuth Provider] Initialization complete');
    }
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
      throw new Error(
        'Unable to resolve agent from subdomain. Ensure you are using the correct Cloudflare subdomain URL.'
      );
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

      // Check if this is a GET request with form parameters (form submission)
      if (req.method === 'GET' && req.query && req.query.api_key) {
        console.log(`🔑 [OAuth] Processing form submission for agent: ${agentId}`);
        console.log(`🔑 [OAuth] Form data:`, {
          client_id: req.query.client_id,
          state: req.query.state,
          redirect_uri: req.query.redirect_uri,
          resource: req.query.resource,
          scope: req.query.scope,
          has_api_key: !!req.query.api_key,
        });

        try {
          // Process the form submission
          const redirectUrl = await this.processAuthorizationForm(req.query, req);
          console.log(`🔑 [OAuth] Generated redirect URL: ${redirectUrl}`);

          // CRITICAL: Set COOP to unsafe-none to preserve window.opener relationship
          res.setHeader('Cross-Origin-Opener-Policy', 'unsafe-none');

          console.log(`🔑 [OAuth] Standard OAuth 302 redirect to: ${redirectUrl}`);
          res.redirect(redirectUrl);
          console.log(`🔑 [OAuth] Redirect response sent`);
          return;
        } catch (error) {
          console.error(`🔑 [OAuth] Form processing error:`, error);
          const errorUrl = `${req.query.redirect_uri}?error=server_error&state=${req.query.state || ''}`;
          res.redirect(errorUrl);
          return;
        }
      }

      // Otherwise, show the authorization form (GET request)
      console.log(`🔑 [OAuth] Showing authorization form for agent: ${agentId}`);

      // CRITICAL: Set COOP to unsafe-none to preserve window.opener relationship
      res.setHeader('Cross-Origin-Opener-Policy', 'unsafe-none');

      // Generate state for CSRF protection
      const state = params.state || crypto.randomUUID();

      // Set resource to stable subdomain URL if not provided
      if (!params.resource) {
        // Get stable subdomain URL using RemoteAccessService
        const { container } = await import('tsyringe');
        const remoteAccessService = container.resolve('RemoteAccessService') as any;
        const resourceUrl = await remoteAccessService.getStableSubdomainUrl(req);
        params.resource = new URL(resourceUrl + 'mcp');
        console.log(`🔑 [OAuth] Set resource to stable subdomain: ${params.resource}`);
      }

      // Create authorization form HTML
      const authFormHtml = `
        <!DOCTYPE html>
        <html lang="en">
        <head>
          <title>Authorize MCP Access</title>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <style>
            * {
              margin: 0;
              padding: 0;
              box-sizing: border-box;
            }

            body {
              font-family: 'Sora', 'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Oxygen', 'Ubuntu', 'Cantarell', sans-serif;
              background: linear-gradient(180deg, #0b172a 0%, #101f38 55%, #0a1629 100%);
              display: flex;
              align-items: center;
              justify-content: center;
              min-height: 100vh;
              color: #fafafa;
              margin: 0;
              padding: 20px;
            }

            .container {
              text-align: center;
              background: rgba(37, 99, 235, 0.12);
              backdrop-filter: blur(24px);
              border-radius: 20px;
              padding: 3rem 2rem;
              box-shadow: 0 12px 48px -24px rgba(15, 23, 42, 0.85);
              border: 1px solid rgba(56, 189, 248, 0.25);
              max-width: 450px;
              width: 100%;
            }

            .auth-icon {
              width: 80px;
              height: 80px;
              margin: 0 auto 1.5rem;
              background: linear-gradient(135deg, #2563eb 0%, #38bdf8 100%);
              border-radius: 50%;
              display: flex;
              align-items: center;
              justify-content: center;
              box-shadow: 0 8px 32px rgba(37, 99, 235, 0.4);
              font-size: 2rem;
              animation: scaleIn 0.5s ease-out;
            }

            @keyframes scaleIn {
              from { transform: scale(0); }
              to { transform: scale(1); }
            }

            h1 {
              font-size: 1.8rem;
              font-weight: 700;
              margin-bottom: 1rem;
              opacity: 0;
              animation: fadeInUp 0.6s ease-out 0.3s both;
            }

            .client-info {
              background: rgba(56, 189, 248, 0.1);
              border: 1px solid rgba(56, 189, 248, 0.2);
              padding: 1rem;
              border-radius: 12px;
              margin-bottom: 1.5rem;
              text-align: left;
              font-size: 0.9rem;
              opacity: 0;
              animation: fadeInUp 0.6s ease-out 0.5s both;
            }

            .client-info strong {
              color: #38bdf8;
            }

            .info {
              background: rgba(37, 99, 235, 0.15);
              border: 1px solid rgba(37, 99, 235, 0.3);
              padding: 1rem;
              border-radius: 12px;
              margin-bottom: 1.5rem;
              font-size: 0.9rem;
              opacity: 0;
              animation: fadeInUp 0.6s ease-out 0.7s both;
            }

            .form-group {
              margin-bottom: 1.5rem;
              text-align: left;
              opacity: 0;
              animation: fadeInUp 0.6s ease-out 0.9s both;
            }

            label {
              display: block;
              margin-bottom: 0.5rem;
              font-weight: 600;
              color: #e2e8f0;
              font-size: 0.9rem;
            }

            input[type="text"] {
              width: 100%;
              padding: 0.875rem 1rem;
              border: 1px solid rgba(56, 189, 248, 0.3);
              border-radius: 12px;
              font-size: 1rem;
              background: rgba(15, 23, 42, 0.7);
              color: #fafafa;
              transition: all 0.2s ease;
              outline: none;
            }

            input[type="text"]:focus {
              border-color: rgba(56, 189, 248, 0.6);
              box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
              background: rgba(15, 23, 42, 0.9);
            }

            input[type="text"]::placeholder {
              color: rgba(148, 163, 184, 0.7);
            }

            button {
              width: 100%;
              background: linear-gradient(135deg, #2563eb 0%, #38bdf8 100%);
              color: white;
              padding: 0.875rem 1.5rem;
              border: none;
              border-radius: 12px;
              font-size: 1rem;
              font-weight: 600;
              cursor: pointer;
              transition: all 0.2s ease;
              opacity: 0;
              animation: fadeInUp 0.6s ease-out 1.1s both;
              box-shadow: 0 4px 16px rgba(37, 99, 235, 0.3);
            }

            button:hover {
              filter: brightness(1.08);
              transform: translateY(-2px);
              box-shadow: 0 8px 24px rgba(37, 99, 235, 0.4);
            }

            button:active {
              transform: translateY(0);
            }

            .app-logo {
              width: 32px;
              height: 32px;
              margin: 0 auto 1rem;
              background: linear-gradient(135deg, #2563eb 0%, #38bdf8 100%);
              border-radius: 8px;
              display: flex;
              align-items: center;
              justify-content: center;
              font-weight: bold;
              color: white;
              font-size: 1.2rem;
              opacity: 0;
              animation: fadeInUp 0.6s ease-out 1.3s both;
              box-shadow: 0 4px 16px rgba(37, 99, 235, 0.3);
            }

            @keyframes fadeInUp {
              from {
                opacity: 0;
                transform: translateY(20px);
              }
              to {
                opacity: 1;
                transform: translateY(0);
              }
            }

            .error {
              background: rgba(239, 68, 68, 0.15);
              border: 1px solid rgba(239, 68, 68, 0.3);
              color: #fca5a5;
              padding: 0.75rem;
              border-radius: 8px;
              margin-top: 1rem;
              font-size: 0.875rem;
              display: none;
            }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="auth-icon">
              🔐
            </div>

            <h1>Authorize MCP Access</h1>

            <div class="client-info">
              <strong>Client:</strong> ${client.client_name || client.client_id}<br>
              <strong>Scopes:</strong> ${params.scopes?.join(', ') || 'mcp:read, mcp:execute'}
            </div>

            <div class="info">
              Please enter your API key to authorize this MCP client to access your agent.
            </div>

            <div id="auth-form">
              <div class="form-group">
                <label for="api_key">API Key:</label>
                <input type="text" id="api_key" required placeholder="Enter your API key">
              </div>

              <button type="button" onclick="authorize()">Authorize Access</button>

              <div class="error" id="error-message"></div>
            </div>

            <script>
              function showError(message) {
                const errorEl = document.getElementById('error-message');
                errorEl.textContent = message;
                errorEl.style.display = 'block';
                setTimeout(() => {
                  errorEl.style.display = 'none';
                }, 5000);
              }

              function authorize() {
                const apiKey = document.getElementById('api_key').value.trim();
                if (!apiKey) {
                  showError('Please enter your API key');
                  return;
                }

                // Build the URL with all parameters
                const urlParams = new URLSearchParams();
                urlParams.set('client_id', '${client.client_id}');
                urlParams.set('state', '${state}');
                urlParams.set('response_type', 'code');
                ${params.codeChallenge ? `urlParams.set('code_challenge', '${params.codeChallenge}');` : ''}
                ${params.codeChallenge ? `urlParams.set('code_challenge_method', 'S256');` : ''}
                urlParams.set('redirect_uri', '${params.redirectUri}');
                urlParams.set('scope', '${params.scopes?.join(' ') || 'mcp:read mcp:execute'}');
                urlParams.set('resource', '${params.resource?.toString() || ''}');
                urlParams.set('api_key', apiKey);

                window.location.href = window.location.origin + '/authorize?' + urlParams.toString();
              }

              // Allow Enter key to submit
              document.getElementById('api_key').addEventListener('keypress', function(e) {
                if (e.key === 'Enter') {
                  authorize();
                }
              });
            </script>
          </div>
        </body>
        </html>
      `;

      res.setHeader('Content-Type', 'text/html');
      // Allow window.opener communication for popup OAuth flows
      res.setHeader('Cross-Origin-Opener-Policy', 'unsafe-none');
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
    _client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    const authData = this.authCodes.get(authorizationCode);
    if (!authData) {
      throw new Error('Invalid authorization code');
    }

    // Return empty string if PKCE was not used (for public client compatibility)
    return authData.codeChallenge || '';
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
      console.log(
        '🔍 [OAuth Debug] - authorizationCode:',
        authorizationCode ? `${authorizationCode.substring(0, 10)}...` : 'undefined'
      );
      console.log(
        '🔍 [OAuth Debug] - codeVerifier:',
        codeVerifier
          ? `${codeVerifier.substring(0, 10)}... (length: ${codeVerifier.length})`
          : 'undefined'
      );
      console.log('🔍 [OAuth Debug] - redirectUri:', redirectUri);

      // Get authorization data first to extract agentId for resource URL
      const authData = this.authCodes.get(authorizationCode);
      if (authData && !resource) {
        try {
          // Get the stable subdomain URL for the resource field
          const { container } = await import('tsyringe');
          const remoteAccessService = container.resolve('RemoteAccessService') as any;
          const resourceUrl =
            (await remoteAccessService.getSubdomainURLFromAgentId(authData.agentId)) + 'mcp';
          resource = new URL(resourceUrl);
        } catch (error) {
          console.warn(
            `⚠️ [OAuth] Failed to get stable subdomain for agent ${authData.agentId}:`,
            error
          );
        }
      }

      console.log('🔍 [OAuth Debug] - resource:', resource?.toString());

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

      // Validate redirect URI - must match the one used during authorization
      if (redirectUri && authData.redirectUri !== redirectUri) {
        console.error(
          `❌ [OAuth] Redirect URI mismatch: auth="${authData.redirectUri}" vs token="${redirectUri}"`
        );
        throw new Error('Redirect URI mismatch - must use the same URI as authorization');
      }

      // 🔍 DEBUG: Log stored authorization data for analysis (if debug enabled)
      if (this.oauthConfig.enableDebugLogging) {
        console.log('🔍 [OAuth Debug] Stored authData:', {
          clientId: authData.clientId,
          agentId: authData.agentId,
          hasCodeChallenge: !!authData.codeChallenge,
          codeChallengeLength: authData.codeChallenge?.length,
          codeChallenge: authData.codeChallenge
            ? `${authData.codeChallenge.substring(0, 10)}...`
            : 'undefined',
          expiresAt: authData.expiresAt,
        });
      }

      // PKCE validation is handled by MCP SDK before this method is called
      if (authData.codeChallenge) {
        console.log('✅ [OAuth] PKCE validation completed by MCP SDK');
        if (this.oauthConfig.enableDebugLogging) {
          console.log('🔍 [OAuth Debug] MCP SDK handled PKCE validation internally');
          console.log(
            '🔍 [OAuth Debug] Challenge was present, validation passed before reaching provider'
          );
        }
      } else {
        if (this.oauthConfig.enableDebugLogging) {
          console.log('ℹ️ [OAuth] No PKCE challenge - proceeding with basic OAuth flow');
        }
      }

      // Validate API key
      const isValidApiKey = await this.apiKeyService.validateApiKey(
        authData.agentId,
        authData.apiKey
      );
      if (!isValidApiKey) {
        throw new Error('Invalid API key');
      }

      // Generate tokens
      const accessToken = 'ak_' + crypto.randomBytes(32).toString('hex');
      const refreshToken = 'rt_' + crypto.randomBytes(32).toString('hex');
      // OAuth tokens should never expire - they're validated against the underlying API key
      const expiresIn = 0; // Never expires
      const expiresAt = new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000); // 100 years

      // Store token data
      const tokenData: TokenData = {
        apiKey: authData.apiKey,
        agentId: authData.agentId,
        clientId: client.client_id,
        scopes: ['mcp:read', 'mcp:execute'],
        expiresAt,
      };

      this.accessTokens.set(accessToken, tokenData);
      this.refreshTokens.set(refreshToken, {
        ...tokenData,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      }); // 30 days

      // Clean up authorization code
      this.authCodes.delete(authorizationCode);

      // Persist tokens to storage
      await this.persistTokens();

      console.log(`✅ [OAuth] Issued access token for agent ${authData.agentId}`);

      // Get the stable subdomain URL for the resource field
      const { container } = await import('tsyringe');
      const remoteAccessService = container.resolve('RemoteAccessService') as any;
      let resourceUrl: string | undefined;

      try {
        resourceUrl = await remoteAccessService.getSubdomainURLFromAgentId(authData.agentId);
        console.log(`✅ [OAuth] Resource URL for agent ${authData.agentId}: ${resourceUrl}`);
      } catch (error) {
        console.warn(
          `⚠️ [OAuth] Failed to get stable subdomain for agent ${authData.agentId}:`,
          error
        );
      }

      const response: any = {
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: expiresIn,
        token_type: 'Bearer',
        scope: tokenData.scopes.join(' '),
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
    _resource?: URL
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
    const isValidApiKey = await this.apiKeyService.validateApiKey(
      tokenData.agentId,
      tokenData.apiKey
    );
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
      expiresAt,
    };

    this.accessTokens.set(accessToken, newTokenData);

    // Persist tokens to storage
    this.persistTokens();

    console.log(`✅ [OAuth] Refreshed access token for agent ${tokenData.agentId}`);

    return {
      access_token: accessToken,
      expires_in: expiresIn,
      token_type: 'Bearer',
      scope: newTokenData.scopes.join(' '),
    };
  }

  /**
   * Verifies access token and returns auth info
   */
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    console.log(`🔍 [OAuth Debug] Verifying token: ${token.slice(0, 20)}...`);
    console.log(`🔍 [OAuth Debug] Currently stored tokens: ${this.accessTokens.size}`);
    console.log(
      `🔍 [OAuth Debug] Stored token keys: ${Array.from(this.accessTokens.keys())
        .map(k => k.slice(0, 20) + '...')
        .join(', ')}`
    );

    const tokenData = this.accessTokens.get(token);
    if (!tokenData) {
      console.log(`❌ [OAuth Debug] Token not found in storage`);
      throw new Error('Invalid access token');
    }

    // OAuth tokens never expire - we only validate the underlying API key

    // Validate underlying API key is still valid
    const isValidApiKey = await this.apiKeyService.validateApiKey(
      tokenData.agentId,
      tokenData.apiKey
    );
    if (!isValidApiKey) {
      this.accessTokens.delete(token);
      await this.persistTokens(); // Persist deletion
      throw new Error('Underlying API key no longer valid');
    }

    return {
      token,
      clientId: tokenData.clientId,
      scopes: tokenData.scopes,
      expiresAt: Math.floor(tokenData.expiresAt.getTime() / 1000),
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
      await this.persistTokens(); // Persist deletion
      console.log(`✅ [OAuth] Revoked access token for agent ${accessTokenData.agentId}`);
      return;
    }

    // Try to revoke as refresh token
    const refreshTokenData = this.refreshTokens.get(token);
    if (refreshTokenData && refreshTokenData.clientId === client.client_id) {
      this.refreshTokens.delete(token);
      await this.persistTokens(); // Persist deletion
      console.log(`✅ [OAuth] Revoked refresh token for agent ${refreshTokenData.agentId}`);
      return;
    }

    // Token not found or doesn't belong to client - silently succeed per OAuth spec
  }

  /**
   * Load persisted tokens from storage
   */
  private async loadPersistedTokens(): Promise<void> {
    try {
      console.log('📂 [OAuth Persistence] Loading tokens from storage...');
      const authCodesData = await this.storageManager.get('oauth', 'auth-codes');
      const accessTokensData = await this.storageManager.get('oauth', 'access-tokens');
      const refreshTokensData = await this.storageManager.get('oauth', 'refresh-tokens');

      console.log('📂 [OAuth Persistence] Raw storage data:', {
        authCodesExists: !!authCodesData,
        accessTokensExists: !!accessTokensData,
        refreshTokensExists: !!refreshTokensData,
      });

      if (authCodesData) {
        const codes = authCodesData as any;
        for (const [key, value] of Object.entries(codes)) {
          const data = value as any;
          if (new Date(data.expiresAt) > new Date()) {
            this.authCodes.set(key, {
              ...data,
              expiresAt: new Date(data.expiresAt),
            });
          }
        }
      }

      if (accessTokensData) {
        const tokens = accessTokensData as any;
        console.log('📂 [OAuth Persistence] Processing access tokens:', Object.keys(tokens));
        for (const [key, value] of Object.entries(tokens)) {
          const data = value as any;
          const isExpired = new Date(data.expiresAt) <= new Date();
          console.log(
            `📂 [OAuth Persistence] Access token ${key.slice(0, 20)}... expired: ${isExpired}, expires: ${data.expiresAt}`
          );

          if (!isExpired) {
            this.accessTokens.set(key, {
              ...data,
              expiresAt: new Date(data.expiresAt),
            });
            console.log(
              `✅ [OAuth Persistence] Loaded access token ${key.slice(0, 20)}... for agent: ${data.agentId}`
            );
          } else {
            console.log(
              `⏰ [OAuth Persistence] Skipped expired access token ${key.slice(0, 20)}...`
            );
          }
        }
      }

      if (refreshTokensData) {
        const tokens = refreshTokensData as any;
        for (const [key, value] of Object.entries(tokens)) {
          const data = value as any;
          if (new Date(data.expiresAt) > new Date()) {
            this.refreshTokens.set(key, {
              ...data,
              expiresAt: new Date(data.expiresAt),
            });
          }
        }
      }

      console.log(
        `✅ [OAuth Persistence] Loaded ${this.authCodes.size} auth codes, ${this.accessTokens.size} access tokens, ${this.refreshTokens.size} refresh tokens`
      );
    } catch (error) {
      console.error('❌ [OAuth Persistence] Failed to load persisted tokens:', error);
    }
  }

  /**
   * Persist tokens to storage
   */
  private async persistTokens(): Promise<void> {
    try {
      const authCodesObj = Object.fromEntries(this.authCodes.entries());
      const accessTokensObj = Object.fromEntries(this.accessTokens.entries());
      const refreshTokensObj = Object.fromEntries(this.refreshTokens.entries());

      await this.storageManager.put('oauth', 'auth-codes', authCodesObj);
      await this.storageManager.put('oauth', 'access-tokens', accessTokensObj);
      await this.storageManager.put('oauth', 'refresh-tokens', refreshTokensObj);

      console.log(
        `💾 [OAuth Persistence] Saved ${this.authCodes.size} auth codes, ${this.accessTokens.size} access tokens, ${this.refreshTokens.size} refresh tokens`
      );
    } catch (error) {
      console.error('❌ [OAuth Persistence] Failed to persist tokens:', error);
    }
  }

  /**
   * Process authorization form submission
   */
  async processAuthorizationForm(
    formData: {
      client_id: string;
      api_key: string;
      state: string;
      response_type: string;
      code_challenge?: string;
      code_challenge_method?: string;
      redirect_uri: string;
      scope?: string;
      resource?: string;
      popup_mode?: string;
    },
    req: any
  ): Promise<string> {
    try {
      // Resolve agent from request
      const agentId = await this.getAgentFromRequest(req);
      console.log(`🔑 [OAuth] Processing authorization form for agent: ${agentId}`);

      // Validate API key
      console.log(
        `🔑 [OAuth] Validating API key for agent: ${agentId}, key starts with: ${formData.api_key.substring(0, 10)}...`
      );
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
        codeChallenge: formData.code_challenge || '',
        redirectUri: formData.redirect_uri,
        expiresAt,
      });

      // Persist tokens to storage
      await this.persistTokens();

      // Return success redirect URL
      const params = new URLSearchParams({
        code: authCode,
        state: formData.state,
        scope: formData.scope || 'mcp:read mcp:execute',
      });

      const redirectUrl = `${formData.redirect_uri}?${params.toString()}`;
      console.log(`✅ [OAuth] Generated redirect URL: ${redirectUrl}`);
      return redirectUrl;
    } catch (error) {
      console.error('[OAuth] Authorization form processing error:', error);
      const params = new URLSearchParams({
        error: 'access_denied',
        error_description: (error as Error).message,
        state: formData.state,
      });
      return `${formData.redirect_uri}?${params.toString()}`;
    }
  }
}

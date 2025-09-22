import { Response } from 'express';
import { injectable, inject } from 'tsyringe';
import * as crypto from 'crypto';
import {
  OAuthServerProvider,
  AuthorizationParams
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import {
  OAuthRegisteredClientsStore
} from '@modelcontextprotocol/sdk/server/auth/clients.js';
import {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { RemoteAccessService } from '../remote/remote-access-service.js';

// Re-use existing key pair functionality
function getOrCreateKeyPair() {
  // This will use the existing key pair logic from the current implementation
  // TODO: Extract this from the existing router
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
}

// Dynamic import for jose ESM module
let joseModule: any = null;
const getJose = async () => {
  if (!joseModule) {
    const importFn = new Function('moduleName', 'return import(moduleName)');
    joseModule = await importFn('jose');
  }
  return joseModule;
};

// Token configuration
const TOKEN_CONFIG = {
  ACCESS_TOKEN_LIFETIME: 3600, // 1 hour
  REFRESH_TOKEN_LIFETIME: 30 * 24 * 60 * 60, // 30 days
};

interface AuthorizationCodeData {
  clientId: string;
  agentId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  nonce?: string;
  apiKey: string;
  resource?: URL;
  expiresAt: Date;
}

interface RefreshTokenData {
  clientId: string;
  agentId: string;
  scopes: string[];
  nonce?: string;
  resource?: URL;
  expiresAt: Date;
}

@injectable()
export class MCPOAuthProvider implements OAuthServerProvider {
  private authorizationCodes = new Map<string, AuthorizationCodeData>();
  private refreshTokens = new Map<string, RefreshTokenData>();
  private jwtToApiKeyMap = new Map<string, string>();

  constructor(
    @inject('RemoteAccessService') private remoteAccessService: RemoteAccessService,
    @inject('ApiKeyService') private apiKeyService: any,
    @inject('OAuthRegisteredClientsStore') private _clientsStore: OAuthRegisteredClientsStore
  ) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return this._clientsStore;
  }

  /**
   * Begins the authorization flow by showing the API key input form
   */
  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response
  ): Promise<void> {
    const agentId = this.extractAgentIdFromRequest(res.req as any);
    const scopes = params.scopes || [];

    // Show the authorization form (reuse existing HTML generation)
    const authorizationForm = this.generateAuthorizationForm(
      client,
      params,
      agentId,
      scopes
    );

    res.set('Content-Type', 'text/html');
    res.send(authorizationForm);
  }

  /**
   * Returns the code challenge for a given authorization code
   */
  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    const codeData = this.authorizationCodes.get(authorizationCode);
    if (!codeData || codeData.expiresAt < new Date()) {
      throw new Error('Invalid or expired authorization code');
    }
    return codeData.codeChallenge;
  }

  /**
   * Exchanges authorization code for access token
   */
  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    codeVerifier?: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    const codeData = this.authorizationCodes.get(authorizationCode);
    if (!codeData || codeData.expiresAt < new Date()) {
      throw new Error('Invalid or expired authorization code');
    }

    // Validate redirect URI
    if (redirectUri && codeData.redirectUri !== redirectUri) {
      throw new Error('Invalid redirect URI');
    }

    // Clean up authorization code
    this.authorizationCodes.delete(authorizationCode);

    // Generate tokens
    const accessToken = await this.generateAccessToken({
      agentId: codeData.agentId,
      clientId: codeData.clientId,
      scopes: codeData.scopes,
      resource: resource || codeData.resource,
      apiKey: codeData.apiKey
    });

    const refreshToken = this.generateRefreshToken();

    // Store refresh token data
    this.refreshTokens.set(refreshToken, {
      clientId: codeData.clientId,
      agentId: codeData.agentId,
      scopes: codeData.scopes,
      nonce: codeData.nonce,
      resource: resource || codeData.resource,
      expiresAt: new Date(Date.now() + TOKEN_CONFIG.REFRESH_TOKEN_LIFETIME * 1000)
    });

    const tokens: OAuthTokens = {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: TOKEN_CONFIG.ACCESS_TOKEN_LIFETIME,
      refresh_token: refreshToken,
      scope: codeData.scopes.join(' ')
    };

    // Generate ID token if openid scope is present
    if (codeData.scopes.includes('openid')) {
      tokens.id_token = await this.generateIdToken({
        agentId: codeData.agentId,
        clientId: codeData.clientId,
        scopes: codeData.scopes,
        nonce: codeData.nonce
      });
    }

    return tokens;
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
    const refreshData = this.refreshTokens.get(refreshToken);
    if (!refreshData || refreshData.expiresAt < new Date()) {
      throw new Error('Invalid or expired refresh token');
    }

    // Use requested scopes or fall back to original scopes
    const finalScopes = scopes || refreshData.scopes;

    // Generate new access token
    const accessToken = await this.generateAccessToken({
      agentId: refreshData.agentId,
      clientId: refreshData.clientId,
      scopes: finalScopes,
      resource: resource || refreshData.resource
    });

    const newRefreshToken = this.generateRefreshToken();

    // Update refresh token
    this.refreshTokens.delete(refreshToken);
    this.refreshTokens.set(newRefreshToken, {
      ...refreshData,
      scopes: finalScopes,
      resource: resource || refreshData.resource,
      expiresAt: new Date(Date.now() + TOKEN_CONFIG.REFRESH_TOKEN_LIFETIME * 1000)
    });

    const tokens: OAuthTokens = {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: TOKEN_CONFIG.ACCESS_TOKEN_LIFETIME,
      refresh_token: newRefreshToken,
      scope: finalScopes.join(' ')
    };

    // Generate ID token if openid scope is present
    if (finalScopes.includes('openid')) {
      tokens.id_token = await this.generateIdToken({
        agentId: refreshData.agentId,
        clientId: refreshData.clientId,
        scopes: finalScopes,
        nonce: refreshData.nonce
      });
    }

    return tokens;
  }

  /**
   * Verifies an access token and returns auth info
   */
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    try {
      const keyPair = getOrCreateKeyPair();
      const jose = await getJose();

      const { payload } = await jose.jwtVerify(token, crypto.createPublicKey(keyPair.publicKey));

      // Validate that the API key mapped to this JWT is still valid
      if (payload.jti) {
        const mappedApiKey = this.jwtToApiKeyMap.get(payload.jti as string);

        if (!mappedApiKey) {
          throw new Error('Token mapping not found');
        }

        const isApiKeyValid = await this.apiKeyService.validateApiKey(payload.sub, mappedApiKey);
        if (!isApiKeyValid) {
          this.jwtToApiKeyMap.delete(payload.jti as string);
          throw new Error('Mapped API key is invalid');
        }
      }

      return {
        token,
        clientId: payload.client_id as string,
        scopes: (payload.scope as string)?.split(' ') || []
      };
    } catch (error) {
      throw new Error('Invalid access token');
    }
  }

  /**
   * Revokes a token
   */
  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest
  ): Promise<void> {
    const { token } = request;

    // Try to revoke as JWT access token
    try {
      const keyPair = getOrCreateKeyPair();
      const jose = await getJose();
      const { payload } = await jose.jwtVerify(token, crypto.createPublicKey(keyPair.publicKey));

      if (payload.jti) {
        this.jwtToApiKeyMap.delete(payload.jti as string);
      }
      return;
    } catch {
      // Not a valid JWT, try refresh token
    }

    // Try to revoke as refresh token
    if (this.refreshTokens.has(token)) {
      this.refreshTokens.delete(token);
    }
  }

  /**
   * Generate secure refresh token
   */
  private generateRefreshToken(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  /**
   * Generate JWT access token
   */
  private async generateAccessToken(params: {
    agentId: string;
    clientId: string;
    scopes: string[];
    resource?: URL;
    apiKey?: string;
  }): Promise<string> {
    const { agentId, clientId, scopes, resource, apiKey } = params;

    const keyPair = getOrCreateKeyPair();
    const issuerUrl = await this.getIssuerUrl(agentId);
    const jwtId = crypto.randomUUID();

    // Map JWT ID to API key for validation
    if (apiKey) {
      this.jwtToApiKeyMap.set(jwtId, apiKey);
    }

    // Access token audience should only be the resource (API), not Claude
    const audience = resource ? [resource.toString()] : [issuerUrl];

    const jwtPayload = {
      iss: issuerUrl,
      sub: agentId,
      aud: audience,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + TOKEN_CONFIG.ACCESS_TOKEN_LIFETIME,
      jti: jwtId,
      scope: scopes.join(' '),
      client_id: clientId,
      agent_id: agentId,
    };

    const jose = await getJose();
    return await new jose.SignJWT(jwtPayload)
      .setProtectedHeader({
        alg: 'RS256',
        kid: 'aglit-mcp-key-1'
      })
      .sign(crypto.createPrivateKey(keyPair.privateKey));
  }

  /**
   * Generate OpenID Connect ID token
   */
  private async generateIdToken(params: {
    agentId: string;
    clientId: string;
    scopes: string[];
    nonce?: string;
  }): Promise<string> {
    const { agentId, clientId, scopes, nonce } = params;

    const keyPair = getOrCreateKeyPair();
    const issuerUrl = await this.getIssuerUrl(agentId);
    const jwtId = crypto.randomUUID();

    const idTokenPayload: any = {
      iss: issuerUrl,
      sub: agentId,
      aud: clientId, // ID token audience is the client_id
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + TOKEN_CONFIG.ACCESS_TOKEN_LIFETIME,
      jti: jwtId,
      auth_time: Math.floor(Date.now() / 1000),
    };

    // Include nonce if provided (OpenID Connect Core Section 2)
    if (nonce) {
      idTokenPayload.nonce = nonce;
    }

    // Add claims based on scope
    if (scopes.includes('profile')) {
      idTokenPayload.name = agentId;
      idTokenPayload.preferred_username = agentId;
    }

    if (scopes.includes('email')) {
      idTokenPayload.email = `${agentId}@aglit.ai`;
      idTokenPayload.email_verified = true;
    }

    const jose = await getJose();
    return await new jose.SignJWT(idTokenPayload)
      .setProtectedHeader({
        alg: 'RS256',
        kid: 'aglit-mcp-key-1',
        typ: 'JWT'
      })
      .sign(crypto.createPrivateKey(keyPair.privateKey));
  }

  /**
   * Get issuer URL for the agent
   */
  private async getIssuerUrl(agentId: string): Promise<string> {
    const baseUrl = process.env.OAUTH_BASE_URL;
    if (baseUrl) {
      return baseUrl;
    }

    const remoteMapping = await this.remoteAccessService.getRemoteAccessMapping(agentId);
    if (remoteMapping?.enabled && remoteMapping.subdomainHash) {
      return `https://${remoteMapping.subdomainHash}.aglit.ai/`;
    }

    return 'https://localhost:8081/';
  }

  /**
   * Extract agent ID from request (reuse existing logic)
   */
  private extractAgentIdFromRequest(req: any): string {
    // TODO: Implement agent ID extraction logic from existing router
    return req.agentId || 'browser-explorer';
  }

  /**
   * Generate authorization form HTML (reuse existing logic)
   */
  private generateAuthorizationForm(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    agentId: string,
    scopes: string[]
  ): string {
    // TODO: Reuse existing HTML form generation
    return `
      <html>
        <head><title>AGLIT AI - Authorization Required</title></head>
        <body>
          <h1>Authorization Required</h1>
          <p>Agent: ${agentId}</p>
          <p>Client: ${client.client_name || client.client_id}</p>
          <p>Scopes: ${scopes.join(', ')}</p>
          <form method="post">
            <input type="text" name="api_key" placeholder="Enter API Key" required />
            <button type="submit" name="action" value="approve">Approve</button>
            <button type="submit" name="action" value="deny">Deny</button>
            <input type="hidden" name="state" value="${params.state || ''}" />
          </form>
        </body>
      </html>
    `;
  }

  /**
   * Handle POST to authorization endpoint (form submission)
   */
  async handleAuthorizationPost(
    client: OAuthClientInformationFull,
    params: AuthorizationParams & { nonce?: string },
    formData: { action: string; api_key?: string; state?: string },
    agentId: string,
    res: Response
  ): Promise<void> {
    if (formData.action === 'deny') {
      const errorUrl = new URL(params.redirectUri);
      errorUrl.searchParams.set('error', 'access_denied');
      errorUrl.searchParams.set('error_description', 'User denied authorization');
      if (params.state) errorUrl.searchParams.set('state', params.state);

      res.redirect(errorUrl.toString());
      return;
    }

    if (formData.action === 'approve' && formData.api_key) {
      // Validate API key
      const isValid = await this.apiKeyService.validateApiKey(agentId, formData.api_key);
      if (!isValid) {
        res.status(400).send('Invalid API key');
        return;
      }

      // Generate authorization code
      const authCode = crypto.randomBytes(32).toString('hex');

      this.authorizationCodes.set(authCode, {
        clientId: client.client_id,
        agentId,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        scopes: params.scopes || [],
        nonce: params.nonce,
        apiKey: formData.api_key,
        resource: params.resource,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000) // 10 minutes
      });

      // Redirect back with authorization code
      const successUrl = new URL(params.redirectUri);
      successUrl.searchParams.set('code', authCode);
      if (params.state) successUrl.searchParams.set('state', params.state);

      res.redirect(successUrl.toString());
    } else {
      res.status(400).send('Invalid request');
    }
  }
}
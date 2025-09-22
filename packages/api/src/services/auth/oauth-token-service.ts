import * as crypto from 'crypto';
import { injectable, inject } from 'tsyringe';
import type { JWTPayload } from 'jose';
import { RemoteAccessService } from '../remote/remote-access-service';

// Token configuration constants
export const TOKEN_CONFIG = {
  ACCESS_TOKEN_LIFETIME: 3600, // 1 hour in seconds
  REFRESH_TOKEN_LIFETIME: 30 * 24 * 60 * 60, // 30 days in seconds
  AUTHORIZATION_CODE_LIFETIME: 10 * 60, // 10 minutes in seconds
} as const;

// Dynamic import for jose ESM module to avoid CommonJS/ESM conflicts
let joseModule: any = null;
const getJose = async () => {
  if (!joseModule) {
    const importFn = new Function('moduleName', 'return import(moduleName)');
    joseModule = await importFn('jose');
  }
  return joseModule;
};

export interface RefreshTokenData {
  clientId: string;
  agentId: string;
  scope: string;
  expiresAt: Date;
  resource?: string;
}

export interface TokenGenerationResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scope: string;
  audience: string[];
  jwtId: string;
  idToken?: string; // ID Token for OpenID Connect flows
}

@injectable()
export class OAuthTokenService {
  // In-memory storage for refresh tokens (consider Redis for production)
  private refreshTokens = new Map<string, RefreshTokenData>();
  // JWT ID to API key mapping for security
  private jwtToApiKeyMap = new Map<string, string>();

  constructor(
    @inject('RemoteAccessService') private remoteAccessService: RemoteAccessService,
    @inject('ApiKeyService') private apiKeyService: any
  ) {
    console.log('🔑 [OAuthTokenService] Initialized centralized token service');
  }

  /**
   * Generate a complete token set (access + refresh)
   */
  async generateTokenSet(
    agentId: string,
    clientId: string,
    apiKey: string,
    scope: string,
    resource?: string,
    requestHost?: string,
    keyPair?: { privateKey: string; publicKey: string },
    nonce?: string
  ): Promise<TokenGenerationResult> {
    console.log(`🎫 [OAuthTokenService] Generating token set for agent ${agentId}, client ${clientId}`);

    // Generate refresh token
    const refreshToken = this.generateSecureRefreshToken();

    // Determine audience - for access tokens, only include the resource (API endpoint)
    // Claude.ai should only be in the ID token audience (client_id)
    const audience = resource ? [resource] : [await this.getIssuerUrl(agentId, requestHost)];

    // Get issuer URL based on agent's remote mapping
    const issuerUrl = await this.getIssuerUrl(agentId, requestHost);

    // Generate JWT access token
    const jwtId = crypto.randomUUID();
    const accessToken = await this.generateJWTAccessToken({
      agentId,
      clientId,
      scope,
      audience,
      issuerUrl,
      jwtId,
      keyPair
    });

    // Generate ID token if openid scope is requested
    let idToken: string | undefined;
    if (scope.includes('openid')) {
      const idJwtId = crypto.randomUUID();
      idToken = await this.generateIdToken({
        agentId,
        clientId,
        scope,
        audience,
        issuerUrl,
        jwtId: idJwtId,
        nonce,
        keyPair
      });
    }

    // Store JWT ID to API key mapping for security
    this.jwtToApiKeyMap.set(jwtId, apiKey);

    // Store refresh token data
    const refreshTokenData: RefreshTokenData = {
      clientId,
      agentId,
      scope,
      expiresAt: new Date(Date.now() + TOKEN_CONFIG.REFRESH_TOKEN_LIFETIME * 1000),
      resource
    };
    this.refreshTokens.set(refreshToken, refreshTokenData);

    console.log(`✅ [OAuthTokenService] Token set generated:`, {
      accessTokenPrefix: accessToken.substring(0, 8) + '...',
      refreshTokenPrefix: refreshToken.substring(0, 8) + '...',
      expiresInHours: TOKEN_CONFIG.ACCESS_TOKEN_LIFETIME / 3600,
      audienceCount: audience.length,
      jwtId
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: TOKEN_CONFIG.ACCESS_TOKEN_LIFETIME,
      scope,
      audience,
      jwtId,
      idToken
    };
  }

  /**
   * Refresh an access token using a refresh token
   */
  async refreshAccessToken(
    refreshToken: string,
    requestHost?: string,
    keyPair?: { privateKey: string; publicKey: string }
  ): Promise<TokenGenerationResult> {
    console.log(`🔄 [OAuthTokenService] Refreshing access token`);

    // Validate refresh token
    const refreshData = this.refreshTokens.get(refreshToken);
    if (!refreshData) {
      throw new Error('Invalid refresh token');
    }

    if (refreshData.expiresAt < new Date()) {
      this.refreshTokens.delete(refreshToken);
      throw new Error('Refresh token expired');
    }

    // Generate new token set (without API key since we're refreshing)
    const newRefreshToken = this.generateSecureRefreshToken();
    // For access tokens, only include the resource (API endpoint), not Claude
    const audience = refreshData.resource ? [refreshData.resource] : [await this.getIssuerUrl(refreshData.agentId, requestHost)];
    const issuerUrl = await this.getIssuerUrl(refreshData.agentId, requestHost);

    // Generate new JWT access token
    const jwtId = crypto.randomUUID();
    const newAccessToken = await this.generateJWTAccessToken({
      agentId: refreshData.agentId,
      clientId: refreshData.clientId,
      scope: refreshData.scope,
      audience,
      issuerUrl,
      jwtId,
      keyPair
    });

    // Generate ID token if openid scope is requested
    let idToken: string | undefined;
    if (refreshData.scope.includes('openid')) {
      const idJwtId = crypto.randomUUID();
      idToken = await this.generateIdToken({
        agentId: refreshData.agentId,
        clientId: refreshData.clientId,
        scope: refreshData.scope,
        audience,
        issuerUrl,
        jwtId: idJwtId,
        keyPair
      });
    }

    // Update refresh token storage
    const newRefreshData: RefreshTokenData = {
      ...refreshData,
      expiresAt: new Date(Date.now() + TOKEN_CONFIG.REFRESH_TOKEN_LIFETIME * 1000)
    };
    this.refreshTokens.set(newRefreshToken, newRefreshData);
    this.refreshTokens.delete(refreshToken); // Remove old refresh token

    console.log(`✅ [OAuthTokenService] Access token refreshed for agent ${refreshData.agentId}`);

    return {
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      expiresIn: TOKEN_CONFIG.ACCESS_TOKEN_LIFETIME,
      scope: refreshData.scope,
      audience,
      jwtId,
      idToken
    };
  }

  /**
   * Validate and get JWT payload
   */
  async validateJWTToken(token: string, keyPair: { publicKey: string }): Promise<{ payload: JWTPayload; isValid: boolean }> {
    try {
      console.log(`🔑 [OAuthTokenService] Validating JWT token: ${token.substring(0, 10)}...`);

      const jose = await getJose();
      const { payload } = await jose.jwtVerify(token, crypto.createPublicKey(keyPair.publicKey));

      console.log(`🔐 [OAuthTokenService] JWT signature verified, checking API key validity:`, {
        sub: payload.sub,
        jti: payload.jti
      });

      // Validate that the API key mapped to this JWT is still valid
      if (payload.jti && payload.sub) {
        const mappedApiKey = this.jwtToApiKeyMap.get(payload.jti as string);

        if (!mappedApiKey) {
          console.log(`❌ [OAuthTokenService] JWT ID not found in mapping (token may have been revoked):`, {
            jti: payload.jti,
            agentId: payload.sub,
            totalMappings: this.jwtToApiKeyMap.size,
            availableMappings: Array.from(this.jwtToApiKeyMap.keys()).slice(0, 5)
          });
          return { payload: {}, isValid: false };
        }

        console.log(`🔍 [OAuthTokenService] Validating mapped API key:`, {
          agentId: payload.sub,
          jti: payload.jti,
          apiKeyPrefix: mappedApiKey.substring(0, 10) + '...',
          mappedKeyLength: mappedApiKey.length
        });

        let isApiKeyValid = false;
        try {
          isApiKeyValid = await this.apiKeyService.validateApiKey(payload.sub, mappedApiKey);
          console.log(`🔍 [OAuthTokenService] Mapped API key validation result:`, {
            agentId: payload.sub,
            jti: payload.jti,
            apiKeyPrefix: mappedApiKey.substring(0, 10) + '...',
            isValid: isApiKeyValid
          });
        } catch (error) {
          console.error(`❌ [OAuthTokenService] Mapped API key validation threw error:`, {
            agentId: payload.sub,
            jti: payload.jti,
            apiKeyPrefix: mappedApiKey.substring(0, 10) + '...',
            error: error instanceof Error ? error.message : String(error)
          });
        }

        if (!isApiKeyValid) {
          console.log(`❌ [OAuthTokenService] Mapped API key is invalid or deleted:`, {
            agentId: payload.sub,
            jti: payload.jti,
            apiKeyPrefix: mappedApiKey.substring(0, 10) + '...'
          });
          // Remove invalid mapping
          this.jwtToApiKeyMap.delete(payload.jti as string);
          return { payload: {}, isValid: false };
        }

        console.log(`✅ [OAuthTokenService] JWT verified and mapped API key is still valid:`, {
          sub: payload.sub,
          aud: payload.aud,
          exp: payload.exp,
          iat: payload.iat,
          jti: payload.jti
        });
        return { payload, isValid: true };
      } else {
        console.log(`❌ [OAuthTokenService] JWT missing JTI or subject claims`);
        return { payload: {}, isValid: false };
      }
    } catch (jwtError) {
      console.log(`❌ [OAuthTokenService] JWT signature verification failed:`, jwtError instanceof Error ? jwtError.message : String(jwtError));
      return { payload: {}, isValid: false };
    }
  }

  /**
   * Revoke a token (JWT or refresh token)
   */
  async revokeToken(token: string, agentId: string, keyPair: { publicKey: string }): Promise<boolean> {
    console.log(`🗑️ [OAuthTokenService] Revoking token for agent ${agentId}`);

    let revoked = false;

    // Try to revoke as JWT access token
    try {
      const jose = await getJose();
      const { payload } = await jose.jwtVerify(token, crypto.createPublicKey(keyPair.publicKey));
      if (payload.jti && payload.sub === agentId) {
        this.jwtToApiKeyMap.delete(payload.jti as string);
        revoked = true;
        console.log(`✅ [OAuthTokenService] JWT access token revoked: ${payload.jti}`);
      }
    } catch (error) {
      // Not a valid JWT, continue to check refresh token
    }

    // Try to revoke as refresh token
    if (this.refreshTokens.has(token)) {
      this.refreshTokens.delete(token);
      revoked = true;
      console.log(`✅ [OAuthTokenService] Refresh token revoked`);
    }

    return revoked;
  }

  /**
   * Clean up expired tokens
   */
  cleanupExpiredTokens(): void {
    const now = new Date();
    let cleanedCount = 0;

    // Clean up expired refresh tokens
    for (const [token, data] of this.refreshTokens.entries()) {
      if (data.expiresAt < now) {
        this.refreshTokens.delete(token);
        cleanedCount++;
      }
    }

    if (cleanedCount > 0) {
      console.log(`🧹 [OAuthTokenService] Cleaned up ${cleanedCount} expired refresh tokens`);
    }
  }

  /**
   * Get refresh token data
   */
  getRefreshTokenData(refreshToken: string): RefreshTokenData | undefined {
    return this.refreshTokens.get(refreshToken);
  }

  /**
   * Private: Generate secure refresh token
   */
  private generateSecureRefreshToken(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  /**
   * Private: Generate OpenID Connect ID Token
   */
  private async generateIdToken(params: {
    agentId: string;
    clientId: string;
    scope: string;
    audience: string[];
    issuerUrl: string;
    jwtId: string;
    nonce?: string; // OpenID Connect nonce for replay protection
    keyPair?: { privateKey: string; publicKey: string };
  }): Promise<string> {
    const { agentId, clientId, scope, audience, issuerUrl, jwtId, keyPair, nonce } = params;

    // Create ID Token payload (RFC 7519 + OpenID Connect Core)
    const idTokenPayload: JWTPayload = {
      iss: issuerUrl,
      sub: agentId,
      aud: clientId, // ID tokens audience is the client_id
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + TOKEN_CONFIG.ACCESS_TOKEN_LIFETIME,
      jti: jwtId,
      auth_time: Math.floor(Date.now() / 1000), // Time when authentication occurred
    };

    // Include nonce if provided (OpenID Connect Core Section 2)
    if (nonce) {
      idTokenPayload.nonce = nonce;
    }

    // Add standard OpenID Connect claims based on scope
    if (scope.includes('profile')) {
      // Add profile claims if requested
      idTokenPayload.name = agentId; // Using agentId as name
      idTokenPayload.preferred_username = agentId;
    }

    if (scope.includes('email')) {
      // Add email claims if requested
      idTokenPayload.email = `${agentId}@aglit.ai`;
      idTokenPayload.email_verified = true;
    }

    // Use provided key pair or throw error
    if (!keyPair) {
      throw new Error('Key pair is required for ID token generation');
    }

    // Create signed ID token with kid for key identification
    const jose = await getJose();
    const idToken = await new jose.SignJWT(idTokenPayload)
      .setProtectedHeader({
        alg: 'RS256',
        kid: 'aglit-mcp-key-1', // Key ID must match JWKS endpoint
        typ: 'JWT'
      })
      .sign(crypto.createPrivateKey(keyPair.privateKey));

    console.log(`🆔 [OAuthTokenService] Generated ID token for agent ${agentId}:`, {
      subject: agentId,
      audience: clientId,
      jwtId,
      hasProfile: scope.includes('profile'),
      hasEmail: scope.includes('email')
    });

    return idToken;
  }

  /**
   * Private: Generate JWT access token
   */
  private async generateJWTAccessToken(params: {
    agentId: string;
    clientId: string;
    scope: string;
    audience: string[];
    issuerUrl: string;
    jwtId: string;
    keyPair?: { privateKey: string; publicKey: string };
  }): Promise<string> {
    const { agentId, clientId, scope, audience, issuerUrl, jwtId, keyPair } = params;

    // Create JWT payload
    const jwtPayload: JWTPayload = {
      iss: issuerUrl,
      sub: agentId,
      aud: audience,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + TOKEN_CONFIG.ACCESS_TOKEN_LIFETIME,
      jti: jwtId,
      scope,
      client_id: clientId,
      agent_id: agentId,
    };

    // Use provided key pair or throw error
    if (!keyPair) {
      throw new Error('Key pair is required for JWT generation');
    }

    // Create signed JWT access token with kid for key identification
    const jose = await getJose();
    const accessToken = await new jose.SignJWT(jwtPayload)
      .setProtectedHeader({
        alg: 'RS256',
        kid: 'aglit-mcp-key-1' // Key ID must match JWKS endpoint
      })
      .sign(crypto.createPrivateKey(keyPair.privateKey));

    return accessToken;
  }

  /**
   * Private: Get issuer URL for JWT
   */
  private async getIssuerUrl(agentId: string, requestHost?: string): Promise<string> {
    let issuerUrl = process.env.OAUTH_BASE_URL;

    if (!issuerUrl) {
      const remoteMapping = await this.remoteAccessService.getRemoteAccessMapping(agentId);

      if (remoteMapping && remoteMapping.enabled && remoteMapping.subdomainHash) {
        issuerUrl = `https://${remoteMapping.subdomainHash}.aglit.ai`;
      } else if (requestHost) {
        const protocol = requestHost.includes('.aglit.ai') ? 'https' : 'http';
        issuerUrl = `${protocol}://${requestHost}`;
      } else {
        issuerUrl = 'https://localhost:8081';
      }
    }

    return issuerUrl;
  }
}
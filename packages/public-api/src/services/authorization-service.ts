/**
 * Authorization Service - Session management and authentication
 * Handles Google and Apple OAuth verification, session creation, and cookie validation
 */

import type { User } from '@aglit-ai/types';
import type { KVNamespace } from '@cloudflare/workers-types';

interface AuthSession {
  sessionId: string;
  userId: string;
  email: string;
  createdAt: string;
  expiresAt: string;
  isValid: boolean;
  csrfToken: string;
}

interface SessionTokenRecord {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
}

interface GoogleUserInfo {
  id: string;
  email: string;
  verified_email: boolean;
  given_name: string;
  family_name: string;
  picture: string;
}

interface GoogleOAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  scope?: string;
}

// Apple Sign In types
interface AppleUserInfo {
  id: string; // Apple's unique user identifier (sub claim)
  email: string;
  emailVerified: boolean;
  firstName?: string;
  lastName?: string;
  matchedClientId?: string; // The audience from the identity token (Services ID or Bundle ID)
}

interface AppleTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  id_token: string;
}

interface AppleJWK {
  kty: string;
  kid: string;
  use: string;
  alg: string;
  n: string;
  e: string;
}

interface AppleJWKS {
  keys: AppleJWK[];
}

export class AuthorizationService {
  private sessions: KVNamespace;
  private readonly SESSION_DURATION = 24 * 60 * 60 * 1000; // 24 hours
  private readonly SESSION_COOKIE_NAME = 'aglit_session_id';
  private readonly CSRF_COOKIE_NAME = 'aglit_csrf_token';
  private readonly SESSION_TOKEN_PREFIX = 'session-token:';

  constructor(sessionsKV: KVNamespace) {
    this.sessions = sessionsKV;
  }

  /**
   * Exchange Google OAuth authorization code for access token and refresh token (server-side only)
   */
  async exchangeCodeForToken(
    authorizationCode: string,
    clientId: string,
    clientSecret: string,
    redirectUri?: string | null
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    userInfo: GoogleUserInfo;
    expiresIn?: number;
    scopes?: string[];
  } | null> {
    try {
      console.log('🔍 [AuthService] Token exchange parameters:', {
        hasCode: !!authorizationCode,
        codeLength: authorizationCode?.length,
        clientIdLength: clientId?.length,
        hasClientSecret: !!clientSecret,
        redirectUri: redirectUri,
      });

      // Exchange authorization code for access token
      const tokenParams = new URLSearchParams({
        code: authorizationCode,
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
      });
      if (redirectUri && redirectUri.trim().length > 0) {
        tokenParams.set('redirect_uri', redirectUri);
      }

      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: tokenParams,
      });

      if (!tokenResponse.ok) {
        const errorText = await tokenResponse.text();
        console.error('OAuth token exchange failed:', tokenResponse.status, errorText);
        return null;
      }

      const tokenData = (await tokenResponse.json()) as GoogleOAuthTokenResponse;
      const accessToken = tokenData.access_token as string;
      const refreshToken = tokenData.refresh_token as string | undefined; // Capture refresh token
      const expiresIn = tokenData.expires_in as number; // Capture token expiry (usually 3600 seconds)
      const idToken = tokenData.id_token as string | undefined;
      const scopes = String(tokenData.scope || '')
        .split(/\s+/)
        .map(scope => scope.trim())
        .filter(Boolean);

      if (!accessToken) {
        console.error('No access token received from Google');
        return null;
      }

      let userInfo: GoogleUserInfo | null = null;
      if (idToken) {
        userInfo = this.parseGoogleIdToken(idToken, clientId);
      }

      if (!userInfo) {
        // Fallback: Get user info using the access token
        userInfo = await this.verifyGoogleToken(accessToken);
        if (!userInfo) {
          console.error('Failed to get user info with access token or ID token');
          return null;
        }
      }

      console.log('✅ [AuthService] Successfully exchanged code for tokens and user info', {
        hasAccessToken: !!accessToken,
        hasRefreshToken: !!refreshToken,
        expiresIn,
      });

      return { accessToken, refreshToken, expiresIn, userInfo, scopes };
    } catch (error) {
      console.error('Error exchanging authorization code:', error);
      return null;
    }
  }

  /**
   * Refresh Google access token using refresh token
   */
  async refreshAccessToken(
    refreshToken: string,
    clientId: string,
    clientSecret: string
  ): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number; scopes?: string[] } | null> {
    try {
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          refresh_token: refreshToken,
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'refresh_token',
        }),
      });

      if (!tokenResponse.ok) {
        const errorText = await tokenResponse.text();
        console.error('OAuth token refresh failed:', tokenResponse.status, errorText);
        return null;
      }

      const tokenData = (await tokenResponse.json()) as GoogleOAuthTokenResponse;
      const accessToken = tokenData.access_token as string;
      const newRefreshToken = tokenData.refresh_token as string | undefined; // Google may return new refresh token
      const expiresIn = tokenData.expires_in as number;
      const scopes = String(tokenData.scope || '')
        .split(/\s+/)
        .map(scope => scope.trim())
        .filter(Boolean);

      if (!accessToken) {
        console.error('No access token received from Google refresh');
        return null;
      }

      console.log('✅ [AuthService] Successfully refreshed access token', {
        hasAccessToken: !!accessToken,
        hasNewRefreshToken: !!newRefreshToken,
        expiresIn,
      });

      return {
        accessToken,
        refreshToken: newRefreshToken, // Use new refresh token if provided
        expiresIn,
        scopes,
      };
    } catch (error) {
      console.error('Error refreshing access token:', error);
      return null;
    }
  }

  /**
   * Verify Google OAuth access token and get user info
   */
  async verifyGoogleToken(accessToken: string): Promise<GoogleUserInfo | null> {
    try {
      const response = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        console.error('Google token verification failed:', response.status, response.statusText);
        return null;
      }

      const userInfo = (await response.json()) as GoogleUserInfo;

      // Validate required fields
      if (!userInfo.email || !userInfo.verified_email) {
        console.error('Google user info missing required fields or email not verified');
        return null;
      }

      return userInfo;
    } catch (error) {
      console.error('Error verifying Google token:', error);
      return null;
    }
  }

  /**
   * Create a new session for a user
   */
  async createSession(user: User): Promise<AuthSession> {
    const sessionId = this.generateSessionId();
    const csrfToken = this.generateCsrfToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.SESSION_DURATION);

    const session: AuthSession = {
      sessionId,
      userId: user.id,
      email: user.email,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      isValid: true,
      csrfToken,
    };

    // Store session in KV with expiration
    const ttl = Math.floor(this.SESSION_DURATION / 1000); // Convert to seconds
    await this.sessions.put(`session:${sessionId}`, JSON.stringify(session), {
      expirationTtl: ttl,
    });

    console.log('✅ [AuthService] Created session:', {
      sessionId: sessionId.substring(0, 8) + '...',
      userId: user.id,
      expiresAt: session.expiresAt,
    });

    return session;
  }

  /**
   * Validate a session cookie and get session info
   */
  async validateSession(sessionId: string): Promise<AuthSession | null> {
    if (!sessionId) {
      return null;
    }

    try {
      const sessionData = await this.sessions.get(`session:${sessionId}`, 'text');

      if (!sessionData) {
        console.log('❌ [AuthService] Session not found:', sessionId.substring(0, 8) + '...');
        return null;
      }

      let sessionRecord: AuthSession;
      try {
        sessionRecord = JSON.parse(sessionData) as AuthSession;
      } catch (error) {
        console.error('❌ [AuthService] Failed to parse session JSON:', error);
        await this.sessions.delete(`session:${sessionId}`);
        return null;
      }

      const now = new Date();
      const expiresAt = new Date(sessionRecord.expiresAt);

      if (!sessionRecord.csrfToken) {
        sessionRecord.csrfToken = this.generateCsrfToken();
        const remainingSeconds = Math.max(
          1,
          Math.floor((expiresAt.getTime() - now.getTime()) / 1000)
        );
        await this.sessions.put(`session:${sessionId}`, JSON.stringify(sessionRecord), {
          expirationTtl: remainingSeconds,
        });
      }

      if (now > expiresAt || !sessionRecord.isValid) {
        console.log('❌ [AuthService] Session expired or invalid:', {
          sessionId: sessionId.substring(0, 8) + '...',
          expired: now > expiresAt,
          valid: sessionRecord.isValid,
        });

        // Clean up expired session
        await this.sessions.delete(`session:${sessionId}`);
        return null;
      }

      console.log('✅ [AuthService] Session validated:', {
        sessionId: sessionId.substring(0, 8) + '...',
        userId: sessionRecord.userId,
      });

      return sessionRecord;
    } catch (error) {
      if (error instanceof Error) {
        console.error('Error validating session:', {
          message: error.message,
          stack: error.stack,
        });
      } else {
        console.error('Error validating session:', error);
      }
      return null;
    }
  }

  /**
   * Invalidate a session (logout)
   */
  async invalidateSession(sessionId: string): Promise<boolean> {
    if (!sessionId) {
      return false;
    }

    try {
      await this.sessions.delete(`session:${sessionId}`);
      await this.sessions.delete(`${this.SESSION_TOKEN_PREFIX}${sessionId}`);
      console.log('✅ [AuthService] Session invalidated:', sessionId.substring(0, 8) + '...');
      return true;
    } catch (error) {
      console.error('Error invalidating session:', error);
      return false;
    }
  }

  /**
   * Generate secure session cookie options
   */
  getSecureCookieOptions(
    options: {
      domain?: string;
      secure?: boolean;
      sameSite?: 'Lax' | 'Strict' | 'None';
      maxAgeSeconds?: number;
      httpOnly?: boolean;
    } = {}
  ): string {
    const { domain, secure = true, sameSite = 'Lax', maxAgeSeconds, httpOnly = true } = options;
    const maxAge =
      typeof maxAgeSeconds === 'number' ? maxAgeSeconds : Math.floor(this.SESSION_DURATION / 1000);

    const parts: string[] = [];
    if (httpOnly) {
      parts.push('HttpOnly');
    }
    if (secure) {
      parts.push('Secure');
    }
    parts.push(`SameSite=${sameSite}`);
    parts.push(`Max-Age=${maxAge}`);
    if (domain && domain.trim().length > 0) {
      parts.push(`Domain=${domain}`);
    }
    parts.push('Path=/');
    return parts.join('; ');
  }

  getCsrfCookieOptions(
    options: {
      domain?: string;
      secure?: boolean;
      sameSite?: 'Lax' | 'Strict' | 'None';
      maxAgeSeconds?: number;
    } = {}
  ): string {
    return this.getSecureCookieOptions({
      ...options,
      httpOnly: false,
      sameSite: options.sameSite ?? 'Strict',
    });
  }

  /**
   * Extract session ID from cookie string
   */
  extractSessionFromCookie(cookieHeader: string | null): string | null {
    if (!cookieHeader) {
      return null;
    }

    const pattern = new RegExp(`(?:^|;\\s*)${this.SESSION_COOKIE_NAME}=([^;]+)`);
    const match = cookieHeader.match(pattern);
    return match ? match[1] : null;
  }

  extractCsrfFromCookie(cookieHeader: string | null): string | null {
    if (!cookieHeader) {
      return null;
    }

    const pattern = new RegExp(`(?:^|;\\s*)${this.CSRF_COOKIE_NAME}=([^;]+)`);
    const match = cookieHeader.match(pattern);
    return match ? decodeURIComponent(match[1]) : null;
  }

  getSessionCookieName(): string {
    return this.SESSION_COOKIE_NAME;
  }

  getCsrfCookieName(): string {
    return this.CSRF_COOKIE_NAME;
  }

  validateCsrfToken(
    expected: string | null | undefined,
    provided: string | null | undefined
  ): boolean {
    if (!expected || !provided) {
      return false;
    }
    return expected === provided;
  }

  async storeSessionTokens(
    sessionId: string,
    tokens: {
      accessToken?: string;
      refreshToken?: string;
      expiresInSeconds?: number;
      expiresAt?: string;
    }
  ): Promise<void> {
    if (!tokens.accessToken && !tokens.refreshToken) {
      return;
    }
    const record: SessionTokenRecord = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };

    const expiresAt = tokens.expiresAt
      ? new Date(tokens.expiresAt)
      : typeof tokens.expiresInSeconds === 'number'
        ? new Date(Date.now() + tokens.expiresInSeconds * 1000)
        : null;

    if (expiresAt) {
      record.expiresAt = expiresAt.toISOString();
    }

    const ttlMillis = expiresAt ? expiresAt.getTime() - Date.now() : this.SESSION_DURATION;
    const ttlSeconds = Math.max(1, Math.floor(ttlMillis / 1000));

    await this.sessions.put(`${this.SESSION_TOKEN_PREFIX}${sessionId}`, JSON.stringify(record), {
      expirationTtl: ttlSeconds,
    });
  }

  async getSessionTokens(sessionId: string): Promise<SessionTokenRecord | null> {
    const data = await this.sessions.get(`${this.SESSION_TOKEN_PREFIX}${sessionId}`, 'text');
    if (!data) {
      return null;
    }
    try {
      const record = JSON.parse(data) as SessionTokenRecord;
      return record;
    } catch (error) {
      console.error('❌ [AuthService] Failed to parse session tokens:', error);
      await this.sessions.delete(`${this.SESSION_TOKEN_PREFIX}${sessionId}`);
      return null;
    }
  }

  /**
   * Clean up expired sessions (maintenance function)
   */
  async cleanupExpiredSessions(): Promise<number> {
    // Note: KV automatically handles TTL expiration, but this could be used
    // for additional cleanup logic if needed
    console.log('🧹 [AuthService] Session cleanup completed (handled by KV TTL)');
    return 0;
  }

  /**
   * Generate a cryptographically secure session ID
   */
  private generateSessionId(): string {
    // Generate 32 random bytes and convert to hex
    const array = new Uint8Array(32);
    crypto.getRandomValues(array);
    return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  private generateCsrfToken(): string {
    const array = new Uint8Array(32);
    crypto.getRandomValues(array);
    const binary = String.fromCharCode(...array);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  private parseGoogleIdToken(idToken: string, expectedClientId?: string): GoogleUserInfo | null {
    try {
      const segments = idToken.split('.');
      if (segments.length < 2) {
        return null;
      }

      const payloadSegment = segments[1];
      const normalized = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
      const decoded = atob(padded);
      const payload = JSON.parse(decoded) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        given_name?: string;
        family_name?: string;
        picture?: string;
        aud?: string;
        exp?: number;
      };

      if (!payload || !payload.email || payload.email_verified !== true || !payload.sub) {
        return null;
      }

      if (expectedClientId && payload.aud && payload.aud !== expectedClientId) {
        console.warn('⚠️ [AuthService] ID token audience mismatch', {
          expected: expectedClientId,
          received: payload.aud,
        });
        return null;
      }

      if (typeof payload.exp === 'number') {
        const expiresAt = payload.exp * 1000;
        if (Number.isFinite(expiresAt) && Date.now() >= expiresAt) {
          console.warn('⚠️ [AuthService] ID token expired', { expiresAt });
          return null;
        }
      }

      return {
        id: payload.sub,
        email: payload.email,
        verified_email: payload.email_verified ?? false,
        given_name: payload.given_name ?? '',
        family_name: payload.family_name ?? '',
        picture: payload.picture ?? '',
      };
    } catch (error) {
      console.warn('⚠️ [AuthService] Failed to parse Google ID token payload', error);
      return null;
    }
  }

  // ==================== Apple Sign In Methods ====================

  /**
   * Verify Apple identity token and extract user info.
   * Apple identity tokens are JWTs signed by Apple's keys.
   * @param expectedClientIds - Can be a single client ID string or array of valid client IDs
   *                            (e.g., Services ID for web, Bundle ID for iOS native)
   */
  async verifyAppleIdentityToken(
    identityToken: string,
    expectedClientIds: string | string[]
  ): Promise<AppleUserInfo | null> {
    try {
      // Decode header to get key ID
      const [headerB64] = identityToken.split('.');
      if (!headerB64) {
        console.error('❌ [AuthService] Invalid Apple identity token format');
        return null;
      }

      const header = JSON.parse(this.base64UrlDecode(headerB64)) as { kid?: string; alg?: string };
      if (!header.kid || header.alg !== 'RS256') {
        console.error('❌ [AuthService] Invalid Apple token header', {
          kid: header.kid,
          alg: header.alg,
        });
        return null;
      }

      // Fetch Apple's public keys
      const publicKey = await this.fetchApplePublicKey(header.kid);
      if (!publicKey) {
        console.error('❌ [AuthService] Could not fetch Apple public key for kid:', header.kid);
        return null;
      }

      // Verify signature and decode payload
      const isValid = await this.verifyJWTSignature(identityToken, publicKey);
      if (!isValid) {
        console.error('❌ [AuthService] Apple identity token signature verification failed');
        return null;
      }

      // Decode and validate payload
      const [, payloadB64] = identityToken.split('.');
      const payload = JSON.parse(this.base64UrlDecode(payloadB64!)) as {
        iss?: string;
        aud?: string;
        exp?: number;
        iat?: number;
        sub?: string;
        email?: string;
        email_verified?: boolean | string;
        is_private_email?: boolean | string;
        nonce?: string;
      };

      // Validate issuer
      if (payload.iss !== 'https://appleid.apple.com') {
        console.error('❌ [AuthService] Invalid Apple token issuer:', payload.iss);
        return null;
      }

      // Validate audience (client ID) - accept any of the valid client IDs
      const validIds = Array.isArray(expectedClientIds) ? expectedClientIds : [expectedClientIds];
      if (!payload.aud || !validIds.includes(payload.aud)) {
        console.error('❌ [AuthService] Apple token audience mismatch', {
          expected: validIds,
          received: payload.aud,
        });
        return null;
      }

      // Validate expiration
      if (typeof payload.exp === 'number' && Date.now() >= payload.exp * 1000) {
        console.error('❌ [AuthService] Apple identity token expired');
        return null;
      }

      // Validate required fields
      if (!payload.sub || !payload.email) {
        console.error('❌ [AuthService] Apple token missing required fields');
        return null;
      }

      const emailVerified = payload.email_verified === true || payload.email_verified === 'true';

      console.log('✅ [AuthService] Apple identity token verified', {
        sub: payload.sub.substring(0, 8) + '...',
        email: payload.email,
        emailVerified,
        matchedClientId: payload.aud,
      });

      return {
        id: payload.sub,
        email: payload.email,
        emailVerified,
        matchedClientId: payload.aud,
      };
    } catch (error) {
      console.error('❌ [AuthService] Error verifying Apple identity token:', error);
      return null;
    }
  }

  /**
   * Exchange Apple authorization code for tokens (for refresh token support)
   */
  async exchangeAppleAuthorizationCode(
    authorizationCode: string,
    clientId: string,
    clientSecret: string,
    redirectUri: string
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    idToken: string;
    expiresIn: number;
  } | null> {
    try {
      const response = await fetch('https://appleid.apple.com/auth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code: authorizationCode,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('❌ [AuthService] Apple token exchange failed:', response.status, errorText);
        return null;
      }

      const tokenData = (await response.json()) as AppleTokenResponse;

      console.log('✅ [AuthService] Apple authorization code exchanged', {
        hasAccessToken: !!tokenData.access_token,
        hasRefreshToken: !!tokenData.refresh_token,
        hasIdToken: !!tokenData.id_token,
        expiresIn: tokenData.expires_in,
      });

      return {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        idToken: tokenData.id_token,
        expiresIn: tokenData.expires_in,
      };
    } catch (error) {
      console.error('❌ [AuthService] Error exchanging Apple authorization code:', error);
      return null;
    }
  }

  /**
   * Refresh Apple access token using refresh token
   */
  async refreshAppleToken(
    refreshToken: string,
    clientId: string,
    clientSecret: string
  ): Promise<{
    accessToken: string;
    expiresIn: number;
  } | null> {
    try {
      const response = await fetch('https://appleid.apple.com/auth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('❌ [AuthService] Apple token refresh failed:', response.status, errorText);
        return null;
      }

      const tokenData = (await response.json()) as AppleTokenResponse;

      console.log('✅ [AuthService] Apple token refreshed', {
        hasAccessToken: !!tokenData.access_token,
        expiresIn: tokenData.expires_in,
      });

      return {
        accessToken: tokenData.access_token,
        expiresIn: tokenData.expires_in,
      };
    } catch (error) {
      console.error('❌ [AuthService] Error refreshing Apple token:', error);
      return null;
    }
  }

  /**
   * Generate Apple client secret JWT.
   * Apple requires a JWT signed with your private key as the client_secret.
   */
  async generateAppleClientSecret(
    teamId: string,
    clientId: string,
    keyId: string,
    privateKeyPem: string
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const expiry = now + 15777000; // ~6 months (maximum allowed)

    const header = {
      alg: 'ES256',
      kid: keyId,
    };

    const payload = {
      iss: teamId,
      iat: now,
      exp: expiry,
      aud: 'https://appleid.apple.com',
      sub: clientId,
    };

    const headerB64 = this.base64UrlEncode(JSON.stringify(header));
    const payloadB64 = this.base64UrlEncode(JSON.stringify(payload));
    const signatureInput = `${headerB64}.${payloadB64}`;

    // Import the private key
    const privateKey = await this.importApplePrivateKey(privateKeyPem);

    // Sign with ECDSA P-256 SHA-256
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      new TextEncoder().encode(signatureInput)
    );

    const signatureB64 = this.base64UrlEncode(new Uint8Array(signature));

    return `${signatureInput}.${signatureB64}`;
  }

  // ==================== Apple Helper Methods ====================

  private async fetchApplePublicKey(kid: string): Promise<CryptoKey | null> {
    try {
      const response = await fetch('https://appleid.apple.com/auth/keys');
      if (!response.ok) {
        console.error('❌ [AuthService] Failed to fetch Apple JWKS:', response.status);
        return null;
      }

      const jwks = (await response.json()) as AppleJWKS;
      const jwk = jwks.keys.find(k => k.kid === kid);

      if (!jwk) {
        console.error('❌ [AuthService] Apple public key not found for kid:', kid);
        return null;
      }

      // Import as RSA public key
      return crypto.subtle.importKey(
        'jwk',
        {
          kty: jwk.kty,
          n: jwk.n,
          e: jwk.e,
          alg: jwk.alg,
          use: jwk.use,
        },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify']
      );
    } catch (error) {
      console.error('❌ [AuthService] Error fetching Apple public key:', error);
      return null;
    }
  }

  private async verifyJWTSignature(jwt: string, publicKey: CryptoKey): Promise<boolean> {
    try {
      const parts = jwt.split('.');
      if (parts.length !== 3) return false;

      const [headerB64, payloadB64, signatureB64] = parts;
      const signatureInput = `${headerB64}.${payloadB64}`;
      const signatureBytes = this.base64UrlDecodeToBytes(signatureB64!);

      return crypto.subtle.verify(
        { name: 'RSASSA-PKCS1-v1_5' },
        publicKey,
        signatureBytes.buffer as ArrayBuffer,
        new TextEncoder().encode(signatureInput)
      );
    } catch (error) {
      console.error('❌ [AuthService] JWT signature verification error:', error);
      return false;
    }
  }

  private async importApplePrivateKey(pemKey: string): Promise<CryptoKey> {
    // Remove PEM headers and whitespace
    const pemContents = pemKey
      .replace(/REDACTED PRIVATE KEY/, '')
      .replace(/\s/g, '');

    // Decode base64 to ArrayBuffer
    const binaryString = atob(pemContents);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    // Import as ECDSA P-256 private key
    return crypto.subtle.importKey(
      'pkcs8',
      bytes.buffer,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign']
    );
  }

  private base64UrlEncode(input: string | Uint8Array): string {
    let base64: string;
    if (typeof input === 'string') {
      base64 = btoa(input);
    } else {
      let binary = '';
      for (let i = 0; i < input.length; i++) {
        binary += String.fromCharCode(input[i]);
      }
      base64 = btoa(binary);
    }
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  }

  private base64UrlDecode(input: string): string {
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return atob(padded);
  }

  private base64UrlDecodeToBytes(input: string): Uint8Array {
    const decoded = this.base64UrlDecode(input);
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) {
      bytes[i] = decoded.charCodeAt(i);
    }
    return bytes;
  }
}

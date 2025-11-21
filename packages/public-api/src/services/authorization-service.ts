/**
 * Authorization Service - Session management and authentication
 * Handles Google OAuth verification, session creation, and cookie validation
 */

import { User } from '@aglit-ai/types';
import type { KVNamespace } from '@cloudflare/workers-types';

export interface AuthSession {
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

export interface GoogleUserInfo {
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
    redirectUri: string
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    userInfo: GoogleUserInfo;
    expiresIn?: number;
  } | null> {
    try {
      console.log('🔍 [AuthService] Token exchange parameters:', {
        hasCode: !!authorizationCode,
        codeLength: authorizationCode?.length,
        clientIdLength: clientId?.length,
        clientIdPrefix: clientId?.substring(0, 20) + '...',
        hasClientSecret: !!clientSecret,
        clientSecretPrefix: clientSecret?.substring(0, 15) + '...',
        clientSecretSuffix: '...' + clientSecret?.substring(clientSecret.length - 8),
        redirectUri: redirectUri,
      });

      // Exchange authorization code for access token
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          code: authorizationCode,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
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

      return { accessToken, refreshToken, expiresIn, userInfo };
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
  ): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number } | null> {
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
}

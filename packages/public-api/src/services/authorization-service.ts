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
}

export interface GoogleUserInfo {
  id: string;
  email: string;
  verified_email: boolean;
  given_name: string;
  family_name: string;
  picture: string;
}

export class AuthorizationService {
  private sessions: KVNamespace;
  private readonly SESSION_DURATION = 24 * 60 * 60 * 1000; // 24 hours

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
  ): Promise<
    { accessToken: string; refreshToken?: string; userInfo: GoogleUserInfo; expiresIn?: number } | null
  > {
    try {
      console.log('🔍 [AuthService] Token exchange parameters:', {
        hasCode: !!authorizationCode,
        codeLength: authorizationCode?.length,
        clientIdLength: clientId?.length,
        clientIdPrefix: clientId?.substring(0, 20) + '...',
        hasClientSecret: !!clientSecret,
        clientSecretPrefix: clientSecret?.substring(0, 15) + '...',
        clientSecretSuffix: '...' + clientSecret?.substring(clientSecret.length - 8),
        redirectUri: redirectUri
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

      const tokenData = await tokenResponse.json() as any;
      const accessToken = tokenData.access_token as string;
      const refreshToken = tokenData.refresh_token as string | undefined; // Capture refresh token
      const expiresIn = tokenData.expires_in as number; // Capture token expiry (usually 3600 seconds)

      if (!accessToken) {
        console.error('No access token received from Google');
        return null;
      }

      // Get user info using the access token
      const userInfo = await this.verifyGoogleToken(accessToken);
      if (!userInfo) {
        console.error('Failed to get user info with access token');
        return null;
      }

      console.log('✅ [AuthService] Successfully exchanged code for tokens and user info', {
        hasAccessToken: !!accessToken,
        hasRefreshToken: !!refreshToken,
        expiresIn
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

      const tokenData = await tokenResponse.json() as any;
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
        expiresIn
      });

      return {
        accessToken,
        refreshToken: newRefreshToken, // Use new refresh token if provided
        expiresIn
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
          'Authorization': `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        console.error('Google token verification failed:', response.status, response.statusText);
        return null;
      }

      const userInfo = await response.json() as GoogleUserInfo;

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
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.SESSION_DURATION);

    const session: AuthSession = {
      sessionId,
      userId: user.id,
      email: user.email,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      isValid: true
    };

    // Store session in KV with expiration
    const ttl = Math.floor(this.SESSION_DURATION / 1000); // Convert to seconds
    await this.sessions.put(`session:${sessionId}`, JSON.stringify(session), {
      expirationTtl: ttl
    });

    console.log('✅ [AuthService] Created session:', {
      sessionId: sessionId.substring(0, 8) + '...',
      userId: user.id,
      expiresAt: session.expiresAt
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

      const session: AuthSession = JSON.parse(sessionData);

      // Check if session is expired
      const now = new Date();
      const expiresAt = new Date(session.expiresAt);

      if (now > expiresAt || !session.isValid) {
        console.log('❌ [AuthService] Session expired or invalid:', {
          sessionId: sessionId.substring(0, 8) + '...',
          expired: now > expiresAt,
          valid: session.isValid
        });

        // Clean up expired session
        await this.sessions.delete(`session:${sessionId}`);
        return null;
      }

      console.log('✅ [AuthService] Session validated:', {
        sessionId: sessionId.substring(0, 8) + '...',
        userId: session.userId
      });

      return session;
    } catch (error) {
      console.error('Error validating session:', error);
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
  getSecureCookieOptions(domain: string = 'aglit.ai'): string {
    const maxAge = Math.floor(this.SESSION_DURATION / 1000); // Convert to seconds
    const secure = domain.includes('aglit.ai') ? 'Secure; ' : ''; // Only secure on HTTPS domains

    return `HttpOnly; ${secure}SameSite=Lax; Max-Age=${maxAge}; Domain=${domain}; Path=/`;
  }

  /**
   * Extract session ID from cookie string
   */
  extractSessionFromCookie(cookieHeader: string | null): string | null {
    if (!cookieHeader) {
      return null;
    }

    const match = cookieHeader.match(/(?:^|;\s*)session_id=([^;]+)/);
    return match ? match[1] : null;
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
}

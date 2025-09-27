/**
 * User OAuth Router - Google OAuth authentication for user management
 */

import { Request, Response } from 'express';
import { inject, injectable } from 'tsyringe';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { GoogleAuthProvider } from '../tools/providers/google/google-auth';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { SuccessTemplates } from '@aglit-ai/types';

interface UserOAuthSession {
  state: string;
  redirectUrl?: string;
  createdAt: Date;
}

interface AuthenticatedUserSession {
  user: any;
  accessToken?: string;
  refreshToken?: string;
  sessionId: string;
  createdAt: Date;
  expiresAt: Date;
  lastActivity: Date;
}

@injectable()
export class UserOAuthRouter {
  private googleAuth: GoogleAuthProvider;
  private static sessions = new Map<string, UserOAuthSession>(); // Static to persist across instances
  private authenticatedUsers = new Map<string, AuthenticatedUserSession>(); // Enhanced user sessions with expiration

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager
  ) {
    // Initialize Google OAuth provider
    // Note: In development, we should use production OAuth credentials from Cloudflare Worker
    const clientId = '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com';
    console.log('🔐 [OAuth] Initializing GoogleAuthProvider with client ID:', clientId);

    this.googleAuth = new GoogleAuthProvider(
      clientId, // Production client ID
      '', // Secret not needed in local backend
      'http://localhost:49117/oauth/google/callback' // Local callback for desktop app
    );

    // Load persisted sessions on startup
    this.loadPersistedSessions();

    // Set up periodic cleanup of expired sessions (every 15 minutes)
    setInterval(() => this.cleanupExpiredSessions(), 15 * 60 * 1000);
  }

  /**
   * Load persisted user sessions from disk
   */
  private async loadPersistedSessions() {
    try {
      const sessionsData = await this.storageManager.get<Record<string, AuthenticatedUserSession>>('oauth-session', 'user-session');
      if (sessionsData) {
        const now = new Date();
        let loadedCount = 0;
        let expiredCount = 0;

        for (const [sessionId, sessionData] of Object.entries(sessionsData)) {
          // Convert date strings back to Date objects
          const session: AuthenticatedUserSession = {
            ...sessionData,
            createdAt: new Date(sessionData.createdAt),
            expiresAt: new Date(sessionData.expiresAt),
            lastActivity: new Date(sessionData.lastActivity)
          };

          // Only load non-expired sessions
          if (session.expiresAt > now) {
            this.authenticatedUsers.set(sessionId, session);
            loadedCount++;
          } else {
            expiredCount++;
          }
        }

        console.log(`✅ [UserOAuth] Loaded ${loadedCount} persistent sessions (${expiredCount} expired)`);

        // Persist the cleaned sessions back if we removed expired ones
        if (expiredCount > 0) {
          await this.persistSessions();
        }
      }
    } catch (error) {
      console.log('ℹ️ [UserOAuth] No persistent sessions found:', (error as Error).message);
    }
  }

  /**
   * Persist user sessions to disk
   */
  private async persistSessions() {
    try {
      const sessionsToStore: Record<string, AuthenticatedUserSession> = {};
      for (const [sessionId, session] of this.authenticatedUsers) {
        sessionsToStore[sessionId] = session;
      }

      await this.storageManager.put('oauth-session', 'user-session', sessionsToStore);
      console.log(`💾 [UserOAuth] Persisted ${Object.keys(sessionsToStore).length} user sessions`);
    } catch (error) {
      console.error('❌ [UserOAuth] Failed to persist sessions:', error);
      // Don't throw - this shouldn't break the OAuth flow
    }
  }

  /**
   * Clean up expired user sessions
   */
  private async cleanupExpiredSessions() {
    const now = new Date();
    const expiredSessions: string[] = [];

    for (const [sessionId, session] of this.authenticatedUsers) {
      if (session.expiresAt <= now) {
        expiredSessions.push(sessionId);
      }
    }

    if (expiredSessions.length > 0) {
      console.log(`🧹 [UserOAuth] Cleaning up ${expiredSessions.length} expired sessions`);
      for (const sessionId of expiredSessions) {
        this.authenticatedUsers.delete(sessionId);
      }

      // Persist the cleaned sessions
      await this.persistSessions();
    }
  }

  /**
   * Check if session needs refresh (within 5 minutes of expiry)
   */
  private async refreshSessionIfNeeded(session: AuthenticatedUserSession): Promise<AuthenticatedUserSession> {
    const now = new Date();
    const fiveMinutesFromNow = new Date(now.getTime() + 5 * 60 * 1000);

    // If session expires within 5 minutes, try to refresh
    if (session.expiresAt <= fiveMinutesFromNow && session.refreshToken) {
      console.log('🔄 [UserOAuth] Session expiring soon, attempting refresh...');

      try {
        // Attempt to refresh the access token using Google API
        const refreshResponse = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            client_id: process.env.GOOGLE_CLIENT_ID || '',
            client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
            refresh_token: session.refreshToken,
            grant_type: 'refresh_token',
          }),
        });

        if (refreshResponse.ok) {
          const tokenData = await refreshResponse.json();

          // Update session with new token and extended expiry
          const updatedSession: AuthenticatedUserSession = {
            ...session,
            accessToken: tokenData.access_token,
            expiresAt: new Date(Date.now() + (tokenData.expires_in || 3600) * 1000), // Default 1 hour
            lastActivity: now,
          };

          // Update in memory
          this.authenticatedUsers.set(session.sessionId, updatedSession);

          // Persist updated session and access token
          await this.persistSessions();
          if (tokenData.access_token) {
            await this.persistAccessToken(tokenData.access_token, session.user);
          }

          console.log('✅ [UserOAuth] Session refreshed successfully');
          return updatedSession;
        } else {
          console.error('❌ [UserOAuth] Token refresh failed:', await refreshResponse.text());
        }
      } catch (error) {
        console.error('❌ [UserOAuth] Token refresh error:', error);
      }
    }

    // Update last activity regardless
    session.lastActivity = now;
    return session;
  }

  /**
   * Get Google OAuth authorization URL (local generation, secure exchange via public API)
   */
  private async getGoogleAuthUrl(req: Request, res: Response) {
    try {
      const state = Math.random().toString(36).substring(7);
      const redirectUrl = req.query.redirect as string;

      console.log('🔐 [OAuth] Generating auth URL with state:', state);
      console.log('🔐 [OAuth] Current sessions count:', UserOAuthRouter.sessions.size);

      // Store session for callback validation
      UserOAuthRouter.sessions.set(state, {
        state,
        redirectUrl,
        createdAt: new Date()
      });

      console.log('🔐 [OAuth] Stored session, new count:', UserOAuthRouter.sessions.size);
      console.log('🔐 [OAuth] All stored states:', Array.from(UserOAuthRouter.sessions.keys()));

      // Clean up old sessions (> 2 hours in development, 1 hour in production)
      const maxAgeMs = process.env.NODE_ENV === 'development' ? 2 * 60 * 60 * 1000 : 60 * 60 * 1000;
      const cutoffTime = new Date(Date.now() - maxAgeMs);
      let cleanedCount = 0;
      for (const [key, session] of UserOAuthRouter.sessions.entries()) {
        if (session.createdAt < cutoffTime) {
          UserOAuthRouter.sessions.delete(key);
          cleanedCount++;
        }
      }

      if (cleanedCount > 0) {
        console.log(`🧹 [OAuth] Cleaned up ${cleanedCount} sessions older than ${maxAgeMs / (60 * 60 * 1000)} hours`);
      }

      // Generate OAuth URL locally (only needs client ID, not secret)
      const authUrl = this.googleAuth.getAuthUrl(state);
      console.log('🔐 [OAuth] Generated auth URL:', authUrl);

      res.json({ authUrl });
    } catch (error) {
      console.error('Failed to generate auth URL:', error);
      res.status(500).json({ error: 'Failed to generate authorization URL' });
    }
  }

  /**
   * Handle Google OAuth callback
   */
  private async handleGoogleCallback(req: Request, res: Response) {
    try {
      const { code, state } = req.query;

      console.log('🔐 [OAuth] Callback received with state:', state);
      console.log('🔐 [OAuth] Current sessions count:', UserOAuthRouter.sessions.size);
      console.log('🔐 [OAuth] Available states:', Array.from(UserOAuthRouter.sessions.keys()));

      if (!code || !state) {
        console.error('🔐 [OAuth] Missing code or state:', { code: !!code, state: !!state });
        return res.status(400).json({ error: 'Missing authorization code or state' });
      }

      // Verify state
      const session = UserOAuthRouter.sessions.get(state as string);
      console.log('🔐 [OAuth] Session lookup result:', { found: !!session, state: state as string });

      if (!session) {
        console.error('🔐 [OAuth] Invalid or expired state. Available sessions:', {
          requestedState: state as string,
          availableStates: Array.from(UserOAuthRouter.sessions.keys()),
          sessionCount: UserOAuthRouter.sessions.size,
          sessionDetails: Array.from(UserOAuthRouter.sessions.entries()).map(([key, sess]) => ({
            state: key,
            createdAt: sess.createdAt.toISOString(),
            ageMinutes: Math.floor((Date.now() - sess.createdAt.getTime()) / 60000)
          }))
        });
        return res.status(400).json({
          error: 'Invalid or expired state',
          message: 'OAuth session has expired or is invalid. Please start the sign-in process again.',
          suggestion: 'This usually happens when the authorization link is too old or the server was restarted.'
        });
      }

      // Use the authorization code to get user info and tokens via Cloudflare Worker
      console.log('🔄 [UserOAuth] Using authorization code to get user data from Cloudflare Worker...');

      const requestPayload = {
        authorizationCode: code as string,
        redirectUri: 'http://localhost:49117/oauth/google/callback'
      };

      console.log('📤 [UserOAuth] Sending to Cloudflare Worker:', {
        url: 'https://aglit.ai/api/users/create-with-oauth',
        payload: {
          hasAuthCode: !!requestPayload.authorizationCode,
          authCodeLength: requestPayload.authorizationCode?.length,
          authCodePrefix: requestPayload.authorizationCode?.substring(0, 20) + '...',
          redirectUri: requestPayload.redirectUri
        }
      });

      try {
        // Call Cloudflare Worker with authorization code - it will handle token exchange
        const workerResponse = await fetch('https://aglit.ai/api/users/create-with-oauth', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestPayload)
        });

        if (!workerResponse.ok) {
          const errorText = await workerResponse.text();
          console.error('❌ [UserOAuth] Cloudflare Worker failed:', {
            status: workerResponse.status,
            statusText: workerResponse.statusText,
            headers: Object.fromEntries(workerResponse.headers.entries()),
            body: errorText
          });

          // Try to parse as JSON for better error details
          let errorDetails;
          try {
            errorDetails = JSON.parse(errorText);
            console.error('❌ [UserOAuth] Parsed error details:', errorDetails);
          } catch (e) {
            console.error('❌ [UserOAuth] Raw error text:', errorText);
          }

          throw new Error(`Worker responded with ${workerResponse.status}: ${errorText}`);
        }

        const workerData = await workerResponse.json();
        console.log('✅ [UserOAuth] Got user data from Cloudflare Worker');

        // Extract user and token data
        const user = workerData.user;
        if (!user) {
          throw new Error('No user data returned from Cloudflare Worker');
        }

        // Create session with user data (we'll get actual tokens from a separate refresh call)
        const sessionId = Math.random().toString(36).substring(7);
        const now = new Date();
        const sessionExpiry = new Date(now.getTime() + 24 * 60 * 60 * 1000); // 24 hours

        // For now, create session without tokens - we'll need a separate mechanism to get refresh tokens
        const userSession: AuthenticatedUserSession = {
          user,
          accessToken: workerData.accessToken || null, // Cloudflare Worker might return this
          sessionId,
          createdAt: now,
          expiresAt: sessionExpiry,
          lastActivity: now,
          refreshToken: workerData.refreshToken || null // Cloudflare Worker should return this
        };

        this.authenticatedUsers.set(sessionId, userSession);
        await this.persistSessions();

        // Clean up OAuth session
        UserOAuthRouter.sessions.delete(state as string);

        console.log('✅ [UserOAuth] Session created for user:', user.email);
        console.log('🔍 [UserOAuth] Session has refresh token:', !!userSession.refreshToken);

      } catch (error) {
        console.error('❌ [UserOAuth] OAuth callback error:', error);
        return res.status(500).json({
          error: 'Authentication failed',
          message: 'Failed to complete OAuth authentication'
        });
      }

      // Return authentication successful HTML page using standardized template
      const authSuccessHtml = SuccessTemplates.oauth(code as string, state as string);

      res.setHeader('Content-Type', 'text/html');
      res.send(authSuccessHtml);
    } catch (error) {
      console.error('OAuth callback error:', error);
      res.status(500).json({ error: 'Authentication failed' });
    }
  }

  /**
   * Get current authenticated user with automatic session refresh
   */
  private async getCurrentUser(req: Request, res: Response) {
    try {
      // For IPC calls, there might not be cookies, so we'll check for the most recent authenticated user
      const sessionId = req.cookies?.session_id;
      let userSession: AuthenticatedUserSession | null = null;

      if (sessionId) {
        // REST call with cookie
        userSession = this.authenticatedUsers.get(sessionId) || null;
        console.log('🔐 [UserOAuth] Checking auth via cookie session:', { sessionId: sessionId.substring(0, 5) + '...', found: !!userSession });
      }

      if (!userSession && this.authenticatedUsers.size > 0) {
        // IPC call without cookie - return the most recent user (assumes single-user desktop app)
        const sessions = Array.from(this.authenticatedUsers.values());
        userSession = sessions[sessions.length - 1]; // Get the most recent user session
        console.log('🔐 [UserOAuth] Using most recent authenticated user for IPC call:', userSession?.user?.email);
      }

      if (!userSession) {
        console.log('🔐 [UserOAuth] No authenticated user found');
        return res.status(401).json({ error: 'Not authenticated' });
      }

      // Check if session is expired
      const now = new Date();
      if (userSession.expiresAt <= now) {
        console.log('🔐 [UserOAuth] Session expired, removing from memory');
        this.authenticatedUsers.delete(userSession.sessionId);
        return res.status(401).json({ error: 'Session expired' });
      }

      // Check if session needs refresh and attempt it
      try {
        userSession = await this.refreshSessionIfNeeded(userSession);
      } catch (error) {
        console.error('❌ [UserOAuth] Session refresh failed:', error);
        // Continue with existing session if refresh fails
      }

      res.json({ user: userSession.user });
    } catch (error) {
      console.error('Get current user error:', error);
      res.status(500).json({ error: 'Failed to get user information' });
    }
  }

  /**
   * Logout user
   */
  private async logoutUser(req: Request, res: Response) {
    try {
      const sessionId = req.cookies?.session_id;
      let userSession: AuthenticatedUserSession | null = null;

      if (sessionId) {
        // REST call with cookie
        userSession = this.authenticatedUsers.get(sessionId) || null;
        console.log('🔐 [UserOAuth] Logging out via cookie session:', { sessionId: sessionId.substring(0, 5) + '...', found: !!userSession });
      }

      if (!userSession && this.authenticatedUsers.size > 0) {
        // IPC call without cookie - logout the most recent user (assumes single-user desktop app)
        const sessions = Array.from(this.authenticatedUsers.values());
        userSession = sessions[sessions.length - 1]; // Get the most recent user session
        console.log('🔐 [UserOAuth] Logging out most recent authenticated user for IPC call:', userSession?.user?.email);
      }

      if (userSession) {
        // Optionally revoke the refresh token from Google
        if (userSession.refreshToken) {
          try {
            await fetch(`https://oauth2.googleapis.com/revoke?token=${userSession.refreshToken}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
              },
            });
            console.log('🔄 [UserOAuth] Refresh token revoked from Google');
          } catch (error) {
            console.warn('⚠️ [UserOAuth] Failed to revoke refresh token:', error);
          }
        }

        // Remove the session from memory
        this.authenticatedUsers.delete(userSession.sessionId);
        console.log('🔐 [UserOAuth] User session logged out:', {
          sessionId: userSession.sessionId.substring(0, 5) + '...',
          userEmail: userSession.user?.email
        });

        // Persist the updated sessions after logout
        await this.persistSessions();
      }

      res.json({ success: true, message: 'Logged out successfully' });
    } catch (error) {
      console.error('Logout error:', error);
      res.status(500).json({ error: 'Logout failed' });
    }
  }

  // Unused helper methods - OAuth now handled entirely by Cloudflare Worker
  // These methods are kept for reference but are no longer used in the flow

  /**
   * Persist Google access token to disk for public API usage
   */
  private async persistAccessToken(accessToken: string, userInfo: any): Promise<void> {
    try {
      const tokenData = {
        accessToken,
        userEmail: userInfo.email,
        userId: userInfo.id,
        persistedAt: new Date().toISOString(),
        expiresAt: null // Google tokens typically expire in 1 hour, but we'll handle refresh on 401
      };

      await this.storageManager.put('oauth-tokens', 'google-access-token', tokenData);
      console.log('✅ [UserOAuth] Successfully persisted Google access token for:', userInfo.email);
    } catch (error) {
      console.error('❌ [UserOAuth] Failed to persist access token:', error);
      // Don't throw - this shouldn't break the OAuth flow
    }
  }

  /**
   * Get access token from current OAuth session (static method for other services to use)
   * Note: Should only be one session stored (current authenticated user)
   */
  static async getCurrentSessionAccessToken(storageManager: FileStorageManager): Promise<string | null> {
    try {
      const sessionsData = await storageManager.get<Record<string, AuthenticatedUserSession>>('oauth-session', 'user-session');

      if (!sessionsData) {
        console.log('ℹ️ [UserOAuth] No OAuth sessions found');
        return null;
      }

      const sessions = sessionsData;

      // Get the first (and should be only) session
      const sessionIds = Object.keys(sessions);
      if (sessionIds.length === 0) {
        console.log('ℹ️ [UserOAuth] No valid sessions found');
        return null;
      }

      if (sessionIds.length > 1) {
        console.warn('⚠️ [UserOAuth] Multiple sessions found - should only be one. Using most recent.');
        // Find the most recent session (highest lastActivity timestamp)
        let mostRecentSession = null;
        let mostRecentTime = 0;

        for (const [sessionId, session] of Object.entries(sessions) as [string, any][]) {
          const lastActivity = new Date(session.lastActivity || session.createdAt).getTime();
          if (lastActivity > mostRecentTime && session.accessToken) {
            mostRecentTime = lastActivity;
            mostRecentSession = session;
          }
        }

        if (mostRecentSession) {
          console.log('✅ [UserOAuth] Using access token from most recent session for user:', mostRecentSession.user.email);
          return mostRecentSession.accessToken;
        }
      } else {
        // Single session as expected
        const session = sessions[sessionIds[0]];
        if (session && session.accessToken) {
          console.log('✅ [UserOAuth] Using access token from current session for user:', session.user.email);
          return session.accessToken;
        }
      }

      console.log('ℹ️ [UserOAuth] No valid sessions with access tokens found');
      return null;
    } catch (error) {
      console.log('ℹ️ [UserOAuth] No OAuth sessions found:', (error as Error).message);
      return null;
    }
  }

  /**
   * Get persisted Google access token (static method for other services to use)
   */
  static async getPersistedAccessToken(storageManager: FileStorageManager): Promise<string | null> {
    try {
      const tokenData = await storageManager.get<any>('oauth-tokens', 'google-access-token');
      if (tokenData && tokenData.accessToken) {
        console.log('✅ [UserOAuth] Retrieved persisted access token for user:', tokenData.userEmail);
        return tokenData.accessToken;
      }
    } catch (error) {
      console.log('ℹ️ [UserOAuth] No persisted access token found:', (error as Error).message);
    }
    return null;
  }

  /**
   * Clear persisted access token (for logout or token refresh)
   */
  static async clearPersistedAccessToken(storageManager: FileStorageManager): Promise<void> {
    try {
      await storageManager.delete('oauth-tokens', 'google-access-token');
      console.log('✅ [UserOAuth] Cleared persisted access token');
    } catch (error) {
      console.log('ℹ️ [UserOAuth] No persisted token to clear:', (error as Error).message);
    }
  }

  /**
   * Get access token and refresh if expired (static method for other services)
   * This is the main method other services should use to get a valid access token
   */
  static async getAccessTokenAndRefreshIfExpired(storageManager: FileStorageManager): Promise<string | null> {
    try {
      // First, try to get access token from current OAuth sessions (most recent)
      let accessToken = await UserOAuthRouter.getCurrentSessionAccessToken(storageManager);

      // Fall back to persisted token if no active sessions
      if (!accessToken) {
        console.log('🔍 [UserOAuth] No active session found, checking persisted token...');
        accessToken = await UserOAuthRouter.getPersistedAccessToken(storageManager);
      }

      if (!accessToken) {
        console.log('ℹ️ [UserOAuth] No access token found, authentication required');
        return null;
      }

      // Test if the token is valid by making a quick API call to Google
      console.log('🔍 [UserOAuth] Testing access token validity...');
      const testResponse = await fetch('https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=' + accessToken);

      if (testResponse.ok) {
        console.log('✅ [UserOAuth] Access token is valid');
        return accessToken;
      } else if (testResponse.status === 400 || testResponse.status === 401) {
        console.log('🔄 [UserOAuth] Access token is invalid/expired, attempting refresh...');

        // Token is invalid, try to refresh it
        const refreshedToken = await UserOAuthRouter.refreshAccessToken(storageManager);

        if (refreshedToken) {
          console.log('✅ [UserOAuth] Successfully refreshed access token');
          return refreshedToken;
        } else {
          console.log('❌ [UserOAuth] Failed to refresh access token, re-authentication required');
          return null;
        }
      } else {
        console.warn('⚠️ [UserOAuth] Unexpected response from token validation:', testResponse.status);
        // Assume token is valid if we can't determine status
        return accessToken;
      }
    } catch (error) {
      console.error('❌ [UserOAuth] Error in getAccessTokenAndRefreshIfExpired:', error);
      return null;
    }
  }

  /**
   * Refresh access token using refresh token (static method for other services)
   */
  static async refreshAccessToken(storageManager: FileStorageManager): Promise<string | null> {
    try {
      console.log('🔄 [UserOAuth] Attempting to refresh expired access token...');

      // Load authenticated sessions to find a refresh token
      try {
        const sessionsData = await storageManager.get<Record<string, AuthenticatedUserSession>>('oauth-session', 'user-session');
        if (!sessionsData) {
          console.log('❌ [UserOAuth] No authenticated sessions found');
          return null;
        }

        // Find the most recent session with a refresh token
        let sessionToRefresh = null;
        for (const session of Object.values(sessionsData)) {
          if (session.refreshToken && session.user?.email) {
            sessionToRefresh = session;
            break; // Use the first one found
          }
        }

        if (!sessionToRefresh) {
          console.log('❌ [UserOAuth] No session with refresh token found');
          return null;
        }

        console.log('🔍 [UserOAuth] Found session to refresh for user:', sessionToRefresh.user.email);

        // Use Cloudflare Worker public API to refresh token (has client secrets)
        const refreshResponse = await fetch('https://aglit.ai/api/users/refresh-token', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            refreshToken: sessionToRefresh.refreshToken,
            userEmail: sessionToRefresh.user.email
          }),
        });

        if (refreshResponse.ok) {
          const tokenData = await refreshResponse.json();
          // Handle both Google OAuth format and Cloudflare Worker format
          const newAccessToken = tokenData.accessToken || tokenData.access_token;

          if (!newAccessToken) {
            console.error('❌ [UserOAuth] No access token in refresh response:', tokenData);
            return null;
          }

          console.log('✅ [UserOAuth] Successfully refreshed access token via public API');

          // Update the session with new access token
          sessionToRefresh.accessToken = newAccessToken;
          sessionToRefresh.expiresAt = new Date(Date.now() + (tokenData.expires_in || tokenData.expiresIn || 3600) * 1000);
          sessionToRefresh.lastActivity = new Date();

          // Save updated sessions
          await storageManager.put('oauth-session', 'user-session', sessionsData);

          // Also persist the new access token for quick retrieval
          if (sessionToRefresh.user) {
            try {
              const tokenData = {
                accessToken: newAccessToken,
                userEmail: sessionToRefresh.user.email,
                userId: sessionToRefresh.user.id,
                persistedAt: new Date().toISOString(),
                expiresAt: null // Google tokens typically expire in 1 hour, but we'll handle refresh on 401
              };
              await storageManager.put('oauth-tokens', 'google-access-token', tokenData);
              console.log('✅ [UserOAuth] Successfully persisted refreshed access token for:', sessionToRefresh.user.email);
            } catch (persistError) {
              console.error('❌ [UserOAuth] Failed to persist refreshed access token:', persistError);
              // Don't fail the entire refresh - token is still valid in memory
            }
          }

          return newAccessToken;
        } else {
          const errorText = await refreshResponse.text();
          console.error('❌ [UserOAuth] Public API token refresh failed:', refreshResponse.status, errorText);
          console.log('🔍 [UserOAuth] Refresh request details:', {
            url: 'https://aglit.ai/api/users/refresh-token',
            userEmail: sessionToRefresh.user.email,
            hasRefreshToken: !!sessionToRefresh.refreshToken
          });
          return null;
        }
      } catch (storageError) {
        console.error('❌ [UserOAuth] Storage access error during refresh:', storageError);
        return null;
      }
    } catch (error) {
      console.error('❌ [UserOAuth] Token refresh error:', error);
      return null;
    }
  }
}

interface UserOAuthRouterDependencies {
  storageManager: FileStorageManager;
}

/**
 * Create and configure the OAuth router
 */
export function createUserOAuthRouter(deps: UserOAuthRouterDependencies, config?: BaseRouterConfig) {
  const { storageManager } = deps;

  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'oauth',
    mode: 'both' // Support both REST (for callbacks) and IPC (for frontend calls)
  });

  // Create a single router instance to avoid recreating with each request
  const userOAuthRouter = new UserOAuthRouter(storageManager);

  baseRouter.registerRoutes([
    {
      path: '/google/auth-url',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getGoogleAuthUrl'](req, res);
      }
    },
    {
      path: '/google/callback',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['handleGoogleCallback'](req, res);
      }
    },
    {
      path: '/user',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getCurrentUser'](req, res);
      }
    },
    {
      path: '/logout',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['logoutUser'](req, res);
      }
    }
  ]);

  // Expose the authenticatedUsers Map so other routers can access it
  (baseRouter.getRouter() as any).authenticatedUsers = userOAuthRouter['authenticatedUsers'];

  return baseRouter.getRouter();
}

/**
 * User OAuth Router - Google OAuth authentication for user management
 */

import { Request, Response } from 'express';
import { inject, injectable } from 'tsyringe';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { GoogleAuthProvider } from '../tools/providers/google/google-auth';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { SuccessTemplates } from '@aglit-ai/types';
import {
  UnifiedOAuthStorage,
  UserOAuthSession,
  OAuthStorageHelper,
  LegacyUserSession
} from '../services/core/oauth-storage-schema';

interface OAuthRequestSession {
  state: string;
  redirectUrl?: string;
  createdAt: Date;
}

interface LegacyAuthenticatedUserSession {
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
  private static sessions = new Map<string, OAuthRequestSession>(); // Static to persist across instances
  private unifiedStorage: UnifiedOAuthStorage | null = null; // Unified OAuth storage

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

    // Load unified OAuth storage on startup
    this.loadUnifiedStorage();

    // Disable automatic periodic cleanup - only cleanup when refresh tokens are confirmed invalid
    // setInterval(() => this.cleanupExpiredSessions(), 2 * 60 * 60 * 1000);
  }

  /**
   * Load unified OAuth storage from disk with legacy migration
   */
  private async loadUnifiedStorage() {
    try {
      // Try to load unified storage first
      let storage = await this.storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!storage) {
        console.log('🔄 [UserOAuth] No unified storage found, creating empty storage (migration disabled for fresh auth)...');
        storage = OAuthStorageHelper.createEmptyStorage();
      }

      // Skip automatic cleanup on startup - only cleanup when refresh tokens fail
      this.unifiedStorage = storage;

      console.log(`✅ [UserOAuth] Loaded unified storage with ${this.unifiedStorage.metadata.activeSessionCount} active sessions`);
    } catch (error) {
      console.log('ℹ️ [UserOAuth] Creating new unified storage:', (error as Error).message);
      this.unifiedStorage = OAuthStorageHelper.createEmptyStorage();
      await this.persistUnifiedStorage();
    }
  }

  /**
   * Migrate from legacy storage formats
   */
  private async migrateFromLegacyStorage(): Promise<UnifiedOAuthStorage> {
    let storage = OAuthStorageHelper.createEmptyStorage();

    try {
      // Try new format first (oauth-session.json)
      const newFormatData = await this.storageManager.get<Record<string, LegacyUserSession>>('oauth-session', 'user-session');
      if (newFormatData && Object.keys(newFormatData).length > 0) {
        console.log('🔄 [UserOAuth] Migrating from new format sessions...');
        for (const legacySession of Object.values(newFormatData)) {
          const unifiedSession = OAuthStorageHelper.migrateLegacySession(legacySession);
          storage = OAuthStorageHelper.addSession(storage, unifiedSession);
        }
      }

      // Try old format (oauth-sessions.json)
      const oldFormatData = await this.storageManager.get<Record<string, LegacyUserSession>>('oauth-sessions', 'user-sessions');
      if (oldFormatData && Object.keys(oldFormatData).length > 0) {
        console.log('🔄 [UserOAuth] Migrating from old format sessions...');
        for (const legacySession of Object.values(oldFormatData)) {
          const unifiedSession = OAuthStorageHelper.migrateLegacySession(legacySession);
          storage = OAuthStorageHelper.addSession(storage, unifiedSession);
        }
      }

      console.log(`✅ [UserOAuth] Migration completed: ${storage.metadata.totalSessions} sessions migrated`);
    } catch (error) {
      console.warn('⚠️ [UserOAuth] Legacy migration failed:', error);
    }

    return storage;
  }

  /**
   * Persist unified OAuth storage to disk
   */
  private async persistUnifiedStorage() {
    if (!this.unifiedStorage) return;

    try {
      await this.storageManager.put(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions',
        this.unifiedStorage
      );
      console.log(`💾 [UserOAuth] Persisted unified storage with ${this.unifiedStorage.metadata.totalSessions} sessions`);
    } catch (error) {
      console.error('❌ [UserOAuth] Failed to persist unified storage:', error);
    }
  }

  /**
   * Clean up expired user sessions (conservative approach)
   */
  private async cleanupExpiredSessions() {
    if (!this.unifiedStorage) return;

    const now = new Date();
    const originalCount = this.unifiedStorage.metadata.activeSessionCount;

    // Log current sessions before cleanup for debugging
    console.log('🧹 [UserOAuth] Starting session cleanup check:', {
      totalSessions: originalCount,
      currentTime: now.toISOString(),
      sessions: Object.entries(this.unifiedStorage.userSessions).map(([id, session]) => ({
        sessionId: id.substring(0, 5) + '...',
        userEmail: session.user.email,
        isActive: session.session.isActive,
        expiresAt: session.session.expiresAt,
        hoursUntilExpiry: Math.round((new Date(session.session.expiresAt).getTime() - now.getTime()) / (1000 * 60 * 60))
      }))
    });

    this.unifiedStorage = OAuthStorageHelper.cleanupExpiredSessions(this.unifiedStorage);
    const newCount = this.unifiedStorage.metadata.activeSessionCount;

    if (originalCount !== newCount) {
      console.log(`🧹 [UserOAuth] Cleaned up ${originalCount - newCount} expired sessions (${newCount} remaining)`);
      await this.persistUnifiedStorage();
    } else {
      console.log('🧹 [UserOAuth] No expired sessions found during cleanup');
    }
  }

  /**
   * Check if session needs refresh (within 5 minutes of expiry)
   */
  private async refreshSessionIfNeeded(session: UserOAuthSession): Promise<UserOAuthSession> {
    const now = new Date();
    const fiveMinutesFromNow = new Date(now.getTime() + 5 * 60 * 1000);
    const tokenExpiry = new Date(session.tokens.expiresAt);

    // If session expires within 5 minutes, try to refresh
    if (tokenExpiry <= fiveMinutesFromNow && session.tokens.refreshToken) {
      console.log('🔄 [UserOAuth] Session expiring soon, attempting refresh...', {
        tokenExpiry: tokenExpiry.toISOString(),
        timeUntilExpiry: Math.floor((tokenExpiry.getTime() - now.getTime()) / 1000 / 60) + ' minutes',
        hasRefreshToken: !!session.tokens.refreshToken,
        userEmail: session.user.email
      });

      try {
        // Use Cloudflare Worker public API to refresh token (has client secrets)
        const refreshResponse = await fetch('https://aglit.ai/api/users/refresh-token', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            refreshToken: session.tokens.refreshToken,
            userEmail: session.user.email
          }),
        });

        if (refreshResponse.ok) {
          const tokenData = await refreshResponse.json();

          console.log('✅ [UserOAuth] Token refresh response received', {
            hasAccessToken: !!tokenData.accessToken,
            hasRefreshToken: !!tokenData.refreshToken,
            expiresIn: tokenData.expiresIn
          });

          // Validate the response contains required fields
          if (!tokenData.accessToken) {
            console.error('❌ [UserOAuth] Refresh response missing access token:', tokenData);
            throw new Error('Invalid refresh response: missing access token');
          }

          // Update session with new token and extended expiry
          const updatedSession: UserOAuthSession = {
            ...session,
            tokens: {
              ...session.tokens,
              accessToken: tokenData.accessToken,
              refreshToken: tokenData.refreshToken || session.tokens.refreshToken,
              expiresAt: new Date(Date.now() + (tokenData.expiresIn || 3600) * 1000).toISOString(),
            },
            session: {
              ...session.session,
              lastActivity: now.toISOString(),
            },
          };

          // Update in unified storage
          if (this.unifiedStorage) {
            this.unifiedStorage = OAuthStorageHelper.addSession(this.unifiedStorage, updatedSession);
            await this.persistUnifiedStorage();
          }

          console.log('✅ [UserOAuth] Session refreshed successfully for user:', session.user.email);
          return updatedSession;
        } else {
          const errorText = await refreshResponse.text();
          console.error('❌ [UserOAuth] Token refresh failed:', {
            status: refreshResponse.status,
            statusText: refreshResponse.statusText,
            error: errorText,
            userEmail: session.user.email
          });

          // If refresh fails with 401, the refresh token is definitely invalid
          if (refreshResponse.status === 401) {
            console.warn('⚠️ [UserOAuth] Refresh token is invalid (401), marking session for cleanup');

            // Mark session as inactive and trigger cleanup for this specific session
            const expiredSession: UserOAuthSession = {
              ...session,
              session: {
                ...session.session,
                isActive: false,
                lastActivity: now.toISOString(),
              },
            };

            if (this.unifiedStorage) {
              this.unifiedStorage = OAuthStorageHelper.removeSession(this.unifiedStorage, session.sessionId);
              await this.persistUnifiedStorage();
              console.log('🗑️ [UserOAuth] Removed session with invalid refresh token:', session.user.email);
            }

            return expiredSession;
          } else {
            // For other errors (network, server issues), keep the session alive
            console.warn('⚠️ [UserOAuth] Temporary refresh failure, keeping session alive:', {
              status: refreshResponse.status,
              userEmail: session.user.email
            });
          }
        }
      } catch (error) {
        console.error('❌ [UserOAuth] Token refresh network error:', {
          error: error instanceof Error ? error.message : String(error),
          userEmail: session.user.email
        });
        // Don't mark session as inactive on network errors - these are temporary
      }
    }

    // Update last activity regardless
    const updatedSession: UserOAuthSession = {
      ...session,
      session: {
        ...session.session,
        lastActivity: now.toISOString(),
      },
    };

    if (this.unifiedStorage) {
      this.unifiedStorage = OAuthStorageHelper.addSession(this.unifiedStorage, updatedSession);
    }

    return updatedSession;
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

        // Create unified session with user data and tokens from Cloudflare Worker
        const sessionId = Math.random().toString(36).substring(7);
        const now = new Date();
        const sessionExpiry = new Date(now.getTime() + 24 * 60 * 60 * 1000); // 24 hours

        // Use actual token expiry from Cloudflare Worker response, not a fixed 1-hour from now
        const tokenExpiresIn = workerData.expiresIn || 3600; // Default to 3600 seconds if not provided
        const tokenExpiry = new Date(now.getTime() + tokenExpiresIn * 1000);

        console.log('🔐 [UserOAuth] Token expiry details:', {
          expiresInSeconds: tokenExpiresIn,
          expiresAt: tokenExpiry.toISOString()
        });

        const userSession: UserOAuthSession = {
          sessionId,
          user: {
            id: user.id,
            email: user.email,
            firstName: user.firstName || '',
            lastName: user.lastName || '',
            provider: 'google',
            providerId: user.id,
          },
          tokens: {
            accessToken: workerData.accessToken || '',
            refreshToken: workerData.refreshToken,
            tokenType: 'Bearer',
            expiresAt: tokenExpiry.toISOString(),
            scopes: ['email', 'profile', 'openid'],
          },
          session: {
            createdAt: now.toISOString(),
            lastActivity: now.toISOString(),
            expiresAt: sessionExpiry.toISOString(),
            isActive: true,
          },
        };

        // Add to unified storage
        if (this.unifiedStorage) {
          this.unifiedStorage = OAuthStorageHelper.addSession(this.unifiedStorage, userSession);
          await this.persistUnifiedStorage();
        }

        // Clean up OAuth session
        UserOAuthRouter.sessions.delete(state as string);

        console.log('✅ [UserOAuth] Session created for user:', user.email);
        console.log('🔍 [UserOAuth] Session has refresh token:', !!userSession.tokens.refreshToken);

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
      if (!this.unifiedStorage) {
        await this.loadUnifiedStorage();
      }

      let userSession: UserOAuthSession | null = null;
      const sessionId = req.cookies?.session_id;

      if (sessionId && this.unifiedStorage) {
        // REST call with cookie - look up specific session
        userSession = this.unifiedStorage.userSessions[sessionId] || null;
        console.log('🔐 [UserOAuth] Checking auth via cookie session:', {
          sessionId: sessionId.substring(0, 5) + '...',
          found: !!userSession
        });
      }

      if (!userSession && this.unifiedStorage) {
        // IPC call without cookie - return the most recent user (assumes single-user desktop app)
        userSession = OAuthStorageHelper.getMostRecentSession(this.unifiedStorage);
        if (userSession) {
          console.log('🔐 [UserOAuth] Using most recent authenticated user for IPC call:', userSession.user.email);
        }
      }

      if (!userSession) {
        console.log('❌ [UserOAuth] No authenticated user found - user needs to re-authenticate');
        return res.status(401).json({ error: 'Not authenticated' });
      }

      // Only check if session is explicitly marked as inactive (from failed refresh token validation)
      // Don't remove sessions based on time alone - let refresh token validation decide
      if (!userSession.session.isActive) {
        console.log('🔐 [UserOAuth] Session marked as inactive (refresh token was invalid)');
        return res.status(401).json({ error: 'Session expired' });
      }

      // Log session status for debugging
      const now = new Date();
      const sessionExpiry = new Date(userSession.session.expiresAt);
      const tokenExpiry = new Date(userSession.tokens.expiresAt);
      console.log('🔐 [UserOAuth] Session status check:', {
        userEmail: userSession.user.email,
        sessionExpiresIn: Math.round((sessionExpiry.getTime() - now.getTime()) / (1000 * 60 * 60)) + ' hours',
        tokenExpiresIn: Math.round((tokenExpiry.getTime() - now.getTime()) / (1000 * 60)) + ' minutes',
        hasRefreshToken: !!userSession.tokens.refreshToken
      });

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
      if (!this.unifiedStorage) {
        await this.loadUnifiedStorage();
      }

      const sessionId = req.cookies?.session_id;
      let userSession: UserOAuthSession | null = null;

      if (sessionId && this.unifiedStorage) {
        // REST call with cookie
        userSession = this.unifiedStorage.userSessions[sessionId] || null;
        console.log('🔐 [UserOAuth] Logging out via cookie session:', {
          sessionId: sessionId.substring(0, 5) + '...',
          found: !!userSession
        });
      }

      if (!userSession && this.unifiedStorage) {
        // IPC call without cookie - logout the most recent user (assumes single-user desktop app)
        userSession = OAuthStorageHelper.getMostRecentSession(this.unifiedStorage);
        if (userSession) {
          console.log('🔐 [UserOAuth] Logging out most recent authenticated user for IPC call:', userSession.user.email);
        }
      }

      if (userSession && this.unifiedStorage) {
        // Optionally revoke the refresh token from Google
        if (userSession.tokens.refreshToken) {
          try {
            await fetch(`https://oauth2.googleapis.com/revoke?token=${userSession.tokens.refreshToken}`, {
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

        // Remove the session from unified storage
        this.unifiedStorage = OAuthStorageHelper.removeSession(this.unifiedStorage, userSession.sessionId);
        console.log('🔐 [UserOAuth] User session logged out:', {
          sessionId: userSession.sessionId.substring(0, 5) + '...',
          userEmail: userSession.user.email
        });

        // Persist the updated storage after logout
        await this.persistUnifiedStorage();
      }

      res.json({ success: true, message: 'Logged out successfully' });
    } catch (error) {
      console.error('Logout error:', error);
      res.status(500).json({ error: 'Logout failed' });
    }
  }

  // Legacy helper methods removed - all OAuth storage now uses unified format

  /**
   * Get access token from current OAuth session (static method for other services to use)
   */
  static async getCurrentSessionAccessToken(storageManager: FileStorageManager): Promise<string | null> {
    try {
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!unifiedStorage || !unifiedStorage.userSessions || Object.keys(unifiedStorage.userSessions).length === 0) {
        console.log('ℹ️ [UserOAuth] No valid OAuth sessions found in unified storage');
        return null;
      }

      // Get the most recent session
      const mostRecentSession = OAuthStorageHelper.getMostRecentSession(unifiedStorage);
      if (mostRecentSession && mostRecentSession.tokens.accessToken) {
        console.log('✅ [UserOAuth] Using access token from unified storage for user:', mostRecentSession.user.email);
        return mostRecentSession.tokens.accessToken;
      }

      console.log('ℹ️ [UserOAuth] No valid sessions with access tokens found in unified storage');
      return null;
    } catch (error) {
      console.log('ℹ️ [UserOAuth] Error accessing unified OAuth storage:', (error as Error).message);
      return null;
    }
  }


  /**
   * Get access token and refresh if expired (static method for other services)
   * This is the main method other services should use to get a valid access token
   */
  static async getAccessTokenAndRefreshIfExpired(storageManager: FileStorageManager): Promise<string | null> {
    try {
      // Get access token from unified OAuth storage
      const accessToken = await UserOAuthRouter.getCurrentSessionAccessToken(storageManager);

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

      // Load unified storage to find a refresh token
      try {
        const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
          OAuthStorageHelper.STORAGE_KEY,
          'sessions'
        );

        if (!unifiedStorage || !unifiedStorage.userSessions) {
          console.log('❌ [UserOAuth] No unified storage found');
          return null;
        }

        // Find a session with a refresh token
        const sessionToRefresh = OAuthStorageHelper.getMostRecentSession(unifiedStorage);

        if (!sessionToRefresh || !sessionToRefresh.tokens.refreshToken) {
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
            refreshToken: sessionToRefresh.tokens.refreshToken,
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

          // Update the session in unified storage
          const updatedSession: UserOAuthSession = {
            ...sessionToRefresh,
            tokens: {
              ...sessionToRefresh.tokens,
              accessToken: newAccessToken,
              refreshToken: tokenData.refreshToken || sessionToRefresh.tokens.refreshToken,
              expiresAt: new Date(Date.now() + (tokenData.expires_in || tokenData.expiresIn || 3600) * 1000).toISOString(),
            },
            session: {
              ...sessionToRefresh.session,
              lastActivity: new Date().toISOString(),
            },
          };

          // Update unified storage
          const updatedStorage = OAuthStorageHelper.addSession(unifiedStorage, updatedSession);
          await storageManager.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', updatedStorage);

          console.log('✅ [UserOAuth] Successfully persisted refreshed access token for:', sessionToRefresh.user.email);

          return newAccessToken;
        } else {
          const errorText = await refreshResponse.text();
          console.error('❌ [UserOAuth] Public API token refresh failed:', refreshResponse.status, errorText);
          console.log('🔍 [UserOAuth] Refresh request details:', {
            url: 'https://aglit.ai/api/users/refresh-token',
            userEmail: sessionToRefresh.user.email,
            hasRefreshToken: !!sessionToRefresh.tokens.refreshToken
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

  // Unified storage is handled internally by the router

  return baseRouter.getRouter();
}

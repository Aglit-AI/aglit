/**
 * User OAuth Router - Google OAuth authentication for user management
 */

import { Request, Response } from 'express';
import { injectable, inject } from 'tsyringe';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { GoogleAuthProvider } from '../tools/providers/google/google-auth';
import { FileStorageManager } from '../services/core/file-storage-manager';

interface UserOAuthSession {
  state: string;
  redirectUrl?: string;
  createdAt: Date;
}

@injectable()
export class UserOAuthRouter {
  private googleAuth: GoogleAuthProvider;
  private sessions = new Map<string, UserOAuthSession>();
  private authenticatedUsers = new Map<string, any>(); // In-memory user sessions

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager
  ) {
    // Initialize Google OAuth provider
    this.googleAuth = new GoogleAuthProvider(
      process.env.GOOGLE_CLIENT_ID || '',
      process.env.GOOGLE_CLIENT_SECRET || '',
      process.env.GOOGLE_REDIRECT_URI || 'http://localhost:49117/oauth/google/callback'
    );
  }

  /**
   * Get Google OAuth authorization URL
   */
  private async getGoogleAuthUrl(req: Request, res: Response) {
    try {
      const state = Math.random().toString(36).substring(7);
      const redirectUrl = req.query.redirect as string;

      // Store session
      this.sessions.set(state, {
        state,
        redirectUrl,
        createdAt: new Date()
      });

      // Clean up old sessions (> 1 hour)
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
      for (const [key, session] of this.sessions.entries()) {
        if (session.createdAt < oneHourAgo) {
          this.sessions.delete(key);
        }
      }

      const authUrl = this.googleAuth.getAuthUrl(state);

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

      if (!code || !state) {
        return res.status(400).json({ error: 'Missing authorization code or state' });
      }

      // Verify state
      const session = this.sessions.get(state as string);
      if (!session) {
        return res.status(400).json({ error: 'Invalid or expired state' });
      }

      // Exchange code for tokens
      const tokenData = await this.googleAuth.exchangeCodeForToken(code as string);

      // Get user info from Google
      const userInfo = await this.getUserInfoFromGoogle(tokenData.accessToken);

      if (!userInfo) {
        return res.status(400).json({ error: 'Failed to get user information' });
      }

      // Create or update user in our system using the secure OAuth endpoint
      const user = await this.createOrUpdateUser(userInfo, tokenData.accessToken);

      // Persist the access token to disk for public API calls
      await this.persistAccessToken(tokenData.accessToken, userInfo);

      // Create session
      const sessionId = Math.random().toString(36).substring(7);
      this.authenticatedUsers.set(sessionId, user);

      // Set session cookie
      res.cookie('session_id', sessionId, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        maxAge: 24 * 60 * 60 * 1000 // 24 hours
      });

      // Clean up OAuth session
      this.sessions.delete(state as string);

      // Redirect or send JSON response
      if (session.redirectUrl) {
        res.redirect(session.redirectUrl);
      } else {
        res.json({ success: true, user });
      }
    } catch (error) {
      console.error('OAuth callback error:', error);
      res.status(500).json({ error: 'Authentication failed' });
    }
  }

  /**
   * Get current authenticated user
   */
  private async getCurrentUser(req: Request, res: Response) {
    try {
      const sessionId = req.cookies?.session_id;

      if (!sessionId) {
        return res.status(401).json({ error: 'Not authenticated' });
      }

      const user = this.authenticatedUsers.get(sessionId);

      if (!user) {
        return res.status(401).json({ error: 'Invalid session' });
      }

      res.json({ user });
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

      if (sessionId) {
        this.authenticatedUsers.delete(sessionId);
      }

      res.clearCookie('session_id');
      res.json({ success: true, message: 'Logged out successfully' });
    } catch (error) {
      console.error('Logout error:', error);
      res.status(500).json({ error: 'Logout failed' });
    }
  }

  /**
   * Get user info from Google API
   */
  private async getUserInfoFromGoogle(accessToken: string): Promise<any> {
    try {
      const response = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        throw new Error('Failed to fetch user info from Google');
      }

      return await response.json();
    } catch (error) {
      console.error('Failed to get user info from Google:', error);
      return null;
    }
  }

  /**
   * Create or update user in our user management system
   */
  private async createOrUpdateUser(googleUserInfo: any, accessToken: string): Promise<any> {
    try {
      console.log('🔍 [UserOAuth] Creating/updating user with OAuth:', { email: googleUserInfo.email });

      // Use the new secure OAuth endpoint that handles both create and update
      const createResponse = await fetch('https://aglit.ai/api/users/create-with-oauth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          googleAccessToken: accessToken
        })
      });

      if (createResponse.ok) {
        const createData = await createResponse.json();
        const user = createData.user;
        console.log('✅ [UserOAuth] Successfully created/updated user via secure OAuth endpoint');

        // Add additional OAuth-specific fields for session
        return {
          ...user,
          picture: googleUserInfo.picture,
          oauthProvider: 'google'
        };
      } else {
        const errorText = await createResponse.text();
        console.error('❌ [UserOAuth] OAuth endpoint failed:', errorText);
        throw new Error(`OAuth endpoint failed: ${errorText}`);
      }

    } catch (error) {
      console.error('❌ [UserOAuth] User service integration failed:', error);

      // Fallback to local user data if service is unavailable
      const fallbackUser = {
        id: `local_${googleUserInfo.id}`,
        email: googleUserInfo.email,
        firstName: googleUserInfo.given_name || '',
        lastName: googleUserInfo.family_name || '',
        picture: googleUserInfo.picture,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        oauthProvider: 'google',
        isLocal: true // Flag to indicate this is a fallback
      };

      console.log('⚠️ [UserOAuth] Using fallback local user due to service unavailability');
      return fallbackUser;
    }
  }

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
    mode: 'rest' // OAuth callbacks need HTTP endpoints, not IPC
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

  return baseRouter.getRouter();
}
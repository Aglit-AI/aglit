/**
 * User OAuth Router - Google OAuth authentication for user management
 */

import { Request, Response } from 'express';
import { inject, injectable } from 'tsyringe';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { GoogleAuthProvider } from '../tools/providers/google/google-auth';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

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
  private sessions = new Map<string, UserOAuthSession>();
  private authenticatedUsers = new Map<string, AuthenticatedUserSession>(); // Enhanced user sessions with expiration

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager
  ) {
    // Initialize Google OAuth provider
    this.googleAuth = new GoogleAuthProvider(
      process.env.GOOGLE_CLIENT_ID || '',
      process.env.GOOGLE_CLIENT_SECRET || '',
      process.env.GOOGLE_REDIRECT_URI || 'http://localhost:49117/oauth/google/callback'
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
      const sessionsData = await this.storageManager.get<Record<string, AuthenticatedUserSession>>('oauth-sessions', 'user-sessions');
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

      await this.storageManager.put('oauth-sessions', 'user-sessions', sessionsToStore);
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
   * Get Google OAuth authorization URL
   */
  private async getGoogleAuthUrl(req: Request, res: Response) {
    try {
      const state = Math.random().toString(36).substring(7);
      const redirectUrl = req.query.redirect as string;

      console.log('🔐 [OAuth] Generating auth URL with state:', state);
      console.log('🔐 [OAuth] Current sessions count:', this.sessions.size);

      // Store session
      this.sessions.set(state, {
        state,
        redirectUrl,
        createdAt: new Date()
      });

      console.log('🔐 [OAuth] Stored session, new count:', this.sessions.size);
      console.log('🔐 [OAuth] All stored states:', Array.from(this.sessions.keys()));

      // Clean up old sessions (> 2 hours in development, 1 hour in production)
      const maxAgeMs = process.env.NODE_ENV === 'development' ? 2 * 60 * 60 * 1000 : 60 * 60 * 1000;
      const cutoffTime = new Date(Date.now() - maxAgeMs);
      let cleanedCount = 0;
      for (const [key, session] of this.sessions.entries()) {
        if (session.createdAt < cutoffTime) {
          this.sessions.delete(key);
          cleanedCount++;
        }
      }

      if (cleanedCount > 0) {
        console.log(`🧹 [OAuth] Cleaned up ${cleanedCount} sessions older than ${maxAgeMs / (60 * 60 * 1000)} hours`);
      }

      // Sessions stored in memory (consider persistence for production)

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
      console.log('🔐 [OAuth] Current sessions count:', this.sessions.size);
      console.log('🔐 [OAuth] Available states:', Array.from(this.sessions.keys()));

      if (!code || !state) {
        console.error('🔐 [OAuth] Missing code or state:', { code: !!code, state: !!state });
        return res.status(400).json({ error: 'Missing authorization code or state' });
      }

      // Verify state
      const session = this.sessions.get(state as string);
      console.log('🔐 [OAuth] Session lookup result:', { found: !!session, state: state as string });

      if (!session) {
        console.error('🔐 [OAuth] Invalid or expired state. Available sessions:', {
          requestedState: state as string,
          availableStates: Array.from(this.sessions.keys()),
          sessionCount: this.sessions.size,
          sessionDetails: Array.from(this.sessions.entries()).map(([key, sess]) => ({
            state: key,
            createdAt: sess.createdAt.toISOString(),
            ageMinutes: Math.floor((Date.now() - sess.createdAt.getTime()) / 60000)
          }))
        });
        return res.status(400).json({ error: 'Invalid or expired state' });
      }

      // Use the authorization code to get user info and tokens via Cloudflare Worker
      console.log('🔄 [UserOAuth] Using authorization code to get user data from Cloudflare Worker...');

      try {
        // Call Cloudflare Worker with authorization code - it will handle token exchange
        const workerResponse = await fetch('https://aglit.ai/api/users/create-with-oauth', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            authorizationCode: code as string,
            redirectUri: 'http://localhost:49117/oauth/google/callback'
          })
        });

        if (!workerResponse.ok) {
          const errorText = await workerResponse.text();
          console.error('❌ [UserOAuth] Cloudflare Worker failed:', workerResponse.status, errorText);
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

        // Set session cookie
        res.cookie('session_id', sessionId, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          maxAge: 24 * 60 * 60 * 1000 // 24 hours
        });

        // Clean up OAuth session
        this.sessions.delete(state as string);

        console.log('✅ [UserOAuth] Session created for user:', user.email);
        console.log('🔍 [UserOAuth] Session has refresh token:', !!userSession.refreshToken);

      } catch (error) {
        console.error('❌ [UserOAuth] OAuth callback error:', error);
        return res.status(500).json({
          error: 'Authentication failed',
          message: 'Failed to complete OAuth authentication'
        });
      }

      // Return authentication successful HTML page
      const authSuccessHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Authentication Successful</title>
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
      padding: 0;
    }

    .container {
      text-align: center;
      background: rgba(37, 99, 235, 0.12);
      backdrop-filter: blur(24px);
      border-radius: 20px;
      padding: 3rem 2rem;
      box-shadow: 0 12px 48px -24px rgba(15, 23, 42, 0.85);
      border: 1px solid rgba(56, 189, 248, 0.25);
      max-width: 400px;
      width: 90%;
    }

    .success-icon {
      width: 80px;
      height: 80px;
      margin: 0 auto 1.5rem;
      background: linear-gradient(135deg, #2563eb 0%, #38bdf8 100%);
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      animation: scaleIn 0.5s ease-out;
      box-shadow: 0 8px 32px rgba(37, 99, 235, 0.4);
    }

    .checkmark {
      width: 40px;
      height: 40px;
      stroke: white;
      stroke-width: 3;
      fill: none;
      animation: drawCheck 0.8s ease-in-out 0.3s both;
    }

    @keyframes scaleIn {
      from { transform: scale(0); }
      to { transform: scale(1); }
    }

    @keyframes drawCheck {
      0% { stroke-dasharray: 0, 100; }
      100% { stroke-dasharray: 100, 0; }
    }

    h1 {
      font-size: 2rem;
      font-weight: 700;
      margin-bottom: 1rem;
      opacity: 0;
      animation: fadeInUp 0.6s ease-out 0.5s both;
    }

    .welcome-message {
      font-size: 1.1rem;
      margin-bottom: 1.5rem;
      opacity: 0.9;
      opacity: 0;
      animation: fadeInUp 0.6s ease-out 0.7s both;
    }

    .close-message {
      font-size: 0.95rem;
      opacity: 0.8;
      margin-bottom: 2rem;
      opacity: 0;
      animation: fadeInUp 0.6s ease-out 0.9s both;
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
      animation: fadeInUp 0.6s ease-out 1.1s both;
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

    .countdown {
      font-size: 0.85rem;
      opacity: 0.6;
      margin-top: 1rem;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="success-icon">
      <svg class="checkmark" viewBox="0 0 52 52">
        <path d="M14,27 L22,35 L38,19" stroke-linecap="round" stroke-linejoin="round"></path>
      </svg>
    </div>

    <h1>Authentication Successful!</h1>

    <p class="welcome-message">
      Welcome back! Please complete authentication in the desktop app.
    </p>

    <p class="close-message">
      You can close this window and return to the app.
    </p>

  </div>

  <script>
    // Store OAuth completion data for Electron polling
    localStorage.setItem('oauth_success', JSON.stringify({
      code: '${code}',
      state: '${state}',
      timestamp: new Date().toISOString(),
      oauthProvider: 'google'
    }));

    // Try to bring the desktop app into focus
    if (window.electronAPI || navigator.userAgent.includes('Electron')) {
      // We're in Electron context, try to focus main window
      setTimeout(() => {
        try {
          if (window.electronAPI && window.electronAPI.invoke) {
            window.electronAPI.invoke('app:focus');
          }
        } catch (error) {
          console.log('Could not focus app:', error);
        }
      }, 1000);
    } else {
      // We're in browser, try to focus opener window
      if (window.opener && !window.opener.closed) {
        window.opener.focus();
      }
    }

    // Auto-close window after 5 seconds
    let countdown = 5;
    const timer = document.getElementById('timer');
    const countdownEl = document.getElementById('countdown');

    const interval = setInterval(() => {
      countdown--;
      if (timer) timer.textContent = countdown;

      if (countdown <= 0) {
        clearInterval(interval);
        if (countdownEl) countdownEl.textContent = 'Closing...';

        setTimeout(() => {
          window.close();
        }, 500);
      }
    }, 1000);

    // Allow manual close by clicking anywhere
    document.addEventListener('click', () => {
      clearInterval(interval);
      window.close();
    });

    // ESC key to close
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        clearInterval(interval);
        window.close();
      }
    });
  </script>
</body>
</html>`;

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

      if (sessionId) {
        const userSession = this.authenticatedUsers.get(sessionId);
        if (userSession?.refreshToken) {
          // Optionally revoke the refresh token from Google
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

        this.authenticatedUsers.delete(sessionId);
        console.log('🔐 [UserOAuth] User session logged out:', { sessionId: sessionId.substring(0, 5) + '...' });

        // Persist the updated sessions after logout
        await this.persistSessions();
      }

      res.clearCookie('session_id');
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
      // First, try to get current access token
      let accessToken = await UserOAuthRouter.getPersistedAccessToken(storageManager);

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
        const sessionsData = await storageManager.get('oauth', 'authenticated-sessions');
        if (!sessionsData) {
          console.log('❌ [UserOAuth] No authenticated sessions found');
          return null;
        }

        const sessions = sessionsData as Record<string, any>;

        // Find the most recent session with a refresh token
        let sessionToRefresh = null;
        for (const session of Object.values(sessions)) {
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
          await storageManager.put('oauth', 'authenticated-sessions', sessions);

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

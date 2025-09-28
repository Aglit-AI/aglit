/**
 * Public API - Cloudflare Worker for User Management Service
 *
 * This worker handles CRUD operations for user data using Cloudflare KV storage.
 * Built with Hono for optimal Cloudflare Workers performance.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { UserInformationService } from '../core/services/user-information-service';
import { AuthorizationService } from '../services/authorization-service';
import {
  CreateUserWithOAuthRequest,
  CreateUserWithOAuthResponse,
  UpdateUserRequest,
  SuccessTemplates,
} from '@aglit-ai/types';

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

type Variables = {
  userService: UserInformationService;
  authService: AuthorizationService;
  authenticatedUser?: any;
};

interface Env {
  USER_REGISTRY: KVNamespace;
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  DOMAIN_NAME: string;
}

// Create Hono app with type safety
const app = new Hono<{ Bindings: Env; Variables: Variables }>();


// Initialize services middleware
app.use('*', async (c, next) => {
  const userService = new UserInformationService(c.env.USER_REGISTRY);
  const authService = new AuthorizationService(c.env.USER_REGISTRY);

  c.set('userService', userService);
  c.set('authService', authService);

  await next();
});

// Authentication middleware (for protected routes)
const requireAuth = async (c: any, next: any) => {
  const authHeader = c.req.header('Authorization');

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json({
      error: 'Unauthorized',
      message: 'Missing or invalid Authorization header. Use: Authorization: Bearer <google_access_token>'
    }, 401);
  }

  const accessToken = authHeader.substring(7); // Remove "Bearer "
  const authService = c.get('authService');
  const googleUserInfo = await authService.verifyGoogleToken(accessToken);

  if (!googleUserInfo) {
    return c.json({
      error: 'Unauthorized',
      message: 'Invalid or expired Google access token'
    }, 401);
  }

  // Set authenticated user info
  c.set('authenticatedUser', {
    id: `google_${googleUserInfo.id}`,
    email: googleUserInfo.email,
    firstName: googleUserInfo.given_name || '',
    lastName: googleUserInfo.family_name || '',
    picture: googleUserInfo.picture
  });

  await next();
};


// =============================================================================
// USER MANAGEMENT ROUTES
// =============================================================================

// POST /create-with-oauth - Create user with Google OAuth
app.post('/create-with-oauth', async (c) => {
  try {
    const requestBody = await c.req.json();
    const { googleAccessToken, authorizationCode, redirectUri } = requestBody;

    const authService = c.get('authService');
    const userService = c.get('userService');

    let googleUserInfo;
    let accessToken: string | undefined;
    let refreshToken: string | undefined;
    let expiresIn: number | undefined;

    // Support both secure (authorization code) and legacy (access token) flows
    if (authorizationCode && redirectUri) {
      // Debug: Check environment variables
      console.log('🔍 [Debug] Environment check:', {
        hasClientId: !!c.env.GOOGLE_CLIENT_ID,
        hasClientSecret: !!c.env.GOOGLE_CLIENT_SECRET,
        clientIdLength: c.env.GOOGLE_CLIENT_ID?.length,
        availableEnvKeys: Object.keys(c.env).filter(key => key.startsWith('GOOGLE'))
      });

      // Secure flow: Exchange authorization code for access token (server-side with client secret)
      const tokenResult = await authService.exchangeCodeForToken(
        authorizationCode,
        c.env.GOOGLE_CLIENT_ID,
        c.env.GOOGLE_CLIENT_SECRET,
        redirectUri
      );

      if (!tokenResult) {
        return c.json({
          error: 'Unauthorized',
          message: 'Invalid authorization code or redirect URI'
        }, 401);
      }

      googleUserInfo = tokenResult.userInfo;
      accessToken = tokenResult.accessToken; // Store for return to desktop app
      refreshToken = tokenResult.refreshToken; // Store refresh token for desktop app
      expiresIn = tokenResult.expiresIn; // Store token expiry for desktop app
      console.log('✅ [Hono] Using secure OAuth flow with authorization code', {
        hasAccessToken: !!tokenResult.accessToken,
        hasRefreshToken: !!tokenResult.refreshToken,
        expiresIn: expiresIn
      });
    } else if (googleAccessToken) {
      // Legacy flow: Direct access token verification
      googleUserInfo = await authService.verifyGoogleToken(googleAccessToken);
      if (!googleUserInfo) {
        return c.json({
          error: 'Unauthorized',
          message: 'Invalid Google access token'
        }, 401);
      }
      accessToken = googleAccessToken; // Use the provided token
      console.log('⚠️ [Hono] Using legacy OAuth flow with access token');
    } else {
      return c.json({
        error: 'Bad Request',
        message: 'Either (authorizationCode + redirectUri) or googleAccessToken is required'
      }, 400);
    }

    // Check if user already exists
    let user = await userService.getUserByEmail(googleUserInfo.email);

    if (user) {
      // User exists, update their info
      const updateResult = await userService.updateUser(user.id, {
        firstName: googleUserInfo.given_name,
        lastName: googleUserInfo.family_name
      });
      user = updateResult.user;
      console.log('✅ [Hono] Updated existing user via OAuth:', user.email);
    } else {
      // Create new user
      const createResult = await userService.createUser({
        email: googleUserInfo.email,
        firstName: googleUserInfo.given_name || '',
        lastName: googleUserInfo.family_name || ''
      }, 'google', googleUserInfo.id);
      user = createResult.user;
      console.log('✅ [Hono] Created new user via OAuth:', user.email);
    }

    const response: CreateUserWithOAuthResponse = {
      user,
      sessionId: '', // Not using sessions
      message: 'User authenticated successfully',
      accessToken, // Include access token for desktop app
      refreshToken, // Include refresh token for automatic refresh
      expiresIn // Include token expiry for accurate session management
    };

    return c.json(response, 201);
  } catch (error) {
    console.error('OAuth create user error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// POST /refresh-token - Refresh Google access token using refresh token
app.post('/refresh-token', async (c) => {
  try {
    const { refreshToken, userEmail } = await c.req.json();

    if (!refreshToken) {
      return c.json({
        error: 'Bad Request',
        message: 'refreshToken is required'
      }, 400);
    }

    console.log('🔄 [Hono] Token refresh request for user:', userEmail || 'unknown');

    const authService = c.get('authService');

    // Use the authorization service to refresh the token
    const result = await authService.refreshAccessToken(
      refreshToken,
      c.env.GOOGLE_CLIENT_ID,
      c.env.GOOGLE_CLIENT_SECRET
    );

    if (!result) {
      return c.json({
        error: 'Unauthorized',
        message: 'Invalid or expired refresh token'
      }, 401);
    }

    console.log('✅ [Hono] Token refresh successful for user:', userEmail);

    return c.json({
      accessToken: result.accessToken,
      refreshToken: result.refreshToken, // Return new refresh token if provided
      expiresIn: result.expiresIn,
      success: true
    });
  } catch (error) {
    console.error('Token refresh error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// GET /me - Get current user's data
app.get('/me', requireAuth, async (c) => {
  const authenticatedUser = c.get('authenticatedUser');
  return c.json({ user: authenticatedUser });
});

// PUT /me - Update current user's data
app.put('/me', requireAuth, async (c) => {
  try {
    const authenticatedUser = c.get('authenticatedUser');
    const userService = c.get('userService');
    const updateRequest: UpdateUserRequest = await c.req.json();

    const result = await userService.updateUser(authenticatedUser.id, updateRequest);
    return c.json(result);
  } catch (error) {
    console.error('Update user error:', error);

    if (error instanceof Error && error.message.includes('not found')) {
      return c.json({
        error: 'Not Found',
        message: error.message
      }, 404);
    }

    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// DELETE /me - Delete current user
app.delete('/me', requireAuth, async (c) => {
  try {
    const authenticatedUser = c.get('authenticatedUser');
    const userService = c.get('userService');

    const result = await userService.deleteUser(authenticatedUser.id);
    return c.json(result);
  } catch (error) {
    console.error('Delete user error:', error);

    if (error instanceof Error && error.message.includes('not found')) {
      return c.json({
        error: 'Not Found',
        message: error.message
      }, 404);
    }

    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});




// 404 handler
app.notFound((c) => {
  return c.json({ error: 'Not Found' }, 404);
});

// Error handler
app.onError((err, c) => {
  console.error('User management error:', err);
  return c.json({
    error: 'Internal Server Error',
    message: err.message
  }, 500);
});

export default app;

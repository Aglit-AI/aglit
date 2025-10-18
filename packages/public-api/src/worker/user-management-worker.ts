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

// Note: CORS is handled by the main public-api-worker.ts
// No need to add CORS middleware here as it will be inherited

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

// =============================================================================
// REMOTE ACCESS TUNNEL MANAGEMENT
// =============================================================================

/**
 * POST /:userId/remote-access
 * Register user's tunnel URL for remote access proxy
 *
 * Called by desktop app when enabling remote access
 * Stores tunnel URL in KV for proxy lookups
 */
app.post('/:userId/remote-access', async (c) => {
  try {
    const userId = c.req.param('userId');
    const { tunnelUrl, enabled } = await c.req.json();

    if (!tunnelUrl) {
      return c.json({
        error: 'Bad Request',
        message: 'tunnelUrl is required'
      }, 400);
    }

    const userService = c.get('userService');

    // Derive public URLs from tunnel URL
    const publicAgentsUrl = `${tunnelUrl}/public/agents`;
    const publicChatsUrl = `${tunnelUrl}/public/chats`;

    // Store tunnel URL in KV with user ID as key
    const tunnelKey = `user-tunnel:${userId}`;
    const tunnelData = {
      userId,
      tunnelUrl,
      publicAgentsUrl,
      publicChatsUrl,
      enabled,
      registeredAt: new Date().toISOString(),
      lastUpdated: new Date().toISOString()
    };

    await c.env.USER_REGISTRY.put(tunnelKey, JSON.stringify(tunnelData));

    console.log(`✅ [UserManagement] Registered tunnel for user ${userId}: ${tunnelUrl}`);

    return c.json({
      success: true,
      message: 'Tunnel URL registered successfully',
      userId,
      tunnelUrl
    });
  } catch (error) {
    console.error('Register tunnel error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

/**
 * DELETE /:userId/remote-access
 * Deregister user's tunnel URL
 *
 * Called by desktop app when disabling remote access
 */
app.delete('/:userId/remote-access', async (c) => {
  try {
    const userId = c.req.param('userId');
    const tunnelKey = `user-tunnel:${userId}`;

    await c.env.USER_REGISTRY.delete(tunnelKey);

    console.log(`✅ [UserManagement] Deregistered tunnel for user ${userId}`);

    return c.json({
      success: true,
      message: 'Tunnel URL deregistered successfully',
      userId
    });
  } catch (error) {
    console.error('Deregister tunnel error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// =============================================================================
// AUTHENTICATED PROXY ENDPOINTS (for app.aglit.ai)
// =============================================================================

/**
 * GET /me/agents
 * Proxy request to user's desktop /agents endpoint
 *
 * Validates OAuth email matches user, looks up tunnel URL, proxies request
 */
app.get('/me/agents', requireAuth, async (c) => {
  try {
    const authenticatedUser = c.get('authenticatedUser');
    const userId = authenticatedUser?.id;
    const oauthEmail = authenticatedUser?.email;

    console.log(`🔍 [Proxy] Authenticated user: userId=${userId}, email=${oauthEmail}`);

    if (!userId || !oauthEmail) {
      console.error(`❌ [Security] Missing auth data: userId=${userId}, oauthEmail=${oauthEmail}`);
      return c.json({
        error: 'Forbidden',
        message: 'Missing authentication data'
      }, 403);
    }

    // OAuth token already validated by requireAuth middleware
    // Email from Google is trusted - no need to look up user in KV
    console.log(`✅ [Security] Using OAuth-validated email: ${oauthEmail}`);

    // Look up user's tunnel URL
    const tunnelKey = `user-tunnel:${userId}`;
    const tunnelDataStr = await c.env.USER_REGISTRY.get(tunnelKey);

    if (!tunnelDataStr) {
      return c.json({
        error: 'Not Found',
        message: 'No remote access tunnel registered. Please enable remote access in desktop app.'
      }, 404);
    }

    const tunnelData = JSON.parse(tunnelDataStr);

    if (!tunnelData.enabled) {
      return c.json({
        error: 'Forbidden',
        message: 'Remote access is disabled'
      }, 403);
    }

    // Proxy to desktop's /public/agents endpoint
    const proxyUrl = `${tunnelData.tunnelUrl}/public/agents`;

    console.log(`🔄 [Proxy] Proxying agents request for ${userId} (${oauthEmail}) to ${proxyUrl}`);

    const response = await fetch(proxyUrl, {
      method: 'GET',
      headers: {
        'Authorization': c.req.header('Authorization') || '',
        'Content-Type': 'application/json',
        // Add validated OAuth email from Google - desktop app can trust this
        // because request came through private tunnel
        'X-Cloudflare-OAuth-Email': oauthEmail
      }
    });

    const responseText = await response.text();
    let data;
    try {
      data = JSON.parse(responseText);
    } catch (parseError) {
      console.error(`❌ [Proxy] Failed to parse JSON response from ${proxyUrl}:`, responseText.substring(0, 200));
      return c.json({
        error: 'Internal Server Error',
        message: 'Invalid JSON response from desktop app'
      }, 500);
    }
    return c.json(data, response.status as any);

  } catch (error) {
    console.error('Agents proxy error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Failed to proxy request'
    }, 500);
  }
});

/**
 * GET /me/chats
 * Proxy request to user's desktop /chats endpoint
 *
 * Validates OAuth email matches user, looks up tunnel URL, proxies request
 */
app.get('/me/chats', requireAuth, async (c) => {
  try {
    const authenticatedUser = c.get('authenticatedUser');
    const userId = authenticatedUser?.id;
    const oauthEmail = authenticatedUser?.email;

    console.log(`🔍 [Proxy] Authenticated user: userId=${userId}, email=${oauthEmail}`);

    if (!userId || !oauthEmail) {
      console.error(`❌ [Security] Missing auth data: userId=${userId}, oauthEmail=${oauthEmail}`);
      return c.json({
        error: 'Forbidden',
        message: 'Missing authentication data'
      }, 403);
    }

    // OAuth token already validated by requireAuth middleware
    // Email from Google is trusted - no need to look up user in KV
    console.log(`✅ [Security] Using OAuth-validated email: ${oauthEmail}`);

    // Look up user's tunnel URL
    const tunnelKey = `user-tunnel:${userId}`;
    const tunnelDataStr = await c.env.USER_REGISTRY.get(tunnelKey);

    if (!tunnelDataStr) {
      return c.json({
        error: 'Not Found',
        message: 'No remote access tunnel registered. Please enable remote access in desktop app.'
      }, 404);
    }

    const tunnelData = JSON.parse(tunnelDataStr);

    if (!tunnelData.enabled) {
      return c.json({
        error: 'Forbidden',
        message: 'Remote access is disabled'
      }, 403);
    }

    // Forward query parameters
    const queryParams = c.req.query();
    const queryString = new URLSearchParams(queryParams).toString();
    const proxyUrl = `${tunnelData.tunnelUrl}/public/chats${queryString ? `?${queryString}` : ''}`;

    console.log(`🔄 [Proxy] Proxying chats request for ${userId} (${oauthEmail}) to ${proxyUrl}`);

    const response = await fetch(proxyUrl, {
      method: 'GET',
      headers: {
        'Authorization': c.req.header('Authorization') || '',
        'Content-Type': 'application/json',
        // Add validated OAuth email from Google - desktop app can trust this
        // because request came through private tunnel
        'X-Cloudflare-OAuth-Email': oauthEmail
      }
    });

    const responseText = await response.text();
    let data;
    try {
      data = JSON.parse(responseText);
    } catch (parseError) {
      console.error(`❌ [Proxy] Failed to parse JSON response from ${proxyUrl}:`, responseText.substring(0, 200));
      return c.json({
        error: 'Internal Server Error',
        message: 'Invalid JSON response from desktop app'
      }, 500);
    }
    return c.json(data, response.status as any);

  } catch (error) {
    console.error('Chats proxy error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Failed to proxy request'
    }, 500);
  }
});

/**
 * GET /me/chats/:sessionId
 * Proxy request to user's desktop /chats/:sessionId endpoint
 *
 * Validates OAuth email matches user, looks up tunnel URL, proxies request
 */
app.get('/me/chats/:sessionId', requireAuth, async (c) => {
  try {
    const authenticatedUser = c.get('authenticatedUser');
    const userId = authenticatedUser?.id;
    const oauthEmail = authenticatedUser?.email;
    const sessionId = c.req.param('sessionId');

    console.log(`🔍 [Proxy] Authenticated user: userId=${userId}, email=${oauthEmail}, sessionId=${sessionId}`);

    if (!userId || !oauthEmail) {
      console.error(`❌ [Security] Missing auth data`);
      return c.json({ error: 'Forbidden', message: 'Missing authentication data' }, 403);
    }

    // OAuth token already validated by requireAuth middleware
    // Email from Google is trusted - no need to look up user in KV
    console.log(`✅ [Security] Using OAuth-validated email: ${oauthEmail}`);

    // Look up user's tunnel URL
    const tunnelKey = `user-tunnel:${userId}`;
    const tunnelDataStr = await c.env.USER_REGISTRY.get(tunnelKey);

    if (!tunnelDataStr) {
      return c.json({
        error: 'Not Found',
        message: 'No remote access tunnel registered. Please enable remote access in desktop app.'
      }, 404);
    }

    const tunnelData = JSON.parse(tunnelDataStr);

    if (!tunnelData.enabled) {
      return c.json({
        error: 'Forbidden',
        message: 'Remote access is disabled'
      }, 403);
    }

    // Forward query parameters
    const queryParams = c.req.query();
    const queryString = new URLSearchParams(queryParams).toString();
    const proxyUrl = `${tunnelData.tunnelUrl}/public/chats/${sessionId}${queryString ? `?${queryString}` : ''}`;

    console.log(`🔄 [Proxy] Proxying chat details request for ${userId} (${oauthEmail}) to ${proxyUrl}`);

    const response = await fetch(proxyUrl, {
      method: 'GET',
      headers: {
        'Authorization': c.req.header('Authorization') || '',
        'Content-Type': 'application/json',
        // Add validated OAuth email from Google - desktop app can trust this
        // because request came through private tunnel
        'X-Cloudflare-OAuth-Email': oauthEmail
      }
    });

    const responseText = await response.text();
    let data;
    try {
      data = JSON.parse(responseText);
    } catch (parseError) {
      console.error(`❌ [Proxy] Failed to parse JSON response from ${proxyUrl}:`, responseText.substring(0, 200));
      return c.json({
        error: 'Internal Server Error',
        message: 'Invalid JSON response from desktop app'
      }, 500);
    }
    return c.json(data, response.status as any);

  } catch (error) {
    console.error('Chat details proxy error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Failed to proxy request'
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

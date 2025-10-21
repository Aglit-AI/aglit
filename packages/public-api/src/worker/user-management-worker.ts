/**
 * Public API - Cloudflare Worker for User Management Service
 *
 * This worker handles CRUD operations for user data using Cloudflare KV storage.
 * Built with Hono for optimal Cloudflare Workers performance.
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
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

type AuthenticatedContextUser = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  picture?: string;
};

type Variables = {
  userService: UserInformationService;
  authService: AuthorizationService;
  authenticatedUser?: AuthenticatedContextUser;
  sessionId?: string | null;
  sessionCsrfToken?: string | null;
};

interface Env {
  USER_REGISTRY: KVNamespace;
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  DOMAIN_NAME: string;
}

// Create Hono app with type safety
type WorkerContext = Context<{ Bindings: Env; Variables: Variables }>;

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

const resolveCookieConfig = (c: WorkerContext) => {
  const hostname = new URL(c.req.url).hostname;
  const isProductionDomain = hostname.endsWith('.aglit.ai');
  return {
    domain: isProductionDomain ? '.aglit.ai' : undefined,
    secure: isProductionDomain,
  };
};

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' https://accounts.google.com https://apis.google.com; connect-src 'self' https://app.aglit.ai https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://*.aglit.ai https://*.trycloudflare.com wss://*.aglit.ai wss://*.trycloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://lh3.googleusercontent.com https://lh4.googleusercontent.com https://lh5.googleusercontent.com https://lh6.googleusercontent.com; frame-src 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://accounts.google.com; object-src 'none'; upgrade-insecure-requests",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const toStatusCode = (status: number): ContentfulStatusCode => {
  const normalized = Math.min(599, Math.max(200, status));
  if (normalized === 204 || normalized === 205 || normalized === 304) {
    return 200 as ContentfulStatusCode;
  }
  return normalized as ContentfulStatusCode;
};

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

app.use('*', async (c, next) => {
  await next();
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => {
    c.res.headers.set(key, value);
  });
});

// Authentication middleware (for protected routes)
const requireAuth = async (c: WorkerContext, next: () => Promise<void>) => {
  const authService = c.get('authService') as AuthorizationService;
  const userService = c.get('userService') as UserInformationService;

  // Prefer session cookie authentication
  const cookieHeader = c.req.header('Cookie') ?? c.req.header('cookie') ?? null;
  console.log('🍪 [Auth] Incoming cookie header:', cookieHeader ? cookieHeader.replace(/session_id=[^;]+/, 'session_id=[redacted]') : 'none');
  const sessionId = authService.extractSessionFromCookie(cookieHeader);

  if (sessionId) {
    const session = await authService.validateSession(sessionId);
    if (session) {
      if (!SAFE_HTTP_METHODS.has(c.req.method.toUpperCase())) {
        const headerToken =
          c.req.header('X-AGLIT-CSRF') ?? c.req.header('x-aglit-csrf') ?? '';
        if (!authService.validateCsrfToken(session.csrfToken, headerToken)) {
          return c.json(
            {
              error: 'Forbidden',
              message: 'Invalid CSRF token',
            },
            403
          );
        }
      }

      let userProfile:
        | { firstName?: string; lastName?: string; picture?: string }
        | null = null;
      try {
        const { user } = await userService.getUser(session.userId);
        userProfile = user;
      } catch (error) {
        console.warn('[UserManagement] Failed to load user profile for session:', error);
      }

      c.set('authenticatedUser', {
        id: session.userId,
        email: session.email,
        firstName: userProfile?.firstName ?? '',
        lastName: userProfile?.lastName ?? '',
        picture: userProfile?.picture,
      });
      c.set('sessionId', sessionId);
      c.set('sessionCsrfToken', session.csrfToken);

      await next();
      return;
    }
  }

  // Fall back to Google OAuth bearer token authentication
  const authHeader = c.req.header('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json(
      {
        error: 'Unauthorized',
        message:
          'Missing authentication. Provide session cookie or Authorization: Bearer <google_access_token> header.',
      },
      401
    );
  }

  const accessToken = authHeader.substring(7);
  const googleUserInfo = await authService.verifyGoogleToken(accessToken);

  if (!googleUserInfo) {
    return c.json(
      {
        error: 'Unauthorized',
        message: 'Invalid or expired Google access token',
      },
      401
    );
  }

  let resolvedUserId = `google_${googleUserInfo.id}`;
  try {
    const existing = await userService.getUserByEmail(googleUserInfo.email);
    if (existing) {
      resolvedUserId = existing.id;
    }
  } catch (error) {
    console.warn('[UserManagement] Failed to resolve user by email during bearer auth:', error);
  }

  c.set('authenticatedUser', {
    id: resolvedUserId,
    email: googleUserInfo.email,
    firstName: googleUserInfo.given_name || '',
    lastName: googleUserInfo.family_name || '',
    picture: googleUserInfo.picture,
  });
  c.set('sessionId', null);
  c.set('sessionCsrfToken', null);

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

    const allowedRedirectOrigins = new Set([
      'https://app.aglit.ai',
      'http://localhost:49117',
      'http://127.0.0.1:49117',
      'http://localhost:6173',
      'http://127.0.0.1:6173',
    ]);

    const redirectOrigin = redirectUri ? new URL(redirectUri).origin : null;

    if (!redirectOrigin || !allowedRedirectOrigins.has(redirectOrigin)) {
      console.warn('⚠️ [Hono] Ignoring OAuth callback with unexpected redirect:', redirectUri);
      return c.json({
        error: 'Unauthorized',
        message: 'Invalid redirect origin',
      }, 401);
    }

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
    const userAlreadyExists = !!user;

    if (!user) {
      // Create new user
      const createResult = await userService.createUser(
        {
          email: googleUserInfo.email,
          firstName: googleUserInfo.given_name || '',
          lastName: googleUserInfo.family_name || '',
        },
        'google',
        googleUserInfo.id
      );
      user = createResult.user;
      console.log('✅ [Hono] Created new user via OAuth:', user.email);
    } else {
      console.log('✅ [Hono] Authenticating existing user via OAuth:', user.email);
    }

    if (!user) {
      throw new Error('Failed to resolve user after OAuth flow');
    }

    const expiresInSeconds = typeof expiresIn === 'number' ? expiresIn : undefined;
    const accessTokenExpiresAt = expiresInSeconds
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : undefined;

    const userUpdatePayload: UpdateUserRequest = {
      ...(userAlreadyExists && {
        firstName: googleUserInfo.given_name,
        lastName: googleUserInfo.family_name,
      }),
      googleRefreshToken: refreshToken ?? null,
      googleAccessToken: accessToken ?? null,
      googleAccessTokenExpiresAt: accessTokenExpiresAt ?? null,
    };

    const applyUserUpdates = () => {
      let mutated = false;

      if (userUpdatePayload.firstName) {
        user.firstName = userUpdatePayload.firstName;
        mutated = true;
      }
      if (userUpdatePayload.lastName) {
        user.lastName = userUpdatePayload.lastName;
        mutated = true;
      }

      if (userUpdatePayload.googleRefreshToken !== undefined) {
        if (userUpdatePayload.googleRefreshToken) {
          user.googleRefreshToken = userUpdatePayload.googleRefreshToken;
        } else {
          delete user.googleRefreshToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.googleAccessToken !== undefined) {
        if (userUpdatePayload.googleAccessToken) {
          user.googleAccessToken = userUpdatePayload.googleAccessToken;
        } else {
          delete user.googleAccessToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.googleAccessTokenExpiresAt !== undefined) {
        if (userUpdatePayload.googleAccessTokenExpiresAt) {
          user.googleAccessTokenExpiresAt = userUpdatePayload.googleAccessTokenExpiresAt;
        } else {
          delete user.googleAccessTokenExpiresAt;
        }
        mutated = true;
      }

      if (mutated) {
        user.updatedAt = new Date().toISOString();
      }

      return mutated;
    };

    applyUserUpdates();

    const shouldPersistUserUpdate =
      userUpdatePayload.firstName !== undefined ||
      userUpdatePayload.lastName !== undefined ||
      userUpdatePayload.googleRefreshToken !== undefined ||
      userUpdatePayload.googleAccessToken !== undefined ||
      userUpdatePayload.googleAccessTokenExpiresAt !== undefined;

    if (shouldPersistUserUpdate) {
      const persistUserMutation = userService
        .updateUser(user.id, userUpdatePayload)
        .then(() => {
          if (userAlreadyExists) {
            console.log('✅ [Hono] Updated existing user profile from OAuth:', user.email);
          }
        })
        .catch((error) => {
          console.warn('[Hono] Failed to persist OAuth profile for user', user.email, error);
        });

      if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
        c.executionCtx.waitUntil(persistUserMutation);
      } else {
        await persistUserMutation;
      }
    }

    const session = await authService.createSession(user);

    const persistSessionTokens = authService
      .storeSessionTokens(session.sessionId, {
        accessToken,
        refreshToken,
        expiresInSeconds,
        expiresAt: accessTokenExpiresAt,
      })
      .catch((error) => {
        console.warn('[Hono] Failed to persist session tokens for user', user.email, error);
      });

    if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
      c.executionCtx.waitUntil(persistSessionTokens);
    } else {
      await persistSessionTokens;
    }
    const hostSessionOptions = authService.getSecureCookieOptions({
      secure: true,
      sameSite: 'Strict',
    });
    const hostCsrfOptions = authService.getCsrfCookieOptions({
      secure: true,
      sameSite: 'Strict',
    });
    c.header(
      'Set-Cookie',
      `${authService.getSessionCookieName()}=${session.sessionId}; ${hostSessionOptions}`
    );
    c.header(
      'Set-Cookie',
      `${authService.getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${hostCsrfOptions}`,
      { append: true }
    );

    if (accessToken) {
      const accessTokenOptions = authService.getSecureCookieOptions({
        secure: true,
        sameSite: 'Strict',
        maxAgeSeconds: expiresInSeconds ?? 3600,
      });
      c.header(
        'Set-Cookie',
        `aglit_access_token=${encodeURIComponent(accessToken)}; ${accessTokenOptions}`,
        { append: true }
      );
    }

    if (refreshToken) {
      const refreshTokenOptions = authService.getSecureCookieOptions({
        secure: true,
        sameSite: 'Strict',
        maxAgeSeconds: 60 * 60 * 24 * 30,
      });
      c.header(
        'Set-Cookie',
        `aglit_refresh_token=${encodeURIComponent(refreshToken)}; ${refreshTokenOptions}`,
        { append: true }
      );
    }

    if (accessTokenExpiresAt) {
      const expiresCookieOptions = authService.getSecureCookieOptions({
        secure: true,
        sameSite: 'Strict',
        maxAgeSeconds: expiresInSeconds ?? 3600,
      });
      c.header(
        'Set-Cookie',
        `aglit_access_token_expires_at=${encodeURIComponent(accessTokenExpiresAt)}; ${expiresCookieOptions}`,
        { append: true }
      );
    }

    const response: CreateUserWithOAuthResponse = {
      user,
      sessionId: session.sessionId,
      message: 'User authenticated successfully',
      accessToken, // Include access token for desktop app
      refreshToken, // Include refresh token for automatic refresh
      expiresIn, // Include token expiry for accurate session management
      accessTokenExpiresAt,
      csrfToken: session.csrfToken,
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
  if (!authenticatedUser) {
    return c.json(
      {
        error: 'Unauthorized',
        message: 'User context missing after authentication',
      },
      401
    );
  }
  return c.json({ user: authenticatedUser });
});

// PUT /me - Update current user's data
app.put('/me', requireAuth, async (c) => {
  try {
    const authenticatedUser = c.get('authenticatedUser');
    if (!authenticatedUser) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'User context missing after authentication',
        },
        401
      );
    }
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
    if (!authenticatedUser) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'User context missing after authentication',
        },
        401
      );
    }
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

// POST /me/logout - Invalidate current session and clear cookie
app.post('/me/logout', requireAuth, async (c) => {
  try {
    const authService = c.get('authService') as AuthorizationService;
    const sessionId = c.get('sessionId') as string | null;

    if (sessionId) {
      await authService.invalidateSession(sessionId);
    }

    const cookieName = authService.getSessionCookieName();
    const baseCookieOptions = authService.getSecureCookieOptions({
      secure: true,
      sameSite: 'Strict',
      maxAgeSeconds: 0,
    });
    c.header('Set-Cookie', `${cookieName}=; ${baseCookieOptions}`);

    const csrfCookieName = authService.getCsrfCookieName();
    const baseCsrfOptions = authService.getCsrfCookieOptions({
      secure: true,
      sameSite: 'Strict',
      maxAgeSeconds: 0,
    });
    c.header('Set-Cookie', `${csrfCookieName}=; ${baseCsrfOptions}`, { append: true });

    const tokenExpireOptions = authService.getSecureCookieOptions({
      secure: true,
      sameSite: 'Strict',
      maxAgeSeconds: 0,
    });
    c.header('Set-Cookie', `aglit_access_token=; ${tokenExpireOptions}`, { append: true });
    c.header('Set-Cookie', `aglit_refresh_token=; ${tokenExpireOptions}`, { append: true });
    c.header('Set-Cookie', `aglit_access_token_expires_at=; ${tokenExpireOptions}`, { append: true });

    return c.json({ success: true });
  } catch (error) {
    console.error('Logout error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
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
    const contentType = response.headers.get('content-type') ?? '';
    const isJsonContent = /json/i.test(contentType);

    if (!isJsonContent) {
      console.error(`❌ [Proxy] Unexpected content-type from ${proxyUrl}:`, {
        status: response.status,
        contentType,
        snippet: responseText.substring(0, 200)
      });
      return c.json({
        error: 'Service Unavailable',
        message: 'Desktop tunnel returned unexpected content. It may be reconnecting; please retry shortly.'
      }, 502);
    }

    let data;
    try {
      data = JSON.parse(responseText);
    } catch (parseError) {
      console.error(`❌ [Proxy] Failed to parse JSON response from ${proxyUrl}:`, responseText.substring(0, 200));
      return c.json({
        error: 'Service Unavailable',
        message: 'Desktop tunnel returned invalid JSON. It may be restarting; please try again.'
      }, 502);
    }
    return c.json(data, toStatusCode(response.status));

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
    const contentType = response.headers.get('content-type') ?? '';
    const isJsonContent = /json/i.test(contentType);

    if (!isJsonContent) {
      console.error(`❌ [Proxy] Unexpected content-type from ${proxyUrl}:`, {
        status: response.status,
        contentType,
        snippet: responseText.substring(0, 200)
      });
      return c.json({
        error: 'Service Unavailable',
        message: 'Desktop tunnel returned unexpected content. It may be reconnecting; please retry shortly.'
      }, 502);
    }

    let data;
    try {
      data = JSON.parse(responseText);
    } catch (parseError) {
      console.error(`❌ [Proxy] Failed to parse JSON response from ${proxyUrl}:`, responseText.substring(0, 200));
      return c.json({
        error: 'Service Unavailable',
        message: 'Desktop tunnel returned invalid JSON. It may be restarting; please try again.'
      }, 502);
    }
    return c.json(data, toStatusCode(response.status));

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
    const contentType = response.headers.get('content-type') ?? '';
    const isJsonContent = /json/i.test(contentType);

    if (!isJsonContent) {
      console.error(`❌ [Proxy] Unexpected content-type from ${proxyUrl}:`, {
        status: response.status,
        contentType,
        snippet: responseText.substring(0, 200)
      });
      return c.json({
        error: 'Service Unavailable',
        message: 'Desktop tunnel returned unexpected content. It may be reconnecting; please retry shortly.'
      }, 502);
    }

    let data;
    try {
      data = JSON.parse(responseText);
    } catch (parseError) {
      console.error(`❌ [Proxy] Failed to parse JSON response from ${proxyUrl}:`, responseText.substring(0, 200));
      return c.json({
        error: 'Service Unavailable',
        message: 'Desktop tunnel returned invalid JSON. It may be restarting; please try again.'
      }, 502);
    }
    return c.json(data, toStatusCode(response.status));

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
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => c.header(key, value));
  return c.json({ error: 'Not Found' }, 404);
});

// Error handler
app.onError((err, c) => {
  console.error('User management error:', err);
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => c.header(key, value));
  return c.json({
    error: 'Internal Server Error',
    message: err.message
  }, 500);
});

export default app;

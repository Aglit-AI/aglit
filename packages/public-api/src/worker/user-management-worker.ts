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
import { CloudflareKVConfig } from '@aglit-ai/types';
import { CloudflareKVStorage } from '../core/cloudflare-kv-storage';
import { SubdomainManagementService } from '../core/services/subdomain-management-service';
import { SubscriptionService } from '../core/services/subscription-service';
import {
  CreateUserWithOAuthRequest,
  CreateUserWithOAuthResponse,
  UpdateUserRequest,
  Plan,
  CreateSubscriptionRequest,
  UpgradeSubscriptionRequest,
  CancelSubscriptionRequest,
  SuccessTemplates,
} from '@aglit-ai/types';

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

type Variables = {
  userService: UserInformationService;
  authService: AuthorizationService;
  subdomainService: SubdomainManagementService;
  subscriptionService: SubscriptionService;
  authenticatedUser?: any;
  fullUser?: any;
};

interface Env {
  USER_REGISTRY: KVNamespace;
  SUBDOMAIN_REGISTRY: KVNamespace;
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_API_TOKEN?: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_PRO_PRICE_ID: string;
  STRIPE_BUSINESS_PRICE_ID: string;
  STRIPE_ENTERPRISE_PRICE_ID: string;
  DOMAIN_NAME: string;
}

// Create Hono app with type safety
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// CORS middleware
app.use('*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
}));

// Initialize services middleware
app.use('*', async (c, next) => {
  const userService = new UserInformationService(c.env.USER_REGISTRY);
  const authService = new AuthorizationService(c.env.USER_REGISTRY);

  // Initialize subdomain service with proper KV storage config
  const subdomainStorage = new CloudflareKVStorage({
    namespace: 'SUBDOMAIN_REGISTRY',
    accountId: c.env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: c.env.CLOUDFLARE_API_TOKEN || '',
    kv: c.env.SUBDOMAIN_REGISTRY
  });
  const subdomainService = new SubdomainManagementService(subdomainStorage);

  // Initialize subscription service
  const subscriptionService = new SubscriptionService(c.env.USER_REGISTRY, c.env.STRIPE_SECRET_KEY, c.env);

  c.set('userService', userService);
  c.set('authService', authService);
  c.set('subdomainService', subdomainService);
  c.set('subscriptionService', subscriptionService);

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

// Subscription validation middleware (for premium features)
const requirePremiumPlan = async (c: any, next: any) => {
  const authenticatedUser = c.get('authenticatedUser');
  const userService = c.get('userService');

  try {
    // Get user details including subscription info
    const userResult = await userService.getUser(authenticatedUser.id);
    if (!userResult.user) {
      return c.json({
        error: 'User Not Found',
        message: 'User account not found'
      }, 404);
    }

    const user = userResult.user;
    const validPlans: Plan[] = ['Pro', 'Business', 'Enterprise'];

    // Check if user has a valid premium plan
    if (!user.membershipPlan || !validPlans.includes(user.membershipPlan)) {
      return c.json({
        error: 'Subscription Required',
        message: 'This feature requires a Pro, Business, or Enterprise subscription',
        requiredPlans: validPlans,
        currentPlan: user.membershipPlan || 'Free'
      }, 403);
    }

    // Check if subscription is expired
    if (user.planExpirationDate && user.planExpirationDate < Date.now()) {
      return c.json({
        error: 'Subscription Expired',
        message: 'Your subscription has expired. Please renew to access this feature.',
        currentPlan: user.membershipPlan,
        expiredAt: new Date(user.planExpirationDate).toISOString()
      }, 403);
    }

    // Store user info for use in handlers
    c.set('fullUser', user);
    await next();
  } catch (error) {
    console.error('Subscription validation error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: 'Failed to validate subscription'
    }, 500);
  }
};

// Routes

// POST /api/users/create-with-oauth - Create user with Google OAuth
app.post('/api/users/create-with-oauth', async (c) => {
  try {
    const requestBody = await c.req.json();
    const { googleAccessToken, authorizationCode, redirectUri } = requestBody;

    const authService = c.get('authService');
    const userService = c.get('userService');

    let googleUserInfo;
    let accessToken: string | undefined;
    let refreshToken: string | undefined;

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
      console.log('✅ [Hono] Using secure OAuth flow with authorization code', {
        hasAccessToken: !!tokenResult.accessToken,
        hasRefreshToken: !!tokenResult.refreshToken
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
      });
      user = createResult.user;
      console.log('✅ [Hono] Created new user via OAuth:', user.email);
    }

    const response: CreateUserWithOAuthResponse = {
      user,
      sessionId: '', // Not using sessions
      message: 'User authenticated successfully',
      accessToken, // Include access token for desktop app
      refreshToken // Include refresh token for automatic refresh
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

// POST /api/users/refresh-token - Refresh Google access token using refresh token
app.post('/api/users/refresh-token', async (c) => {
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

// GET /api/users/me - Get current user's data
app.get('/api/users/me', requireAuth, async (c) => {
  const authenticatedUser = c.get('authenticatedUser');
  return c.json({ user: authenticatedUser });
});

// PUT /api/users/me - Update current user's data
app.put('/api/users/me', requireAuth, async (c) => {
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

// DELETE /api/users/me - Delete current user
app.delete('/api/users/me', requireAuth, async (c) => {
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
// SUBDOMAIN MANAGEMENT ROUTES
// =============================================================================

// GET /api/subdomains/verify/:subdomain - Get subdomain status (requires premium subscription)
app.get('/api/subdomains/verify/:subdomain', requireAuth, requirePremiumPlan, async (c) => {
  try {
    const subdomain = c.req.param('subdomain');
    const subdomainService = c.get('subdomainService');
    const authenticatedUser = c.get('authenticatedUser');

    console.log(`✅ [Hono] Subdomain verification request by user: ${authenticatedUser.email}`);

    const result = await subdomainService.getStatus(subdomain);
    return c.json(result);
  } catch (error) {
    console.error('Subdomain verification error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// POST /api/subdomains/register - Register a new subdomain (requires premium subscription)
app.post('/api/subdomains/register', requireAuth, requirePremiumPlan, async (c) => {
  try {
    const subdomainService = c.get('subdomainService');
    const authenticatedUser = c.get('authenticatedUser');
    const fullUser = c.get('fullUser');
    const registrationData = await c.req.json();

    console.log(`✅ [Hono] Subdomain registration request by user: ${authenticatedUser.email} (${fullUser.membershipPlan})`);

    // Add user ID to registration data for ownership tracking
    const registrationWithUser = {
      ...registrationData,
      userId: authenticatedUser.id,
      userEmail: authenticatedUser.email,
      membershipPlan: fullUser.membershipPlan
    };

    const result = await subdomainService.register(registrationWithUser);
    return c.json(result);
  } catch (error) {
    console.error('Subdomain registration error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// =============================================================================
// SUBSCRIPTION MANAGEMENT ROUTES
// =============================================================================

// POST /api/subscriptions/checkout - Create checkout session
app.post('/api/subscriptions/checkout', async (c) => {
  try {
    const subscriptionService = c.get('subscriptionService');
    const authService = c.get('authService');
    const { googleAccessToken, plan } = await c.req.json();

    if (!googleAccessToken || !plan) {
      return c.json({
        error: 'Bad Request',
        message: 'googleAccessToken and plan are required'
      }, 400);
    }

    // Verify the access token and get user info
    const googleUserInfo = await authService.verifyGoogleToken(googleAccessToken);
    if (!googleUserInfo) {
      return c.json({
        error: 'Unauthorized',
        message: 'Invalid or expired Google access token'
      }, 401);
    }

    // Get user from database by email (the real userID is stored in the database)
    const userService = c.get('userService');
    const user = await userService.getUserByEmail(googleUserInfo.email);
    if (!user) {
      return c.json({
        error: 'User Not Found',
        message: 'User account not found. Please sign in first.'
      }, 404);
    }

    console.log(`✅ [Hono] Subscription checkout request for user: ${user.id} (${user.email}), plan: ${plan}`);

    const result = await subscriptionService.createMembershipCheckoutURL(user.id, plan);

    if (result.errorCode) {
      return c.json({
        error: 'Bad Request',
        errorCode: result.errorCode
      }, 400);
    }

    return c.json({ url: result.url });
  } catch (error) {
    console.error('Subscription checkout error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// POST /api/subscriptions/upgrade - Upgrade subscription
app.post('/api/subscriptions/upgrade', async (c) => {
  try {
    const subscriptionService = c.get('subscriptionService');
    const { userID }: UpgradeSubscriptionRequest = await c.req.json();

    if (!userID) {
      return c.json({
        error: 'Bad Request',
        message: 'userID is required'
      }, 400);
    }

    console.log(`✅ [Hono] Subscription upgrade request for user: ${userID}`);

    const result = await subscriptionService.upgradeMembership(userID);
    return c.json(result);
  } catch (error) {
    console.error('Subscription upgrade error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// POST /api/subscriptions/cancel - Cancel subscription
app.post('/api/subscriptions/cancel', async (c) => {
  try {
    const subscriptionService = c.get('subscriptionService');
    const { userID }: CancelSubscriptionRequest = await c.req.json();

    if (!userID) {
      return c.json({
        error: 'Bad Request',
        message: 'userID is required'
      }, 400);
    }

    console.log(`✅ [Hono] Subscription cancellation request for user: ${userID}`);

    const result = await subscriptionService.cancelMembershipAtEndOfPeriodForUser(userID);
    return c.json(result);
  } catch (error) {
    console.error('Subscription cancellation error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// GET /api/subscriptions/status - Get user subscription status
app.get('/api/subscriptions/status', requireAuth, async (c) => {
  try {
    const userService = c.get('userService');
    const authenticatedUser = c.get('authenticatedUser');

    console.log(`✅ [Hono] Subscription status request for user: ${authenticatedUser.email}`);

    // Get full user details from database including subscription info
    const userResult = await userService.getUser(authenticatedUser.id);
    if (!userResult.user) {
      return c.json({
        error: 'User Not Found',
        message: 'User account not found'
      }, 404);
    }

    const user = userResult.user;

    // Return subscription-specific data
    return c.json({
      subscription: {
        subscriptionID: user.subscriptionID || '',
        userID: user.id,
        plan: user.membershipPlan || 'Free',
        membershipPlan: user.membershipPlan || 'Free',
        planExpirationDate: user.planExpirationDate,
        isAutomaticRenewalDisabled: user.isAutomaticRenewalDisabled || false,
        isActive: user.membershipPlan && user.membershipPlan !== 'Free' &&
                 (!user.planExpirationDate || user.planExpirationDate > Date.now()),
        isExpired: user.planExpirationDate && user.planExpirationDate < Date.now()
      }
    });
  } catch (error) {
    console.error('Get subscription status error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// GET /api/subscriptions/receipts - Get user receipts (from authenticated user)
app.get('/api/subscriptions/receipts', requireAuth, async (c) => {
  try {
    const subscriptionService = c.get('subscriptionService');
    const authenticatedUser = c.get('authenticatedUser');

    console.log(`✅ [Hono] Receipts request for user: ${authenticatedUser.email}`);

    const receipts = await subscriptionService.getReceipts(authenticatedUser.id);
    return c.json({ receipts });
  } catch (error) {
    console.error('Get receipts error:', error);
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
  console.error('Hono error:', err);
  return c.json({
    error: 'Internal Server Error',
    message: err.message
  }, 500);
});

export default app;

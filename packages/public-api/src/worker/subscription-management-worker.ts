/**
 * Public API - Cloudflare Worker for Subscription Management Service
 *
 * This worker handles subscription operations using Stripe and Cloudflare KV storage.
 * Built with Hono for optimal Cloudflare Workers performance.
 */

import { Hono } from 'hono';
import { UserInformationService } from '../core/services/user-information-service';
import { AuthorizationService } from '../services/authorization-service';
import { SubscriptionService } from '../core/services/subscription-service';
import { Plan, UpgradeSubscriptionRequest, CancelSubscriptionRequest } from '@aglit-ai/types';

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

type Variables = {
  userService: UserInformationService;
  authService: AuthorizationService;
  subscriptionService: SubscriptionService;
  authenticatedUser?: any;
};

interface Env {
  USER_REGISTRY: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_SESSIONS: KVNamespace;
  SUBSCRIPTION_REGISTRY: KVNamespace;
  ENTERPRISE_SEATS?: KVNamespace;
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_PRO_PRICE_ID: string;
  STRIPE_BUSINESS_PRICE_ID: string;
  STRIPE_ENTERPRISE_PRICE_ID: string;
  STRIPE_WEBHOOK_SECRET: string;
  DOMAIN_NAME: string;
}

// Create Hono app with type safety
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// Initialize services middleware
app.use('*', async (c, next) => {
  const userService = new UserInformationService(c.env.USER_REGISTRY, c.env.EMAIL_TO_USER_ID);
  const authService = new AuthorizationService(c.env.USER_SESSIONS);
  const subscriptionService = new SubscriptionService(
    c.env.SUBSCRIPTION_REGISTRY,
    c.env.STRIPE_SECRET_KEY,
    c.env,
    c.env.USER_REGISTRY,
    c.env.ENTERPRISE_SEATS,
    c.env.EMAIL_TO_USER_ID
  );

  c.set('userService', userService);
  c.set('authService', authService);
  c.set('subscriptionService', subscriptionService);

  await next();
});

// Authentication middleware (for protected routes)
const requireAuth = async (c: any, next: any) => {
  const authHeader = c.req.header('Authorization');

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json(
      {
        error: 'Unauthorized',
        message:
          'Missing or invalid Authorization header. Use: Authorization: Bearer <google_access_token>',
      },
      401
    );
  }

  const accessToken = authHeader.substring(7); // Remove "Bearer "
  const authService = c.get('authService');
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

  // Set authenticated user info
  c.set('authenticatedUser', {
    id: `google_${googleUserInfo.id}`,
    email: googleUserInfo.email,
    firstName: googleUserInfo.given_name || '',
    lastName: googleUserInfo.family_name || '',
    picture: googleUserInfo.picture,
  });

  await next();
};

// =============================================================================
// SUBSCRIPTION MANAGEMENT ROUTES
// =============================================================================

// POST /checkout - Create checkout session
app.post('/checkout', async c => {
  try {
    const subscriptionService = c.get('subscriptionService');
    const authService = c.get('authService');
    const {
      googleAccessToken,
      plan,
      seatQuantity,
      seatAction,
    }: {
      googleAccessToken?: string;
      plan?: Plan;
      seatQuantity?: number;
      seatAction?: 'addSeats';
    } = await c.req.json();

    if (!googleAccessToken || !plan) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'googleAccessToken and plan are required',
        },
        400
      );
    }

    // Verify the access token and get user info
    const googleUserInfo = await authService.verifyGoogleToken(googleAccessToken);
    if (!googleUserInfo) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid or expired Google access token',
        },
        401
      );
    }

    // Get user from database by email (the real userID is stored in the database)
    const userService = c.get('userService');
    const user = await userService.getUserByEmail(googleUserInfo.email);
    if (!user) {
      return c.json(
        {
          error: 'User Not Found',
          message: 'User account not found. Please sign in first.',
        },
        404
      );
    }

    console.log(
      `✅ [Subscription] Checkout request for user: ${user.id} (${user.email}), plan: ${plan}`
    );

    const normalizedSeatQuantity =
      typeof seatQuantity === 'number' && Number.isFinite(seatQuantity) && seatQuantity > 0
        ? Math.floor(seatQuantity)
        : undefined;
    const normalizedSeatAction = seatAction === 'addSeats' ? 'addSeats' : undefined;

    const result = await subscriptionService.createMembershipCheckoutURL(user.id, plan, {
      seatQuantity: normalizedSeatQuantity,
      seatAction: normalizedSeatAction,
    });

    if (result.errorCode) {
      return c.json(
        {
          error: 'Bad Request',
          errorCode: result.errorCode,
        },
        400
      );
    }

    return c.json({ url: result.url, seatWarning: result.seatWarning });
  } catch (error) {
    console.error('Subscription checkout error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /upgrade - Upgrade subscription
app.post('/upgrade', async c => {
  try {
    const subscriptionService = c.get('subscriptionService');
    const { googleAccessToken }: UpgradeSubscriptionRequest = await c.req.json();

    if (!googleAccessToken) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'googleAccessToken is required',
        },
        400
      );
    }

    const authService = c.get('authService');
    const googleUserInfo = await authService.verifyGoogleToken(googleAccessToken);
    if (!googleUserInfo) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid or expired Google access token',
        },
        401
      );
    }

    const userService = c.get('userService');
    const user = await userService.getUserByEmail(googleUserInfo.email);
    if (!user) {
      return c.json(
        {
          error: 'User Not Found',
          message: 'User account not found. Please sign in first.',
        },
        404
      );
    }

    console.log(`✅ [Subscription] Upgrade request for user: ${user.id}`);

    const result = await subscriptionService.upgradeMembership(user.id);
    return c.json(result);
  } catch (error) {
    console.error('Subscription upgrade error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /cancel - Cancel subscription
app.post('/cancel', async c => {
  try {
    const subscriptionService = c.get('subscriptionService');
    const { googleAccessToken }: CancelSubscriptionRequest = await c.req.json();

    if (!googleAccessToken) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'googleAccessToken is required',
        },
        400
      );
    }

    const authService = c.get('authService');
    const googleUserInfo = await authService.verifyGoogleToken(googleAccessToken);
    if (!googleUserInfo) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid or expired Google access token',
        },
        401
      );
    }

    const userService = c.get('userService');
    const user = await userService.getUserByEmail(googleUserInfo.email);
    if (!user) {
      return c.json(
        {
          error: 'User Not Found',
          message: 'User account not found. Please sign in first.',
        },
        404
      );
    }

    console.log(`✅ [Subscription] Cancellation request for user: ${user.id}`);

    const result = await subscriptionService.cancelMembershipAtEndOfPeriodForUser(user.id);
    return c.json(result);
  } catch (error) {
    console.error('Subscription cancellation error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// GET /status - Get user subscription status
app.get('/status', requireAuth, async c => {
  try {
    const userService = c.get('userService');
    const authenticatedUser = c.get('authenticatedUser');

    console.log(`✅ [Subscription] Status request for user: ${authenticatedUser.email}`);

    // Get full user details from database including subscription info
    // Note: getUser() throws if user doesn't exist, so we wrap in try-catch
    let userResult;
    try {
      userResult = await userService.getUser(authenticatedUser.id);
    } catch (getUserError: any) {
      // User not found in database - return 404 instead of 500
      if (getUserError?.message?.includes('not found')) {
        return c.json(
          {
            error: 'User Not Found',
            message: 'User account not found. Please sign in again to sync your account.',
          },
          404
        );
      }
      throw getUserError; // Re-throw other errors
    }
    if (!userResult.user) {
      return c.json(
        {
          error: 'User Not Found',
          message: 'User account not found',
        },
        404
      );
    }

    const user = userResult.user;

    // Return subscription-specific data
    return c.json({
      subscription: {
        subscriptionID: user.subscriptionID || '',
        userID: user.id,
        plan: user.plan || 'Free',
        planExpirationDate: user.planExpirationDate,
        isAutomaticRenewalDisabled: user.isAutomaticRenewalDisabled || false,
        isActive:
          user.plan &&
          user.plan !== 'Free' &&
          (!user.planExpirationDate || user.planExpirationDate > Date.now()),
        isExpired: user.planExpirationDate && user.planExpirationDate < Date.now(),
      },
    });
  } catch (error) {
    console.error('Get subscription status error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// GET /receipts - Get user receipts (from authenticated user)
app.get('/receipts', requireAuth, async c => {
  try {
    const subscriptionService = c.get('subscriptionService');
    const authenticatedUser = c.get('authenticatedUser');

    console.log(`✅ [Subscription] Receipts request for user: ${authenticatedUser.email}`);

    const receipts = await subscriptionService.getReceipts(authenticatedUser.id);
    return c.json({ receipts });
  } catch (error) {
    console.error('Get receipts error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// GET /webhook - Stripe webhook endpoint validation
app.get('/webhook', async c => {
  return c.json({ message: 'Webhook endpoint is active' }, 200);
});

// POST /webhook - Stripe webhook endpoint
app.post('/webhook', async c => {
  try {
    const subscriptionService = c.get('subscriptionService');

    // Get raw body for signature verification - must be exact bytes
    const rawBody = await c.req.text();
    const signature = c.req.header('stripe-signature');

    console.log(
      `🔍 [Subscription] Webhook received - Body length: ${rawBody.length}, Signature: ${signature?.substring(0, 50)}...`
    );

    // Verify webhook signature for security
    if (!signature) {
      console.error('❌ [Subscription] Missing Stripe signature header');
      return c.json({ error: 'Missing signature' }, 400);
    }

    // Webhook secret should be set as environment variable STRIPE_WEBHOOK_SECRET
    const webhookSecret = c.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      console.error('❌ [Subscription] Webhook secret not configured');
      return c.json({ error: 'Webhook not configured' }, 500);
    }

    console.log(`🔍 [Subscription] Using webhook secret: ${webhookSecret?.substring(0, 10)}...`);

    let event;
    try {
      // Import Stripe for webhook verification
      const Stripe = (await import('stripe')).default;
      const stripe = new Stripe(c.env.STRIPE_SECRET_KEY, {
        apiVersion: '2025-02-24.acacia', // Use Stripe's latest supported API version
      });

      // Verify the webhook signature (async version for Cloudflare Workers)
      event = await stripe.webhooks.constructEventAsync(rawBody, signature, webhookSecret);
      console.log(`✅ [Subscription] Verified Stripe webhook: ${event.type}`);
    } catch (err) {
      console.error('❌ [Subscription] Webhook signature verification failed:', err);
      console.error('❌ [Subscription] Raw body preview:', rawBody.substring(0, 200));
      console.error('❌ [Subscription] Signature header:', signature);
      return c.json({ error: 'Invalid signature' }, 400);
    }

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        console.log(
          `✅ [Subscription] Processing checkout.session.completed for session: ${session.id}`
        );

        try {
          await subscriptionService.associateSessionIDWithSubscriptionID(session.id);
          console.log(
            `✅ [Subscription] Successfully processed subscription for session: ${session.id}`
          );
        } catch (error) {
          console.error(
            `❌ [Subscription] Failed to process subscription for session ${session.id}:`,
            error
          );
          throw error;
        }
        break;
      }

      case 'charge.succeeded': {
        const charge = event.data.object;
        console.log(`✅ [Subscription] Processing charge.succeeded for charge: ${charge.id}`);

        try {
          await subscriptionService.updateSubscriptionAssociatedWithCharge(charge);
          console.log(
            `✅ [Subscription] Successfully updated subscription for charge: ${charge.id}`
          );
        } catch (error) {
          console.error(
            `❌ [Subscription] Failed to update subscription for charge ${charge.id}:`,
            error
          );
          // Don't throw - charge processing is less critical than initial subscription setup
        }
        break;
      }

      case 'customer.subscription.deleted': {
        const subscription = event.data.object;
        console.log(
          `✅ [Subscription] Processing customer.subscription.deleted for subscription: ${subscription.id}`
        );

        try {
          await subscriptionService.cancelMembershipImmediatelyBySubscription(subscription.id);
          console.log(`✅ [Subscription] Successfully cancelled subscription: ${subscription.id}`);
        } catch (error) {
          console.error(
            `❌ [Subscription] Failed to cancel subscription ${subscription.id}:`,
            error
          );
          // Don't throw - subscription cancellation should be handled gracefully
        }
        break;
      }

      default:
        console.log(`ℹ️ [Subscription] Unhandled webhook event type: ${event.type}`);
    }

    return c.json({ received: true });
  } catch (error) {
    console.error('Stripe webhook error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// 404 handler
app.notFound(c => {
  return c.json({ error: 'Not Found' }, 404);
});

// Error handler
app.onError((err, c) => {
  console.error('Subscription worker error:', err);
  return c.json(
    {
      error: 'Internal Server Error',
      message: err.message,
    },
    500
  );
});

export default app;

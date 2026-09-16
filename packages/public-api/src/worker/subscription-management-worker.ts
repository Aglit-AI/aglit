/**
 * Public API - Cloudflare Worker for Subscription Management Service
 *
 * This worker handles subscription operations using Stripe and Cloudflare KV storage.
 * Built with Hono for optimal Cloudflare Workers performance.
 */

import { Hono } from 'hono';
import { UserInformationService } from '../core/services/user-information-service';
import {
  AuthorizationService,
  createAuthorizationService,
} from '../services/authorization-service';
import { SubscriptionService } from '../core/services/subscription-service';
import { Plan, UpgradeSubscriptionRequest, CancelSubscriptionRequest } from '@aglit-ai/types';
import type { DatadogMetricInput, DatadogMetricsEnv } from '../core/datadog-metrics';
import { sendDatadogMetrics } from '../core/datadog-metrics';
import type { DatadogLogsEnv } from '../core/datadog-logs';
import { sendDatadogLogs } from '../core/datadog-logs';

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

type Variables = {
  userService: UserInformationService;
  authService: AuthorizationService;
  subscriptionService: SubscriptionService;
  authenticatedUser?: any;
};

interface Env extends DatadogMetricsEnv, DatadogLogsEnv {
  USER_REGISTRY: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_SESSIONS: KVNamespace;
  SESSION_HMAC_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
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
  GA4_MEASUREMENT_ID?: string;
  GA4_API_SECRET?: string;
}

type StripeSessionMapping = {
  userID?: string;
  plan?: Plan;
  seatQuantity?: number;
  seatAction?: 'addSeats' | 'standard' | string;
};

const SUBSCRIPTION_METRIC_PREFIX = 'aglit.public_api.subscription';
const SUBSCRIPTION_SOURCE_TAG = 'source:subscription-worker';
const GA4_MEASUREMENT_ENDPOINT = 'https://www.google-analytics.com/mp/collect';

const normalizeTagValue = (value: unknown, fallback = 'unknown'): string => {
  if (typeof value === 'string') {
    const normalized = value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '_')
      .slice(0, 80);
    return normalized.length > 0 ? normalized : fallback;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '_')
      .slice(0, 80);
  }
  return fallback;
};

const buildSubscriptionTags = (
  entries: Array<[string, unknown]>,
  additional: string[] = []
): string[] => {
  const tags = entries.map(([key, value]) => `${key}:${normalizeTagValue(value)}`);
  return Array.from(new Set([SUBSCRIPTION_SOURCE_TAG, ...tags, ...additional]));
};

const sendSubscriptionMetric = async (
  env: Env,
  suffix: string,
  tags: string[],
  value = 1
): Promise<void> => {
  const metric: DatadogMetricInput = {
    metric: `${SUBSCRIPTION_METRIC_PREFIX}.${suffix}`,
    type: 'count',
    value,
    tags,
  };
  await sendDatadogMetrics(env, [metric]);
};

const sendSubscriptionLog = async (
  env: Env,
  message: string,
  level: 'info' | 'warn' | 'error',
  tags: string[],
  attributes?: Record<string, unknown>
): Promise<void> => {
  const uniqueTags = Array.from(new Set([SUBSCRIPTION_SOURCE_TAG, ...tags]));
  await sendDatadogLogs(env, [
    {
      message,
      level,
      tags: uniqueTags,
      attributes,
    },
  ]);
};

const parseStripeSessionMapping = (raw: string | null): StripeSessionMapping | null => {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as StripeSessionMapping;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

const buildServerClientId = (seed: string): string => {
  const normalized = seed.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 72) || 'subscription';
  return `${normalized}.${Math.floor(Date.now() / 1000)}`;
};

const CHECKOUT_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalizeCheckoutEmail = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  return trimmed;
};

const deriveCheckoutUserNames = (email: string): { firstName: string; lastName: string } => {
  const localPart = email.split('@')[0] ?? '';
  const cleaned = localPart.replace(/[^a-zA-Z0-9._-]+/g, ' ').trim();
  if (!cleaned) {
    return { firstName: 'Workspace', lastName: 'User' };
  }
  const segments = cleaned
    .split(/[.\s_-]+/)
    .map(segment => segment.trim())
    .filter(Boolean)
    .map(segment => segment.charAt(0).toUpperCase() + segment.slice(1).toLowerCase());
  if (segments.length === 0) {
    return { firstName: 'Workspace', lastName: 'User' };
  }
  if (segments.length === 1) {
    return { firstName: segments[0], lastName: 'User' };
  }
  return { firstName: segments[0], lastName: segments.slice(1).join(' ') };
};

const toGa4ParamValue = (value: unknown): string | number | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed.slice(0, 100) : undefined;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  return undefined;
};

const sendGa4Event = async (
  env: Env,
  eventName: string,
  options: {
    clientId: string;
    userId?: string;
    params?: Record<string, unknown>;
  }
): Promise<void> => {
  const measurementId = env.GA4_MEASUREMENT_ID?.trim();
  const apiSecret = env.GA4_API_SECRET?.trim();
  if (!measurementId || !apiSecret) {
    return;
  }

  const params: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(options.params ?? {})) {
    const normalized = toGa4ParamValue(value);
    if (normalized !== undefined) {
      params[key] = normalized;
    }
  }
  params.engagement_time_msec = params.engagement_time_msec ?? 1;

  const payload: Record<string, unknown> = {
    client_id: options.clientId,
    events: [
      {
        name: eventName,
        params,
      },
    ],
  };
  if (options.userId && options.userId.trim().length > 0) {
    payload.user_id = options.userId;
  }

  try {
    const response = await fetch(
      `${GA4_MEASUREMENT_ENDPOINT}?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    );
    if (!response.ok) {
      console.warn(`[Subscription] GA4 event "${eventName}" failed with status ${response.status}`);
    }
  } catch (error) {
    console.warn(`[Subscription] Failed to send GA4 event "${eventName}":`, error);
  }
};

// Create Hono app with type safety
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// Initialize services middleware
app.use('*', async (c, next) => {
  const userService = new UserInformationService(c.env.USER_REGISTRY, c.env.EMAIL_TO_USER_ID);
  const authService = createAuthorizationService(c.env);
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
  const googleUserInfo = await authService.verifyGoogleApiAccessToken(accessToken);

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
      email,
      seatQuantity,
      seatAction,
    }: {
      googleAccessToken?: string;
      plan?: Plan;
      email?: string;
      seatQuantity?: number;
      seatAction?: 'addSeats';
    } = await c.req.json();

    const checkoutTags = buildSubscriptionTags([
      ['route', 'checkout'],
      ['plan', plan ?? 'unknown'],
      ['seat_action', seatAction === 'addSeats' ? 'addSeats' : 'standard'],
    ]);
    await sendSubscriptionMetric(c.env, 'checkout.requested', checkoutTags);

    const normalizedEmail = normalizeCheckoutEmail(email);
    if (!plan) {
      await sendSubscriptionMetric(c.env, 'checkout.invalid_request', checkoutTags);
      return c.json(
        {
          error: 'Bad Request',
          message: 'plan is required',
        },
        400
      );
    }
    const userService = c.get('userService');

    let user: Awaited<ReturnType<typeof userService.getUserByEmail>> = null;
    if (googleAccessToken) {
      // Verify the access token and get user info
      const googleUserInfo = await authService.verifyGoogleApiAccessToken(googleAccessToken);
      if (!googleUserInfo) {
        await sendSubscriptionMetric(c.env, 'checkout.unauthorized', checkoutTags);
        return c.json(
          {
            error: 'Unauthorized',
            message: 'Invalid or expired Google access token',
          },
          401
        );
      }

      // Preserve existing behavior for OAuth-authenticated checkouts.
      user = await userService.getUserByEmail(googleUserInfo.email);
      if (!user) {
        await sendSubscriptionMetric(c.env, 'checkout.user_not_found', checkoutTags);
        return c.json(
          {
            error: 'User Not Found',
            message: 'User account not found. Please sign in first.',
          },
          404
        );
      }
    } else if (normalizedEmail) {
      if (!normalizedEmail || !CHECKOUT_EMAIL_REGEX.test(normalizedEmail)) {
        await sendSubscriptionMetric(c.env, 'checkout.invalid_request', checkoutTags);
        return c.json(
          {
            error: 'Bad Request',
            message: 'A valid email is required to continue with checkout.',
          },
          400
        );
      }

      user = await userService.getUserByEmail(normalizedEmail);
      if (!user) {
        const names = deriveCheckoutUserNames(normalizedEmail);
        const createResult = await userService.createUser(
          {
            email: normalizedEmail,
            firstName: names.firstName,
            lastName: names.lastName,
            provider: 'google',
          },
          'google',
          `email_${crypto.randomUUID()}`
        );
        user = createResult.user;
      }
    }

    if (user) {
      console.log(
        `✅ [Subscription] Checkout request for user: ${user.id} (${user.email}), plan: ${plan}`
      );
    } else {
      console.log(`✅ [Subscription] Anonymous checkout request for plan: ${plan}`);
    }

    const normalizedSeatQuantity =
      typeof seatQuantity === 'number' && Number.isFinite(seatQuantity) && seatQuantity > 0
        ? Math.floor(seatQuantity)
        : undefined;
    const normalizedSeatAction = seatAction === 'addSeats' ? 'addSeats' : undefined;

    const result = user
      ? await subscriptionService.createMembershipCheckoutURL(user.id, plan, {
          seatQuantity: normalizedSeatQuantity,
          seatAction: normalizedSeatAction,
        })
      : await subscriptionService.createAnonymousMembershipCheckoutURL(plan, {
          seatQuantity: normalizedSeatQuantity,
          seatAction: normalizedSeatAction,
        });
    const analyticsUserId = user?.id;
    const analyticsSeed = analyticsUserId ?? `anonymous_${plan}`;

    if (result.errorCode) {
      const rejectedTags = buildSubscriptionTags(
        [
          ['route', 'checkout'],
          ['plan', plan],
          ['seat_action', normalizedSeatAction ?? 'standard'],
          ['error_code', result.errorCode],
        ],
        checkoutTags
      );
      await sendSubscriptionMetric(c.env, 'checkout.rejected', rejectedTags);
      await sendSubscriptionLog(
        c.env,
        `Checkout rejected for ${analyticsUserId ?? 'anonymous'} request`,
        'warn',
        rejectedTags,
        {
          userId: analyticsUserId,
          plan,
          errorCode: result.errorCode,
        }
      );
      await sendGa4Event(c.env, 'subscription_checkout_rejected', {
        clientId: buildServerClientId(analyticsSeed),
        userId: analyticsUserId,
        params: {
          plan_name: plan,
          seat_action: normalizedSeatAction ?? 'standard',
          error_code: result.errorCode,
        },
      });
      return c.json(
        {
          error: 'Bad Request',
          errorCode: result.errorCode,
        },
        400
      );
    }

    const successTags = buildSubscriptionTags([
      ['route', 'checkout'],
      ['plan', plan],
      ['seat_action', normalizedSeatAction ?? 'standard'],
    ]);
    await sendSubscriptionMetric(c.env, 'checkout.session_created', successTags);
    await sendGa4Event(c.env, 'begin_checkout', {
      clientId: buildServerClientId(analyticsSeed),
      userId: analyticsUserId,
      params: {
        plan_name: plan,
        seat_action: normalizedSeatAction ?? 'standard',
        seat_quantity: normalizedSeatQuantity ?? 1,
      },
    });
    await sendGa4Event(c.env, 'subscription_checkout_session_created', {
      clientId: buildServerClientId(analyticsSeed),
      userId: analyticsUserId,
      params: {
        plan_name: plan,
        seat_action: normalizedSeatAction ?? 'standard',
        seat_quantity: normalizedSeatQuantity ?? 1,
      },
    });

    return c.json({ url: result.url, seatWarning: result.seatWarning });
  } catch (error) {
    console.error('Subscription checkout error:', error);
    const errorTags = buildSubscriptionTags([
      ['route', 'checkout'],
      ['outcome', 'error'],
    ]);
    await sendSubscriptionMetric(c.env, 'checkout.error', errorTags);
    await sendSubscriptionLog(c.env, 'Subscription checkout error', 'error', errorTags, {
      error: error instanceof Error ? error.message : String(error),
    });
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
    const googleUserInfo = await authService.verifyGoogleApiAccessToken(googleAccessToken);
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
    const googleUserInfo = await authService.verifyGoogleApiAccessToken(googleAccessToken);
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
      `[Subscription] Webhook received - bodyLength=${rawBody.length} hasSignature=${Boolean(signature)}`
    );

    const webhookBaseTags = buildSubscriptionTags([['route', 'webhook']]);

    // Verify webhook signature for security
    if (!signature) {
      console.error('[Subscription] Missing Stripe signature header');
      await sendSubscriptionMetric(c.env, 'webhook.invalid_signature', webhookBaseTags);
      return c.json({ error: 'Missing signature' }, 400);
    }

    // Webhook secret should be set as environment variable STRIPE_WEBHOOK_SECRET
    const webhookSecret = c.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      console.error('[Subscription] Webhook secret not configured');
      await sendSubscriptionMetric(c.env, 'webhook.not_configured', webhookBaseTags);
      return c.json({ error: 'Webhook not configured' }, 500);
    }

    let event;
    try {
      // Import Stripe for webhook verification
      const Stripe = (await import('stripe')).default;
      const stripe = new Stripe(c.env.STRIPE_SECRET_KEY, {
        apiVersion: '2025-02-24.acacia', // Use Stripe's latest supported API version
      });

      // Verify the webhook signature (async version for Cloudflare Workers)
      event = await stripe.webhooks.constructEventAsync(rawBody, signature, webhookSecret);
      console.log(`[Subscription] Verified Stripe webhook: ${event.type}`);
    } catch (err) {
      console.error('[Subscription] Webhook signature verification failed:', err);
      await sendSubscriptionMetric(c.env, 'webhook.invalid_signature', webhookBaseTags);
      await sendSubscriptionLog(
        c.env,
        'Stripe webhook signature verification failed',
        'error',
        webhookBaseTags,
        {
          error: err instanceof Error ? err.message : String(err),
        }
      );
      return c.json({ error: 'Invalid signature' }, 400);
    }

    await sendSubscriptionMetric(
      c.env,
      'webhook.received',
      buildSubscriptionTags([
        ['route', 'webhook'],
        ['event_type', event.type],
      ])
    );

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const sessionMapping = parseStripeSessionMapping(
          await c.env.SUBSCRIPTION_REGISTRY.get(`stripe_session:${session.id}`)
        );
        const seatQuantity =
          typeof sessionMapping?.seatQuantity === 'number' &&
          Number.isFinite(sessionMapping.seatQuantity)
            ? sessionMapping.seatQuantity
            : 1;
        const checkoutCompletedTags = buildSubscriptionTags([
          ['route', 'webhook'],
          ['event_type', event.type],
          ['plan', sessionMapping?.plan ?? 'unknown'],
          ['seat_action', sessionMapping?.seatAction ?? 'standard'],
        ]);
        console.log(
          `[Subscription] Processing checkout.session.completed for session: ${session.id}`
        );

        try {
          await subscriptionService.associateSessionIDWithSubscriptionID(session.id);
          await sendSubscriptionMetric(
            c.env,
            'webhook.checkout_completed.success',
            checkoutCompletedTags
          );
          await sendGa4Event(c.env, 'subscription_checkout_completed', {
            clientId: buildServerClientId(String(session.id ?? session.customer ?? 'checkout')),
            userId: sessionMapping?.userID,
            params: {
              transaction_id: session.id,
              plan_name: sessionMapping?.plan ?? 'unknown',
              seat_action: sessionMapping?.seatAction ?? 'standard',
              seat_quantity: seatQuantity,
              currency:
                typeof session.currency === 'string' ? session.currency.toUpperCase() : undefined,
            },
          });
          console.log(
            `[Subscription] Processed checkout.session.completed for session: ${session.id}`
          );
        } catch (error) {
          console.error(`[Subscription] Failed to process checkout session ${session.id}:`, error);
          await sendSubscriptionMetric(
            c.env,
            'webhook.checkout_completed.failure',
            checkoutCompletedTags
          );
          await sendSubscriptionLog(
            c.env,
            `Failed checkout.session.completed for session ${session.id}`,
            'error',
            checkoutCompletedTags,
            {
              sessionId: session.id,
              userId: sessionMapping?.userID,
              plan: sessionMapping?.plan,
              error: error instanceof Error ? error.message : String(error),
            }
          );
          throw error;
        }
        break;
      }

      case 'charge.succeeded': {
        const charge = event.data.object;
        const chargeTags = buildSubscriptionTags([
          ['route', 'webhook'],
          ['event_type', event.type],
          ['currency', typeof charge.currency === 'string' ? charge.currency : 'unknown'],
        ]);
        console.log(`[Subscription] Processing charge.succeeded for charge: ${charge.id}`);

        try {
          await subscriptionService.updateSubscriptionAssociatedWithCharge(charge);
          await sendSubscriptionMetric(c.env, 'webhook.charge_succeeded.success', chargeTags);
          await sendGa4Event(c.env, 'purchase', {
            clientId: buildServerClientId(String(charge.customer ?? charge.id ?? 'charge')),
            params: {
              transaction_id: charge.id,
              value: typeof charge.amount === 'number' ? charge.amount / 100 : undefined,
              currency:
                typeof charge.currency === 'string' ? charge.currency.toUpperCase() : undefined,
            },
          });
          await sendGa4Event(c.env, 'subscription_charge_succeeded', {
            clientId: buildServerClientId(String(charge.customer ?? charge.id ?? 'charge')),
            params: {
              transaction_id: charge.id,
              value: typeof charge.amount === 'number' ? charge.amount / 100 : undefined,
              currency:
                typeof charge.currency === 'string' ? charge.currency.toUpperCase() : undefined,
            },
          });
          console.log(`[Subscription] Updated subscription for charge: ${charge.id}`);
        } catch (error) {
          console.error(
            `[Subscription] Failed to update subscription for charge ${charge.id}:`,
            error
          );
          await sendSubscriptionMetric(c.env, 'webhook.charge_succeeded.failure', chargeTags);
          await sendSubscriptionLog(
            c.env,
            `Failed charge.succeeded processing for charge ${charge.id}`,
            'error',
            chargeTags,
            {
              chargeId: charge.id,
              error: error instanceof Error ? error.message : String(error),
            }
          );
          // Don't throw - charge processing is less critical than initial subscription setup
        }
        break;
      }

      case 'charge.failed': {
        const charge = event.data.object;
        const chargeFailedTags = buildSubscriptionTags([
          ['route', 'webhook'],
          ['event_type', event.type],
          ['currency', typeof charge.currency === 'string' ? charge.currency : 'unknown'],
        ]);
        await sendSubscriptionMetric(c.env, 'webhook.charge_failed', chargeFailedTags);
        await sendSubscriptionLog(
          c.env,
          `Stripe charge failed: ${charge.id}`,
          'warn',
          chargeFailedTags,
          {
            chargeId: charge.id,
            failureCode: charge.failure_code,
            failureMessage: charge.failure_message,
          }
        );
        await sendGa4Event(c.env, 'subscription_charge_failed', {
          clientId: buildServerClientId(String(charge.customer ?? charge.id ?? 'charge')),
          params: {
            transaction_id: charge.id,
            currency:
              typeof charge.currency === 'string' ? charge.currency.toUpperCase() : undefined,
            failure_code: charge.failure_code,
          },
        });
        break;
      }

      case 'customer.subscription.deleted': {
        const subscription = event.data.object;
        const subscriptionMapping = parseStripeSessionMapping(
          await c.env.SUBSCRIPTION_REGISTRY.get(`stripe_subscription:${subscription.id}`)
        );
        const deletedTags = buildSubscriptionTags([
          ['route', 'webhook'],
          ['event_type', event.type],
          ['plan', subscriptionMapping?.plan ?? 'unknown'],
        ]);
        console.log(`[Subscription] Processing customer.subscription.deleted: ${subscription.id}`);

        try {
          await subscriptionService.cancelMembershipImmediatelyBySubscription(subscription.id);
          await sendSubscriptionMetric(c.env, 'webhook.subscription_deleted.success', deletedTags);
          await sendGa4Event(c.env, 'subscription_cancelled', {
            clientId: buildServerClientId(
              String(subscription.customer ?? subscription.id ?? 'subscription')
            ),
            userId: subscriptionMapping?.userID,
            params: {
              subscription_id: subscription.id,
              plan_name: subscriptionMapping?.plan ?? 'unknown',
            },
          });
          console.log(`[Subscription] Cancelled subscription: ${subscription.id}`);
        } catch (error) {
          console.error(`[Subscription] Failed to cancel subscription ${subscription.id}:`, error);
          await sendSubscriptionMetric(c.env, 'webhook.subscription_deleted.failure', deletedTags);
          await sendSubscriptionLog(
            c.env,
            `Failed customer.subscription.deleted for ${subscription.id}`,
            'error',
            deletedTags,
            {
              subscriptionId: subscription.id,
              userId: subscriptionMapping?.userID,
              error: error instanceof Error ? error.message : String(error),
            }
          );
          // Don't throw - subscription cancellation should be handled gracefully
        }
        break;
      }

      default: {
        const unhandledTags = buildSubscriptionTags([
          ['route', 'webhook'],
          ['event_type', event.type],
        ]);
        await sendSubscriptionMetric(c.env, 'webhook.unhandled_event', unhandledTags);
        console.log(`[Subscription] Unhandled webhook event type: ${event.type}`);
        break;
      }
    }

    return c.json({ received: true });
  } catch (error) {
    console.error('Stripe webhook error:', error);
    const errorTags = buildSubscriptionTags([
      ['route', 'webhook'],
      ['outcome', 'error'],
    ]);
    await sendSubscriptionMetric(c.env, 'webhook.error', errorTags);
    await sendSubscriptionLog(c.env, 'Stripe webhook error', 'error', errorTags, {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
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

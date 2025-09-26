/**
 * Public API - Cloudflare Worker for Subscription Management Service
 *
 * This worker handles Stripe-based subscription operations using Cloudflare KV storage
 * and integrates with the UserInformationService.
 */

import { SubscriptionService } from '../../subscription-service';
import {
  Plan,
  CreateSubscriptionRequest,
  UpgradeSubscriptionRequest,
  CancelSubscriptionRequest,
  StripeWebhookEvent
} from '@aglit-ai/types';

// Import Cloudflare Workers types
import type { KVNamespace, ExecutionContext } from '@cloudflare/workers-types';

interface Env {
  USER_REGISTRY: KVNamespace;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PREMIUM_PRICE_ID?: string;
  STRIPE_ULTIMATE_PRICE_ID?: string;
  DOMAIN_NAME?: string;
  ENVIRONMENT: string;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // CORS headers for all responses
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, stripe-signature',
    };

    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      // Store environment variables in KV for subscription service to access
      if (env.STRIPE_PREMIUM_PRICE_ID) {
        await env.USER_REGISTRY.put('STRIPE_PREMIUM_PRICE_ID', env.STRIPE_PREMIUM_PRICE_ID);
      }
      if (env.STRIPE_ULTIMATE_PRICE_ID) {
        await env.USER_REGISTRY.put('STRIPE_ULTIMATE_PRICE_ID', env.STRIPE_ULTIMATE_PRICE_ID);
      }
      if (env.DOMAIN_NAME) {
        await env.USER_REGISTRY.put('DOMAIN_NAME', env.DOMAIN_NAME);
      }

      // Initialize subscription service
      const subscriptionService = new SubscriptionService(env.USER_REGISTRY, env.STRIPE_SECRET_KEY);

      // Health check endpoint
      if (path === '/health' && request.method === 'GET') {
        return Response.json({
          status: 'healthy',
          service: 'subscription-management',
          environment: env.ENVIRONMENT,
          timestamp: new Date().toISOString()
        }, { headers: corsHeaders });
      }

      // API routes
      if (path.startsWith('/api/')) {
        const apiPath = path.replace('/api', '');

        // Subscription endpoints
        if (apiPath.startsWith('/subscriptions')) {
          return await handleSubscriptionRoutes(apiPath, request, subscriptionService, corsHeaders, env);
        }

        return Response.json({ error: 'Not Found' }, { status: 404, headers: corsHeaders });
      }

      return Response.json({ error: 'Not Found' }, { status: 404, headers: corsHeaders });

    } catch (error) {
      console.error('Subscription worker error:', error);
      return Response.json(
        { error: 'Internal Server Error', message: error instanceof Error ? error.message : 'Unknown error' },
        { status: 500, headers: corsHeaders }
      );
    }
  },
};

/**
 * Handle subscription-related routes
 */
async function handleSubscriptionRoutes(
  apiPath: string,
  request: Request,
  subscriptionService: SubscriptionService,
  corsHeaders: Record<string, string>,
  env: Env
): Promise<Response> {
  const method = request.method;

  try {
    // POST /api/subscriptions/checkout - Create checkout session
    if (apiPath === '/subscriptions/checkout' && method === 'POST') {
      const { userID, plan }: CreateSubscriptionRequest = await request.json();

      if (!userID || !plan) {
        return Response.json(
          { error: 'Bad Request', message: 'userID and plan are required' },
          { status: 400, headers: corsHeaders }
        );
      }

      const result = await subscriptionService.createMembershipCheckoutURL(userID, plan);

      if (result.errorCode) {
        return Response.json(
          { error: 'Bad Request', errorCode: result.errorCode },
          { status: 400, headers: corsHeaders }
        );
      }

      return Response.json({ checkoutUrl: result.url }, { headers: corsHeaders });
    }

    // POST /api/subscriptions/upgrade - Upgrade subscription
    if (apiPath === '/subscriptions/upgrade' && method === 'POST') {
      const { userID }: UpgradeSubscriptionRequest = await request.json();

      if (!userID) {
        return Response.json(
          { error: 'Bad Request', message: 'userID is required' },
          { status: 400, headers: corsHeaders }
        );
      }

      const result = await subscriptionService.upgradeMembership(userID);
      return Response.json(result, { headers: corsHeaders });
    }

    // POST /api/subscriptions/cancel - Cancel subscription
    if (apiPath === '/subscriptions/cancel' && method === 'POST') {
      const { userID }: CancelSubscriptionRequest = await request.json();

      if (!userID) {
        return Response.json(
          { error: 'Bad Request', message: 'userID is required' },
          { status: 400, headers: corsHeaders }
        );
      }

      const result = await subscriptionService.cancelMembershipAtEndOfPeriodForUser(userID);
      return Response.json(result, { headers: corsHeaders });
    }

    // GET /api/subscriptions/receipts/{userID} - Get user receipts
    const receiptsMatch = apiPath.match(/^\/subscriptions\/receipts\/([^\/]+)$/);
    if (receiptsMatch && method === 'GET') {
      const userID = receiptsMatch[1];
      const receipts = await subscriptionService.getReceipts(userID);
      return Response.json({ receipts }, { headers: corsHeaders });
    }

    // POST /api/subscriptions/session-complete - Handle session completion
    if (apiPath === '/subscriptions/session-complete' && method === 'POST') {
      const { sessionID } = await request.json() as { sessionID: string };

      if (!sessionID) {
        return Response.json(
          { error: 'Bad Request', message: 'sessionID is required' },
          { status: 400, headers: corsHeaders }
        );
      }

      await subscriptionService.associateSessionIDWithSubscriptionID(sessionID);
      return Response.json({ message: 'Session associated successfully' }, { headers: corsHeaders });
    }

    // POST /api/subscriptions/webhook - Stripe webhook handler
    if (apiPath === '/subscriptions/webhook' && method === 'POST') {
      return await handleStripeWebhook(request, subscriptionService, corsHeaders, env);
    }

    return Response.json({ error: 'Not Found' }, { status: 404, headers: corsHeaders });

  } catch (error) {
    console.error('Subscription routes error:', error);

    // Handle specific error types
    if (error instanceof Error) {
      if (error.message.includes('not found') || error.message.includes('does not have')) {
        return Response.json(
          { error: 'Not Found', message: error.message },
          { status: 404, headers: corsHeaders }
        );
      }
      if (error.message.includes('already exists') || error.message.includes('already entitled')) {
        return Response.json(
          { error: 'Conflict', message: error.message },
          { status: 409, headers: corsHeaders }
        );
      }
      if (error.message.includes('not configured') || error.message.includes('required')) {
        return Response.json(
          { error: 'Bad Request', message: error.message },
          { status: 400, headers: corsHeaders }
        );
      }
    }

    return Response.json(
      { error: 'Internal Server Error', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500, headers: corsHeaders }
    );
  }
}

/**
 * Handle Stripe webhook events
 */
async function handleStripeWebhook(
  request: Request,
  subscriptionService: SubscriptionService,
  corsHeaders: Record<string, string>,
  env: Env
): Promise<Response> {
  try {
    // For webhook signature verification, you'd typically verify the signature here
    // const signature = request.headers.get('stripe-signature');
    // if (env.STRIPE_WEBHOOK_SECRET && signature) {
    //   // Verify webhook signature with Stripe
    // }

    const event: StripeWebhookEvent = await request.json();

    console.log(`Processing Stripe webhook: ${event.type}`);

    switch (event.type) {
      case 'checkout.session.completed':
        // Handle successful checkout session
        const session = event.data.object as any;
        if (session.id) {
          await subscriptionService.associateSessionIDWithSubscriptionID(session.id);
        }
        break;

      case 'charge.succeeded':
        // Handle successful charge
        const charge = event.data.object;
        await subscriptionService.updateSubscriptionAssociatedWithCharge(charge);
        break;

      case 'customer.subscription.deleted':
        // Handle subscription cancellation
        const subscription = event.data.object;
        if (subscription.id) {
          await subscriptionService.cancelMembershipImmediatelyBySubscription(subscription.id);
        }
        break;

      case 'invoice.payment_succeeded':
        // Handle successful invoice payment (renewal)
        const invoice = event.data.object;
        if (invoice.charge) {
          // Get charge details and update subscription
          console.log(`Invoice payment succeeded: ${invoice.id}`);
        }
        break;

      case 'invoice.payment_failed':
        // Handle failed invoice payment
        const failedInvoice = event.data.object;
        console.warn(`Invoice payment failed: ${failedInvoice.id}`);
        break;

      default:
        console.log(`Unhandled webhook event type: ${event.type}`);
    }

    return Response.json({ received: true }, { headers: corsHeaders });

  } catch (error) {
    console.error('Stripe webhook error:', error);
    return Response.json(
      { error: 'Webhook processing failed', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500, headers: corsHeaders }
    );
  }
}
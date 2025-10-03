/**
 * Subscription Service for Public API
 *
 * Handles Stripe-based subscription management using Cloudflare KV storage
 * and the existing UserInformationService pattern.
 */

import Stripe from 'stripe';
import {
  Plan,
  CheckoutErrorCode,
  CheckoutURLResponse,
  StripeSessionIDToUserIDAndPlan,
  UserSubscriptionData,
  UserIDToReceipts,
  ISubscriptionService,
  UpdateUserResponse,
  User
} from '@aglit-ai/types';
import { UserInformationService } from './user-information-service';

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

export class SubscriptionService implements ISubscriptionService {
  private stripe: Stripe;
  private subscriptionKv: KVNamespace;
  private userService: UserInformationService;
  private env: any; // Cloudflare Worker environment

  constructor(subscriptionKv: KVNamespace, stripeSecretKey: string, env?: any, userKv?: KVNamespace) {
    this.subscriptionKv = subscriptionKv;
    this.env = env;

    if (!stripeSecretKey) {
      throw new Error('Stripe secret key is required but not provided');
    }

    this.stripe = new Stripe(stripeSecretKey, {
      apiVersion: '2025-02-24.acacia',
      typescript: true,
    });
    // Use userKv if provided, otherwise fall back to subscriptionKv for backward compatibility
    this.userService = new UserInformationService(userKv || subscriptionKv);
  }

  async createMembershipCheckoutURL(userID: string, newPlan: Plan): Promise<CheckoutURLResponse> {
    if (newPlan !== 'Pro' && newPlan !== 'Business' && newPlan !== 'Enterprise') {
      return {
        errorCode: CheckoutErrorCode.INVALID_PLAN,
      };
    }

    // Get user information
    let user: User;
    try {
      const response = await this.userService.getUser(userID);
      user = response.user;
    } catch (error) {
      // User not found
      return {
        errorCode: CheckoutErrorCode.MISSING_EMAIL_ADDRESS,
      };
    }

    if (user.plan === newPlan) {
      return {
        errorCode: CheckoutErrorCode.ALREADY_ENTITLED,
      };
    }

    if (!user.email) {
      return {
        errorCode: CheckoutErrorCode.MISSING_EMAIL_ADDRESS,
      };
    }

    // Get environment variables (these are configured in wrangler.toml)
    const proPriceId = this.env?.STRIPE_PRO_PRICE_ID;
    const businessPriceId = this.env?.STRIPE_BUSINESS_PRICE_ID;
    const enterprisePriceId = this.env?.STRIPE_ENTERPRISE_PRICE_ID;
    const domainName = this.env?.DOMAIN_NAME || 'localhost:3000';

    // Determine price ID based on plan
    let priceId: string;
    switch (newPlan) {
      case 'Pro':
        priceId = proPriceId!;
        break;
      case 'Business':
        priceId = businessPriceId!;
        break;
      case 'Enterprise':
        priceId = enterprisePriceId!;
        break;
      default:
        throw new Error(`Invalid plan: ${newPlan}`);
    }

    if (!priceId) {
      throw new Error(`Price ID not configured for plan: ${newPlan}`);
    }

    // Check if this is an upgrade (user has existing subscription)
    const isUpgrade = user.plan && user.plan !== 'Free' && user.subscriptionID;

    let params: Stripe.Checkout.SessionCreateParams;

    if (isUpgrade) {
      // For upgrades, create a checkout session that updates the existing subscription
      params = {
        customer_email: user.email.trim(),
        success_url: `http://localhost:5173/subscription-success?stripeSessionID={CHECKOUT_SESSION_ID}&plan=${newPlan}&upgrade=true`,
        cancel_url: `http://localhost:5173/subscription-cancelled`,
        mode: 'subscription',
        subscription_data: {
          metadata: {
            upgrade_from: user.plan ?? 'Free',
            user_id: userID
          }
        },
        line_items: [
          {
            price: priceId,
            quantity: 1,
          },
        ],
        // Cancel the current subscription and create a new one
        allow_promotion_codes: true,
      };

      // If we have an existing customer, retrieve and use their customer ID
      try {
        const userSubscriptionData = await this.subscriptionKv.get(`user_subscription:${userID}`);
        if (userSubscriptionData) {
          const userSubscription: UserSubscriptionData = JSON.parse(userSubscriptionData);
          const existingSubscription = await this.stripe.subscriptions.retrieve(userSubscription.subscriptionID);
          if (existingSubscription.customer) {
            params.customer = existingSubscription.customer as string;
            delete params.customer_email; // Use customer instead of customer_email
          }
        }
      } catch (error) {
        console.warn('Could not retrieve existing customer, will create new one:', error);
      }
    } else {
      // For new subscriptions, use the original flow
      params = {
        customer_email: user.email.trim(),
        success_url: `http://localhost:5173/subscription-success?stripeSessionID={CHECKOUT_SESSION_ID}&plan=${newPlan}`,
        cancel_url: `http://localhost:5173/subscription-cancelled`,
        mode: 'subscription',
        line_items: [
          {
            price: priceId,
            quantity: 1,
          },
        ],
      };
    }

    const checkoutSession: Stripe.Checkout.Session =
      await this.stripe.checkout.sessions.create(params);

    console.log(
      `Creating Checkout Session ${checkoutSession.id} for Customer ${userID}`
    );

    if (!checkoutSession.url) {
      throw new Error(
        'Something went wrong when trying to collect a payment. No checkout URL was returned by Stripe.'
      );
    }
    if (!checkoutSession.id) {
      throw new Error(
        'Something went wrong when trying to collect a payment. No checkout ID was returned by Stripe.'
      );
    }

    const sessionIDToUserIDAndPlan: StripeSessionIDToUserIDAndPlan = {
      sessionID: checkoutSession.id,
      userID: userID,
      dateCreated: Date.now(),
      plan: newPlan,
    };

    // Store session mapping in KV
    await this.subscriptionKv.put(
      `stripe_session:${checkoutSession.id}`,
      JSON.stringify(sessionIDToUserIDAndPlan)
    );

    return {
      url: checkoutSession.url,
    };
  }

  async upgradeMembership(userID: string): Promise<UpdateUserResponse> {
    // Get user information
    const { user } = await this.userService.getUser(userID);

    if (!user.subscriptionID) {
      console.warn(`User ${userID} does not have a subscription to upgrade.`);
      throw new Error('User does not have a subscription to upgrade');
    }

    // Upgrade logic: Pro -> Business, Business -> Enterprise
    let targetPlan: Plan;
    let targetPriceId: string;

    if (user.plan === 'Pro') {
      targetPlan = 'Business';
      targetPriceId = this.env?.STRIPE_BUSINESS_PRICE_ID!;
    } else if (user.plan === 'Business') {
      targetPlan = 'Enterprise';
      targetPriceId = this.env?.STRIPE_ENTERPRISE_PRICE_ID!;
    } else {
      throw new Error(`Cannot upgrade from plan: ${user.plan}`);
    }

    if (!targetPriceId) {
      throw new Error(`Price ID not configured for target plan: ${targetPlan}`);
    }

    const userSubscriptionData = await this.subscriptionKv.get(`user_subscription:${userID}`);
    if (!userSubscriptionData) {
      throw new Error(`User subscription for ${userID} not found.`);
    }

    const userSubscription: UserSubscriptionData = JSON.parse(userSubscriptionData);

    const subscription = await this.stripe.subscriptions.retrieve(
      userSubscription.subscriptionID
    );

    await this.stripe.subscriptions.update(
      userSubscription.subscriptionID,
      {
        cancel_at_period_end: false,
        proration_behavior: 'always_invoice',
        items: [
          {
            id: subscription.items.data[0].id,
            price: targetPriceId,
          },
        ],
      }
    );

    userSubscription.plan = targetPlan;
    await this.subscriptionKv.put(
      `user_subscription:${userID}`,
      JSON.stringify(userSubscription)
    );

    return await this.userService.updateUser(userID, {
      plan: targetPlan,
      subscriptionID: user.subscriptionID,
      planExpirationDate: user.planExpirationDate,
      isAutomaticRenewalDisabled: user.isAutomaticRenewalDisabled
    });
  }

  async associateSessionIDWithSubscriptionID(sessionID: string): Promise<void> {
    const sessionMappingData = await this.subscriptionKv.get(`stripe_session:${sessionID}`);
    if (!sessionMappingData) {
      throw new Error('Session ID was not found in the database.');
    }

    const sessionMapping: StripeSessionIDToUserIDAndPlan = JSON.parse(sessionMappingData);

    const session = await this.stripe.checkout.sessions.retrieve(sessionID, {
      expand: ['subscription']
    });
    const userID = sessionMapping.userID;
    console.log(
      `Associating user ID ${userID} with Stripe session ID ${sessionID}`
    );

    const plan = sessionMapping.plan;
    const subscriptionID = session.subscription;
    if (!subscriptionID) {
      throw new Error('Session does not have an associated subscription.');
    }

    // Extract the subscription ID string from the subscription object
    const subscriptionIdString = typeof subscriptionID === 'string' ? subscriptionID : subscriptionID.id;

    // Check if this is an upgrade by looking at the subscription metadata
    const subscription = session.subscription as Stripe.Subscription;
    const isUpgrade = subscription.metadata?.upgrade_from && subscription.metadata?.user_id === userID;

    if (isUpgrade) {
      console.log(`Processing upgrade for user ${userID} from ${subscription.metadata.upgrade_from} to ${plan}`);

      // Get the old subscription data before we update it
      const oldUserSubscriptionData = await this.subscriptionKv.get(`user_subscription:${userID}`);
      if (oldUserSubscriptionData) {
        const oldUserSubscription: UserSubscriptionData = JSON.parse(oldUserSubscriptionData);

        try {
          // Cancel the old subscription
          await this.stripe.subscriptions.cancel(oldUserSubscription.subscriptionID);
          console.log(`Cancelled old subscription ${oldUserSubscription.subscriptionID} for user ${userID}`);
        } catch (error) {
          console.warn(`Failed to cancel old subscription ${oldUserSubscription.subscriptionID}:`, error);
          // Continue anyway, the new subscription is more important
        }
      }
    }

    const userSubscription: UserSubscriptionData = {
      subscriptionID: subscriptionIdString,
      userID: userID,
      plan: plan,
    };

    await this.subscriptionKv.put(
      `user_subscription:${userID}`,
      JSON.stringify(userSubscription)
    );

    // Also store subscription mapping for future lookups
    await this.subscriptionKv.put(
      `stripe_subscription:${subscriptionIdString}`,
      JSON.stringify(userSubscription)
    );

    await this.updateSubscription(subscriptionIdString, userID, plan);
  }

  private async updateSubscription(
    subscriptionID: string,
    userID: string,
    plan: Plan
  ): Promise<void> {
    const subscription = await this.stripe.subscriptions.retrieve(subscriptionID);
    const isAutomaticRenewalDisabled = subscription.cancel_at_period_end;
    const expirationDateInEpochMS = subscription.current_period_end * 1000; // Stripe stores it in epoch seconds.

    await this.userService.updateUser(userID, {
      plan: plan,
      subscriptionID,
      planExpirationDate: expirationDateInEpochMS,
      isAutomaticRenewalDisabled
    });
  }

  async updateSubscriptionAssociatedWithCharge(charge: Stripe.Charge): Promise<void> {
    const invoiceID = charge.invoice;
    if (!invoiceID) {
      throw new Error(`Received empty invoice for ${JSON.stringify(charge)}`);
    }

    const invoice = await this.stripe.invoices.retrieve(invoiceID as string);
    const subscriptionID = invoice.subscription;
    if (!subscriptionID) {
      throw new Error(`Invoice ${invoice.id} returned unexpected data.`);
    }

    const subscriptionMappingData = await this.subscriptionKv.get(`stripe_subscription:${subscriptionID}`);
    if (!subscriptionMappingData) {
      throw new Error(`Subscription of ${subscriptionID} not found.`);
    }

    const subscriptionMapping: UserSubscriptionData = JSON.parse(subscriptionMappingData);
    const { userID, plan } = subscriptionMapping;
    console.log(
      `Associating user ID ${userID} derived from invoice ID ${invoiceID} with subscription ID ${subscriptionID}`
    );

    await this.updateSubscription(subscriptionID as string, userID, plan);

    if (charge.receipt_url) {
      const receiptRecord: UserIDToReceipts = {
        userID,
        creationTime: charge.created,
        receiptURL: charge.receipt_url,
        invoiceID: invoiceID as string,
      };

      // Store receipt in KV using composite key
      const receiptKey = `receipt:${userID}:${charge.created}:${invoiceID}`;
      await this.subscriptionKv.put(receiptKey, JSON.stringify(receiptRecord));
    } else {
      console.warn('Stripe didn\'t provide a receipt');
    }
  }

  async cancelMembershipAtEndOfPeriodForUser(userID: string): Promise<UpdateUserResponse> {
    const { user } = await this.userService.getUser(userID);

    if (!user.subscriptionID) {
      console.warn(`User ${userID} does not have a subscription.`);
      throw new Error('User does not have a subscription');
    }
    if (!user.planExpirationDate) {
      console.warn(`User ${userID} does not have a plan expiration date.`);
      throw new Error('User does not have a plan expiration date');
    }

    console.log(
      `Cancelling membership at end of the month for User ${userID} and Subscription ${user.subscriptionID}`
    );

    await this.stripe.subscriptions.update(user.subscriptionID, {
      cancel_at_period_end: true,
    });

    return await this.userService.updateUser(userID, {
      plan: user.plan, // Keep current plan but mark as cancelled
      subscriptionID: user.subscriptionID,
      planExpirationDate: user.planExpirationDate,
      isAutomaticRenewalDisabled: true // Set automatic renewal disabled
    });
  }

  async getReceipts(userID: string): Promise<UserIDToReceipts[]> {
    // Query receipts using KV list with prefix
    const list = await this.subscriptionKv.list({ prefix: `receipt:${userID}:` });
    const receipts: UserIDToReceipts[] = [];

    for (const key of list.keys) {
      const receiptData = await this.subscriptionKv.get(key.name);
      if (receiptData) {
        receipts.push(JSON.parse(receiptData) as UserIDToReceipts);
      }
    }

    // Sort by creation time (newest first)
    return receipts.sort((a, b) => b.creationTime - a.creationTime);
  }

  async cancelMembershipImmediatelyBySubscription(subscriptionID: string): Promise<void> {
    const subscriptionMappingData = await this.subscriptionKv.get(`stripe_subscription:${subscriptionID}`);
    if (!subscriptionMappingData) {
      throw new Error(`Subscription of ${subscriptionID} not found.`);
    }

    const subscriptionMapping: UserSubscriptionData = JSON.parse(subscriptionMappingData);

    console.log(
      `Cancelling membership immediately for User ${subscriptionMapping.userID} and Subscription ${subscriptionID}`
    );

    await this.userService.updateUser(subscriptionMapping.userID, {
      plan: 'Free', // Downgrade to Free
      subscriptionID: undefined, // Clear subscription ID
      planExpirationDate: undefined, // Clear expiration
      isAutomaticRenewalDisabled: true // Set automatic renewal disabled
    });
  }
}

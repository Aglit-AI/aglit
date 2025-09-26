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
  SubscriptionIDToUserID,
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
  private kv: KVNamespace;
  private userService: UserInformationService;
  private env: any; // Cloudflare Worker environment

  constructor(kv: KVNamespace, stripeSecretKey: string, env?: any) {
    this.kv = kv;
    this.env = env;
    this.stripe = new Stripe(stripeSecretKey, {
      apiVersion: '2025-02-24.acacia',
      typescript: true,
    });
    this.userService = new UserInformationService(kv);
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

    if (user.membershipPlan === newPlan) {
      return {
        errorCode: CheckoutErrorCode.ALREADY_ENTITLED,
      };
    } else if (user.membershipPlan && user.membershipPlan !== 'Free') {
      console.warn('Use the upgrade membership mutation instead.');
      return {
        errorCode: CheckoutErrorCode.INVALID_UPGRADE,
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

    const params: Stripe.Checkout.SessionCreateParams = {
      customer_email: user.email.trim(),
      success_url: `https://${domainName}/subscriptions?stripeSessionID={CHECKOUT_SESSION_ID}`,
      cancel_url: `https://${domainName}/subscriptions`,
      mode: 'subscription',
      line_items: [
        {
          price: priceId,
          quantity: 1,
        },
      ],
    };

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
    await this.kv.put(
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

    if (user.membershipPlan === 'Pro') {
      targetPlan = 'Business';
      targetPriceId = this.env?.STRIPE_BUSINESS_PRICE_ID!;
    } else if (user.membershipPlan === 'Business') {
      targetPlan = 'Enterprise';
      targetPriceId = this.env?.STRIPE_ENTERPRISE_PRICE_ID!;
    } else {
      throw new Error(`Cannot upgrade from plan: ${user.membershipPlan}`);
    }

    if (!targetPriceId) {
      throw new Error(`Price ID not configured for target plan: ${targetPlan}`);
    }

    const subscriptionMappingData = await this.kv.get(`stripe_subscription:${user.subscriptionID}`);
    if (!subscriptionMappingData) {
      throw new Error(`Subscription of ${user.subscriptionID} not found.`);
    }

    const subscriptionMapping: SubscriptionIDToUserID = JSON.parse(subscriptionMappingData);

    const subscription = await this.stripe.subscriptions.retrieve(
      subscriptionMapping.subscriptionID
    );

    await this.stripe.subscriptions.update(
      subscriptionMapping.subscriptionID,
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

    subscriptionMapping.plan = targetPlan;
    await this.kv.put(
      `stripe_subscription:${user.subscriptionID}`,
      JSON.stringify(subscriptionMapping)
    );

    return await this.userService.updateUser(userID, {
      membershipPlan: targetPlan,
      subscriptionID: user.subscriptionID,
      planExpirationDate: user.planExpirationDate,
      isAutomaticRenewalDisabled: user.isAutomaticRenewalDisabled
    });
  }

  async associateSessionIDWithSubscriptionID(sessionID: string): Promise<void> {
    const sessionMappingData = await this.kv.get(`stripe_session:${sessionID}`);
    if (!sessionMappingData) {
      throw new Error('Session ID was not found in the database.');
    }

    const sessionMapping: StripeSessionIDToUserIDAndPlan = JSON.parse(sessionMappingData);

    const session = await this.stripe.checkout.sessions.retrieve(sessionID);
    const userID = sessionMapping.userID;
    console.log(
      `Associating user ID ${userID} with Stripe session ID ${sessionID}`
    );

    const plan = sessionMapping.plan;
    const subscriptionID = session.subscription;
    if (!subscriptionID) {
      throw new Error('Session does not have an associated subscription.');
    }

    const subscriptionToUserID: SubscriptionIDToUserID = {
      subscriptionID: subscriptionID as string,
      userID: userID,
      plan: plan,
    };

    await this.kv.put(
      `stripe_subscription:${subscriptionID}`,
      JSON.stringify(subscriptionToUserID)
    );

    await this.updateSubscription(subscriptionID as string, userID, plan);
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
      membershipPlan: plan,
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

    const subscriptionMappingData = await this.kv.get(`stripe_subscription:${subscriptionID}`);
    if (!subscriptionMappingData) {
      throw new Error(`Subscription of ${subscriptionID} not found.`);
    }

    const subscriptionMapping: SubscriptionIDToUserID = JSON.parse(subscriptionMappingData);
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
      await this.kv.put(receiptKey, JSON.stringify(receiptRecord));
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
      membershipPlan: user.membershipPlan, // Keep current plan but mark as cancelled
      subscriptionID: user.subscriptionID,
      planExpirationDate: user.planExpirationDate,
      isAutomaticRenewalDisabled: true // Set automatic renewal disabled
    });
  }

  async getReceipts(userID: string): Promise<UserIDToReceipts[]> {
    // Query receipts using KV list with prefix
    const list = await this.kv.list({ prefix: `receipt:${userID}:` });
    const receipts: UserIDToReceipts[] = [];

    for (const key of list.keys) {
      const receiptData = await this.kv.get(key.name);
      if (receiptData) {
        receipts.push(JSON.parse(receiptData) as UserIDToReceipts);
      }
    }

    // Sort by creation time (newest first)
    return receipts.sort((a, b) => b.creationTime - a.creationTime);
  }

  async cancelMembershipImmediatelyBySubscription(subscriptionID: string): Promise<void> {
    const subscriptionMappingData = await this.kv.get(`stripe_subscription:${subscriptionID}`);
    if (!subscriptionMappingData) {
      throw new Error(`Subscription of ${subscriptionID} not found.`);
    }

    const subscriptionMapping: SubscriptionIDToUserID = JSON.parse(subscriptionMappingData);

    console.log(
      `Cancelling membership immediately for User ${subscriptionMapping.userID} and Subscription ${subscriptionID}`
    );

    await this.userService.updateUser(subscriptionMapping.userID, {
      membershipPlan: 'Free', // Downgrade to Free
      subscriptionID: undefined, // Clear subscription ID
      planExpirationDate: undefined, // Clear expiration
      isAutomaticRenewalDisabled: true // Set automatic renewal disabled
    });
  }
}
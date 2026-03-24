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
  User,
  EnterpriseSeatRecord,
} from '@aglit-ai/types';
import { UserInformationService } from './user-information-service';

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

export class SubscriptionService implements ISubscriptionService {
  private stripe: Stripe;
  private subscriptionKv: KVNamespace;
  private userService: UserInformationService;
  private env: any; // Cloudflare Worker environment
  private enterpriseSeatKv?: KVNamespace;
  private static readonly ENTERPRISE_SEAT_KEY_PREFIX = 'enterprise_seats:';
  private static readonly ANONYMOUS_SESSION_USER_ID_PREFIX = 'pending_checkout:';

  constructor(
    subscriptionKv: KVNamespace,
    stripeSecretKey: string,
    env?: any,
    userKv?: KVNamespace,
    enterpriseSeatKv?: KVNamespace,
    emailToUserIdKv?: KVNamespace
  ) {
    this.subscriptionKv = subscriptionKv;
    this.env = env;
    this.enterpriseSeatKv = enterpriseSeatKv;

    if (!stripeSecretKey) {
      throw new Error('Stripe secret key is required but not provided');
    }

    this.stripe = new Stripe(stripeSecretKey, {
      apiVersion: '2025-02-24.acacia',
      typescript: true,
    });
    // Use userKv if provided, otherwise fall back to subscriptionKv for backward compatibility
    // Pass emailToUserIdKv for dedicated email->userId lookups
    this.userService = new UserInformationService(userKv || subscriptionKv, emailToUserIdKv);
  }

  private static getSeatKey(domain: string): string {
    return `${SubscriptionService.ENTERPRISE_SEAT_KEY_PREFIX}${domain}`;
  }

  private static extractEmailDomain(email?: string | null): string | null {
    if (!email) return null;
    const atIndex = email.indexOf('@');
    if (atIndex === -1 || atIndex === email.length - 1) {
      return null;
    }
    return email.slice(atIndex + 1).toLowerCase();
  }

  private static normalizeCheckoutEmail(email?: string | null): string | null {
    if (typeof email !== 'string') {
      return null;
    }
    const normalized = email.trim().toLowerCase();
    return normalized.length > 0 ? normalized : null;
  }

  private static deriveCheckoutNames(email: string): { firstName: string; lastName: string } {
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
  }

  private getPriceIdForPlan(newPlan: Plan): string {
    const proPriceId = this.env?.STRIPE_PRO_PRICE_ID;
    const businessPriceId = this.env?.STRIPE_BUSINESS_PRICE_ID;
    const enterprisePriceId = this.env?.STRIPE_ENTERPRISE_PRICE_ID;
    const enterpriseProPriceId = this.env?.STRIPE_ENTERPRISE_PRO_PRICE_ID || enterprisePriceId;

    let priceId: string;
    switch (newPlan) {
      case 'Pro':
        priceId = proPriceId!;
        break;
      case 'Business':
        priceId = businessPriceId!;
        break;
      case 'EnterpriseBasic':
        priceId = enterprisePriceId!;
        break;
      case 'EnterprisePro':
        priceId = enterpriseProPriceId!;
        break;
      default:
        throw new Error(`Invalid plan: ${newPlan}`);
    }

    if (!priceId) {
      throw new Error(`Price ID not configured for plan: ${newPlan}`);
    }
    return priceId;
  }

  private async storeSessionMapping(
    session: Stripe.Checkout.Session,
    mapping: Omit<StripeSessionIDToUserIDAndPlan, 'sessionID' | 'dateCreated'>
  ) {
    if (!session.id) {
      throw new Error(
        'Something went wrong when trying to collect a payment. No checkout ID was returned by Stripe.'
      );
    }
    const sessionIDToUserIDAndPlan: StripeSessionIDToUserIDAndPlan = {
      sessionID: session.id,
      dateCreated: Date.now(),
      ...mapping,
    };

    await this.subscriptionKv.put(
      `stripe_session:${session.id}`,
      JSON.stringify(sessionIDToUserIDAndPlan)
    );
  }

  private async getEnterpriseSeatRecord(domain: string): Promise<EnterpriseSeatRecord | null> {
    if (!this.enterpriseSeatKv) {
      return null;
    }

    try {
      const result = await this.enterpriseSeatKv.get(SubscriptionService.getSeatKey(domain));
      if (!result) {
        return null;
      }
      return JSON.parse(result) as EnterpriseSeatRecord;
    } catch (error) {
      console.warn(`[EnterpriseSeats] Failed to load seat record for ${domain}:`, error);
      return null;
    }
  }

  private async saveEnterpriseSeatRecord(record: EnterpriseSeatRecord) {
    if (!this.enterpriseSeatKv) {
      return;
    }

    try {
      await this.enterpriseSeatKv.put(
        SubscriptionService.getSeatKey(record.domain),
        JSON.stringify(record)
      );
    } catch (error) {
      console.error(`[EnterpriseSeats] Failed to persist seat record for ${record.domain}:`, error);
    }
  }

  private async applyEnterpriseSeatTopUp(user: User, additionalSeats: number): Promise<void> {
    if (!this.enterpriseSeatKv || !user.email || additionalSeats <= 0) {
      return;
    }

    const domain = SubscriptionService.extractEmailDomain(user.email);
    if (!domain) {
      console.warn(
        '[EnterpriseSeats] Skipping seat top-up, unable to extract email domain for',
        user.email
      );
      return;
    }

    const nowIso = new Date().toISOString();
    const existingRecord = await this.getEnterpriseSeatRecord(domain);
    const totalSeats = Math.max(0, (existingRecord?.totalSeats ?? 0) + additionalSeats);
    const usedSeats = existingRecord?.usedSeats ?? 0;

    const updatedRecord: EnterpriseSeatRecord = {
      domain,
      totalSeats,
      usedSeats,
      updatedAt: nowIso,
      lastSeatChangeAt: nowIso,
      notes:
        existingRecord?.notes ?? 'Seat allocation updated via Stripe EnterpriseBasic seat top-up',
    };

    await this.saveEnterpriseSeatRecord(updatedRecord);
  }

  async createMembershipCheckoutURL(
    userID: string,
    newPlan: Plan,
    options?: { seatQuantity?: number; seatAction?: 'addSeats' }
  ): Promise<CheckoutURLResponse> {
    if (
      newPlan !== 'Pro' &&
      newPlan !== 'Business' &&
      newPlan !== 'EnterpriseBasic' &&
      newPlan !== 'EnterprisePro'
    ) {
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

    const normalizedSeatQuantity =
      typeof options?.seatQuantity === 'number' && Number.isFinite(options.seatQuantity)
        ? Math.max(1, Math.floor(options.seatQuantity))
        : undefined;
    const seatAction = options?.seatAction === 'addSeats' ? 'addSeats' : 'standard';
    const isEnterpriseTierPlan = (plan: Plan | undefined): boolean =>
      plan === 'EnterpriseBasic' || plan === 'EnterprisePro';
    const isSeatTopUp =
      seatAction === 'addSeats' &&
      isEnterpriseTierPlan(newPlan) &&
      normalizedSeatQuantity !== undefined &&
      isEnterpriseTierPlan(user.plan);

    if (user.plan === newPlan && !isSeatTopUp) {
      return {
        errorCode: CheckoutErrorCode.ALREADY_ENTITLED,
      };
    }

    if (!user.email) {
      return {
        errorCode: CheckoutErrorCode.MISSING_EMAIL_ADDRESS,
      };
    }

    const priceId = this.getPriceIdForPlan(newPlan);

    // Check if this is an upgrade (user has existing subscription)
    const isUpgrade = user.plan && user.plan !== 'Free' && user.subscriptionID;

    let params: Stripe.Checkout.SessionCreateParams;
    let seatWarning: string | undefined;

    if (isSeatTopUp) {
      if (!user.subscriptionID) {
        throw new Error('EnterpriseBasic seat top-up requested but subscription ID is missing.');
      }

      // Retrieve current subscription to determine existing quantity
      const existingSubscription = await this.stripe.subscriptions.retrieve(user.subscriptionID);
      const customerId =
        typeof existingSubscription.customer === 'string'
          ? existingSubscription.customer
          : existingSubscription.customer?.id;
      if (!customerId) {
        throw new Error('Unable to resolve Stripe customer for EnterpriseBasic seat top-up.');
      }
      const currentQuantity =
        existingSubscription.items.data[0]?.quantity &&
        existingSubscription.items.data[0].quantity > 0
          ? existingSubscription.items.data[0].quantity
          : 1;
      const targetQuantity = currentQuantity + (normalizedSeatQuantity ?? 0);

      params = {
        customer: customerId,
        success_url: `http://localhost:5173/subscription-success?stripeSessionID={CHECKOUT_SESSION_ID}&plan=${newPlan}&seatTopUp=true`,
        cancel_url: `http://localhost:5173/subscription-cancelled`,
        mode: 'subscription',
        subscription_data: {
          metadata: {
            upgrade_from: user.plan ?? 'EnterpriseBasic',
            user_id: userID,
            seat_action: 'addSeats',
            seat_quantity: String(normalizedSeatQuantity ?? 0),
            previous_quantity: String(currentQuantity),
            target_quantity: String(targetQuantity),
          },
        },
        line_items: [
          {
            price: priceId,
            quantity: targetQuantity,
          },
        ],
        allow_promotion_codes: true,
      };
    } else if (isUpgrade) {
      // For upgrades, create a checkout session that updates the existing subscription
      params = {
        customer_email: user.email.trim(),
        success_url: `http://localhost:5173/subscription-success?stripeSessionID={CHECKOUT_SESSION_ID}&plan=${newPlan}&upgrade=true`,
        cancel_url: `http://localhost:5173/subscription-cancelled`,
        mode: 'subscription',
        subscription_data: {
          metadata: {
            upgrade_from: user.plan ?? 'Free',
            user_id: userID,
          },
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
          const existingSubscription = await this.stripe.subscriptions.retrieve(
            userSubscription.subscriptionID
          );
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

    console.log(`Creating Checkout Session ${checkoutSession.id} for Customer ${userID}`);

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
    await this.storeSessionMapping(checkoutSession, {
      userID,
      plan: newPlan,
      seatQuantity: normalizedSeatQuantity,
      seatAction,
    });

    return {
      url: checkoutSession.url,
      seatWarning,
    };
  }

  async createAnonymousMembershipCheckoutURL(
    newPlan: Plan,
    options?: { seatQuantity?: number; seatAction?: 'addSeats' }
  ): Promise<CheckoutURLResponse> {
    if (
      newPlan !== 'Pro' &&
      newPlan !== 'Business' &&
      newPlan !== 'EnterpriseBasic' &&
      newPlan !== 'EnterprisePro'
    ) {
      return {
        errorCode: CheckoutErrorCode.INVALID_PLAN,
      };
    }

    const seatAction = options?.seatAction === 'addSeats' ? 'addSeats' : 'standard';
    if (seatAction === 'addSeats') {
      return {
        errorCode: CheckoutErrorCode.INVALID_UPGRADE,
      };
    }

    const priceId = this.getPriceIdForPlan(newPlan);
    const params: Stripe.Checkout.SessionCreateParams = {
      success_url: `http://localhost:5173/subscription-success?stripeSessionID={CHECKOUT_SESSION_ID}&plan=${newPlan}`,
      cancel_url: `http://localhost:5173/subscription-cancelled`,
      mode: 'subscription',
      line_items: [
        {
          price: priceId,
          quantity: 1,
        },
      ],
      allow_promotion_codes: true,
    };

    const checkoutSession = await this.stripe.checkout.sessions.create(params);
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

    await this.storeSessionMapping(checkoutSession, {
      userID: `${SubscriptionService.ANONYMOUS_SESSION_USER_ID_PREFIX}${checkoutSession.id}`,
      plan: newPlan,
      seatAction,
    });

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

    // Upgrade logic: Pro -> Business, Business -> EnterpriseBasic
    // and EnterpriseBasic -> EnterprisePro
    let targetPlan: Plan;
    let targetPriceId: string;

    if (user.plan === 'Pro') {
      targetPlan = 'Business';
      targetPriceId = this.env?.STRIPE_BUSINESS_PRICE_ID!;
    } else if (user.plan === 'Business') {
      targetPlan = 'EnterpriseBasic';
      targetPriceId = this.env?.STRIPE_ENTERPRISE_PRICE_ID!;
    } else if (user.plan === 'EnterpriseBasic') {
      targetPlan = 'EnterprisePro';
      targetPriceId = this.env?.STRIPE_ENTERPRISE_PRO_PRICE_ID || this.env?.STRIPE_ENTERPRISE_PRICE_ID!;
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

    const subscription = await this.stripe.subscriptions.retrieve(userSubscription.subscriptionID);

    await this.stripe.subscriptions.update(userSubscription.subscriptionID, {
      cancel_at_period_end: false,
      proration_behavior: 'always_invoice',
      items: [
        {
          id: subscription.items.data[0].id,
          price: targetPriceId,
        },
      ],
    });

    userSubscription.plan = targetPlan;
    await this.subscriptionKv.put(`user_subscription:${userID}`, JSON.stringify(userSubscription));

    return await this.userService.updateUser(userID, {
      plan: targetPlan,
      subscriptionID: user.subscriptionID,
      planExpirationDate: user.planExpirationDate,
      isAutomaticRenewalDisabled: user.isAutomaticRenewalDisabled,
    });
  }

  async associateSessionIDWithSubscriptionID(sessionID: string): Promise<void> {
    const sessionMappingData = await this.subscriptionKv.get(`stripe_session:${sessionID}`);
    if (!sessionMappingData) {
      throw new Error('Session ID was not found in the database.');
    }

    const sessionMapping: StripeSessionIDToUserIDAndPlan = JSON.parse(sessionMappingData);

    const session = await this.stripe.checkout.sessions.retrieve(sessionID, {
      expand: ['subscription'],
    });
    let userID = sessionMapping.userID;
    if (
      !userID ||
      userID.startsWith(SubscriptionService.ANONYMOUS_SESSION_USER_ID_PREFIX)
    ) {
      const checkoutEmail = SubscriptionService.normalizeCheckoutEmail(
        session.customer_details?.email ?? session.customer_email ?? null
      );
      if (!checkoutEmail) {
        throw new Error(
          `Unable to resolve checkout email for anonymous session ${sessionID}.`
        );
      }

      let user = await this.userService.getUserByEmail(checkoutEmail);
      if (!user) {
        const names = SubscriptionService.deriveCheckoutNames(checkoutEmail);
        const createResult = await this.userService.createUser(
          {
            email: checkoutEmail,
            firstName: names.firstName,
            lastName: names.lastName,
            provider: 'google',
          },
          'google',
          `checkout_${crypto.randomUUID()}`
        );
        user = createResult.user;
      }
      userID = user.id;
    }
    console.log(`Associating user ID ${userID} with Stripe session ID ${sessionID}`);

    const plan = sessionMapping.plan;
    const subscriptionID = session.subscription;
    if (!subscriptionID) {
      throw new Error('Session does not have an associated subscription.');
    }

    // Extract the subscription ID string from the subscription object
    const subscriptionIdString =
      typeof subscriptionID === 'string' ? subscriptionID : subscriptionID.id;

    // Check if this is an upgrade by looking at the subscription metadata
    const subscription = session.subscription as Stripe.Subscription;
    const isUpgrade =
      subscription.metadata?.upgrade_from && subscription.metadata?.user_id === userID;

    if (isUpgrade) {
      console.log(
        `Processing upgrade for user ${userID} from ${subscription.metadata.upgrade_from} to ${plan}`
      );

      // Get the old subscription data before we update it
      const oldUserSubscriptionData = await this.subscriptionKv.get(`user_subscription:${userID}`);
      if (oldUserSubscriptionData) {
        const oldUserSubscription: UserSubscriptionData = JSON.parse(oldUserSubscriptionData);

        try {
          // Cancel the old subscription
          await this.stripe.subscriptions.cancel(oldUserSubscription.subscriptionID);
          console.log(
            `Cancelled old subscription ${oldUserSubscription.subscriptionID} for user ${userID}`
          );
        } catch (error) {
          console.warn(
            `Failed to cancel old subscription ${oldUserSubscription.subscriptionID}:`,
            error
          );
          // Continue anyway, the new subscription is more important
        }
      }
    }

    const userSubscription: UserSubscriptionData = {
      subscriptionID: subscriptionIdString,
      userID: userID,
      plan: plan,
    };

    await this.subscriptionKv.put(`user_subscription:${userID}`, JSON.stringify(userSubscription));

    // Also store subscription mapping for future lookups
    await this.subscriptionKv.put(
      `stripe_subscription:${subscriptionIdString}`,
      JSON.stringify(userSubscription)
    );

    await this.updateSubscription(subscriptionIdString, userID, plan);

    if (sessionMapping.seatAction === 'addSeats' && sessionMapping.seatQuantity) {
      try {
        const { user } = await this.userService.getUser(userID);
        await this.applyEnterpriseSeatTopUp(user, sessionMapping.seatQuantity);
        console.log(
          `[EnterpriseSeats] Applied seat top-up of ${sessionMapping.seatQuantity} seat(s) for domain associated with ${user.email}`
        );
      } catch (error) {
        console.error(`[EnterpriseSeats] Failed to apply seat top-up for user ${userID}:`, error);
      }
    }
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
      isAutomaticRenewalDisabled,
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

    const subscriptionMappingData = await this.subscriptionKv.get(
      `stripe_subscription:${subscriptionID}`
    );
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
      console.warn("Stripe didn't provide a receipt");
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
      isAutomaticRenewalDisabled: true, // Set automatic renewal disabled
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
    const subscriptionMappingData = await this.subscriptionKv.get(
      `stripe_subscription:${subscriptionID}`
    );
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
      isAutomaticRenewalDisabled: true, // Set automatic renewal disabled
    });
  }
}

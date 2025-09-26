import { inject, injectable } from 'tsyringe';
import Stripe from 'stripe';
import {
  Plan,
  CheckoutErrorCode,
  CustomerErrorCode,
  CheckoutURLResponse,
  StripeSessionIDToUserIDAndPlan,
  SubscriptionIDToUserID,
  UserIDToReceipts,
  ISubscriptionService,
  UpdateUserResponse
} from '@aglit-ai/types';
import { StorageInterface } from '../core/storage-interface';
import { UserInformationService } from '../user/user-information-service';

@injectable()
export class SubscriptionService implements ISubscriptionService {
  private stripe: Stripe;

  constructor(
    @inject('StorageInterface') private storage: StorageInterface,
    @inject('UserInformationService') private userService: UserInformationService
  ) {
    this.stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
      apiVersion: '2025-02-24.acacia',
      typescript: true,
    });
  }

  async createMembershipCheckoutURL(userID: string, newPlan: Plan, userObj?: any): Promise<CheckoutURLResponse> {
    if (newPlan !== Plan.Pro && newPlan !== Plan.Business && newPlan !== Plan.Enterprise) {
      return {
        errorCode: CheckoutErrorCode.INVALID_PLAN,
      };
    }

    // Get user information
    let user;
    if (userObj) {
      // Use the passed user object (from OAuth)
      console.log('✅ [SubscriptionService] Using OAuth user object:', JSON.stringify(userObj, null, 2));
      user = userObj;
    } else {
      // Fall back to storage lookup
      console.log('🔍 [SubscriptionService] No user object provided, falling back to storage lookup for userID:', userID);
      try {
        const response = await this.userService.getUser(userID);
        user = response.user;
        console.log('✅ [SubscriptionService] Retrieved user from storage:', JSON.stringify(user, null, 2));
      } catch (error) {
        console.error('❌ [SubscriptionService] User not found in storage:', error);
        // User not found
        return {
          errorCode: CheckoutErrorCode.MISSING_EMAIL_ADDRESS,
        };
      }
    }

    if (user.membershipPlan === newPlan) {
      return {
        errorCode: CheckoutErrorCode.ALREADY_ENTITLED,
      };
    }

    console.log('🔍 [SubscriptionService] Checking user email. User object email:', user.email);
    if (!user.email) {
      console.error('❌ [SubscriptionService] User email is missing or empty:', user.email);
      return {
        errorCode: CheckoutErrorCode.MISSING_EMAIL_ADDRESS,
      };
    }
    console.log('✅ [SubscriptionService] User email verified:', user.email);

    // Determine price ID based on plan
    let priceId: string | undefined;
    if (newPlan === Plan.Pro) {
      priceId = process.env.STRIPE_PRO_PRICE_ID;
    } else if (newPlan === Plan.Business) {
      priceId = process.env.STRIPE_BUSINESS_PRICE_ID;
    } else if (newPlan === Plan.Enterprise) {
      priceId = process.env.STRIPE_ENTERPRISE_PRICE_ID;
    }

    if (!priceId) {
      throw new Error(`Price ID not configured for plan: ${newPlan}`);
    }

    const params: Stripe.Checkout.SessionCreateParams = {
      customer_email: user.email.trim(),
      success_url: `https://${
        process.env.DOMAIN_NAME || 'localhost:3000'
      }/subscriptions?stripeSessionID={CHECKOUT_SESSION_ID}`,
      cancel_url: `https://${
        process.env.DOMAIN_NAME || 'localhost:3000'
      }/subscriptions`,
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

    await this.storage.put(
      'stripe-sessions',
      checkoutSession.id,
      sessionIDToUserIDAndPlan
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

    if (user.membershipPlan !== Plan.Business) {
      throw new Error('Only Business users can upgrade to Enterprise');
    }

    const subscriptionMapping = await this.storage.get<SubscriptionIDToUserID>(
      'stripe-subscriptions',
      user.subscriptionID
    );

    if (!subscriptionMapping) {
      throw new Error(
        `Subscription of ${user.subscriptionID} not found.`
      );
    }

    const subscription = await this.stripe.subscriptions.retrieve(
      subscriptionMapping.subscriptionID
    );

    const ultimatePriceId = process.env.STRIPE_ULTIMATE_PRICE_ID;
    if (!ultimatePriceId) {
      throw new Error('Ultimate price ID not configured');
    }

    await this.stripe.subscriptions.update(
      subscriptionMapping.subscriptionID,
      {
        cancel_at_period_end: false,
        proration_behavior: 'always_invoice',
        items: [
          {
            id: subscription.items.data[0].id,
            price: ultimatePriceId,
          },
        ],
      }
    );

    subscriptionMapping.plan = Plan.Enterprise;
    await this.storage.put(
      'stripe-subscriptions',
      user.subscriptionID,
      subscriptionMapping
    );

    return await this.userService.updateSubscriptionInfo(
      userID,
      Plan.Enterprise,
      user.subscriptionID,
      user.planExpirationDate,
      user.isAutomaticRenewalDisabled
    );
  }

  async associateSessionIDWithSubscriptionID(sessionID: string): Promise<void> {
    const sessionMapping = await this.storage.get<StripeSessionIDToUserIDAndPlan>(
      'stripe-sessions',
      sessionID
    );

    if (!sessionMapping) {
      throw new Error('Session ID was not found in the database.');
    }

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

    await this.storage.put(
      'stripe-subscriptions',
      subscriptionID as string,
      subscriptionToUserID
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

    await this.userService.updateSubscriptionInfo(
      userID,
      plan,
      subscriptionID,
      expirationDateInEpochMS,
      isAutomaticRenewalDisabled
    );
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

    const subscriptionMapping = await this.storage.get<SubscriptionIDToUserID>(
      'stripe-subscriptions',
      subscriptionID as string
    );

    if (!subscriptionMapping) {
      throw new Error(`Subscription of ${subscriptionID} not found.`);
    }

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

      // Use a composite key for receipts following the userId_data pattern
      const receiptKey = `${userID}_${charge.created}_${invoiceID}`;
      await this.storage.put('user-receipts', receiptKey, receiptRecord);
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

    return await this.userService.updateSubscriptionInfo(
      userID,
      user.membershipPlan!, // Keep current plan but mark as cancelled
      user.subscriptionID,
      user.planExpirationDate,
      true // Set automatic renewal disabled
    );
  }

  async getReceipts(userID: string): Promise<UserIDToReceipts[]> {
    // Since the StorageInterface doesn't have a query method, we would need to implement
    // this with a different approach. For now, return empty array.
    // In a real implementation, you might:
    // 1. Store a user receipt index similar to how other services handle user data
    // 2. Use a storage backend that supports querying
    // 3. Extend StorageInterface to support list operations with prefixes

    console.warn('Receipt querying not yet implemented with current storage interface. Consider extending StorageInterface for list operations.');
    return [];
  }

  async cancelMembershipImmediatelyBySubscription(subscriptionID: string): Promise<void> {
    const subscriptionMapping = await this.storage.get<SubscriptionIDToUserID>(
      'stripe-subscriptions',
      subscriptionID
    );

    if (!subscriptionMapping) {
      throw new Error(`Subscription of ${subscriptionID} not found.`);
    }

    console.log(
      `Cancelling membership immediately for User ${subscriptionMapping.userID} and Subscription ${subscriptionID}`
    );

    await this.userService.updateSubscriptionInfo(
      subscriptionMapping.userID,
      Plan.Pro, // Downgrade to Pro
      undefined, // Clear subscription ID
      undefined, // Clear expiration
      true // Set automatic renewal disabled
    );
  }
}
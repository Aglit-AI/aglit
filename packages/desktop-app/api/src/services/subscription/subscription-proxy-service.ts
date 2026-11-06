import { singleton } from 'tsyringe';
import { Plan, CheckoutURLResponse, UserIDToReceipts, UpdateUserResponse } from '@aglit-ai/types';
import { getManagementApiBaseUrl } from '../../config/remote-config';
import { getFetch } from '../../utils/fetch';

/**
 * Subscription Proxy Service
 *
 * This service proxies subscription requests to the public API at aglit.ai
 * instead of directly handling Stripe API keys. The desktop app should
 * not have direct access to sensitive payment credentials.
 */
@singleton()
export class SubscriptionProxyService {
  private fetchPromise = getFetch();

  private getPublicApiBase(): string {
    return getManagementApiBaseUrl();
  }

  constructor() {
    console.log('🔧 [SubscriptionProxyService] Initialized as proxy to public API');
  }

  async createMembershipCheckoutURL(
    newPlan: Plan,
    googleAccessToken: string,
    options?: { seatQuantity?: number; seatAction?: 'addSeats' }
  ): Promise<CheckoutURLResponse> {
    try {
      console.log(`🔗 [SubscriptionProxyService] Proxying checkout request for plan=${newPlan}`);

      const fetch = await this.fetchPromise;
      const response = await fetch(`${this.getPublicApiBase()}/subscriptions/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          plan: newPlan,
          googleAccessToken,
          seatQuantity: options?.seatQuantity,
          seatAction: options?.seatAction,
        }),
      });

      const result = (await response.json()) as CheckoutURLResponse;

      if (!response.ok) {
        console.error(`❌ [SubscriptionProxyService] Public API error:`, result);
        return result;
      }

      console.log(`✅ [SubscriptionProxyService] Checkout URL created successfully`);
      return result;
    } catch (error) {
      console.error(`❌ [SubscriptionProxyService] Failed to proxy checkout request:`, error);
      return {
        errorCode: 'PROXY_ERROR' as any,
      };
    }
  }

  async upgradeMembership(googleAccessToken: string): Promise<UpdateUserResponse> {
    try {
      console.log(`🔗 [SubscriptionProxyService] Proxying upgrade request via OAuth token`);

      const fetch = await this.fetchPromise;
      const response = await fetch(`${this.getPublicApiBase()}/subscriptions/upgrade`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ googleAccessToken }),
      });

      const result = (await response.json()) as UpdateUserResponse;

      if (!response.ok) {
        console.error(`❌ [SubscriptionProxyService] Upgrade API error:`, result);
        return result;
      }

      console.log(`✅ [SubscriptionProxyService] Upgrade completed successfully`);
      return result;
    } catch (error) {
      console.error(`❌ [SubscriptionProxyService] Failed to proxy upgrade request:`, error);
      throw new Error('Failed to proxy upgrade request');
    }
  }

  async cancelMembershipAtEndOfPeriodForUser(
    googleAccessToken: string
  ): Promise<UpdateUserResponse> {
    try {
      console.log(`🔗 [SubscriptionProxyService] Proxying cancel request via OAuth token`);

      const fetch = await this.fetchPromise;
      const response = await fetch(`${this.getPublicApiBase()}/subscriptions/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ googleAccessToken }),
      });

      const result = (await response.json()) as UpdateUserResponse;

      if (!response.ok) {
        console.error(`❌ [SubscriptionProxyService] Cancel API error:`, result);
        return result;
      }

      console.log(`✅ [SubscriptionProxyService] Cancellation completed successfully`);
      return result;
    } catch (error) {
      console.error(`❌ [SubscriptionProxyService] Failed to proxy cancel request:`, error);
      throw new Error('Failed to proxy cancel request');
    }
  }

  async getReceipts(googleAccessToken: string): Promise<UserIDToReceipts[]> {
    try {
      console.log(`🔗 [SubscriptionProxyService] Proxying receipts request via OAuth token`);

      const fetch = await this.fetchPromise;
      const response = await fetch(`${this.getPublicApiBase()}/subscriptions/receipts`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${googleAccessToken}`,
        },
      });

      const result = (await response.json()) as { receipts?: UserIDToReceipts[] };

      if (!response.ok) {
        console.error(`❌ [SubscriptionProxyService] Receipts API error:`, result);
        return [];
      }

      console.log(`✅ [SubscriptionProxyService] Receipts retrieved successfully`);
      return result.receipts || [];
    } catch (error) {
      console.error(`❌ [SubscriptionProxyService] Failed to proxy receipts request:`, error);
      return [];
    }
  }

  async checkUserHasPaidPlan(accessToken: string): Promise<boolean> {
    try {
      console.log(`💳 [SubscriptionProxyService] Checking if user has paid plan`);

      const fetch = await this.fetchPromise;
      const response = await fetch(`${this.getPublicApiBase()}/subscriptions/status`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        console.log(
          `💳 [SubscriptionProxyService] Subscription status check failed (${response.status}) - assuming free plan`
        );
        return false;
      }

      const result = (await response.json()) as { subscription?: { status?: string; plan?: string } };
      const subscription = result.subscription;

      if (!subscription) {
        console.log(`💳 [SubscriptionProxyService] No subscription found - free plan`);
        return false;
      }

      // Check if subscription is active and not free
      const isActive = subscription.status === 'active';
      const isPaid = typeof subscription.plan === 'string' && !!subscription.plan && subscription.plan !== 'Free';
      const hasPaidPlan = isActive && isPaid;

      console.log(
        `💳 [SubscriptionProxyService] Subscription status: ${subscription.status}, plan: ${subscription.plan}, hasPaidPlan: ${hasPaidPlan}`
      );
      return hasPaidPlan;
    } catch (error) {
      console.error(`❌ [SubscriptionProxyService] Failed to check subscription status:`, error);
      console.log(`💳 [SubscriptionProxyService] Defaulting to free plan due to error`);
      return false; // Default to free plan on error
    }
  }
}

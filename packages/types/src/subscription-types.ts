/**
 * Subscription Service Types for Enterprise Desktop
 *
 * Provides TypeScript definitions for Stripe-based subscription management
 * including plans, checkout, customer information, and payment processing.
 */

import { UpdateUserResponse, Plan } from './user-types';

/**
 * Checkout error codes for subscription creation
 */
export enum CheckoutErrorCode {
  INVALID_PLAN = 'INVALID_PLAN',
  ALREADY_ENTITLED = 'ALREADY_ENTITLED',
  INVALID_UPGRADE = 'INVALID_UPGRADE',
  MISSING_EMAIL_ADDRESS = 'MISSING_EMAIL_ADDRESS',
}

/**
 * Customer error codes for subscription management
 */
export enum CustomerErrorCode {
  INVALID_UPGRADE = 'INVALID_UPGRADE',
  USER_DOES_NOT_HAVE_SUBSCRIPTION = 'USER_DOES_NOT_HAVE_SUBSCRIPTION',
}

/**
 * Mapping between Stripe session IDs and user information
 */
export interface StripeSessionIDToUserIDAndPlan {
  sessionID: string;
  userID?: string;
  dateCreated: number; // Epoch timestamp
  plan: Plan;
  seatQuantity?: number;
  seatAction?: 'addSeats' | 'standard';
}

/**
 * User subscription data from API/KV storage
 */
export type UserSubscriptionData = {
  subscriptionID: string;
  userID: string;
  plan: Plan;
  planExpirationDate?: number;
  isAutomaticRenewalDisabled?: boolean;
  isActive?: boolean;
  isExpired?: boolean;
};

/**
 * User receipt information from Stripe payments
 */
export interface UserIDToReceipts {
  userID: string;
  creationTime: number; // Stripe timestamp (epoch seconds)
  receiptURL: string;
  invoiceID: string;
}

/**
 * Checkout URL creation response
 */
export interface CheckoutURLResponse {
  url?: string;
  errorCode?: CheckoutErrorCode;
  seatWarning?: string;
}

export interface EnterpriseSeatRecord {
  domain: string;
  totalSeats: number;
  usedSeats: number;
  updatedAt: string;
  lastSeatChangeAt?: string;
  notes?: string;
}

export interface CheckoutSessionOptions {
  seatQuantity?: number;
  seatAction?: 'addSeats';
}

/**
 * Subscription service interface defining all subscription operations
 */
export interface ISubscriptionService {
  /**
   * Create a Stripe checkout URL for subscription signup
   */
  createMembershipCheckoutURL(
    userID: string,
    newPlan: Plan,
    options?: CheckoutSessionOptions
  ): Promise<CheckoutURLResponse>;

  /**
   * Create a Stripe checkout URL without requiring a pre-existing authenticated user.
   * Stripe will collect email during checkout.
   */
  createAnonymousMembershipCheckoutURL(
    newPlan: Plan,
    options?: CheckoutSessionOptions
  ): Promise<CheckoutURLResponse>;

  /**
   * Upgrade existing subscription from Pro to Business or Business to Enterprise
   */
  upgradeMembership(userID: string): Promise<UpdateUserResponse>;

  /**
   * Associate completed Stripe session with subscription ID
   */
  associateSessionIDWithSubscriptionID(sessionID: string): Promise<void>;

  /**
   * Update subscription information based on Stripe charge
   */
  updateSubscriptionAssociatedWithCharge(charge: any): Promise<void>; // Stripe.Charge

  /**
   * Cancel subscription at end of billing period
   */
  cancelMembershipAtEndOfPeriodForUser(userID: string): Promise<UpdateUserResponse>;

  /**
   * Get payment receipts for a user
   */
  getReceipts(userID: string): Promise<UserIDToReceipts[]>;

  /**
   * Cancel subscription immediately (used by webhooks)
   */
  cancelMembershipImmediatelyBySubscription(subscriptionID: string): Promise<void>;
}

/**
 * Subscription router dependencies interface
 */
export interface SubscriptionRouterDependencies {
  subscriptionService: ISubscriptionService;
}

/**
 * Create subscription request
 */
export interface CreateSubscriptionRequest {
  plan: Plan;
  googleAccessToken?: string;
  email?: string;
  seatQuantity?: number;
  seatAction?: 'addSeats';
}

/**
 * Upgrade subscription request
 */
export interface UpgradeSubscriptionRequest {
  googleAccessToken: string;
}

/**
 * Cancel subscription request
 */
export interface CancelSubscriptionRequest {
  googleAccessToken: string;
}

/**
 * Stripe webhook event data
 */
export interface StripeWebhookEvent {
  type: string;
  data: {
    object: any;
  };
}

/**
 * Subscription status for UI display
 */
export interface SubscriptionStatus {
  userID: string;
  plan: Plan;
  isActive: boolean;
  expirationDate?: number;
  canUpgrade: boolean;
  canCancel: boolean;
  renewalEnabled: boolean;
}

/**
 * API response for subscription status endpoint
 */
export interface SubscriptionStatusResponse {
  subscription: UserSubscriptionData & {
    plan: Plan | 'Free';
  };
}

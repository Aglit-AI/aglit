'use strict';
/**
 * Subscription Service Types for Enterprise Desktop
 *
 * Provides TypeScript definitions for Stripe-based subscription management
 * including plans, checkout, customer information, and payment processing.
 */
Object.defineProperty(exports, '__esModule', { value: true });
exports.CustomerErrorCode = exports.CheckoutErrorCode = void 0;
/**
 * Checkout error codes for subscription creation
 */
let CheckoutErrorCode;
(function (CheckoutErrorCode) {
  CheckoutErrorCode['INVALID_PLAN'] = 'INVALID_PLAN';
  CheckoutErrorCode['ALREADY_ENTITLED'] = 'ALREADY_ENTITLED';
  CheckoutErrorCode['INVALID_UPGRADE'] = 'INVALID_UPGRADE';
  CheckoutErrorCode['MISSING_EMAIL_ADDRESS'] = 'MISSING_EMAIL_ADDRESS';
})(CheckoutErrorCode || (exports.CheckoutErrorCode = CheckoutErrorCode = {}));
/**
 * Customer error codes for subscription management
 */
let CustomerErrorCode;
(function (CustomerErrorCode) {
  CustomerErrorCode['INVALID_UPGRADE'] = 'INVALID_UPGRADE';
  CustomerErrorCode['USER_DOES_NOT_HAVE_SUBSCRIPTION'] = 'USER_DOES_NOT_HAVE_SUBSCRIPTION';
})(CustomerErrorCode || (exports.CustomerErrorCode = CustomerErrorCode = {}));

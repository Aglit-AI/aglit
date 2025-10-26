/**
 * Subscription Router - Handles subscription management endpoints
 *
 * Provides unified IPC/REST endpoints for subscription operations including
 * checkout URL creation, subscription upgrades, and subscription status.
 */

import { Request, Response } from 'express';
import { Plan, CheckoutURLResponse, ISubscriptionService } from '@aglit-ai/types';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { UserOAuthRouter } from './user-oauth-router';
import { getManagementApiBaseUrl } from '../config/remote-config';

const MANAGEMENT_API_BASE = getManagementApiBaseUrl();
const COMMON_FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'icloud.com',
  'protonmail.com',
  'aol.com',
  'msn.com',
  'live.com',
  'me.com',
  'pm.me',
  'yandex.com',
  'zoho.com',
  'mail.com',
]);

function getEmailDomain(email?: string | null): string | null {
  if (!email) return null;
  const atIndex = email.indexOf('@');
  if (atIndex === -1 || atIndex === email.length - 1) {
    return null;
  }
  return email.slice(atIndex + 1).toLowerCase();
}

export interface SubscriptionRouterDependencies {
  storageManager: any; // FileStorageManager for accessing OAuth tokens
}

export function createSubscriptionRouter(
  deps: SubscriptionRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'subscriptions',
  });

  // Helper function to get current authenticated user from unified storage
  const getCurrentUser = async (req: Request) => {
    try {
      // Get access token from unified storage - this should be the authoritative source
      const accessToken = await UserOAuthRouter.getCurrentSessionAccessToken(deps.storageManager);

      if (!accessToken) {
        return null;
      }

      // Test the token validity by calling Google's tokeninfo endpoint
      const tokenInfoResponse = await fetch(
        `https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${accessToken}`
      );

      if (!tokenInfoResponse.ok) {
        // Try to refresh the token using the OAuth router's refresh method
        const refreshedToken = await UserOAuthRouter.refreshAccessToken(deps.storageManager);

        if (!refreshedToken) {
          return null;
        }

        // Use the refreshed token
        const refreshedTokenInfo = await fetch(
          `https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${refreshedToken}`
        );
        if (!refreshedTokenInfo.ok) {
          console.log('❌ [SubscriptionRouter] Refreshed token is also invalid');
          return null;
        }

        const refreshedUserInfo = await refreshedTokenInfo.json();
        return {
          user: {
            id: `google_${refreshedUserInfo.user_id}`,
            email: refreshedUserInfo.email,
            firstName: '',
            lastName: '',
          },
          accessToken: refreshedToken,
        };
      }

      // Token is valid, get user info
      const tokenInfo = await tokenInfoResponse.json();

      return {
        user: {
          id: `google_${tokenInfo.user_id}`,
          email: tokenInfo.email,
          firstName: '',
          lastName: '',
        },
        accessToken,
      };
    } catch (error) {
      console.error('❌ [SubscriptionRouter] Failed to get current user:', error);
      return null;
    }
  };

  // Create checkout URL for subscription
  const createCheckoutHandler = async (req: Request, res: Response) => {
    try {
      const { plan, seatQuantity: rawSeatQuantity, seatAction: rawSeatAction } = req.body as {
        plan?: Plan;
        seatQuantity?: unknown;
        seatAction?: unknown;
      };

      // Get current user from auth
      const currentUser = await getCurrentUser(req);
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required',
        });
      }

      if (!plan) {
        return res.status(400).json({
          success: false,
          error: 'plan is required',
        });
      }

      const userEmail = currentUser.user.email;
      if (!userEmail) {
        return res.status(400).json({
          success: false,
          error: 'EMAIL_REQUIRED',
          message:
            'We could not determine your email address. Please sign in again to continue with checkout.',
          requiresReauth: true,
        });
      }

      const emailDomain = getEmailDomain(userEmail);
      if (plan === 'Enterprise' && (!emailDomain || COMMON_FREE_EMAIL_DOMAINS.has(emailDomain))) {
        return res.status(400).json({
          success: false,
          error: 'ENTERPRISE_EMAIL_REQUIRED',
          message:
            'Enterprise subscriptions require a company email address. Please use your organization email to continue.',
        });
      }

      const normalizedSeatQuantity =
        typeof rawSeatQuantity === 'number'
          ? Math.max(1, Math.floor(rawSeatQuantity))
          : typeof rawSeatQuantity === 'string'
          ? Math.max(1, Math.floor(Number.parseInt(rawSeatQuantity, 10)))
          : undefined;
      const seatAction = rawSeatAction === 'addSeats' ? 'addSeats' : undefined;

      // Get a valid access token (automatically refreshes if expired using public API)
      const accessToken = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(
        deps.storageManager
      );

      const requestPayload: Record<string, unknown> = {
        plan,
        googleAccessToken: accessToken,
        redirectUri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
      };

      if (typeof normalizedSeatQuantity === 'number') {
        requestPayload.seatQuantity = normalizedSeatQuantity;
      }
      if (seatAction) {
        requestPayload.seatAction = seatAction;
      }

      if (!accessToken) {
        return res.status(401).json({
          success: false,
          error: 'ACCESS_TOKEN_EXPIRED',
          message: 'Your authentication has expired. Please sign in again to continue.',
          requiresReauth: true,
        });
      }

      // Attempt user sync with the valid access token
      try {
        const syncResponse = await fetch(`${MANAGEMENT_API_BASE}/users/create-with-oauth`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            googleAccessToken: accessToken,
            userEmail,
            redirectUri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
          }),
        });

        if (!syncResponse.ok) {
          const syncErrorResult = await syncResponse.json();
          return res.status(syncResponse.status).json({
            success: false,
            error: 'USER_SYNC_FAILED',
            message: syncErrorResult.message || 'Unable to sync user account',
            requiresReauth: syncResponse.status === 401,
          });
        }

        await syncResponse.json();
      } catch (syncError) {
        console.warn('⚠️ [SubscriptionRouter] User sync failed:', syncError);
        return res.status(500).json({
          success: false,
          error: 'USER_SYNC_FAILED',
          message: 'Unable to verify user account. Please try again.',
          requiresReauth: true,
        });
      }

      // Proxy to public API for subscription
      const publicApiResponse = await fetch(`${MANAGEMENT_API_BASE}/subscriptions/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestPayload),
      });

      const result = await publicApiResponse.json();

      if (!publicApiResponse.ok) {
        console.error(
          '❌ [SubscriptionRouter] Checkout failed:',
          publicApiResponse.status,
          result.error
        );
        return res.status(publicApiResponse.status).json({
          success: false,
          error: result.error || 'Subscription service error',
        });
      }

      res.json({
        success: true,
        url: result.url,
      });
    } catch (error) {
      console.error('Create checkout error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  };

  // Upgrade existing subscription
  const upgradeSubscriptionHandler = async (req: Request, res: Response) => {
    try {
      // Get current user from auth
      const currentUser = await getCurrentUser(req);
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required',
        });
      }

      const accessToken = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(
        deps.storageManager
      );

      if (!accessToken) {
        return res.status(401).json({
          success: false,
          error: 'ACCESS_TOKEN_EXPIRED',
          message: 'Your authentication has expired. Please sign in again to continue.',
          requiresReauth: true,
        });
      }

      const requestPayload = {
        googleAccessToken: accessToken,
        redirectUri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
      };

      try {
        const syncResponse = await fetch(`${MANAGEMENT_API_BASE}/users/create-with-oauth`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            googleAccessToken: accessToken,
            redirectUri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
          }),
        });

        if (!syncResponse.ok) {
          console.warn('⚠️ [SubscriptionRouter] User sync before upgrade failed:', {
            status: syncResponse.status,
            statusText: syncResponse.statusText,
          });
        }
      } catch (syncError) {
        console.warn('⚠️ [SubscriptionRouter] User sync request failed before upgrade:', syncError);
      }

      // Proxy to public API
      const publicApiResponse = await fetch(`${MANAGEMENT_API_BASE}/subscriptions/upgrade`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestPayload),
      });

      const result = await publicApiResponse.json();

      if (!publicApiResponse.ok) {
        return res.status(publicApiResponse.status).json({
          success: false,
          error: result.error || 'Subscription upgrade error',
        });
      }

      res.json({
        success: true,
        user: result.user,
        message: result.message,
      });
    } catch (error) {
      console.error('Upgrade subscription error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  };

  // Cancel subscription
  const cancelSubscriptionHandler = async (req: Request, res: Response) => {
    try {
      // Get current user from auth
      const currentUser = await getCurrentUser(req);
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required',
        });
      }

      const accessToken = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(
        deps.storageManager
      );

      if (!accessToken) {
        return res.status(401).json({
          success: false,
          error: 'ACCESS_TOKEN_EXPIRED',
          message: 'Your authentication has expired. Please sign in again to continue.',
          requiresReauth: true,
        });
      }

      const requestPayload = {
        googleAccessToken: accessToken,
        redirectUri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
      };

      try {
        const syncResponse = await fetch(`${MANAGEMENT_API_BASE}/users/create-with-oauth`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            googleAccessToken: accessToken,
            redirectUri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
          }),
        });

        if (!syncResponse.ok) {
          console.warn('⚠️ [SubscriptionRouter] User sync before cancel failed:', {
            status: syncResponse.status,
            statusText: syncResponse.statusText,
          });
        }
      } catch (syncError) {
        console.warn('⚠️ [SubscriptionRouter] User sync request failed before cancel:', syncError);
      }

      // Proxy to public API
      const publicApiResponse = await fetch(`${MANAGEMENT_API_BASE}/subscriptions/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestPayload),
      });

      const result = await publicApiResponse.json();

      if (!publicApiResponse.ok) {
        return res.status(publicApiResponse.status).json({
          success: false,
          error: result.error || 'Subscription cancellation error',
        });
      }

      res.json({
        success: true,
        user: result.user,
        message: result.message,
      });
    } catch (error) {
      console.error('Cancel subscription error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  };

  // Get subscription status
  const getStatusHandler = async (req: Request, res: Response) => {
    try {
      console.log('🔄 [SubscriptionRouter] Getting subscription status...');

      // Get current user from auth
      const currentUser = await getCurrentUser(req);
      console.log(
        '👤 [SubscriptionRouter] Current user:',
        currentUser ? currentUser.user.email : 'none'
      );

      if (!currentUser) {
        console.log('❌ [SubscriptionRouter] No authenticated user found');
        return res.status(401).json({
          success: false,
          error: 'Authentication required',
        });
      }

      // Get a valid access token (automatically refreshes if expired using public API)
      const accessToken = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(
        deps.storageManager
      );

      if (!accessToken) {
        return res.status(401).json({
          success: false,
          error: 'ACCESS_TOKEN_EXPIRED',
          message: 'Your authentication has expired. Please sign in again to continue.',
          requiresReauth: true,
        });
      }

      // Proxy to public API with authorization header
      const publicApiResponse = await fetch(`${MANAGEMENT_API_BASE}/subscriptions/status`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      });

      const result = await publicApiResponse.json();

      if (!publicApiResponse.ok) {
        console.error(
          '❌ [SubscriptionRouter] Status check failed:',
          publicApiResponse.status,
          result.error
        );
        return res.status(publicApiResponse.status).json({
          success: false,
          error: result.error || 'Failed to get subscription status',
        });
      }

      res.json({
        success: true,
        subscription: result.subscription,
      });
    } catch (error) {
      console.error('❌ [SubscriptionRouter] Get subscription status error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  };

  // Get subscription receipts
  const getReceiptsHandler = async (req: Request, res: Response) => {
    try {
      // Get current user from auth
      const currentUser = await getCurrentUser(req);
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required',
        });
      }

      // Proxy to public API
      const publicApiResponse = await fetch(
        `${MANAGEMENT_API_BASE}/subscriptions/${currentUser.user.id}/receipts`,
        {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
          },
        }
      );

      const result = await publicApiResponse.json();

      if (!publicApiResponse.ok) {
        return res.status(publicApiResponse.status).json({
          success: false,
          error: result.error || 'Failed to get receipts',
        });
      }

      res.json({
        success: true,
        receipts: result.receipts,
      });
    } catch (error) {
      console.error('Get receipts error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  };

  // Register unified routes
  baseRouter.registerRoutes([
    {
      path: '/checkout',
      method: 'POST',
      handler: createCheckoutHandler,
    },
    {
      path: '/upgrade',
      method: 'POST',
      handler: upgradeSubscriptionHandler,
    },
    {
      path: '/cancel',
      method: 'POST',
      handler: cancelSubscriptionHandler,
    },
    {
      path: '/status',
      method: 'GET',
      handler: getStatusHandler,
    },
    {
      path: '/receipts',
      method: 'GET',
      handler: getReceiptsHandler,
    },
  ]);

  return baseRouter.getRouter();
}

// Helper function to convert error codes to user-friendly messages
function getErrorMessage(errorCode: string): string {
  switch (errorCode) {
    case 'INVALID_PLAN':
      return 'Invalid plan selection. Please choose a valid plan.';
    case 'ALREADY_ENTITLED':
      return 'You already have this plan or higher.';
    case 'INVALID_UPGRADE':
      return 'This upgrade path is not supported. Please contact support.';
    case 'MISSING_EMAIL_ADDRESS':
      return 'Email address is required for subscription. Please update your profile.';
    default:
      return 'An unexpected error occurred. Please try again.';
  }
}

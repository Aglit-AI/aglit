/**
 * Subscription Router - Handles subscription management endpoints
 *
 * Provides unified IPC/REST endpoints for subscription operations including
 * checkout URL creation, subscription upgrades, and subscription status.
 */

import { Request, Response } from 'express';
import {
  Plan,
  CheckoutURLResponse,
  ISubscriptionService
} from '@aglit-ai/types';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { UserOAuthRouter } from './user-oauth-router';

export interface SubscriptionRouterDependencies {
  storageManager: any; // FileStorageManager for accessing OAuth tokens
}

export function createSubscriptionRouter(
  deps: SubscriptionRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'subscriptions'
  });

  // Helper function to get current authenticated user from unified storage
  const getCurrentUser = async (req: Request) => {
    try {
      // Get access token from unified storage - this should be the authoritative source
      const accessToken = await UserOAuthRouter.getCurrentSessionAccessToken(deps.storageManager);

      if (!accessToken) {
        console.log('🔑 [SubscriptionRouter] No access token found in unified storage');
        return null;
      }

      console.log('🔑 [SubscriptionRouter] Found access token, testing validity...');

      // Test the token validity by calling Google's tokeninfo endpoint
      const tokenInfoResponse = await fetch(`https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${accessToken}`);

      if (!tokenInfoResponse.ok) {
        console.log('🔑 [SubscriptionRouter] Access token is invalid or expired');

        // Try to refresh the token using the OAuth router's refresh method
        console.log('🔄 [SubscriptionRouter] Attempting to refresh access token...');
        const refreshedToken = await UserOAuthRouter.refreshAccessToken(deps.storageManager);

        if (!refreshedToken) {
          console.log('❌ [SubscriptionRouter] Token refresh failed, re-authentication required');
          return null;
        }

        console.log('✅ [SubscriptionRouter] Token refreshed successfully');

        // Use the refreshed token
        const refreshedTokenInfo = await fetch(`https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${refreshedToken}`);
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
          accessToken: refreshedToken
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
        accessToken
      };
    } catch (error) {
      console.error('❌ [SubscriptionRouter] Failed to get current user:', error);
      return null;
    }
  };

  // Create checkout URL for subscription
  const createCheckoutHandler = async (req: Request, res: Response) => {
    try {
      const { plan } = req.body;

      // Get current user from auth
      const currentUser = await getCurrentUser(req);
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required'
        });
      }

      if (!plan) {
        return res.status(400).json({
          success: false,
          error: 'plan is required'
        });
      }

      // First, ensure user exists in public API KV database by attempting to sync/create
      console.log('🔄 [SubscriptionRouter] Ensuring user exists in public API...');

      // Get a valid access token (automatically refreshes if expired using public API)
      const accessToken = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(deps.storageManager);

      // Log detailed request information
      const requestPayload = {
        plan: plan,
        googleAccessToken: accessToken
      };

      console.log('🔄 [SubscriptionRouter] Proxying to public API');
      console.log('   Plan:', plan);
      console.log('   Has access token:', !!accessToken);
      console.log('   Full current user object:', JSON.stringify(currentUser, null, 2));
      console.log('   Request payload:', JSON.stringify(requestPayload, null, 2));
      console.log('   Request payload size:', JSON.stringify(requestPayload).length, 'bytes');

      if (!accessToken) {
        console.log('❌ [SubscriptionRouter] No valid access token available, re-authentication required');
        return res.status(401).json({
          success: false,
          error: 'ACCESS_TOKEN_EXPIRED',
          message: 'Your authentication has expired. Please sign in again to continue.',
          requiresReauth: true
        });
      }

      // Attempt user sync with the valid access token
      try {
        console.log('✅ [SubscriptionRouter] Using valid access token for user sync');
        const syncResponse = await fetch('https://aglit.ai/api/users/create-with-oauth', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            googleAccessToken: accessToken
          })
        });

        if (!syncResponse.ok) {
          const syncErrorResult = await syncResponse.json();
          console.error('❌ [SubscriptionRouter] User sync failed:', syncErrorResult);
          return res.status(syncResponse.status).json({
            success: false,
            error: 'USER_SYNC_FAILED',
            message: syncErrorResult.message || 'Unable to sync user account',
            requiresReauth: syncResponse.status === 401
          });
        }

        const syncResult = await syncResponse.json();
        console.log('📡 [SubscriptionRouter] User sync successful:', syncResult);
      } catch (syncError) {
        console.warn('⚠️ [SubscriptionRouter] User sync failed:', syncError);
        return res.status(500).json({
          success: false,
          error: 'USER_SYNC_FAILED',
          message: 'Unable to verify user account. Please try again.',
          requiresReauth: true
        });
      }

      // Proxy to public API for subscription
      const publicApiResponse = await fetch('https://aglit.ai/api/subscriptions/checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestPayload)
      });

      console.log('📡 [SubscriptionRouter] Public API response status:', publicApiResponse.status);
      console.log('📡 [SubscriptionRouter] Public API response headers:', Object.fromEntries(publicApiResponse.headers.entries()));

      const result = await publicApiResponse.json();

      console.log('📡 [SubscriptionRouter] Public API response body:', JSON.stringify(result, null, 2));

      if (!publicApiResponse.ok) {
        console.error('❌ [SubscriptionRouter] Public API error - Status:', publicApiResponse.status);
        console.error('❌ [SubscriptionRouter] Public API error - Body:', result);
        return res.status(publicApiResponse.status).json({
          success: false,
          error: result.error || 'Subscription service error'
        });
      }

      console.log('✅ [SubscriptionRouter] Public API success:', result);
      res.json({
        success: true,
        url: result.url
      });
    } catch (error) {
      console.error('Create checkout error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error'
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
          error: 'Authentication required'
        });
      }

      // Proxy to public API
      const publicApiResponse = await fetch('https://aglit.ai/api/subscriptions/upgrade', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          userID: currentUser.user.id
        })
      });

      const result = await publicApiResponse.json();

      if (!publicApiResponse.ok) {
        return res.status(publicApiResponse.status).json({
          success: false,
          error: result.error || 'Subscription upgrade error'
        });
      }

      res.json({
        success: true,
        user: result.user,
        message: result.message
      });
    } catch (error) {
      console.error('Upgrade subscription error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error'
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
          error: 'Authentication required'
        });
      }

      // Proxy to public API
      const publicApiResponse = await fetch('https://aglit.ai/api/subscriptions/cancel', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          userID: currentUser.user.id
        })
      });

      const result = await publicApiResponse.json();

      if (!publicApiResponse.ok) {
        return res.status(publicApiResponse.status).json({
          success: false,
          error: result.error || 'Subscription cancellation error'
        });
      }

      res.json({
        success: true,
        user: result.user,
        message: result.message
      });
    } catch (error) {
      console.error('Cancel subscription error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error'
      });
    }
  };

  // Get subscription status
  const getStatusHandler = async (req: Request, res: Response) => {
    try {
      console.log('🔄 [SubscriptionRouter] Getting subscription status...');

      // Get current user from auth
      const currentUser = await getCurrentUser(req);
      console.log('👤 [SubscriptionRouter] Current user:', currentUser ? currentUser.user.email : 'none');

      if (!currentUser) {
        console.log('❌ [SubscriptionRouter] No authenticated user found');
        return res.status(401).json({
          success: false,
          error: 'Authentication required'
        });
      }

      // Get a valid access token (automatically refreshes if expired using public API)
      console.log('🔑 [SubscriptionRouter] Getting access token...');
      const accessToken = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(deps.storageManager);
      console.log('🔑 [SubscriptionRouter] Access token result:', !!accessToken ? 'obtained' : 'null');

      if (!accessToken) {
        console.log('❌ [SubscriptionRouter] No valid access token available for status check');
        return res.status(401).json({
          success: false,
          error: 'ACCESS_TOKEN_EXPIRED',
          message: 'Your authentication has expired. Please sign in again to continue.',
          requiresReauth: true
        });
      }

      // Proxy to public API with authorization header
      console.log('📡 [SubscriptionRouter] Calling public API for subscription status...');
      const publicApiResponse = await fetch('https://aglit.ai/api/subscriptions/status', {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`
        }
      });

      console.log('📡 [SubscriptionRouter] Public API response status:', publicApiResponse.status);
      const result = await publicApiResponse.json();

      if (!publicApiResponse.ok) {
        console.error('❌ [SubscriptionRouter] Public API status error:', result);
        return res.status(publicApiResponse.status).json({
          success: false,
          error: result.error || 'Failed to get subscription status'
        });
      }

      console.log('✅ [SubscriptionRouter] Subscription status retrieved:', result);
      res.json({
        success: true,
        subscription: result.subscription
      });
    } catch (error) {
      console.error('❌ [SubscriptionRouter] Get subscription status error:', error);
      console.error('❌ [SubscriptionRouter] Error stack:', error instanceof Error ? error.stack : 'No stack');
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error'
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
          error: 'Authentication required'
        });
      }

      // Proxy to public API
      const publicApiResponse = await fetch(`https://aglit.ai/api/subscriptions/${currentUser.user.id}/receipts`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
        }
      });

      const result = await publicApiResponse.json();

      if (!publicApiResponse.ok) {
        return res.status(publicApiResponse.status).json({
          success: false,
          error: result.error || 'Failed to get receipts'
        });
      }

      res.json({
        success: true,
        receipts: result.receipts
      });
    } catch (error) {
      console.error('Get receipts error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error'
      });
    }
  };

  // Register unified routes
  baseRouter.registerRoutes([
    {
      path: '/checkout',
      method: 'POST',
      handler: createCheckoutHandler
    },
    {
      path: '/upgrade',
      method: 'POST',
      handler: upgradeSubscriptionHandler
    },
    {
      path: '/cancel',
      method: 'POST',
      handler: cancelSubscriptionHandler
    },
    {
      path: '/status',
      method: 'GET',
      handler: getStatusHandler
    },
    {
      path: '/receipts',
      method: 'GET',
      handler: getReceiptsHandler
    }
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
import {selectedAccountServerOrigin} from '../services/user/account-server-state';
/**
 * Subscription Router - Handles subscription management endpoints
 *
 * Provides unified IPC/REST endpoints for subscription operations including
 * checkout URL creation, subscription upgrades, and subscription status.
 */

import { Request, Response } from 'express';
import { PublicApiClientError } from '@aglit-ai/public-api-client';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { UserOAuthRouter } from './user-oauth-router';
import { OAuthStorageHelper, UnifiedOAuthStorage } from '../services/core/oauth-storage-schema';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../utils/public-api-client';

const requireSubscriptionObject = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid subscription response');
  return value as Record<string, unknown>;
};

export interface SubscriptionRouterDependencies {
  storageManager: FileStorageManager; // FileStorageManager for accessing OAuth tokens
}

export function createSubscriptionRouter(
  deps: SubscriptionRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'subscriptions',
  });

  const isExpectedSubscriptionAuthError = (
    status: number | undefined,
    errorValue: unknown
  ): boolean => {
    if (status !== 401) {
      return false;
    }
    const normalizedError =
      typeof errorValue === 'string' ? errorValue.trim().toUpperCase() : String(errorValue ?? '');
    return (
      normalizedError.includes('ACCESS_TOKEN_EXPIRED') ||
      normalizedError.includes('AUTHENTICATION REQUIRED') ||
      normalizedError.includes('UNAUTHORIZED')
    );
  };

  // Helper function to get current authenticated user from unified storage
  const getCurrentUser = async () => {
    try {
      const unifiedStorage = await deps.storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!unifiedStorage) {
        return null;
      }

      // Get the most recent session to determine current user
      const session = OAuthStorageHelper.getMostRecentSession(unifiedStorage);

      if (!session) {
        return null;
      }

      return {
        user: session.user,
        accessToken: session.tokens.accessToken,
      };
    } catch (error) {
      console.error('❌ [SubscriptionRouter] Failed to get current user:', error);
      return null;
    }
  };

  // Create checkout URL for subscription
  const createCheckoutHandler = async (req: Request, res: Response) => {
    try {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) ||
          Object.keys(req.body).some(key => key !== 'plan') || req.body.plan !== 'Pro') {
        return res.status(400).json({ success: false, error: 'Select the Pro plan' });
      }
      const currentUser = await getCurrentUser();
      if (!currentUser) return res.status(401).json({ success: false, error: 'Authentication required' });
      const accessToken = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(deps.storageManager);
      if (!accessToken) return res.status(401).json({ success: false, error: 'ACCESS_TOKEN_EXPIRED', requiresReauth: true });
      const result = await createDesktopPublicApiClient().invoke('/subscriptions/checkout', {}, {
        headers: createBearerAuthHeaders(accessToken),
      });

      res.json({
        success: true,
        url: result.url,
      });
    } catch (error) {
      if (error instanceof PublicApiClientError) {
        const payload = (error.payload ?? {}) as {
          error?: string;
          errorCode?: string;
          message?: string;
          requiresReauth?: boolean;
        };
        console.error('❌ [SubscriptionRouter] Checkout failed:', error.status, payload.error);
        return res.status(error.status).json({
          success: false,
          error: payload.error || 'Subscription service error',
          errorCode: payload.errorCode,
          message: payload.message,
          requiresReauth: payload.requiresReauth,
        });
      }
      console.error('Create checkout error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  };

  // Upgrade existing subscription
  const upgradeSubscriptionHandler = async (_req: Request, res: Response) => {
    try {
      // Get current user from auth
      const currentUser = await getCurrentUser();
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

      const result = await createDesktopPublicApiClient().invoke(
        '/subscriptions/upgrade',
        requestPayload
      );

      res.json({
        success: true,
        user: requireSubscriptionObject(result).user,
        message: requireSubscriptionObject(result).message,
      });
    } catch (error) {
      if (error instanceof PublicApiClientError) {
        const payload = (error.payload ?? {}) as { error?: string };
        return res.status(error.status).json({
          success: false,
          error: payload.error || 'Subscription upgrade error',
        });
      }
      console.error('Upgrade subscription error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  };

  // Cancel subscription
  const cancelSubscriptionHandler = async (_req: Request, res: Response) => {
    try {
      // Get current user from auth
      const currentUser = await getCurrentUser();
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

      const result = await createDesktopPublicApiClient().invoke(
        '/subscriptions/cancel',
        requestPayload
      );

      res.json({
        success: true,
        user: requireSubscriptionObject(result).user,
        message: requireSubscriptionObject(result).message,
      });
    } catch (error) {
      if (error instanceof PublicApiClientError) {
        const payload = (error.payload ?? {}) as { error?: string };
        return res.status(error.status).json({
          success: false,
          error: payload.error || 'Subscription cancellation error',
        });
      }
      console.error('Cancel subscription error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  };

  // Get subscription status
  const getStatusHandler = async (_req: Request, res: Response) => {
    try {
      // Get current user from auth
      const currentUser = await getCurrentUser();

      if (!currentUser) {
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

      try {
        const result = await createDesktopPublicApiClient().invoke(
          '/subscriptions/status',
          {},
          { headers: createBearerAuthHeaders(accessToken) }
        );

        res.json({
          success: true,
          subscription: result.subscription,
        });
      } catch (error) {
        if (error instanceof PublicApiClientError) {
          const payload = (error.payload ?? {}) as { error?: string };
          if (selectedAccountServerOrigin() && error.status === 404 && payload.error === 'billing_disabled')
            return res.json({success:true,subscription:null,billingEnabled:false});
          if (!isExpectedSubscriptionAuthError(error.status, payload?.error)) {
            console.error(
              '❌ [SubscriptionRouter] Status check failed:',
              error.status,
              payload.error
            );
          }
          return res.status(error.status).json({
            success: false,
            error: payload.error || 'Failed to get subscription status',
          });
        }
        throw error;
      }
    } catch (error) {
      console.error('❌ [SubscriptionRouter] Get subscription status error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  };

  // Get subscription receipts
  const getReceiptsHandler = async (_req: Request, res: Response) => {
    try {
      // Get current user from auth
      const currentUser = await getCurrentUser();
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required',
        });
      }

      const result = await createDesktopPublicApiClient().invoke('/subscriptions/receipts', {});

      res.json({
        success: true,
        receipts: requireSubscriptionObject(result).receipts,
      });
    } catch (error) {
      if (error instanceof PublicApiClientError) {
        const payload = (error.payload ?? {}) as { error?: string };
        return res.status(error.status).json({
          success: false,
          error: payload.error || 'Failed to get receipts',
        });
      }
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

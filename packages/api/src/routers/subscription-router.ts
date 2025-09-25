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

export interface SubscriptionRouterDependencies {
  subscriptionService: ISubscriptionService;
  authenticatedUsers: Map<string, any>; // Shared authenticated users from OAuth router
}

export function createSubscriptionRouter(
  deps: SubscriptionRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'subscriptions'
  });

  // Helper function to get current authenticated user
  const getCurrentUser = (req: Request) => {
    const sessionId = req.cookies?.session_id;
    let user = null;

    if (sessionId) {
      // REST call with cookie
      user = deps.authenticatedUsers.get(sessionId);
    }

    if (!user && deps.authenticatedUsers.size > 0) {
      // IPC call without cookie - return the most recent user (assumes single-user desktop app)
      const users = Array.from(deps.authenticatedUsers.values());
      user = users[users.length - 1]; // Get the most recent user
    }

    return user;
  };

  // Create checkout URL for subscription
  const createCheckoutHandler = async (req: Request, res: Response) => {
    try {
      const { plan } = req.body;

      // Get current user from auth
      const currentUser = getCurrentUser(req);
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

      const result: CheckoutURLResponse = await deps.subscriptionService.createMembershipCheckoutURL(
        currentUser.id,
        plan as Plan
      );

      if (result.errorCode) {
        return res.status(400).json({
          success: false,
          errorCode: result.errorCode,
          error: getErrorMessage(result.errorCode)
        });
      }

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
      const currentUser = getCurrentUser(req);
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required'
        });
      }

      const result = await deps.subscriptionService.upgradeMembership(currentUser.id);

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
      const currentUser = getCurrentUser(req);
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required'
        });
      }

      const result = await deps.subscriptionService.cancelMembershipAtEndOfPeriodForUser(currentUser.id);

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

  // Get subscription receipts
  const getReceiptsHandler = async (req: Request, res: Response) => {
    try {
      // Get current user from auth
      const currentUser = getCurrentUser(req);
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required'
        });
      }

      const receipts = await deps.subscriptionService.getReceipts(currentUser.id);

      res.json({
        success: true,
        receipts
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
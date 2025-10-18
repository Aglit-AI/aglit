/**
 * Plan Gate Middleware
 *
 * Ensures users have:
 * 1. A paid plan (Pro, Business, or Enterprise)
 * 2. Full remote access enabled in their settings
 *
 * This middleware should be applied AFTER OAuth authentication middleware.
 */

import { Response, NextFunction } from 'express';
import { UserInformationService } from '../services/user/user-information-service';
import { AuthenticatedRequest } from './oauth-auth-middleware';

/**
 * Plan gate middleware configuration
 */
export interface PlanGateConfig {
  /**
   * User information service for checking plan and settings
   */
  userService: UserInformationService;

  /**
   * Require paid plan (default: true)
   */
  requirePaidPlan?: boolean;

  /**
   * Require remote access enabled (default: true)
   */
  requireRemoteAccess?: boolean;
}

/**
 * Create plan gate middleware
 *
 * @param config Plan gate configuration
 * @returns Express middleware function
 */
export function createPlanGateMiddleware(config: PlanGateConfig) {
  const {
    userService,
    requirePaidPlan = true,
    requireRemoteAccess = true
  } = config;

  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      // Ensure user is authenticated (should be done by OAuth middleware)
      if (!req.userId || !req.userEmail) {
        console.error('❌ [PlanGate] No authenticated user found. OAuth middleware may not be applied.');
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Authentication required'
        });
      }

      // Get user information
      let user;
      try {
        const userResponse = await userService.getUser(req.userId);
        user = userResponse.user;
      } catch (error) {
        console.error('❌ [PlanGate] Failed to get user:', error);
        return res.status(404).json({
          error: 'Not Found',
          message: 'User not found'
        });
      }

      // Check if user has paid plan
      if (requirePaidPlan) {
        const hasPaidPlan = user.plan && user.plan !== 'Free';

        if (!hasPaidPlan) {
          console.warn(`⚠️ [PlanGate] User ${user.email} does not have a paid plan (current: ${user.plan || 'None'})`);
          return res.status(403).json({
            error: 'Forbidden',
            message: 'This feature requires a paid plan. Please upgrade to Pro, Business, or Enterprise.',
            requiredPlan: 'Pro',
            currentPlan: user.plan || 'Free',
            upgradeUrl: 'https://aglit.ai/pricing'
          });
        }
      }

      // Check if remote access is enabled
      if (requireRemoteAccess) {
        const hasRemoteAccess = user.enableFullRemoteAccess === true;

        if (!hasRemoteAccess) {
          console.warn(`⚠️ [PlanGate] User ${user.email} has not enabled full remote access`);
          return res.status(403).json({
            error: 'Forbidden',
            message: 'Full remote access must be enabled in settings to use this feature.',
            settingsUrl: '/settings/remote-access'
          });
        }
      }

      console.log(`✅ [PlanGate] User ${user.email} authorized (Plan: ${user.plan}, Remote Access: ${user.enableFullRemoteAccess})`);

      next();
    } catch (error) {
      console.error('❌ [PlanGate] Middleware error:', error);
      res.status(500).json({
        error: 'Internal Server Error',
        message: 'Failed to verify user permissions'
      });
    }
  };
}

/**
 * Convenience middleware creator
 * Uses injected user service from DI container
 */
export function planGate(
  userService: UserInformationService,
  options: { requirePaidPlan?: boolean; requireRemoteAccess?: boolean } = {}
) {
  return createPlanGateMiddleware({
    userService,
    ...options
  });
}

/**
 * Strict plan gate - requires both paid plan and remote access
 */
export function strictPlanGate(userService: UserInformationService) {
  return createPlanGateMiddleware({
    userService,
    requirePaidPlan: true,
    requireRemoteAccess: true
  });
}

/**
 * Paid plan gate only - doesn't check remote access setting
 */
export function paidPlanGate(userService: UserInformationService) {
  return createPlanGateMiddleware({
    userService,
    requirePaidPlan: true,
    requireRemoteAccess: false
  });
}

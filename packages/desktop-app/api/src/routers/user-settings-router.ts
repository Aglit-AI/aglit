/**
 * User Settings Router
 *
 * Provides endpoints for managing user preferences and settings
 */

import { Request, Response } from 'express';
import { Plan } from '@aglit-ai/types';
import { UserInformationService } from '../services/user/user-information-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { oauthAuth, AuthenticatedRequest } from '../middleware/oauth-auth-middleware';
import { paidPlanGate } from '../middleware/plan-gate-middleware';
import { standardRateLimit } from '../middleware/rate-limit-middleware';

/**
 * Dependencies for user settings router
 */
export interface UserSettingsRouterDependencies {
  userService: UserInformationService;
  storageManager: FileStorageManager;
}

/**
 * Request body for updating remote access setting
 */
export interface UpdateRemoteAccessRequest {
  enableFullRemoteAccess: boolean;
}

/**
 * Request body for updating LLM provider
 */
export interface UpdateLLMProviderRequest {
  llmProvider: 'anthropic' | 'openai';
}

/**
 * Request body for updating VM setting
 */
export interface UpdateVMSettingRequest {
  runInVirtualMachine: boolean;
}

/**
 * Request body for updating anywhere access setting
 */
export interface UpdateAnywhereAccessRequest {
  enableAnywhereAccess: boolean;
}

/**
 * Create user settings router
 */
export function createUserSettingsRouter(
  deps: UserSettingsRouterDependencies,
  config?: BaseRouterConfig
) {
  const { userService, storageManager } = deps;

  const baseRouter = new BaseRouter({
    prefix: '',
    ...config,
    enableCSRF: false // Disable automatic CSRF, we'll handle middleware manually
  });

  // Get the Express router to add routes with custom middleware
  const router = baseRouter.getRouter();

  // Create authentication and rate limiting middleware
  const authMiddleware = oauthAuth(storageManager, false);
  const rateLimitMiddleware = standardRateLimit;

  /**
   * GET /user/settings
   * Get current user settings
   */
  const getUserSettingsHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      // For local desktop access, use default user if not OAuth authenticated
      const userId = req.userId || 'default-user';

      const { user } = await userService.getUser(userId);

      res.json({
        success: true,
        settings: {
          llmProvider: user.llmProvider || 'anthropic',
          enableFullRemoteAccess: user.enableFullRemoteAccess || false,
          enableAnywhereAccess: user.enableAnywhereAccess || false,
          runInVirtualMachine: user.runInVirtualMachine || false,
          plan: user.plan || 'Free',
        },
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
        }
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to get settings:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve user settings'
      });
    }
  };

  /**
   * PUT /user/settings/remote-access
   * Update full remote access setting
   *
   * Requires paid plan (Pro/Business/Enterprise)
   */
  const updateRemoteAccessHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!req.userId) {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Authentication required'
        });
      }

      const { enableFullRemoteAccess } = req.body as UpdateRemoteAccessRequest;

      if (typeof enableFullRemoteAccess !== 'boolean') {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'enableFullRemoteAccess must be a boolean value'
        });
      }

      // Check if user has paid plan before allowing remote access
      const { user: currentUser } = await userService.getUser(req.userId);
      const hasPaidPlan = currentUser.plan && currentUser.plan !== 'Free';

      if (enableFullRemoteAccess && !hasPaidPlan) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Full remote access requires a paid plan. Please upgrade to Pro, Business, or Enterprise.',
          requiredPlan: 'Pro',
          currentPlan: currentUser.plan || 'Free',
          upgradeUrl: 'https://aglit.ai/pricing'
        });
      }

      // Update setting
      const response = await userService.updateRemoteAccessSetting(
        req.userId,
        enableFullRemoteAccess
      );

      console.log(`✅ [UserSettings] Updated remote access for user ${req.userEmail}: ${enableFullRemoteAccess}`);

      res.json({
        success: true,
        message: 'Remote access setting updated successfully',
        user: response.user
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to update remote access:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update remote access setting'
      });
    }
  };

  /**
   * PUT /user/settings/llm-provider
   * Update default LLM provider
   */
  const updateLLMProviderHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!req.userId) {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Authentication required'
        });
      }

      const { llmProvider } = req.body as UpdateLLMProviderRequest;

      if (!llmProvider || !['anthropic', 'openai'].includes(llmProvider)) {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'llmProvider must be either "anthropic" or "openai"'
        });
      }

      const response = await userService.updateLLMProvider(req.userId, llmProvider);

      console.log(`✅ [UserSettings] Updated LLM provider for user ${req.userEmail}: ${llmProvider}`);

      res.json({
        success: true,
        message: 'LLM provider updated successfully',
        user: response.user
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to update LLM provider:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update LLM provider'
      });
    }
  };

  /**
   * PUT /user/settings/vm
   * Update virtual machine setting
   */
  const updateVMSettingHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!req.userId) {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Authentication required'
        });
      }

      const { runInVirtualMachine } = req.body as UpdateVMSettingRequest;

      if (typeof runInVirtualMachine !== 'boolean') {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'runInVirtualMachine must be a boolean value'
        });
      }

      const response = await userService.updateVMSetting(req.userId, runInVirtualMachine);

      console.log(`✅ [UserSettings] Updated VM setting for user ${req.userEmail}: ${runInVirtualMachine}`);

      res.json({
        success: true,
        message: 'VM setting updated successfully',
        user: response.user
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to update VM setting:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update VM setting'
      });
    }
  };

  /**
   * PUT /user/settings/anywhere-access
   * Update anywhere access setting (for Web/Mobile app access to all agents)
   *
   * Available to all signed-in users (no subscription requirement)
   */
  const updateAnywhereAccessHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!req.userId) {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Authentication required'
        });
      }

      const { enableAnywhereAccess } = req.body as UpdateAnywhereAccessRequest;

      if (typeof enableAnywhereAccess !== 'boolean') {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'enableAnywhereAccess must be a boolean value'
        });
      }

      // Update setting - no subscription check required (available to all signed-in users)
      const response = await userService.updateAnywhereAccessSetting(
        req.userId,
        enableAnywhereAccess
      );

      console.log(`✅ [UserSettings] Updated anywhere access for user ${req.userEmail}: ${enableAnywhereAccess}`);

      res.json({
        success: true,
        message: 'Anywhere access setting updated successfully',
        user: response.user
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to update anywhere access:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update anywhere access setting'
      });
    }
  };

  /**
   * GET /user/settings/can-access-public-apis
   * Check if user can access public APIs (has paid plan + remote access enabled)
   */
  const canAccessPublicAPIsHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!req.userId) {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Authentication required'
        });
      }

      const canAccess = await userService.canAccessPublicAPIs(req.userId);
      const { user } = await userService.getUser(req.userId);

      res.json({
        success: true,
        canAccessPublicAPIs: canAccess,
        hasPaidPlan: user.plan && user.plan !== 'Free',
        hasRemoteAccessEnabled: user.enableFullRemoteAccess === true,
        currentPlan: user.plan || 'Free'
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to check public API access:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to check public API access'
      });
    }
  };

  // Register routes with rate limiting and authentication
  router.get('', rateLimitMiddleware, authMiddleware, getUserSettingsHandler as any);
  router.put('/remote-access', rateLimitMiddleware, authMiddleware, updateRemoteAccessHandler as any);
  router.put('/anywhere-access', rateLimitMiddleware, authMiddleware, updateAnywhereAccessHandler as any);
  router.put('/llm-provider', rateLimitMiddleware, authMiddleware, updateLLMProviderHandler as any);
  router.put('/vm', rateLimitMiddleware, authMiddleware, updateVMSettingHandler as any);
  router.get('/can-access-public-apis', rateLimitMiddleware, authMiddleware, canAccessPublicAPIsHandler as any);

  return router;
}

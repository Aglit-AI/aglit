/**
 * User Settings Router
 *
 * Provides endpoints for managing user preferences and settings
 */

import {
  Provider,
  ProviderModelSettings,
  normalizeProviderInput,
  sanitizeAglitRouteTargets,
} from '@aglit-ai/types';
import { Response } from 'express';
import { container } from 'tsyringe';
import { UserInformationService } from '../services/user/user-information-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { oauthAuth, AuthenticatedRequest } from '../middleware/oauth-auth-middleware';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import { SystemSettingsService } from '../services/system-settings-service';
import { customerHostPrincipal } from '../services/user/customer-host-owner';
import { LocalHostTargetError } from '../standalone/local-host-shell-target';
import type { LocalModelAccountReference } from './local-model-accounts-router';
import {
  LocalGuestSetupError,
  readLocalGuestSetup,
  saveLocalGuestSetup,
} from '../services/user/local-guest-setup-service';

/**
 * Dependencies for user settings router
 */
export interface UserSettingsRouterDependencies {
  userService: UserInformationService;
  storageManager: FileStorageManager;
  localAccounts?: (ownerId: string) => readonly LocalModelAccountReference[];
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
    enableCSRF: false,
  });
  const router = baseRouter.getRawRouter();

  // Create authentication and rate limiting middleware
  const authMiddleware = oauthAuth(storageManager, false);
  const rateLimitMiddleware = standardRateLimit;

  router.get(
    '/local-guest',
    rateLimitMiddleware,
    authMiddleware,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const principal = await customerHostPrincipal(storageManager, req);
        return res.json({
          success: true,
          setup: await readLocalGuestSetup(storageManager, principal.ownerId),
        });
      } catch (error) {
        if (error instanceof LocalHostTargetError)
          return res.status(error.status).json({ error: error.message });
        if (error instanceof LocalGuestSetupError)
          return res.status(error.status).json({ error: error.message });
        return res.status(500).json({ error: 'Could not read local guest setup' });
      }
    }
  );

  router.put(
    '/local-guest',
    rateLimitMiddleware,
    authMiddleware,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const principal = await customerHostPrincipal(storageManager, req);
        const setup = await saveLocalGuestSetup(
          storageManager,
          principal.ownerId,
          principal.ownerEmail,
          req.body,
          deps.localAccounts ? {
            accounts: deps.localAccounts,
            assertOwner: async () => {
              const current = await customerHostPrincipal(storageManager, req);
              if (current.oauthSessionId !== principal.oauthSessionId || current.ownerId !== principal.ownerId)
                throw new LocalGuestSetupError('Customer login changed', 401);
            },
          } : undefined
        );
        return res.json({ success: true, setup });
      } catch (error) {
        if (error instanceof LocalHostTargetError)
          return res.status(error.status).json({ error: error.message });
        if (error instanceof LocalGuestSetupError)
          return res.status(error.status).json({ error: error.message });
        return res.status(500).json({ error: 'Could not save local guest setup' });
      }
    }
  );

  /**
   * GET /user/settings
   * Get current user settings
   */
  const getUserSettingsHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      // For local desktop access, use default user if not OAuth authenticated
      const userId = req.userId || 'default-user';

      const { user } = await userService.getUser(userId);
      const systemSettingsService = container.resolve(SystemSettingsService);
      const systemSettings = await systemSettingsService.getSettings();

      const providerSettings = systemSettings.providerSettings ?? {};
      const anywhereAccess =
        typeof systemSettings.enableAnywhereAccess === 'boolean'
          ? systemSettings.enableAnywhereAccess
          : user.enableAnywhereAccess || false;
      const runInVirtualMachine =
        typeof systemSettings.runInVirtualMachine === 'boolean'
          ? systemSettings.runInVirtualMachine
          : false;

      res.json({
        success: true,
        settings: {
          providerSettings,
          enableAnywhereAccess: anywhereAccess,
          runInVirtualMachine,
          plan: user.plan || 'Free',
        },
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
        },
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to get settings:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve user settings',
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
          message: 'Authentication required',
        });
      }

      const { providerSettings: requestProviderSettings } = req.body as {
        providerSettings?: ProviderModelSettings;
      };

      const normalizedProviderSettings =
        requestProviderSettings && typeof requestProviderSettings === 'object'
          ? {
              chatProvider:
                typeof requestProviderSettings.chatProvider === 'string'
                  ? (normalizeProviderInput(requestProviderSettings.chatProvider) ?? undefined)
                  : undefined,
              chatModel:
                typeof requestProviderSettings.chatModel === 'string'
                  ? requestProviderSettings.chatModel
                  : undefined,
              aglitRouteTargets: Array.isArray(requestProviderSettings.aglitRouteTargets)
                ? sanitizeAglitRouteTargets(requestProviderSettings.aglitRouteTargets)
                : undefined,
              visionProvider:
                typeof requestProviderSettings.visionProvider === 'string'
                  ? (normalizeProviderInput(requestProviderSettings.visionProvider) ?? undefined)
                  : undefined,
              visionModel:
                typeof requestProviderSettings.visionModel === 'string'
                  ? requestProviderSettings.visionModel
                  : undefined,
            }
          : undefined;

      if (
        normalizedProviderSettings &&
        requestProviderSettings &&
        typeof requestProviderSettings.chatProvider === 'string' &&
        !normalizedProviderSettings.chatProvider &&
        requestProviderSettings.chatProvider.trim() !== ''
      ) {
        const allowedProviders = [
          'aglit',
          'claude',
          'codex',
          'gemini',
          'copilot',
          'qwen',
          'ollama',
          'anthropic',
          'openai',
          'google',
          'github',
        ];
        return res.status(400).json({
          error: 'Bad Request',
          message: `provider must be one of: ${allowedProviders.join(', ')}`,
        });
      }

      const systemSettingsService = container.resolve(SystemSettingsService);
      if (normalizedProviderSettings) {
        await systemSettingsService.updateSettings({
          providerSettings: normalizedProviderSettings,
        });
      }

      const response = await userService.getUser(req.userId);
      const settings = await systemSettingsService.getSettings();
      const providerSettings = settings.providerSettings ?? {};

      console.log(`✅ [UserSettings] Updated providerSettings for user ${req.userEmail}`);

      res.json({
        success: true,
        message: 'Provider settings updated successfully',
        settings: {
          providerSettings,
        },
        user: response.user,
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to update LLM provider:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update LLM provider',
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
          message: 'Authentication required',
        });
      }

      const { runInVirtualMachine } = req.body as UpdateVMSettingRequest;

      if (typeof runInVirtualMachine !== 'boolean') {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'runInVirtualMachine must be a boolean value',
        });
      }

      const systemSettingsService = container.resolve(SystemSettingsService);
      await systemSettingsService.updateSettings({ runInVirtualMachine });

      const { user } = await userService.getUser(req.userId);

      console.log(
        `✅ [UserSettings] Updated VM setting via system settings for user ${req.userEmail}: ${runInVirtualMachine}`
      );

      res.json({
        success: true,
        message: 'VM setting updated successfully',
        settings: {
          runInVirtualMachine,
        },
        user,
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to update VM setting:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update VM setting',
      });
    }
  };

  /**
   * PUT /user/settings/anywhere-access
   * Update anywhere access setting (for Web/Mobile app access to all agents)
   */
  const updateAnywhereAccessHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!req.userId) {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Authentication required',
        });
      }

      const { enableAnywhereAccess } = req.body as UpdateAnywhereAccessRequest;

      if (typeof enableAnywhereAccess !== 'boolean') {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'enableAnywhereAccess must be a boolean value',
        });
      }

      const { user } = await userService.getUser(req.userId);
      const isEligibleForEnable =
        userService.hasPaidPlan(user) || userService.hasActiveAnywhereAccessShareUnlock(user);

      if (enableAnywhereAccess && !isEligibleForEnable) {
        return res.status(403).json({
          success: false,
          error: 'ANYWHERE_ACCESS_ENTITLEMENT_REQUIRED',
          message:
            'Anywhere Access requires a paid plan or an active social share unlock from desktop settings.',
        });
      }

      const response = await userService.updateAnywhereAccessSetting(
        req.userId,
        enableAnywhereAccess
      );

      console.log(
        `✅ [UserSettings] Updated anywhere access for user ${req.userEmail}: ${enableAnywhereAccess}`
      );

      res.json({
        success: true,
        message: 'Anywhere access setting updated successfully',
        user: response.user,
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to update anywhere access:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update anywhere access setting',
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
          message: 'Authentication required',
        });
      }

      const canAccess = await userService.canAccessPublicAPIs(req.userId);
      const { user } = await userService.getUser(req.userId);

      res.json({
        success: true,
        canAccessPublicAPIs: canAccess,
        hasPaidPlan: user.plan && user.plan !== 'Free',
        hasRemoteAccessEnabled: user.enableAnywhereAccess === true,
        currentPlan: user.plan || 'Free',
      });
    } catch (error: any) {
      console.error('❌ [UserSettings] Failed to check public API access:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to check public API access',
      });
    }
  };

  // Register routes with rate limiting and authentication
  router.get('', rateLimitMiddleware, authMiddleware, getUserSettingsHandler as any);
  router.put(
    '/anywhere-access',
    rateLimitMiddleware,
    authMiddleware,
    updateAnywhereAccessHandler as any
  );
  router.put('/llm-provider', rateLimitMiddleware, authMiddleware, updateLLMProviderHandler as any);
  router.put('/vm', rateLimitMiddleware, authMiddleware, updateVMSettingHandler as any);
  router.get(
    '/can-access-public-apis',
    rateLimitMiddleware,
    authMiddleware,
    canAccessPublicAPIsHandler as any
  );

  return baseRouter.getRouter();
}

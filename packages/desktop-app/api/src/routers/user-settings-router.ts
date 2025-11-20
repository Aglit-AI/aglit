/**
 * User Settings Router
 *
 * Provides endpoints for managing user preferences and settings
 */

import { Provider } from '@aglit-ai/types';
import { Request, Response } from 'express';
import { container } from 'tsyringe';
import { UserInformationService } from '../services/user/user-information-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { oauthAuth, AuthenticatedRequest } from '../middleware/oauth-auth-middleware';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import { SystemSettingsService } from '../services/system-settings-service';

/**
 * Dependencies for user settings router
 */
export interface UserSettingsRouterDependencies {
  userService: UserInformationService;
  storageManager: FileStorageManager;
}

const normalizeProviderInput = (value: unknown): Provider | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const lower = trimmed.toLowerCase();
  if (['claude', 'anthropic'].includes(lower)) {
    return 'claude';
  }
  if (['codex', 'openai'].includes(lower)) {
    return 'codex';
  }
  if (lower === 'gemini') {
    return 'gemini';
  }
  return undefined;
};

const mapProviderForCompatibility = (
  value: string | null | undefined
): 'anthropic' | 'openai' | 'google' | undefined => {
  if (!value) {
    return undefined;
  }
  const lower = value.trim().toLowerCase();
  if (['claude', 'anthropic'].includes(lower)) {
    return 'anthropic';
  }
  if (['codex', 'openai'].includes(lower)) {
    return 'openai';
  }
  if (lower === 'gemini') {
    return 'google';
  }
  return undefined;
};

/**
 * Request body for updating LLM provider
 */
export interface UpdateLLMProviderRequest {
  llmProvider?: 'anthropic' | 'openai' | 'google';
  provider?: string;
  model?: string | null;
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
    enableCSRF: false, // Disable automatic CSRF, we'll handle middleware manually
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
      const systemSettingsService = container.resolve(SystemSettingsService);
      const systemSettings = await systemSettingsService.getSettings();

      const provider =
        typeof systemSettings.provider === 'string' ? systemSettings.provider : undefined;
      const model =
        typeof systemSettings.model === 'string' && systemSettings.model.trim().length > 0
          ? systemSettings.model
          : undefined;
      const compatibilityProvider =
        provider !== undefined
          ? mapProviderForCompatibility(provider)
          : mapProviderForCompatibility(user.llmProvider);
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
          provider: provider ?? null,
          model: model ?? null,
          llmProvider: compatibilityProvider || 'anthropic',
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

      const {
        provider: providerInput,
        llmProvider,
        model: rawModel,
      } = req.body as UpdateLLMProviderRequest;

      const hasProviderInput = providerInput !== undefined || llmProvider !== undefined;
      let normalizedProvider: Provider | undefined;

      if (hasProviderInput) {
        normalizedProvider =
          providerInput !== undefined
            ? normalizeProviderInput(providerInput)
            : normalizeProviderInput(llmProvider);

        if (!normalizedProvider) {
          const allowedProviders = ['claude', 'codex', 'gemini', 'anthropic', 'openai', 'google'];
          return res.status(400).json({
            error: 'Bad Request',
            message: `provider must be one of: ${allowedProviders.join(', ')}`,
          });
        }
      } else {
        normalizedProvider = undefined;
      }

      const sanitizedModel =
        typeof rawModel === 'string' && rawModel.trim().length > 0 ? rawModel.trim() : undefined;

      const systemSettingsService = container.resolve(SystemSettingsService);
      const updates: Partial<{ provider: Provider; model?: string }> = {};
      if (normalizedProvider) {
        updates.provider = normalizedProvider;
      }
      if (rawModel !== undefined) {
        updates.model = sanitizedModel;
      }
      if (Object.keys(updates).length > 0) {
        await systemSettingsService.updateSettings(updates);
      }

      const response = await userService.getUser(req.userId);
      const settings = await systemSettingsService.getSettings();
      const provider =
        typeof settings.provider === 'string' ? settings.provider : (normalizedProvider ?? null);
      const model =
        typeof settings.model === 'string' && settings.model.trim().length > 0
          ? settings.model
          : (sanitizedModel ?? null);
      const compatibilityProvider = provider ? mapProviderForCompatibility(provider) : undefined;

      console.log(
        `✅ [UserSettings] Updated provider for user ${req.userEmail}: ${provider}${model ? ` (model: ${model})` : ''}`
      );

      res.json({
        success: true,
        message: 'Provider settings updated successfully',
        settings: {
          provider,
          model,
          ...(compatibilityProvider ? { llmProvider: compatibilityProvider } : {}),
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
   *
   * Available to all signed-in users (no subscription requirement)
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

      // Update setting - no subscription check required (available to all signed-in users)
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

  return router;
}

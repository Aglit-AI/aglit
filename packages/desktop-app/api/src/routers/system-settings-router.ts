/**
 * System Settings Router
 *
 * Handles local system-level settings without OAuth complexity.
 * Used for desktop app settings like LLM provider and anywhere access.
 */

import { Request, Response } from 'express';
import { UserInformationService } from '../services/user/user-information-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

const DEFAULT_USER_ID = 'default-user';

export interface SystemSettingsRouterDependencies {
  userService: UserInformationService;
}

export function createSystemSettingsRouter(
  deps: SystemSettingsRouterDependencies,
  config?: BaseRouterConfig
) {
  const { userService } = deps;

  const baseRouter = new BaseRouter({
    prefix: '',
    ...config
  });

  const router = baseRouter.getRouter();

  /**
   * GET /system/settings
   * Get current system settings
   */
  const getSettingsHandler = async (req: Request, res: Response) => {
    try {
      const { user } = await userService.getUser(DEFAULT_USER_ID);

      res.json({
        success: true,
        settings: {
          llmProvider: user.llmProvider || 'anthropic',
          enableAnywhereAccess: user.enableAnywhereAccess || false,
        }
      });
    } catch (error: any) {
      console.error('❌ [SystemSettings] Failed to get settings:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve settings'
      });
    }
  };

  /**
   * PUT /system/settings/llm-provider
   * Update LLM provider preference
   */
  const updateLLMProviderHandler = async (req: Request, res: Response) => {
    try {
      const { llmProvider } = req.body as { llmProvider: 'anthropic' | 'openai' };

      if (!llmProvider || !['anthropic', 'openai'].includes(llmProvider)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid llmProvider. Must be "anthropic" or "openai"'
        });
      }

      await userService.updateUser(DEFAULT_USER_ID, { llmProvider });

      console.log(`✅ [SystemSettings] LLM provider updated to: ${llmProvider}`);

      res.json({
        success: true,
        message: 'LLM provider updated successfully',
        llmProvider
      });
    } catch (error: any) {
      console.error('❌ [SystemSettings] Failed to update LLM provider:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update LLM provider'
      });
    }
  };

  /**
   * PUT /system/settings/anywhere-access
   * Update anywhere access setting
   */
  const updateAnywhereAccessHandler = async (req: Request, res: Response) => {
    try {
      const { enableAnywhereAccess } = req.body as { enableAnywhereAccess: boolean };

      if (typeof enableAnywhereAccess !== 'boolean') {
        return res.status(400).json({
          success: false,
          error: 'Invalid enableAnywhereAccess. Must be a boolean'
        });
      }

      await userService.updateUser(DEFAULT_USER_ID, { enableAnywhereAccess });

      console.log(`✅ [SystemSettings] Anywhere access ${enableAnywhereAccess ? 'enabled' : 'disabled'}`);

      res.json({
        success: true,
        message: 'Anywhere access setting updated successfully',
        enableAnywhereAccess
      });
    } catch (error: any) {
      console.error('❌ [SystemSettings] Failed to update anywhere access:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update anywhere access'
      });
    }
  };

  // Register routes (no auth middleware needed for local system settings)
  router.get('', getSettingsHandler);
  router.put('/llm-provider', updateLLMProviderHandler);
  router.put('/anywhere-access', updateAnywhereAccessHandler);

  return router;
}

/**
 * Setup Router
 * API endpoints for standardized tool provider setup management
 */

import { Router, Request, Response } from 'express';
import { container } from 'tsyringe';
import { SetupManager } from '../services/setup-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { SetupContext } from '../tools/types/setup.js';

export interface SetupRouterConfig {
  enableSetupAPI?: boolean;
}

export function createSetupRouter(config: SetupRouterConfig = {}) {
  const router = Router();

  // Initialize dependencies
  let setupManager: SetupManager;
  let toolRegistry: ToolRegistry;

  // Middleware to ensure dependencies are available
  router.use((req, res, next) => {
    try {
      if (!setupManager) {
        toolRegistry = container.resolve('ToolRegistry') as ToolRegistry;
        setupManager = new SetupManager(toolRegistry);
        container.registerInstance('SetupManager', setupManager);
      }
      next();
    } catch (error) {
      console.error('Setup router dependency initialization failed:', error);
      res.status(500).json({
        success: false,
        error: 'Setup service not available'
      });
    }
  });

  // Helper function to build setup context from request
  function buildSetupContext(req: Request): SetupContext {
    const { userId = 'default-user' } = req.query;

    // Detect operating system from user agent or use server platform
    let operatingSystem: 'macos' | 'windows' | 'linux' = 'linux';
    const userAgent = req.headers['user-agent'] || '';

    if (userAgent.includes('Mac')) {
      operatingSystem = 'macos';
    } else if (userAgent.includes('Windows')) {
      operatingSystem = 'windows';
    } else if (process.platform === 'darwin') {
      operatingSystem = 'macos';
    } else if (process.platform === 'win32') {
      operatingSystem = 'windows';
    }

    return {
      userId: userId as string,
      providerId: req.params.providerId || '',
      operatingSystem,
      userPreferences: req.body.userPreferences || {},
      existingConnections: req.body.existingConnections || {}
    };
  }

  // GET /setup/providers - List all providers and their setup status
  router.get('/providers', async (req: Request, res: Response) => {
    try {
      const context = buildSetupContext(req);
      const summary = await setupManager.getAllProviderSetupStatus(context);

      res.json({
        success: true,
        data: summary
      });
    } catch (error) {
      console.error('Failed to get provider setup status:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve provider setup status',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // GET /setup/providers/available - List available providers with basic info
  router.get('/providers/available', async (req: Request, res: Response) => {
    try {
      const providers = setupManager.getAvailableProviders();

      res.json({
        success: true,
        data: {
          providers,
          total: providers.length
        }
      });
    } catch (error) {
      console.error('Failed to get available providers:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve available providers',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // GET /setup/providers/:providerId - Get setup status for specific provider
  router.get('/providers/:providerId', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const context = buildSetupContext(req);

      const providerInfo = await setupManager.getProviderSetupStatus(providerId, context);

      if (!providerInfo) {
        return res.status(404).json({
          success: false,
          error: `Provider '${providerId}' not found`
        });
      }

      res.json({
        success: true,
        data: providerInfo
      });
    } catch (error) {
      console.error(`Failed to get setup status for provider ${req.params.providerId}:`, error);
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve provider setup status',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // POST /setup/providers/:providerId/initiate - Start setup for a provider
  router.post('/providers/:providerId/initiate', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const context = buildSetupContext(req);
      const params = req.body.params || {};

      const result = await setupManager.initiateProviderSetup(providerId, params, context);

      res.json({
        success: result.success,
        data: result
      });
    } catch (error) {
      console.error(`Failed to initiate setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({
        success: false,
        error: 'Failed to initiate provider setup',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // POST /setup/providers/:providerId/complete - Complete setup for a provider
  router.post('/providers/:providerId/complete', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const context = buildSetupContext(req);
      const params = req.body.params || {};

      if (!params || Object.keys(params).length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Setup completion parameters are required'
        });
      }

      const result = await setupManager.completeProviderSetup(providerId, params, context);

      res.json({
        success: result.success,
        data: result
      });
    } catch (error) {
      console.error(`Failed to complete setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({
        success: false,
        error: 'Failed to complete provider setup',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // POST /setup/providers/:providerId/reset - Reset setup for a provider
  router.post('/providers/:providerId/reset', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const context = buildSetupContext(req);

      const result = await setupManager.resetProviderSetup(providerId, context);

      res.json({
        success: result.success,
        data: result
      });
    } catch (error) {
      console.error(`Failed to reset setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({
        success: false,
        error: 'Failed to reset provider setup',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // GET /setup/providers/:providerId/wizard - Get setup wizard flow
  router.get('/providers/:providerId/wizard', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const steps = await setupManager.getSetupWizardFlow(providerId);

      res.json({
        success: true,
        data: {
          providerId,
          steps,
          totalSteps: steps.length
        }
      });
    } catch (error) {
      console.error(`Failed to get setup wizard for provider ${req.params.providerId}:`, error);
      res.status(500).json({
        success: false,
        error: 'Failed to generate setup wizard',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // POST /setup/providers/:providerId/guide - Get AI-assisted setup instructions
  router.post('/providers/:providerId/guide', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const userContext = req.body.userContext || {};

      const instructions = await setupManager.generateGuidedInstructions(providerId, userContext);

      res.json({
        success: true,
        data: {
          providerId,
          instructions,
          generatedAt: new Date().toISOString()
        }
      });
    } catch (error) {
      console.error(`Failed to generate guided instructions for provider ${req.params.providerId}:`, error);
      res.status(500).json({
        success: false,
        error: 'Failed to generate setup instructions',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // POST /setup/providers/:providerId/validate - Validate setup step
  router.post('/providers/:providerId/validate', async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const { stepId, userInput } = req.body;

      if (!stepId) {
        return res.status(400).json({
          success: false,
          error: 'Step ID is required for validation'
        });
      }

      const validation = await setupManager.validateSetupStep(providerId, stepId, userInput);

      res.json({
        success: true,
        data: validation
      });
    } catch (error) {
      console.error(`Failed to validate setup step for provider ${req.params.providerId}:`, error);
      res.status(500).json({
        success: false,
        error: 'Failed to validate setup step',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // GET /setup/health - Health check for setup system
  router.get('/health', async (req: Request, res: Response) => {
    try {
      const providers = setupManager.getAvailableProviders();

      res.json({
        success: true,
        data: {
          status: 'healthy',
          timestamp: new Date().toISOString(),
          availableProviders: providers.length,
          supportedSetupTypes: ['oauth', 'cli', 'apikey', 'manual']
        }
      });
    } catch (error) {
      console.error('Setup health check failed:', error);
      res.status(500).json({
        success: false,
        error: 'Setup system health check failed',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // Error handling middleware
  router.use((error: any, req: Request, res: Response, next: any) => {
    console.error('Setup router error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal setup system error',
      details: error instanceof Error ? error.message : 'Unknown error'
    });
  });

  return router;
}
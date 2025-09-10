import { OAuthManager } from '../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router.js';
import { UserToolsService } from './services/user-tools-service.js';

export interface UserRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
}

export function createUserRouter(deps: UserRouterDependencies, config?: BaseRouterConfig) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'user'
  });

  // Initialize services
  const userToolsService = new UserToolsService(deps.oauthManager, deps.toolRegistry);

  // Get all available tools for a user (using default user ID)
  const getUserToolsHandler = async (req: any, res: any) => {
    try {
      // Use default user ID for now - will be extracted from cookie in the future
      const result = await userToolsService.getUserTools('default-user');
      res.json(result);
    } catch (error) {
      console.error('Get user tools error:', error);
      res.status(500).json({ error: 'Failed to get user tools' });
    }
  };

  // Register unified routes that work for both REST and IPC
  baseRouter.registerRoutes([
    {
      path: '/tools',
      method: 'GET',
      handler: getUserToolsHandler,
      ipcChannel: 'getUserTools'
    }
  ]);

  return baseRouter.getRouter();
}

import { Router } from 'express';

import { OAuthManager } from '../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { UserToolsService } from './services/user-tools-service.js';

export interface UserRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
}

export function createUserRouter(deps: UserRouterDependencies) {
  const router = Router();

  // Initialize services
  const userToolsService = new UserToolsService(deps.oauthManager, deps.toolRegistry);

  // Get all available tools for a user (using default user ID)
  router.get('/tools', async (req, res) => {
    try {
      // Use default user ID for now - will be extracted from cookie in the future
      const result = await userToolsService.getUserTools('default-user');
      res.json(result);
    } catch (error) {
      console.error('Get user tools error:', error);
      res.status(500).json({ error: 'Failed to get user tools' });
    }
  });

  return router;
}

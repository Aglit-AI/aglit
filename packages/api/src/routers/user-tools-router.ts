import { container } from 'tsyringe';
import { UserToolsService } from '../services/tool/user-tools-service';
import { OAuthManager } from '../tools/auth/oauth-manager';
import { ToolRegistry } from '../tools/tool-registry';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface UserToolsRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
}

export function createUserToolsRouter(deps: UserToolsRouterDependencies, config: BaseRouterConfig) {
  const baseRouter = new BaseRouter(config);

  // Initialize services
  const userToolsService = container.resolve(UserToolsService);

  // Get all available tools for a user (using default user ID)
  const getUserToolsHandler = async (req: any, res: any) => {
    try {
      // Use default user ID for now - will be extracted from cookie in the future
      const result = await userToolsService.getUserTools('default-user');

      // Also include custom tools in the main response
      const customTools = await userToolsService.getCustomTools('default-user');

      res.json({
        ...result,
        customTools
      });
    } catch (error) {
      console.error('Get user tools error:', error);
      res.status(500).json({ error: 'Failed to get user tools' });
    }
  };

  // Create tool
  const createToolHandler = async (req: any, res: any) => {
    try {
      const tool = await userToolsService.saveCustomTool('default-user', req.body);
      res.status(201).json(tool);
    } catch (error) {
      console.error('Create tool error:', error);
      res.status(500).json({ error: 'Failed to create tool' });
    }
  };

  // Update tool
  const updateToolHandler = async (req: any, res: any) => {
    try {
      const { toolId } = req.params;
      const tool = await userToolsService.updateCustomTool('default-user', toolId, req.body);
      res.json(tool);
    } catch (error) {
      console.error('Update tool error:', error);
      res.status(500).json({ error: 'Failed to update tool' });
    }
  };

  // Delete tool
  const deleteToolHandler = async (req: any, res: any) => {
    try {
      const { toolId } = req.params;
      const deleted = await userToolsService.deleteCustomTool('default-user', toolId);
      if (!deleted) {
        return res.status(404).json({ error: 'Tool not found' });
      }
      res.json({ success: true, message: 'Tool deleted successfully' });
    } catch (error) {
      console.error('Delete tool error:', error);
      res.status(500).json({ error: 'Failed to delete tool' });
    }
  };

  // Register unified routes that work for both REST and IPC
  baseRouter.registerRoutes([
    {
      path: '/tools',
      method: 'GET',
      handler: getUserToolsHandler
    },
    {
      path: '/tools',
      method: 'POST',
      handler: createToolHandler
    },
    {
      path: '/tools/:toolId',
      method: 'PUT',
      handler: updateToolHandler
    },
    {
      path: '/tools/:toolId',
      method: 'DELETE',
      handler: deleteToolHandler
    },
  ]);

  return baseRouter.getRouter();
}

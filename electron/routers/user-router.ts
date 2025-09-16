import { container } from 'tsyringe';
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
  const userToolsService = container.resolve(UserToolsService);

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

  // Custom tool handlers
  const saveCustomToolHandler = async (req: any, res: any) => {
    try {
      const userId = 'default-user'; // TODO: Extract from auth
      const createToolResult = req.body;
      
      if (!createToolResult) {
        return res.status(400).json({ error: 'create_tool result data is required' });
      }

      const customTool = await userToolsService.saveCustomTool(userId, createToolResult);
      res.json({ 
        success: true, 
        tool: customTool,
        message: `Custom tool '${customTool.name}' saved successfully` 
      });
    } catch (error) {
      console.error('Save custom tool error:', error);
      res.status(500).json({ error: 'Failed to save custom tool' });
    }
  };

  const getCustomToolsHandler = async (req: any, res: any) => {
    try {
      const userId = 'default-user'; // TODO: Extract from auth
      const customTools = await userToolsService.getCustomTools(userId);
      res.json({ 
        tools: customTools,
        count: customTools.length 
      });
    } catch (error) {
      console.error('Get custom tools error:', error);
      res.status(500).json({ error: 'Failed to get custom tools' });
    }
  };

  const getCustomToolHandler = async (req: any, res: any) => {
    try {
      const userId = 'default-user'; // TODO: Extract from auth
      const { toolId } = req.params;
      
      const customTool = await userToolsService.getCustomTool(userId, toolId);
      if (!customTool) {
        return res.status(404).json({ error: 'Custom tool not found' });
      }
      
      res.json({ tool: customTool });
    } catch (error) {
      console.error('Get custom tool error:', error);
      res.status(500).json({ error: 'Failed to get custom tool' });
    }
  };

  const deleteCustomToolHandler = async (req: any, res: any) => {
    try {
      const userId = 'default-user'; // TODO: Extract from auth
      const { toolId } = req.params;
      
      const deleted = await userToolsService.deleteCustomTool(userId, toolId);
      if (!deleted) {
        return res.status(404).json({ error: 'Custom tool not found' });
      }
      
      res.json({ 
        success: true,
        message: 'Custom tool deleted successfully' 
      });
    } catch (error) {
      console.error('Delete custom tool error:', error);
      res.status(500).json({ error: 'Failed to delete custom tool' });
    }
  };

  const testCustomToolHandler = async (req: any, res: any) => {
    try {
      const userId = 'default-user'; // TODO: Extract from auth
      const { toolId } = req.params;
      const testParams = req.body || {};
      
      const testResult = await userToolsService.testCustomTool(userId, toolId, testParams);
      res.json(testResult);
    } catch (error) {
      console.error('Test custom tool error:', error);
      res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to test custom tool' });
    }
  };

  // Register unified routes that work for both REST and IPC
  baseRouter.registerRoutes([
    {
      path: '/tools',
      method: 'GET',
      handler: getUserToolsHandler,
      ipcChannel: 'getUserTools'
    },
    // Custom tool routes
    {
      path: '/tools/custom',
      method: 'POST',
      handler: saveCustomToolHandler,
      ipcChannel: 'saveCustomTool'
    },
    {
      path: '/tools/custom',
      method: 'GET',
      handler: getCustomToolsHandler,
      ipcChannel: 'getCustomTools'
    },
    {
      path: '/tools/custom/:toolId',
      method: 'GET',
      handler: getCustomToolHandler,
      ipcChannel: 'getCustomTool'
    },
    {
      path: '/tools/custom/:toolId',
      method: 'DELETE',
      handler: deleteCustomToolHandler,
      ipcChannel: 'deleteCustomTool'
    },
    {
      path: '/tools/custom/:toolId/test',
      method: 'POST',
      handler: testCustomToolHandler,
      ipcChannel: 'testCustomTool'
    }
  ]);

  return baseRouter.getRouter();
}

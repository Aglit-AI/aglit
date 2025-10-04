import { container } from 'tsyringe';
import { LocalToolsProviderService } from '../services/tool/local-tools-provider-service';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { OAuthManager } from '../services/tool/tools/auth/oauth-manager';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface UserToolsRouterDependencies {
  oauthManager: OAuthManager;
  toolsProviderService: ToolsProviderService;
}

export function createUserToolsRouter(deps: UserToolsRouterDependencies, config: BaseRouterConfig) {
  const baseRouter = new BaseRouter(config);

  // Initialize services
  const userToolsService = container.resolve(LocalToolsProviderService);
  const toolsProviderService = deps.toolsProviderService || container.resolve(ToolsProviderService);

  // Get all available tools for a user (using default user ID)
  const getUserToolsHandler = async (req: any, res: any) => {
    try {
      // Use default user ID for now - will be extracted from cookie in the future
      const userId = 'default-user';

      const allTools = await toolsProviderService.getAllProviderTools();

      const availableTools: any[] = [];
      const unavailableTools: Array<any & { reason: string }> = [];

      for (const tool of allTools) {
        if (tool.requiresAuth) {
          const oauthProviderId = await toolsProviderService.getOAuthProviderIdForTool(tool.name);
          const connection = oauthProviderId
            ? deps.oauthManager.getConnection(userId, oauthProviderId)
            : null;

          if (connection) {
            availableTools.push(tool);
          } else {
            unavailableTools.push({ ...tool, reason: 'Authentication required' });
          }
        } else {
          availableTools.push(tool);
        }
      }

      const result = {
        tools: availableTools,
        unavailableTools,
        total: availableTools.length + unavailableTools.length,
        available: availableTools.length,
        unavailable: unavailableTools.length,
      };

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
      const { version } = req.query;
      const versionNumber = version ? parseInt(version, 10) : undefined;

      const deleted = await userToolsService.deleteCustomTool('default-user', toolId, versionNumber);
      if (!deleted) {
        return res.status(404).json({ error: 'Tool not found' });
      }
      res.json({ success: true, message: 'Tool deleted successfully' });
    } catch (error) {
      console.error('Delete tool error:', error);
      res.status(500).json({ error: 'Failed to delete tool' });
    }
  };

  // Get tool versions
  const getToolVersionsHandler = async (req: any, res: any) => {
    try {
      const { toolId } = req.params;
      const versions = await userToolsService.getCustomToolVersions('default-user', toolId);
      res.json({ versions });
    } catch (error) {
      console.error('Get tool versions error:', error);
      res.status(500).json({ error: 'Failed to get tool versions' });
    }
  };

  // Get tool metadata
  const getToolMetadataHandler = async (req: any, res: any) => {
    try {
      const { toolId } = req.params;
      const metadata = await userToolsService.getCustomToolMetadata('default-user', toolId);
      if (!metadata) {
        return res.status(404).json({ error: 'Tool not found' });
      }
      res.json(metadata);
    } catch (error) {
      console.error('Get tool metadata error:', error);
      res.status(500).json({ error: 'Failed to get tool metadata' });
    }
  };

  // Rollback to version
  const rollbackToVersionHandler = async (req: any, res: any) => {
    try {
      const { toolId } = req.params;
      const { version } = req.body;
      if (typeof version !== 'number') {
        return res.status(400).json({ error: 'Version number is required' });
      }

      const tool = await userToolsService.rollbackToVersion('default-user', toolId, version);
      res.json(tool);
    } catch (error) {
      console.error('Rollback tool error:', error);
      res.status(500).json({ error: 'Failed to rollback tool' });
    }
  };

  // Get specific tool version
  const getToolVersionHandler = async (req: any, res: any) => {
    try {
      const { toolId } = req.params;
      const { version } = req.query;
      const versionNumber = version ? parseInt(version, 10) : undefined;

      const tool = await userToolsService.getCustomTool('default-user', toolId, versionNumber);
      if (!tool) {
        return res.status(404).json({ error: 'Tool or version not found' });
      }
      res.json(tool);
    } catch (error) {
      console.error('Get tool version error:', error);
      res.status(500).json({ error: 'Failed to get tool version' });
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
      method: 'GET',
      handler: getToolVersionHandler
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
    {
      path: '/tools/:toolId/versions',
      method: 'GET',
      handler: getToolVersionsHandler
    },
    {
      path: '/tools/:toolId/metadata',
      method: 'GET',
      handler: getToolMetadataHandler
    },
    {
      path: '/tools/:toolId/rollback',
      method: 'POST',
      handler: rollbackToVersionHandler
    },
  ]);

  return baseRouter.getRouter();
}

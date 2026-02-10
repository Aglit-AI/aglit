import { container } from 'tsyringe';
import {
  LocalToolsProviderService,
  LOCAL_TOOLS_PROVIDER_ID,
} from '../services/tool/local-tools-provider-service';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { OAuthManager } from '../services/tool/auth/oauth-manager';
import { ToolMetricsService } from '../services/tool/tool-metrics-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import {
  createTypedHandler,
  sendNotFound,
  sendBadRequest,
  sendServerError,
} from '../utils/typed-handler';

export interface UserToolsRouterDependencies {
  oauthManager: OAuthManager;
  toolsProviderService: ToolsProviderService;
  toolMetricsService?: ToolMetricsService;
}

export function createUserToolsRouter(deps: UserToolsRouterDependencies, config: BaseRouterConfig) {
  const baseRouter = new BaseRouter(config);

  // Initialize services
  const userToolsService = container.resolve(LocalToolsProviderService);
  const toolsProviderService = deps.toolsProviderService || container.resolve(ToolsProviderService);
  const toolMetricsService =
    deps.toolMetricsService || container.resolve<ToolMetricsService>(ToolMetricsService);

  // Get all available tools - using typed handler
  // Supports optional ?toolIds=id1,id2,id3 query param to filter results (reduces payload from ~350KB to ~10KB)
  const getUserToolsHandler = createTypedHandler<'/user/tools', 'get'>(async (req, res) => {
    try {
      // Note: For OAuth-required tools, we still check userId for OAuth connections
      const userId = 'default-user'; // Used only for OAuth connection lookups

      // Parse optional toolIds filter from query params
      const toolIdsParam = req.query.toolIds as string | undefined;
      const requestedToolIds = toolIdsParam
        ? new Set(
            toolIdsParam
              .split(',')
              .map(id => id.trim())
              .filter(Boolean)
          )
        : null;

      // Parse minimalSchema flag - returns only name, description, inputSchema (for MCP/LLM calls)
      // This reduces payload from ~185KB to ~140KB by stripping metadata fields
      const minimalSchema = req.query.minimalSchema === 'true';

      // Optional agentId: allows tailoring minimal schemas per agent (e.g., hiding legacy actions).
      const agentId = typeof req.query.agentId === 'string' ? req.query.agentId.trim() : '';

      const isFiltered = requestedToolIds !== null && requestedToolIds.size > 0;
      if (isFiltered) {
        console.log(`[user-tools-router] Filtering to ${requestedToolIds.size} requested tools`);
      }

      const allTools = await toolsProviderService.getAllProviderTools();

      const stripLegacyImageAnalyzeForRootAgent = (tool: any): any => {
        if (!minimalSchema) return tool;
        if (agentId !== 'root-agent') return tool;

        const toolId = typeof tool?.id === 'string' ? tool.id : '';
        const toolName = typeof tool?.name === 'string' ? tool.name : '';
        if (toolId !== 'p1_file' && toolName !== 'p1_file') {
          return tool;
        }

        const cloned = { ...tool };
        // Avoid surfacing the legacy action in the LLM tool list for root-agent.
        // Root-agent (and modern providers) should use native image viewing instead.
        const schema =
          tool?.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : null;
        if (schema) {
          const nextSchema = JSON.parse(JSON.stringify(schema));
          const actionProp = nextSchema?.properties?.action;
          if (actionProp && Array.isArray(actionProp.enum)) {
            actionProp.enum = actionProp.enum.filter((v: any) => v !== 'image_analyze');
          }
          if (nextSchema?.properties && typeof nextSchema.properties === 'object') {
            delete nextSchema.properties.query;
            delete nextSchema.properties.provider;
            delete nextSchema.properties.model;
          }
          cloned.inputSchema = nextSchema;
        }

        cloned.description =
          'Unified file operations tool. Root-agent: image_analyze is disabled (use view_image / normal file viewing).';
        return cloned;
      };

      // Helper to return minimal schema (only what MCP/LLM needs)
      const toMinimalSchema = (tool: any): any => {
        if (!minimalSchema) return tool;
        const minimal = {
          id: tool.id,
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        };
        return stripLegacyImageAnalyzeForRootAgent(minimal);
      };

      const availableTools: any[] = [];
      const unavailableTools: Array<any & { reason: string }> = [];

      for (const tool of allTools) {
        const toolProviderId = (tool.providerId || '').toLowerCase();
        const toolId = typeof tool.id === 'string' ? tool.id : '';
        const toolName = tool.name || '';

        // If filtering, skip tools not in the requested set
        if (isFiltered && !requestedToolIds.has(toolId) && !requestedToolIds.has(toolName)) {
          continue;
        }

        const isLocalCustomTool =
          toolProviderId === LOCAL_TOOLS_PROVIDER_ID ||
          tool.providerType === 'local' ||
          toolId.startsWith('local_');

        if (isLocalCustomTool) {
          continue; // Skip local tools here – they are returned separately via customTools
        }

        if (tool.requiresAuth) {
          const oauthProviderId = await toolsProviderService.getOAuthProviderIdForTool(tool.name);
          const connection = oauthProviderId
            ? deps.oauthManager.getConnection(userId, oauthProviderId)
            : null;

          if (connection) {
            availableTools.push(toMinimalSchema(tool));
          } else {
            unavailableTools.push({ ...toMinimalSchema(tool), reason: 'Authentication required' });
          }
        } else {
          availableTools.push(toMinimalSchema(tool));
        }
      }

      // Custom tools: skip entirely for minimalSchema (p1_custom handles discovery)
      // This saves ~83KB in MCP payload
      let customToolsResponse: any[] = [];
      if (!minimalSchema) {
        let customTools = await userToolsService.getCustomTools();
        if (isFiltered) {
          customTools = customTools.filter((ct: any) => {
            const ctId = ct.id || ct.tool?.id || '';
            const ctName = ct.tool?.name || ct.name || '';
            return requestedToolIds.has(ctId) || requestedToolIds.has(ctName);
          });
        }
        customToolsResponse = customTools;
      }

      // Response type is checked against OpenAPI schema
      res.json({
        tools: availableTools,
        unavailableTools,
        customTools: customToolsResponse as any,
        total: availableTools.length + unavailableTools.length,
        available: availableTools.length,
        unavailable: unavailableTools.length,
      });
    } catch (error) {
      console.error('Get user tools error:', error);
      sendServerError(res, 'Failed to get user tools');
    }
  });

  // Create tool - using typed handler
  const createToolHandler = createTypedHandler<'/user/tools', 'post'>(async (req, res) => {
    try {
      // req.body is typed as CreateToolRequest from OpenAPI schema
      const tool = await userToolsService.saveCustomTool(req.body);
      res.status(201).json(tool as any); // Cast needed for 201 response
    } catch (error) {
      console.error('Create tool error:', error);
      sendServerError(res, 'Failed to create tool');
    }
  });

  // Update tool - using typed handler
  const updateToolHandler = createTypedHandler<'/user/tools/{toolId}', 'put'>(async (req, res) => {
    try {
      const { toolId } = req.params;
      const tool = await userToolsService.updateCustomTool(toolId, req.body);
      res.json(tool as any);
    } catch (error) {
      console.error('Update tool error:', error);
      sendServerError(res, 'Failed to update tool');
    }
  });

  // Delete tool - using typed handler with path and query params
  const deleteToolHandler = createTypedHandler<'/user/tools/{toolId}', 'delete'>(
    async (req, res) => {
      try {
        // req.params.toolId is typed from OpenAPI schema
        const { toolId } = req.params;
        // req.query.version is typed from OpenAPI schema
        const version = req.query.version;
        const versionNumber = version ? parseInt(String(version), 10) : undefined;

        const deleted = await userToolsService.deleteCustomTool(toolId, versionNumber);
        if (!deleted) {
          sendNotFound(res, 'Tool');
          return;
        }
        res.json({ success: true, message: 'Tool deleted successfully' });
      } catch (error) {
        console.error('Delete tool error:', error);
        sendServerError(res, 'Failed to delete tool');
      }
    }
  );

  // Get tool versions - using typed handler
  const getToolVersionsHandler = createTypedHandler<'/user/tools/{toolId}/versions', 'get'>(
    async (req, res) => {
      try {
        const { toolId } = req.params;
        const versions = await userToolsService.getCustomToolVersions(toolId);
        res.json({ versions } as any);
      } catch (error) {
        console.error('Get tool versions error:', error);
        sendServerError(res, 'Failed to get tool versions');
      }
    }
  );

  // Get tool metadata - using typed handler
  const getToolMetadataHandler = createTypedHandler<'/user/tools/{toolId}/metadata', 'get'>(
    async (req, res) => {
      try {
        const { toolId } = req.params;
        const metadata = await userToolsService.getCustomToolMetadata(toolId);
        if (!metadata) {
          sendNotFound(res, 'Tool');
          return;
        }
        res.json(metadata as any);
      } catch (error) {
        console.error('Get tool metadata error:', error);
        sendServerError(res, 'Failed to get tool metadata');
      }
    }
  );

  // Rollback to version - using typed handler
  const rollbackToVersionHandler = createTypedHandler<'/user/tools/{toolId}/rollback', 'post'>(
    async (req, res) => {
      try {
        const { toolId } = req.params;
        const { version } = req.body;
        if (typeof version !== 'number') {
          sendBadRequest(res, 'Version number is required');
          return;
        }

        const tool = await userToolsService.rollbackToVersion(toolId, version);
        res.json(tool as any);
      } catch (error) {
        console.error('Rollback tool error:', error);
        sendServerError(res, 'Failed to rollback tool');
      }
    }
  );

  // Get specific tool version - using typed handler
  const getToolVersionHandler = createTypedHandler<'/user/tools/{toolId}', 'get'>(
    async (req, res) => {
      try {
        const { toolId } = req.params;
        const version = req.query.version;
        const versionNumber = version ? parseInt(String(version), 10) : undefined;

        const tool = await userToolsService.getCustomTool(toolId, versionNumber);
        if (!tool) {
          sendNotFound(res, 'Tool or version');
          return;
        }
        res.json(tool as any);
      } catch (error) {
        console.error('Get tool version error:', error);
        sendServerError(res, 'Failed to get tool version');
      }
    }
  );

  // Get tool metrics - using typed handler
  const getToolMetricsHandler = createTypedHandler<'/user/tools/metrics', 'get'>(
    async (_req, res) => {
      try {
        const metrics = await toolMetricsService.getAllMetrics();
        res.json({ metrics } as any);
      } catch (error) {
        console.error('Get tool metrics error:', error);
        sendServerError(res, 'Failed to load tool metrics');
      }
    }
  );

  // Register unified routes that work for both REST and IPC
  baseRouter.registerRoutes([
    {
      path: '/tools',
      method: 'GET',
      handler: getUserToolsHandler,
    },
    {
      path: '/tools',
      method: 'POST',
      handler: createToolHandler,
    },
    {
      path: '/tools/metrics',
      method: 'GET',
      handler: getToolMetricsHandler,
    },
    {
      path: '/tools/:toolId',
      method: 'GET',
      handler: getToolVersionHandler,
    },
    {
      path: '/tools/:toolId',
      method: 'PUT',
      handler: updateToolHandler,
    },
    {
      path: '/tools/:toolId',
      method: 'DELETE',
      handler: deleteToolHandler,
    },
    {
      path: '/tools/:toolId/versions',
      method: 'GET',
      handler: getToolVersionsHandler,
    },
    {
      path: '/tools/:toolId/metadata',
      method: 'GET',
      handler: getToolMetadataHandler,
    },
    {
      path: '/tools/:toolId/rollback',
      method: 'POST',
      handler: rollbackToVersionHandler,
    },
  ]);

  return baseRouter.getRouter();
}

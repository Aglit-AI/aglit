import { container } from 'tsyringe';
import {
  LocalToolsProviderService,
  LOCAL_TOOLS_PROVIDER_ID,
} from '../services/tool/local-tools-provider-service';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { OAuthManager } from '../services/tool/auth/oauth-manager';
import { FacebookOAuthProvider } from '../services/tool/auth/facebook-oauth-provider';
import { LinkedInOAuthProvider } from '../services/tool/auth/linkedin-oauth-provider';
import { MicrosoftOAuthProvider } from '../services/tool/auth/microsoft-oauth-provider';
import { ToolMetricsService } from '../services/tool/tool-metrics-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { listToolIdentifierCandidates } from '../utils/tool-identifier-candidates';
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
  const TOOL_OAUTH_USER_ID = 'default-user';
  const ensureToolOAuthProviders = () => {
    if (deps.oauthManager.getProvider('facebook')) {
      // already registered
    } else {
      deps.oauthManager.registerProvider(new FacebookOAuthProvider());
    }
    if (deps.oauthManager.getProvider('linkedin')) {
      // already registered
    } else {
      deps.oauthManager.registerProvider(new LinkedInOAuthProvider());
    }
    if (deps.oauthManager.getProvider('microsoft')) {
      return;
    }
    deps.oauthManager.registerProvider(new MicrosoftOAuthProvider());
  };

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
      const userId = TOOL_OAUTH_USER_ID; // Used only for OAuth connection lookups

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
      const requestedToolIdCandidates =
        requestedToolIds && requestedToolIds.size > 0
          ? new Set(
              Array.from(requestedToolIds)
                .flatMap(id => listToolIdentifierCandidates(id))
                .map(id => id.toLowerCase())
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

      const matchesRequestedToolIds = (
        ...identifiers: Array<string | undefined | null>
      ): boolean => {
        if (!isFiltered || !requestedToolIdCandidates || requestedToolIdCandidates.size === 0) {
          return true;
        }

        for (const identifier of identifiers) {
          const candidates = listToolIdentifierCandidates(identifier);
          if (
            candidates.some(candidate => requestedToolIdCandidates.has(candidate.toLowerCase()))
          ) {
            return true;
          }
        }
        return false;
      };

      const allTools = await toolsProviderService.getAllProviderTools();

      // Helper to return minimal schema (only what MCP/LLM needs)
      const toMinimalSchema = (tool: any): any => {
        if (!minimalSchema) return tool;
        const propertiesByAction =
          tool &&
          tool.propertiesByAction &&
          typeof tool.propertiesByAction === 'object' &&
          !Array.isArray(tool.propertiesByAction)
            ? (tool.propertiesByAction as Record<string, unknown>)
            : null;

        const normalizedPropertiesByAction = propertiesByAction
          ? Object.fromEntries(
              Object.entries(propertiesByAction)
                .map(([action, rawProperties]) => [
                  action.trim().toLowerCase(),
                  Array.isArray(rawProperties)
                    ? rawProperties
                        .map(candidate => (typeof candidate === 'string' ? candidate.trim() : ''))
                        .filter(Boolean)
                    : [],
                ])
                .filter(([action, propertyNames]) => action && propertyNames.length > 0)
            )
          : null;

        const minimal = {
          id: tool.id,
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          ...(normalizedPropertiesByAction && Object.keys(normalizedPropertiesByAction).length > 0
            ? {
                propertiesByAction: normalizedPropertiesByAction,
              }
            : {}),
        };
        return minimal;
      };

      const availableTools: any[] = [];
      const unavailableTools: Array<any & { reason: string }> = [];

      for (const tool of allTools) {
        const toolProviderId = (tool.providerId || '').toLowerCase();
        const toolId = typeof tool.id === 'string' ? tool.id : '';
        const toolName = tool.name || '';

        // If filtering, skip tools not in the requested set
        if (!matchesRequestedToolIds(toolId, toolName)) {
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

      // Custom tools:
      // - Non-minimal responses include all custom tools as before.
      // - Minimal responses include filtered custom tools so MCP list_tools can register
      //   exact custom_* schemas/enums for this agent's configured toolIds.
      let customToolsResponse: any[] = [];
      const shouldIncludeCustomTools = !minimalSchema || isFiltered;
      if (shouldIncludeCustomTools) {
        let customTools = await userToolsService.getCustomTools();
        if (isFiltered) {
          customTools = customTools.filter((ct: any) => {
            const ctId = ct.id || ct.tool?.id || '';
            const ctName = ct.tool?.name || ct.name || '';
            return matchesRequestedToolIds(ctId, ctName);
          });
        }
        customToolsResponse = minimalSchema
          ? customTools.map((ct: any) => {
              const toolShape = ct?.tool && typeof ct.tool === 'object' ? ct.tool : ct;
              const stableCustomToolId =
                typeof ct?.id === 'string' && ct.id.trim().length > 0
                  ? ct.id.trim()
                  : typeof toolShape?.id === 'string' && toolShape.id.trim().length > 0
                    ? toolShape.id.trim()
                    : '';
              const normalizedTool = {
                ...toolShape,
                id: stableCustomToolId || toolShape?.id,
                // MCP tool registration must use stable tool ids (custom_*) as names,
                // not provider display labels like "Spotify" or "CNN".
                name: stableCustomToolId || toolShape?.id || toolShape?.name,
              };
              return {
                ...ct,
                id: ct?.id || normalizedTool.id,
                tool: toMinimalSchema(normalizedTool),
              };
            })
          : customTools;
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

  const listOauthProvidersHandler = async (_req: any, res: any) => {
    try {
      ensureToolOAuthProviders();
      const providers = deps.oauthManager.getAllProviders().map(provider => ({
        id: provider.id,
        name: provider.name,
        scopes: provider.config.scopes,
        authUrl: provider.config.authUrl,
      }));
      res.json({ providers });
    } catch (error) {
      console.error('List OAuth providers error:', error);
      sendServerError(res, 'Failed to list OAuth providers');
    }
  };

  const getOauthSetupHint = (providerId: string, message: string) => {
    if (providerId === 'facebook') {
      if (
        /missing app id|public-api.*not configured|not configured|provider facebook not found/i.test(
          message || ''
        )
      ) {
        return {
          reason: 'facebook_oauth_provider_not_configured',
          hint: 'Set AGLIT_FACEBOOK_API_APP_ID in desktop API env and FACEBOOK_API_APP_ID/FACEBOOK_API_APP_SECRET in public-api env, then retry OAuth.',
          requiredEnv: [
            'AGLIT_FACEBOOK_API_APP_ID',
            'FACEBOOK_API_APP_ID',
            'FACEBOOK_API_APP_SECRET',
          ],
        };
      }
      return undefined;
    }

    if (
      providerId === 'linkedin' &&
      /missing client id|missing client secret|not configured|provider linkedin not found/i.test(
        message || ''
      )
    ) {
      return {
        reason: 'linkedin_oauth_provider_not_configured',
        hint: 'Set AGLIT_LINKEDIN_CLIENT_ID and AGLIT_LINKEDIN_CLIENT_SECRET in desktop API env, then retry OAuth.',
        requiredEnv: ['AGLIT_LINKEDIN_CLIENT_ID', 'AGLIT_LINKEDIN_CLIENT_SECRET'],
      };
    }
    if (
      providerId === 'microsoft' &&
      /missing client id|missing client secret|not configured|provider microsoft not found/i.test(
        message || ''
      )
    ) {
      return {
        reason: 'microsoft_oauth_provider_not_configured',
        hint: 'Set AGLIT_MICROSOFT_CLIENT_ID and AGLIT_MICROSOFT_CLIENT_SECRET in desktop API env, then retry OAuth.',
        requiredEnv: ['AGLIT_MICROSOFT_CLIENT_ID', 'AGLIT_MICROSOFT_CLIENT_SECRET'],
      };
    }
    return undefined;
  };

  const startOauthHandler = async (req: any, res: any) => {
    try {
      ensureToolOAuthProviders();
      const providerId = String(req.params?.providerId || '').trim();
      if (!providerId) {
        sendBadRequest(res, 'providerId is required');
        return;
      }
      const redirectUrl =
        typeof req.body?.redirectUrl === 'string' && req.body.redirectUrl.trim()
          ? req.body.redirectUrl.trim()
          : undefined;
      const authUrl = deps.oauthManager.generateAuthUrl(
        providerId,
        TOOL_OAUTH_USER_ID,
        redirectUrl
      );
      res.json({ providerId, authUrl });
    } catch (error) {
      console.error('Start OAuth error:', error);
      const message = error instanceof Error ? error.message : String(error);
      const setupHint = getOauthSetupHint(String(req.params?.providerId || '').trim(), message);
      if (setupHint) {
        res.status(503).json({
          error: `Failed to start OAuth: ${message}`,
          ...setupHint,
        });
        return;
      }
      sendServerError(res, `Failed to start OAuth: ${message}`);
    }
  };

  const authorizeOauthHandler = async (req: any, res: any) => {
    try {
      ensureToolOAuthProviders();
      const providerId = String(req.params?.providerId || '').trim();
      if (!providerId) {
        sendBadRequest(res, 'providerId is required');
        return;
      }
      const redirectUrl =
        typeof req.query?.redirectUrl === 'string' && req.query.redirectUrl.trim()
          ? req.query.redirectUrl.trim()
          : undefined;
      const authUrl = deps.oauthManager.generateAuthUrl(
        providerId,
        TOOL_OAUTH_USER_ID,
        redirectUrl
      );
      res.redirect(302, authUrl);
    } catch (error) {
      console.error('Authorize OAuth error:', error);
      const message = error instanceof Error ? error.message : String(error);
      const setupHint = getOauthSetupHint(String(req.params?.providerId || '').trim(), message);
      if (setupHint) {
        const acceptsHtml = String(req.headers?.accept || '')
          .toLowerCase()
          .includes('text/html');
        if (acceptsHtml) {
          const html = `<!doctype html><html><body><h3>OAuth setup required</h3><p>${setupHint.hint}</p><pre>${message}</pre><p>Required env vars: ${setupHint.requiredEnv.join(
            ', '
          )}</p></body></html>`;
          res.status(503).set('Content-Type', 'text/html; charset=utf-8').send(html);
          return;
        }
        res.status(503).json({
          error: `Failed to authorize OAuth: ${message}`,
          ...setupHint,
        });
        return;
      }
      sendServerError(res, `Failed to authorize OAuth: ${message}`);
    }
  };

  const oauthCallbackHandler = async (req: any, res: any) => {
    try {
      const state = String(req.query?.state || '').trim();
      const code = String(req.query?.code || '').trim();
      const error = typeof req.query?.error === 'string' ? req.query.error.trim() : undefined;
      if (!state) {
        sendBadRequest(res, 'Missing OAuth state');
        return;
      }
      if (!code && !error) {
        sendBadRequest(res, 'Missing OAuth code');
        return;
      }

      const connection = await deps.oauthManager.handleCallback(state, code, error);
      const payload = {
        success: true,
        providerId: connection.providerId,
        providerName: connection.providerName,
      };

      const acceptsHtml = String(req.headers?.accept || '')
        .toLowerCase()
        .includes('text/html');
      if (acceptsHtml) {
        const html = `<!doctype html><html><body><h3>OAuth complete</h3><p>${connection.providerName} connected. You can close this window.</p><script>window.close();</script></body></html>`;
        res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(html);
        return;
      }
      res.json(payload);
    } catch (callbackError) {
      console.error('OAuth callback error:', callbackError);
      const message =
        callbackError instanceof Error ? callbackError.message : String(callbackError);
      const callbackProviderId = String(req.params?.providerId || '').trim();
      const setupHint = getOauthSetupHint(callbackProviderId, message);
      const acceptsHtml = String(req.headers?.accept || '')
        .toLowerCase()
        .includes('text/html');
      if (acceptsHtml) {
        const hintHtml = setupHint
          ? `<p>${setupHint.hint}</p><p>Required env vars: ${setupHint.requiredEnv.join(', ')}</p>`
          : '';
        const html = `<!doctype html><html><body><h3>OAuth failed</h3>${hintHtml}<pre>${message}</pre></body></html>`;
        res.status(500).set('Content-Type', 'text/html; charset=utf-8').send(html);
        return;
      }
      if (setupHint) {
        res.status(503).json({
          error: `OAuth callback failed: ${message}`,
          ...setupHint,
        });
        return;
      }
      sendServerError(res, `OAuth callback failed: ${message}`);
    }
  };

  const listOauthConnectionsHandler = async (_req: any, res: any) => {
    try {
      const connections = deps.oauthManager.getConnections(TOOL_OAUTH_USER_ID).map(connection => ({
        id: connection.id,
        providerId: connection.providerId,
        providerName: connection.providerName,
        createdAt: connection.createdAt,
        updatedAt: connection.updatedAt,
        expiresAt: connection.tokens.expiresAt,
        scopes: connection.tokens.scopes,
      }));
      res.json({ connections });
    } catch (error) {
      console.error('List OAuth connections error:', error);
      sendServerError(res, 'Failed to list OAuth connections');
    }
  };

  const revokeOauthConnectionHandler = async (req: any, res: any) => {
    try {
      const providerId = String(req.params?.providerId || '').trim();
      if (!providerId) {
        sendBadRequest(res, 'providerId is required');
        return;
      }
      const revoked = await deps.oauthManager.revokeConnection(TOOL_OAUTH_USER_ID, providerId);
      if (!revoked) {
        sendNotFound(res, 'OAuth connection');
        return;
      }
      res.json({ success: true, providerId });
    } catch (error) {
      console.error('Revoke OAuth connection error:', error);
      sendServerError(res, 'Failed to revoke OAuth connection');
    }
  };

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
    {
      path: '/oauth/providers',
      method: 'GET',
      handler: listOauthProvidersHandler,
    },
    {
      path: '/oauth/:providerId/start',
      method: 'POST',
      handler: startOauthHandler,
    },
    {
      path: '/oauth/:providerId/authorize',
      method: 'GET',
      handler: authorizeOauthHandler,
      executionScope: 'local-control',
    },
    {
      path: '/oauth/:providerId/callback',
      method: 'GET',
      handler: oauthCallbackHandler,
      executionScope: 'local-control',
    },
    {
      path: '/oauth/connections',
      method: 'GET',
      handler: listOauthConnectionsHandler,
    },
    {
      path: '/oauth/connections/:providerId',
      method: 'DELETE',
      handler: revokeOauthConnectionHandler,
    },
  ]);

  return baseRouter.getRouter();
}

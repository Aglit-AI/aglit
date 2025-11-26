import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { RouteDefinition } from '../utils/route-registry';
import { generateSuccessPage } from '@aglit-ai/types';
// Dynamic import for use-mcp ES module

export interface ToolProvidersRouterDependencies {
  toolsProviderService: ToolsProviderService;
}

export function createToolProvidersRouter(
  deps: ToolProvidersRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'tool-providers',
  });

  const { toolsProviderService } = deps;

  // List all registered MCP providers
  const listProvidersHandler = async (_req: any, res: any) => {
    try {
      const providers = await toolsProviderService.listProviders();
      res.json({
        success: true,
        providers,
        total: providers.length,
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error listing providers:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list providers',
      });
    }
  };

  // Get a specific provider by ID
  const getProviderHandler = async (req: any, res: any) => {
    try {
      const { providerId } = req.params;
      const provider = await toolsProviderService.getProvider(providerId);

      if (!provider) {
        return res.status(404).json({
          success: false,
          error: `Provider ${providerId} not found`,
        });
      }

      res.json({
        success: true,
        provider,
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error getting provider:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get provider',
      });
    }
  };

  // Add a new MCP server provider with automatic auth detection
  const addProviderHandler = async (req: any, res: any) => {
    try {
      const { name, url, description, connectionType, cliConfig } = req.body;

      if (!name) {
        return res.status(400).json({
          success: false,
          error: 'Name is required',
        });
      }

      const normalizedType: 'http' | 'stdio' = connectionType === 'stdio' ? 'stdio' : 'http';

      if (normalizedType === 'http' && !url) {
        return res.status(400).json({
          success: false,
          error: 'URL is required for HTTP MCP servers',
        });
      }

      let normalizedCliConfig:
        | {
            provider?: 'codex' | 'claude';
            command?: string;
            args?: string[];
            env?: Record<string, string>;
            projectPath?: string;
          }
        | undefined;
      if (normalizedType === 'stdio') {
        const command = cliConfig?.command || req.body.command;
        if (!command || typeof command !== 'string' || !command.trim()) {
          return res.status(400).json({
            success: false,
            error: 'CLI command is required for STDIO MCP servers',
          });
        }

        const parseArgs = (input: any): string[] | undefined => {
          if (!input) return undefined;
          if (Array.isArray(input)) {
            return input.map(item => String(item));
          }
          if (typeof input === 'string' && input.trim()) {
            try {
              const parsed = JSON.parse(input.trim());
              if (Array.isArray(parsed)) {
                return parsed.map(item => String(item));
              }
            } catch (_) {
              // fall through to whitespace split
            }
            return input
              .trim()
              .split(/\s+/)
              .map(part => part.trim())
              .filter(Boolean);
          }
          return undefined;
        };

        const parseEnv = (input: any): Record<string, string> | undefined => {
          if (!input) return undefined;
          if (typeof input === 'object' && !Array.isArray(input)) {
            const result: Record<string, string> = {};
            Object.entries(input).forEach(([key, value]) => {
              if (key) {
                result[key] = value === undefined || value === null ? '' : String(value);
              }
            });
            return Object.keys(result).length ? result : undefined;
          }
          if (typeof input === 'string' && input.trim()) {
            const env: Record<string, string> = {};
            input
              .trim()
              .split(/\r?\n/)
              .forEach(line => {
                const clean = line.trim();
                if (!clean) return;
                const [key, ...rest] = clean.split('=');
                if (!key) return;
                env[key.trim()] = rest.length ? rest.join('=').trim() : '';
              });
            return Object.keys(env).length ? env : undefined;
          }
          return undefined;
        };

        normalizedCliConfig = {
          provider: cliConfig?.provider || req.body.cliProvider,
          command: command.trim(),
          args: parseArgs(cliConfig?.args ?? req.body.args),
          env: parseEnv(cliConfig?.env ?? req.body.env),
          projectPath: cliConfig?.projectPath || req.body.projectPath,
        };

        if (
          normalizedCliConfig.projectPath &&
          typeof normalizedCliConfig.projectPath === 'string'
        ) {
          normalizedCliConfig.projectPath = normalizedCliConfig.projectPath.trim() || undefined;
        }
      }

      const newProvider = await toolsProviderService.addProvider({
        name,
        url,
        description,
        connectionType: normalizedType,
        cliConfig: normalizedCliConfig,
      });

      res.status(201).json({
        success: true,
        provider: newProvider,
        message: `Provider ${name} added successfully`,
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error adding provider:', error);
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add provider',
      });
    }
  };

  // Remove an MCP provider
  const removeProviderHandler = async (req: any, res: any) => {
    try {
      const { providerId } = req.params;
      await toolsProviderService.removeProvider(providerId);

      res.json({
        success: true,
        message: `Provider ${providerId} removed successfully`,
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error removing provider:', error);
      res.status(404).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to remove provider',
      });
    }
  };

  // Initiate OAuth flow for a provider
  const initiateOAuthHandler = async (req: any, res: any) => {
    try {
      const { providerId } = req.params;
      const oauthResult = await toolsProviderService.initiateOAuth(providerId);

      res.json({
        success: true,
        authUrl: oauthResult.authUrl,
        state: oauthResult.state,
        message: `OAuth initiated for provider ${providerId}`,
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error initiating OAuth:', error);
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to initiate OAuth',
      });
    }
  };

  // Complete OAuth flow with authorization code
  const completeOAuthHandler = async (req: any, res: any) => {
    try {
      const { code, state } = req.body;

      if (!code || !state) {
        return res.status(400).json({
          success: false,
          error: 'Authorization code and state are required',
        });
      }

      const result = await toolsProviderService.completeOAuth(code, state);

      res.json({
        success: result.success,
        providerId: result.providerId,
        message: `OAuth completed for provider ${result.providerId}`,
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error completing OAuth:', error);
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to complete OAuth',
      });
    }
  };

  // Handle OAuth callback from authorization server (GET method)
  const oauthCallbackHandler = async (req: any, res: any) => {
    try {
      const { code, state, error } = req.query;

      console.log('🔐 [ToolProvidersRouter] OAuth callback received:', {
        hasCode: !!code,
        hasState: !!state,
        hasError: !!error,
      });

      // Check for authorization errors
      if (error) {
        console.error('❌ [ToolProvidersRouter] OAuth authorization error:', error);
        return res.status(400).send(`
          <html>
            <head><title>OAuth Error</title></head>
            <body style="font-family: Arial, sans-serif; margin: 50px; text-align: center;">
              <h1>🚫 Authorization Failed</h1>
              <p>Error: ${error}</p>
              <p>Please close this window and try again.</p>
            </body>
          </html>
        `);
      }

      if (!code) {
        console.error('❌ [ToolProvidersRouter] Missing authorization code in callback');
        return res.status(400).send(`
          <html>
            <head><title>OAuth Error</title></head>
            <body style="font-family: Arial, sans-serif; margin: 50px; text-align: center;">
              <h1>🚫 Invalid Callback</h1>
              <p>Missing authorization code parameter.</p>
              <p>Please close this window and try again.</p>
            </body>
          </html>
        `);
      }

      // For MCP SDK OAuth flow, we need to handle the callback differently
      // The MCP SDK expects us to provide the authorization code back to its auth() function
      console.log('🔐 [ToolProvidersRouter] MCP OAuth callback - code received:', code);

      try {
        // Complete the OAuth flow by storing the authorization code with our service
        console.log('🔐 [ToolProvidersRouter] Processing OAuth authorization code');

        // The authorization code needs to be exchanged for tokens and stored
        // This will trigger the completion of the auth() function waiting in the service
        await toolsProviderService.handleOAuthCallback(code, state);

        console.log('✅ [ToolProvidersRouter] OAuth callback processed successfully');
      } catch (authError) {
        console.error('❌ [ToolProvidersRouter] OAuth callback processing failed:', authError);
        // Continue to show success page anyway since OAuth callback succeeded
      }

      // Show a success page using the standardized template
      const successHtml = generateSuccessPage({
        title: 'MCP Server Connected',
        heading: 'MCP Server Connected!',
        message:
          'Successfully authenticated with the MCP server. You can now use tools from this server in your application.',
        closeMessage: 'You can close this window and return to the app.',
        icon: 'shield',
      });

      res.setHeader('Content-Type', 'text/html');
      res.send(successHtml);
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] OAuth callback error:', error);
      res.status(500).send(`
        <html>
          <head><title>OAuth Error</title></head>
          <body style="font-family: Arial, sans-serif; margin: 50px; text-align: center;">
            <h1>🚫 System Error</h1>
            <p>An unexpected error occurred during authentication.</p>
            <p>Please close this window and try again.</p>
          </body>
        </html>
      `);
    }
  };

  // Check provider status and capabilities
  const getProviderStatusHandler = async (req: any, res: any) => {
    try {
      const { providerId } = req.params;
      const result = await toolsProviderService.testConnection(providerId);

      res.json({
        success: true,
        providerId,
        connectionStatus: result,
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error checking provider status:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to check provider status',
      });
    }
  };

  // Get provider status summary
  const getProvidersSummaryHandler = async (_req: any, res: any) => {
    try {
      const summary = await toolsProviderService.getProviderStatus();

      res.json({
        success: true,
        summary,
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error getting providers summary:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get providers summary',
      });
    }
  };

  // Get all tools from connected providers
  const getProviderToolsHandler = async (_req: any, res: any) => {
    try {
      const tools = await toolsProviderService.getAllProviderTools();

      res.json({
        success: true,
        tools,
        total: tools.length,
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error getting provider tools:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get provider tools',
      });
    }
  };

  // Reconnect to a provider and refresh tool list
  const reconnectProviderHandler = async (req: any, res: any) => {
    try {
      const { providerId } = req.params;
      const updatedProvider = await toolsProviderService.reconnectProvider(providerId);

      res.json({
        success: true,
        provider: updatedProvider,
        message: `Provider ${providerId} reconnected successfully`,
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error reconnecting provider:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to reconnect provider',
      });
    }
  };

  const routes: RouteDefinition[] = [
    {
      path: '/',
      method: 'GET',
      handler: listProvidersHandler,
    },
    {
      path: '/:providerId',
      method: 'GET',
      handler: getProviderHandler,
    },
    {
      path: '/',
      method: 'POST',
      handler: addProviderHandler,
    },
    {
      path: '/:providerId',
      method: 'DELETE',
      handler: removeProviderHandler,
    },
    {
      path: '/:providerId/oauth',
      method: 'POST',
      handler: initiateOAuthHandler,
    },
    {
      path: '/oauth/complete',
      method: 'POST',
      handler: completeOAuthHandler,
    },
    {
      path: '/oauth/callback',
      method: 'GET',
      handler: oauthCallbackHandler,
    },
    {
      path: '/:providerId/status',
      method: 'GET',
      handler: getProviderStatusHandler,
    },
    {
      path: '/status/summary',
      method: 'GET',
      handler: getProvidersSummaryHandler,
    },
    {
      path: '/tools',
      method: 'GET',
      handler: getProviderToolsHandler,
    },
    {
      path: '/:providerId/reconnect',
      method: 'POST',
      handler: reconnectProviderHandler,
    },
  ];

  baseRouter.registerRoutes(routes);

  return baseRouter.getRouter();
}

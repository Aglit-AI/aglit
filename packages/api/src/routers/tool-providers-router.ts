import { inject, injectable } from 'tsyringe';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { RouteDefinition } from '../utils/route-registry';

export interface ToolProvidersRouterDependencies {
  toolsProviderService: ToolsProviderService;
}

export function createToolProvidersRouter(
  deps: ToolProvidersRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'tool-providers'
  });

  const { toolsProviderService } = deps;

  // List all registered MCP providers
  const listProvidersHandler = async (req: any, res: any) => {
    try {
      const providers = await toolsProviderService.listProviders();
      res.json({
        success: true,
        providers,
        total: providers.length
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error listing providers:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list providers'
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
          error: `Provider ${providerId} not found`
        });
      }

      res.json({
        success: true,
        provider
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error getting provider:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get provider'
      });
    }
  };

  // Add a new MCP server provider with automatic auth detection
  const addProviderHandler = async (req: any, res: any) => {
    try {
      const { name, url, description } = req.body;

      if (!name || !url) {
        return res.status(400).json({
          success: false,
          error: 'Name and URL are required'
        });
      }

      const newProvider = await toolsProviderService.addProvider({
        name,
        url,
        description
      });

      res.status(201).json({
        success: true,
        provider: newProvider,
        message: `Provider ${name} added successfully`
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error adding provider:', error);
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add provider'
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
        message: `Provider ${providerId} removed successfully`
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error removing provider:', error);
      res.status(404).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to remove provider'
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
        message: `OAuth initiated for provider ${providerId}`
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error initiating OAuth:', error);
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to initiate OAuth'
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
          error: 'Authorization code and state are required'
        });
      }

      const result = await toolsProviderService.completeOAuth(code, state);

      res.json({
        success: result.success,
        providerId: result.providerId,
        message: `OAuth completed for provider ${result.providerId}`
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error completing OAuth:', error);
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to complete OAuth'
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
        hasError: !!error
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

      if (!code || !state) {
        console.error('❌ [ToolProvidersRouter] Missing code or state in callback');
        return res.status(400).send(`
          <html>
            <head><title>OAuth Error</title></head>
            <body style="font-family: Arial, sans-serif; margin: 50px; text-align: center;">
              <h1>🚫 Invalid Callback</h1>
              <p>Missing authorization code or state parameter.</p>
              <p>Please close this window and try again.</p>
            </body>
          </html>
        `);
      }

      try {
        const result = await toolsProviderService.completeOAuth(code as string, state as string);

        console.log('✅ [ToolProvidersRouter] OAuth completed successfully for provider:', result.providerId);

        // Return success page similar to user OAuth flow
        const successHtml = `
          <html>
            <head>
              <title>OAuth Success</title>
              <style>
                body {
                  font-family: Arial, sans-serif;
                  margin: 50px;
                  text-align: center;
                  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
                  color: white;
                  min-height: 80vh;
                  display: flex;
                  flex-direction: column;
                  justify-content: center;
                  align-items: center;
                }
                .container {
                  background: rgba(255, 255, 255, 0.1);
                  padding: 40px;
                  border-radius: 20px;
                  backdrop-filter: blur(10px);
                  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.1);
                  max-width: 500px;
                }
                .success-icon { font-size: 64px; margin-bottom: 20px; }
                h1 { margin-bottom: 20px; }
                .provider-name {
                  color: #ffeb3b;
                  font-weight: bold;
                  text-transform: capitalize;
                }
                .close-message {
                  margin-top: 30px;
                  font-size: 14px;
                  opacity: 0.8;
                }
              </style>
            </head>
            <body>
              <div class="container">
                <div class="success-icon">✅</div>
                <h1>MCP Server Connected!</h1>
                <p>Successfully authenticated with <span class="provider-name">${result.providerId}</span></p>
                <p>You can now use tools from this MCP server in your application.</p>
                <div class="close-message">
                  <p>✨ You can now close this window and return to the application.</p>
                </div>
              </div>
              <script>
                // Auto-close after 3 seconds for better UX
                setTimeout(() => {
                  window.close();
                }, 3000);
              </script>
            </body>
          </html>
        `;

        res.setHeader('Content-Type', 'text/html');
        res.send(successHtml);

      } catch (oauthError) {
        console.error('❌ [ToolProvidersRouter] OAuth completion failed:', oauthError);
        const errorHtml = `
          <html>
            <head><title>OAuth Error</title></head>
            <body style="font-family: Arial, sans-serif; margin: 50px; text-align: center;">
              <h1>🚫 Authentication Failed</h1>
              <p>Error: ${oauthError instanceof Error ? oauthError.message : 'Unknown error'}</p>
              <p>Please close this window and try again.</p>
            </body>
          </html>
        `;
        res.status(500).send(errorHtml);
      }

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
        connectionStatus: result
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error checking provider status:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to check provider status'
      });
    }
  };

  // Get provider status summary
  const getProvidersSummaryHandler = async (req: any, res: any) => {
    try {
      const summary = await toolsProviderService.getProviderStatus();

      res.json({
        success: true,
        summary
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error getting providers summary:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get providers summary'
      });
    }
  };

  // Get all tools from connected providers
  const getProviderToolsHandler = async (req: any, res: any) => {
    try {
      const tools = await toolsProviderService.getAllProviderTools();

      res.json({
        success: true,
        tools,
        total: tools.length
      });
    } catch (error) {
      console.error('❌ [ToolProvidersRouter] Error getting provider tools:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get provider tools'
      });
    }
  };

  const routes: RouteDefinition[] = [
    {
      path: '/',
      method: 'GET',
      handler: listProvidersHandler
    },
    {
      path: '/:providerId',
      method: 'GET',
      handler: getProviderHandler
    },
    {
      path: '/',
      method: 'POST',
      handler: addProviderHandler
    },
    {
      path: '/:providerId',
      method: 'DELETE',
      handler: removeProviderHandler
    },
    {
      path: '/:providerId/oauth',
      method: 'POST',
      handler: initiateOAuthHandler
    },
    {
      path: '/oauth/complete',
      method: 'POST',
      handler: completeOAuthHandler
    },
    {
      path: '/oauth/callback',
      method: 'GET',
      handler: oauthCallbackHandler
    },
    {
      path: '/:providerId/status',
      method: 'GET',
      handler: getProviderStatusHandler
    },
    {
      path: '/status/summary',
      method: 'GET',
      handler: getProvidersSummaryHandler
    },
    {
      path: '/tools',
      method: 'GET',
      handler: getProviderToolsHandler
    }
  ];

  baseRouter.registerRoutes(routes);

  return baseRouter.getRouter();
}
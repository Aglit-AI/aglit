import { Router, Request, Response } from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { 
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { OAuthManager } from '../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { GoogleAuthProvider } from '../tools/providers/google-auth.js';
import { MicrosoftAuthProvider } from '../tools/providers/microsoft-auth.js';
import { GoogleToolsProvider } from '../tools/providers/google/google-tools.js';
import { MicrosoftToolsProvider } from '../tools/providers/microsoft/microsoft-tools.js';

export interface MCPRouterConfig {
  google?: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  };
  microsoft?: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    tenantId?: string;
  };
}

export interface MCPRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
  mcpServer: Server;
}

export function createMCPRouter(config: MCPRouterConfig) {
  const router = Router();
  
  // Initialize OAuth manager and tool registry
  const oauthManager = new OAuthManager();
  const toolRegistry = new ToolRegistry(oauthManager);
  
  // Initialize MCP server
  const mcpServer = new Server(
    {
      name: 'enterprise-desktop-mcp',
      version: '1.0.0',
      description: 'MCP Server for Enterprise Desktop with Google and Microsoft integrations'
    },
    {
      capabilities: {
        tools: {},
        resources: {}
      }
    }
  );

  // Setup MCP handlers
  const setupMCPHandlers = (): void => {
    // MCP tool listing
    mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
      const tools = toolRegistry.getAllTools();
      return {
        tools: tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema
        }))
      };
    });

    // MCP tool execution
    mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
      try {
        const args = request.params.arguments || {};
        const result = await toolRegistry.executeTool(
          request.params.name,
          args,
          (args as any).userId || 'default'
        );
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2)
            }
          ]
        };
      } catch (error) {
        throw new Error(`Tool execution failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    });

    // MCP resource listing
    mcpServer.setRequestHandler(ListResourcesRequestSchema, async () => {
      return { resources: [] };
    });

    // MCP resource reading
    mcpServer.setRequestHandler(ReadResourceRequestSchema, async () => {
      throw new Error('Resource reading not implemented');
    });
  };

  // Initialize the router
  const initialize = async (): Promise<void> => {
    try {
      console.log('🔧 Starting MCP router initialization...');
      
      // Initialize OAuth providers
      if (config.google?.clientId && config.google?.clientSecret) {
        const googleAuth = new GoogleAuthProvider(
          config.google.clientId,
          config.google.clientSecret,
          config.google.redirectUri
        );
        oauthManager.registerProvider(googleAuth);
        console.log('✅ Google OAuth provider initialized');
      }
      
      if (config.microsoft?.clientId && config.microsoft?.clientSecret) {
        const microsoftAuth = new MicrosoftAuthProvider(
          config.microsoft.clientId,
          config.microsoft.clientSecret,
          config.microsoft.redirectUri,
          config.microsoft.tenantId
        );
        oauthManager.registerProvider(microsoftAuth);
        console.log('✅ Microsoft OAuth provider initialized');
      }
      
      // Initialize tool providers
      const googleTools = new GoogleToolsProvider();
      const microsoftTools = new MicrosoftToolsProvider();
      
      await toolRegistry.registerProvider(googleTools);
      await toolRegistry.registerProvider(microsoftTools);
      
      console.log('🔧 Final providers map size:', toolRegistry.getProviders().length);
      
      // Log all available tools
      const allTools = toolRegistry.getAllTools();
      console.log('🔧 Total tools available after initialization:', allTools.map(t => t.name));

      // Setup MCP handlers
      setupMCPHandlers();

      console.log('✅ MCP router initialized successfully');

    } catch (error) {
      console.error('Failed to initialize MCP router:', error);
      throw error;
    }
  };

  // Start MCP server
  const startMCPServer = async (): Promise<void> => {
    try {
      const transport = new StdioServerTransport();
      await mcpServer.connect(transport);
      console.log('✅ MCP Server connected via stdio');
    } catch (error) {
      console.error('Failed to start MCP server:', error);
      throw error;
    }
  };

  // Stop MCP server
  const stopMCPServer = async (): Promise<void> => {
    try {
      console.log('🛑 MCP server stopping');
    } catch (error) {
      console.error('Error stopping MCP server:', error);
    }
  };

  // Initialize the router immediately
  initialize().catch(console.error);

  // OAuth routes (following MCP specifications)
  router.get('/auth/:provider', async (req: Request, res: Response) => {
    try {
      const { provider } = req.params;
      const { userId } = req.query;
      
      if (!userId) {
        res.status(400).json({ error: 'userId is required' });
        return;
      }
      
      const authUrl = await oauthManager.getAuthUrl(provider, userId as string);
      res.redirect(authUrl);
    } catch (error) {
      console.error('Auth start error:', error);
      res.status(500).json({ error: 'Failed to start authentication' });
    }
  });

  router.get('/auth/:provider/callback', async (req: Request, res: Response) => {
    try {
      const { provider } = req.params;
      const { code, state } = req.query;
      
      if (!code || !state) {
        res.status(400).json({ error: 'Missing code or state' });
        return;
      }
      
      const connection = await oauthManager.handleCallbackForProvider(provider, code as string, state as string);
      res.json({ success: true, connection });
    } catch (error) {
      console.error('Auth callback error:', error);
      res.status(500).json({ error: 'Authentication failed' });
    }
  });

  router.get('/auth/connections/:userId', async (req: Request, res: Response) => {
    try {
      const { userId } = req.params;
      const connections = oauthManager.getConnections(userId);
      res.json({ connections });
    } catch (error) {
      console.error('Get connections error:', error);
      res.status(500).json({ error: 'Failed to get connections' });
    }
  });

  router.delete('/auth/connections/:userId/:provider', async (req: Request, res: Response) => {
    try {
      const { userId, provider } = req.params;
      const success = await oauthManager.revokeConnection(userId, provider);
      res.json({ success });
    } catch (error) {
      console.error('Revoke connection error:', error);
      res.status(500).json({ error: 'Failed to revoke connection' });
    }
  });

  // MCP specification routes
  router.get('/mcp/tools/:agentId', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      let tools = toolRegistry.getAllTools();
      
      // Apply agent filter if needed
      // This could be enhanced with agent-specific tool filtering
      
      res.json({ tools });
    } catch (error) {
      console.error('List tools error:', error);
      res.status(500).json({ error: 'Failed to list tools' });
    }
  });

  router.post('/mcp/tools/execute', async (req: Request, res: Response) => {
    try {
      const { toolName, arguments: args, userId, agentId } = req.body;
      
      if (!toolName || !userId) {
        res.status(400).json({ error: 'toolName and userId are required' });
        return;
      }
      
      const result = await toolRegistry.executeTool(toolName, args || {}, userId);
      res.json({ success: true, result });
    } catch (error) {
      console.error('Execute tool error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });
  
  // Health and diagnostics
  router.get('/health', async (req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  router.get('/health/detailed', async (req: Request, res: Response) => {
    try {
      const health = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        providers: toolRegistry.getProviders().length,
        totalTools: toolRegistry.getAllTools().length,
        uptime: process.uptime()
      };

      res.json(health);
    } catch (error) {
      console.error('Detailed health check error:', error);
      res.status(500).json({ error: 'Health check failed' });
    }
  });

  // Expose MCP service methods
  (router as any).getOAuthManager = () => oauthManager;
  (router as any).getToolRegistry = () => toolRegistry;
  (router as any).getMCPServer = () => mcpServer;
  (router as any).startMCPServer = startMCPServer;
  (router as any).stopMCPServer = stopMCPServer;
  (router as any).isServiceInitialized = () => true; // Router is always initialized

  return router;
}

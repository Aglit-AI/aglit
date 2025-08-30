import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { 
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { OAuthManager } from './auth/oauth-manager.js';
import { ToolRegistry } from './tools/tool-registry.js';
import { GoogleAuthProvider } from './providers/google-auth.js';
import { MicrosoftAuthProvider } from './providers/microsoft-auth.js';
import { GoogleToolsProvider } from './tools/google-tools.js';
import { MicrosoftToolsProvider } from './tools/microsoft-tools.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';

export class MCPIntegrationServer {
  private server: Server;
  private oauthManager: OAuthManager;
  private toolRegistry: ToolRegistry;
  private expressApp: express.Application;
  private httpServer: any;
  private agentTools: Map<string, string[]> = new Map();
  private agentContexts: Map<string, Record<string, string>> = new Map();

  constructor(
    private config: {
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
      serverPort?: number;
      serverHost?: string;
    }
  ) {
    this.oauthManager = new OAuthManager();
    this.toolRegistry = new ToolRegistry(this.oauthManager);
    this.expressApp = express();
    
    this.server = new Server(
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

    this.setupExpress();
    this.setupMCPHandlers();
    this.initializeProviders();
  }

  private setupExpress(): void {
    this.expressApp.use(helmet({
      contentSecurityPolicy: false // We need to disable this for OAuth redirects
    }));
    this.expressApp.use(cors({
      origin: ['http://localhost:5173', 'http://localhost:3000'], // Add your frontend URLs
      credentials: true
    }));
    this.expressApp.use(express.json());
    this.expressApp.use(express.urlencoded({ extended: true }));

    // OAuth routes
    this.expressApp.get('/auth/:provider', this.handleAuthStart.bind(this));
    this.expressApp.get('/auth/:provider/callback', this.handleAuthCallback.bind(this));
    this.expressApp.get('/auth/connections/:userId', this.handleGetConnections.bind(this));
    this.expressApp.delete('/auth/connections/:userId/:provider', this.handleRevokeConnection.bind(this));
    
    // Tool discovery routes
    this.expressApp.get('/tools', this.handleListTools.bind(this));
    // Agent-specific endpoints
    this.expressApp.get('/mcp/agents/:agentId', (req, res) => {
      (req as any).query = { ...(req as any).query, agentId: req.params.agentId };
      this.handleListTools(req, res);
    });
    this.expressApp.get('/tools/agent/:agentId', (req, res) => {
      (req as any).query = { ...(req as any).query, agentId: req.params.agentId };
      this.handleListTools(req, res);
    });
    this.expressApp.get('/tools/available/:userId', this.handleListAvailableTools.bind(this));
    this.expressApp.get('/tools/categories', this.handleGetToolCategories.bind(this));
    this.expressApp.get('/providers', this.handleListProviders.bind(this));
    
    // Tool execution endpoint
    this.expressApp.post('/tools/execute', this.handleExecuteTool.bind(this));

    // Agent tool configuration
    this.expressApp.get('/agents/:agentId/tools', (req, res) => {
      const { agentId } = req.params;
      res.json({ success: true, tools: this.agentTools.get(agentId) || [] });
    });
    this.expressApp.post('/agents/:agentId/tools', (req, res) => {
      const { agentId } = req.params;
      const tools = Array.isArray(req.body?.tools) ? req.body.tools : [];
      const contexts = (req.body?.contexts && typeof req.body.contexts === 'object') ? req.body.contexts : {};
      this.agentTools.set(agentId, tools);
      this.agentContexts.set(agentId, contexts);
      res.json({ success: true, tools, contexts });
    });
    this.expressApp.get('/agents/:agentId/contexts', (req, res) => {
      const { agentId } = req.params;
      res.json({ success: true, contexts: this.agentContexts.get(agentId) || {} });
    });
    
    // Health check
    this.expressApp.get('/health', this.handleHealthCheck.bind(this));
  }

  private async initializeProviders(): Promise<void> {
    try {
      // Initialize Google provider only if credentials are provided
      if (this.config.google?.clientId && this.config.google?.clientSecret) {
        const googleAuth = new GoogleAuthProvider(
          this.config.google.clientId,
          this.config.google.clientSecret,
          this.config.google.redirectUri || 'http://localhost:8080/auth/google/callback'
        );
        
        this.oauthManager.registerProvider(googleAuth);
        const googleTools = new GoogleToolsProvider(googleAuth);
        await this.toolRegistry.registerProvider(googleTools);
        console.log('Google provider initialized successfully');
      } else {
        console.log('Google provider not configured - skipping initialization');
      }

      // Initialize Microsoft provider only if credentials are provided
      if (this.config.microsoft?.clientId && this.config.microsoft?.clientSecret) {
        const microsoftAuth = new MicrosoftAuthProvider(
          this.config.microsoft.clientId,
          this.config.microsoft.clientSecret,
          this.config.microsoft.redirectUri || 'http://localhost:8080/auth/microsoft/callback',
          this.config.microsoft.tenantId || 'common'
        );
        
        this.oauthManager.registerProvider(microsoftAuth);
        const microsoftTools = new MicrosoftToolsProvider(microsoftAuth);
        await this.toolRegistry.registerProvider(microsoftTools);
        console.log('Microsoft provider initialized successfully');
      } else {
        console.log('Microsoft provider not configured - skipping initialization');
      }

      console.log('Provider initialization completed');
    } catch (error) {
      console.error('Failed to initialize providers:', error);
      throw error;
    }
  }

  private setupMCPHandlers(): void {
    // List available tools
    this.server.setRequestHandler(ListToolsRequestSchema, async (request) => {
      const userId = request.params?.userId as string || 'anonymous';
      const availableTools = this.toolRegistry.getAvailableTools(userId);
      
      return {
        tools: availableTools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema
        }))
      };
    });

    // Execute tools
    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;
      const userId = (request as any).meta?.userId as string || 'anonymous';

      try {
        const result = await this.toolRegistry.executeTool(name, args || {}, userId);
        
        return {
          content: [
            {
              type: 'text',
              text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
            }
          ]
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text', 
              text: `Error executing tool ${name}: ${error}`
            }
          ],
          isError: true
        };
      }
    });

    // List resources (OAuth connections, tool executions, etc.)
    this.server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
      const userId = (request as any).meta?.userId as string || 'anonymous';
      const connections = this.oauthManager.getUserConnections(userId);
      const recentExecutions = this.toolRegistry.getToolExecutions(userId, 10);
      
      return {
        resources: [
          {
            uri: 'connections://list',
            name: 'OAuth Connections',
            description: `${connections.length} connected accounts`,
            mimeType: 'application/json'
          },
          {
            uri: 'executions://recent',
            name: 'Recent Tool Executions',
            description: `${recentExecutions.length} recent executions`,
            mimeType: 'application/json'
          }
        ]
      };
    });

    // Read resources
    this.server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const { uri } = request.params;
      const userId = (request as any).meta?.userId as string || 'anonymous';

      if (uri === 'connections://list') {
        const connections = this.oauthManager.getUserConnections(userId);
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(connections, null, 2)
            }
          ]
        };
      }

      if (uri === 'executions://recent') {
        const executions = this.toolRegistry.getToolExecutions(userId, 10);
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(executions, null, 2)
            }
          ]
        };
      }

      throw new Error(`Unknown resource: ${uri}`);
    });
  }

  // Express route handlers
  private async handleAuthStart(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { provider } = req.params;
      const { userId, redirectUrl } = req.query;
      
      const authUrl = this.oauthManager.generateAuthUrl(
        provider, 
        userId as string,
        redirectUrl as string
      );
      
      res.redirect(authUrl);
    } catch (error) {
      console.error('Auth start error:', error);
      res.status(400).json({ error: error instanceof Error ? error.message : 'Unknown error' });
    }
  }

  private async handleAuthCallback(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { provider } = req.params;
      const { code, state, error } = req.query;
      
      if (error) {
        throw new Error(`OAuth error: ${error}`);
      }

      const connection = await this.oauthManager.handleCallback(
        state as string, 
        code as string
      );
      
      res.json({
        success: true,
        connection: {
          id: connection.id,
          providerId: connection.providerId,
          providerName: connection.providerName,
          createdAt: connection.createdAt
        }
      });
    } catch (error) {
      console.error('Auth callback error:', error);
      res.status(400).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  }

  private handleGetConnections(req: express.Request, res: express.Response): void {
    const { userId } = req.params;
    const connections = this.oauthManager.getUserConnections(userId);
    
    res.json({
      connections: connections.map(conn => ({
        id: conn.id,
        providerId: conn.providerId,
        providerName: conn.providerName,
        createdAt: conn.createdAt,
        updatedAt: conn.updatedAt
      }))
    });
  }

  private handleRevokeConnection(req: express.Request, res: express.Response): void {
    const { userId, provider } = req.params;
    const revoked = this.oauthManager.revokeConnection(userId, provider);
    
    res.json({ success: revoked });
  }

  private handleListTools(req: express.Request, res: express.Response): void {
    const agentId = (req.query?.agentId as string) || undefined;
    let tools = this.toolRegistry.getAllTools();
    if (agentId && this.agentTools.has(agentId)) {
      const allowed = new Set(this.agentTools.get(agentId));
      tools = tools.filter(t => allowed.has(t.name));
    }
    res.json({ tools });
  }

  private handleListAvailableTools(req: express.Request, res: express.Response): void {
    const { userId } = req.params;
    const availableTools = this.toolRegistry.getAvailableTools(userId);
    const unavailableTools = this.toolRegistry.getUnavailableTools(userId);
    
    res.json({ 
      available: availableTools,
      unavailable: unavailableTools
    });
  }

  private handleGetToolCategories(req: express.Request, res: express.Response): void {
    const categories = this.toolRegistry.getToolCategories();
    res.json({ categories });
  }

  private handleListProviders(req: express.Request, res: express.Response): void {
    const providers = this.oauthManager.getAllProviders();
    res.json({
      providers: providers.map(provider => ({
        id: provider.id,
        name: provider.name,
        scopes: provider.config.scopes
      }))
    });
  }

  private async handleExecuteTool(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { toolName, arguments: args, userId, agentId, provider } = req.body;
      
      if (!toolName || !userId) {
        res.status(400).json({ error: 'toolName and userId are required' });
        return;
      }

      if (agentId && this.agentTools.has(agentId)) {
        const allowed = new Set(this.agentTools.get(agentId));
        if (!allowed.has(toolName)) {
          res.status(400).json({ error: `Unknown tool: ${toolName}` });
          return;
        }
      }

      // If provider is specified, use it directly; otherwise let the tool registry find it
      const result = await this.toolRegistry.executeTool(toolName, args || {}, userId, provider);
      res.json({ success: true, result });
    } catch (error) {
      console.error('Tool execution error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  }

  private handleHealthCheck(req: express.Request, res: express.Response): void {
    const health = this.toolRegistry.getHealthStatus();
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      ...health
    });
  }

  async start(): Promise<void> {
    // Start HTTP server for OAuth callbacks and API
    const port = this.config.serverPort || 8080;
    const host = this.config.serverHost || 'localhost';
    
    return new Promise((resolve, reject) => {
      this.httpServer = this.expressApp.listen(port, host, () => {
        console.log(`MCP Integration Server running on http://${host}:${port}`);
        
        // Start MCP server on stdio
        const transport = new StdioServerTransport();
        this.server.connect(transport);
        console.log('MCP Server connected via stdio');
        
        resolve();
      });
      
      this.httpServer.on('error', reject);
    });
  }

  async stop(): Promise<void> {
    if (this.httpServer) {
      return new Promise((resolve) => {
        this.httpServer.close(() => {
          console.log('MCP Integration Server stopped');
          resolve();
        });
      });
    }
  }
}

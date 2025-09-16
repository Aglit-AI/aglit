/**
 * Injectable MCP Router Service
 * Manages MCP server initialization and tool provider registration using dependency injection
 */

import { injectable, inject, container } from 'tsyringe';
import { Router } from 'express';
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
import { AgentManagementService } from './services/agent-management-service.js';
import { ChatService } from '../services/chat-service.js';
import { GoogleAuthProvider } from '../tools/providers/google/google-auth.js';
import { googleDriveListTool } from '../tools/providers/google/google-drive-list.js';
import { googleDriveReadTool } from '../tools/providers/google/google-drive-read.js';
import { gmailListTool } from '../tools/providers/google/google-gmail-list.js';
import { gmailSendTool } from '../tools/providers/google/google-gmail-send.js';
import { SystemToolsProvider3P } from '../tools/providers/system/system-tools-3p.js';
import { AgentBuilderProvider } from '../tools/providers/agent-builder/agent-builder-provider.js';
import { UserToolsService } from './services/user-tools-service.js';
import { BrowserProvider as BrowserProvider } from '../tools/providers/browser/browser-provider.js';
import { ClaudeCodeToolProvider } from '../tools/providers/anthropic/claude-code-tool.js';
import { TerminalProvider } from '../tools/providers/terminal/terminal-provider.js';
import { GitHubProvider } from '../tools/providers/github/github-provider.js';

export interface MCPRouterServiceConfig {
  chatService: ChatService;
  enableStdio?: boolean;
}

@injectable()
export class MCPRouterService {
  private mcpServer?: Server;
  private router: Router;

  constructor(
    @inject('OAuthManager') private oauthManager: OAuthManager,
    @inject('ToolRegistry') private toolRegistry: ToolRegistry,
    @inject('AgentManagementService') private agentManagementService: AgentManagementService,
    @inject('MCPRouterServiceConfig') private config: MCPRouterServiceConfig
  ) {
    this.router = Router();
  }

  async initialize(): Promise<{ router: Router; mcpServer: Server; oauthManager: OAuthManager; toolRegistry: ToolRegistry; agentManagementService: AgentManagementService }> {
    console.log('🔧 Starting MCP router service initialization...');

    // Initialize MCP server
    await this.initializeMCPServer();

    // Register all tool providers
    await this.registerAllProviders();

    // Setup express routes
    this.setupExpressRoutes();

    console.log('✅ MCP router service initialized successfully');

    return {
      router: this.router,
      mcpServer: this.mcpServer!,
      oauthManager: this.oauthManager,
      toolRegistry: this.toolRegistry,
      agentManagementService: this.agentManagementService
    };
  }

  private async initializeMCPServer(): Promise<void> {
    this.mcpServer = new Server(
      {
        name: 'enterprise-desktop-mcp',
        version: '1.0.0',
        description: 'MCP Server for Enterprise Desktop with Google and Microsoft integrations',
      },
      {
        capabilities: {
          tools: {},
          resources: {},
        },
      }
    );

    // Set up MCP request handlers
    this.mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
      // Get all tools first
      const allTools = this.toolRegistry.getAllTools();

      // For MCP service, we need to filter by agent configuration
      // Default to executive-assistant-default if no specific agent is available
      const defaultAgentId = 'executive-assistant-default';

      try {
        // Get agent configuration to filter tools
        const agent = await this.agentManagementService.getAgent(defaultAgentId);

        if (!agent) {
          // If no agent found, return all tools as fallback
          const tools = allTools.map(tool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema || {}
          }));
          return { tools };
        }

        // Filter tools based on agent configuration (same logic as HTTP endpoints)
        const agentTools = allTools.filter(tool => agent.toolIds.includes(tool.id as any));

        // System tools have been moved to frontend - no backend tools to exclude
        const systemTools: string[] = [];

        // Filter out system tools from MCP exposure (keep them internal only)
        const externalTools = agentTools.filter(tool => !systemTools.includes(tool.id));

        const tools = externalTools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema || {}
        }));

        return { tools };
      } catch (error) {
        console.error('Error filtering tools by agent configuration:', error);

        // Fallback to all tools if agent lookup fails
        const tools = allTools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema || {}
        }));
        return { tools };
      }
    });

    this.mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;
      const result = await this.toolRegistry.executeTool(
        name,
        args,
        'mcp-user',
        undefined,
        undefined,
        undefined,
        'executive-assistant-default'
      );
      return result;
    });

    this.mcpServer.setRequestHandler(ListResourcesRequestSchema, async () => {
      return { resources: [] };
    });

    this.mcpServer.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      throw new Error(`Resource not found: ${request.params.uri}`);
    });

    // Connect via stdio if enabled
    if (this.config.enableStdio !== false) {
      const transport = new StdioServerTransport();
      await this.mcpServer.connect(transport);
      console.log('✅ MCP Server connected via stdio');
    }
  }

  private async registerAllProviders(): Promise<void> {
    try {
      // Register Google OAuth provider if credentials are available
      if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
        const googleAuth = new GoogleAuthProvider(
          process.env.GOOGLE_CLIENT_ID,
          process.env.GOOGLE_CLIENT_SECRET,
          process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8081/auth/google/callback'
        );
        this.oauthManager.registerProvider(googleAuth);
        console.log('Registered OAuth provider: Google');

        // Register individual Google tools with custom execute functions that handle userConnection
        const driveListTool = googleDriveListTool.getToolDefinition();
        driveListTool.execute = async (parameters: any, context?: any) => {
          const userId = context?.userId;
          if (!userId) {
            throw new Error('User ID is required for tool execution');
          }
          const userConnection = this.oauthManager?.getConnection(userId, 'google');
          return await googleDriveListTool.execute(parameters, userConnection);
        };
        this.toolRegistry.registerTool(driveListTool);

        const driveReadTool = googleDriveReadTool.getToolDefinition();
        driveReadTool.execute = async (parameters: any, context?: any) => {
          const userId = context?.userId;
          if (!userId) {
            throw new Error('User ID is required for tool execution');
          }
          const userConnection = this.oauthManager?.getConnection(userId, 'google');
          return await googleDriveReadTool.execute(parameters, userConnection);
        };
        this.toolRegistry.registerTool(driveReadTool);

        const gmailList = gmailListTool.getToolDefinition();
        gmailList.execute = async (parameters: any, context?: any) => {
          const userId = context?.userId;
          if (!userId) {
            throw new Error('User ID is required for tool execution');
          }
          const userConnection = this.oauthManager?.getConnection(userId, 'google');
          return await gmailListTool.execute(parameters, userConnection);
        };
        this.toolRegistry.registerTool(gmailList);

        const gmailSend = gmailSendTool.getToolDefinition();
        gmailSend.execute = async (parameters: any, context?: any) => {
          const userId = context?.userId;
          if (!userId) {
            throw new Error('User ID is required for tool execution');
          }
          const userConnection = this.oauthManager?.getConnection(userId, 'google');
          return await gmailSendTool.execute(parameters, userConnection);
        };
        this.toolRegistry.registerTool(gmailSend);
        console.log('✅ Google OAuth provider initialized');
      } else {
        console.log('⚠️ Google OAuth credentials not found, skipping Google providers');
      }

      // Register System tools provider
      const systemToolsProvider = new SystemToolsProvider3P(this.agentManagementService, this.toolRegistry);
      await this.toolRegistry.registerProvider(systemToolsProvider);
      console.log('✅ System tools provider registered');

      // Register Agent Builder tools provider
      const userToolsService = container.resolve(UserToolsService);
      const agentBuilderProvider = new AgentBuilderProvider(this.toolRegistry, this.agentManagementService, userToolsService);
      await this.toolRegistry.registerProvider(agentBuilderProvider);
      console.log('✅ Agent Builder tools provider registered with custom tool storage');

      // Register Browser provider (modular architecture with enhanced network logging)
      const browserProvider = container.resolve(BrowserProvider);
      await this.toolRegistry.registerProvider(browserProvider);
      console.log('✅ Browser provider registered');

      // Register Anthropic Claude Code tools provider (uses DI)
      const claudeCodeToolProvider = container.resolve(ClaudeCodeToolProvider);
      await this.toolRegistry.registerProvider(claudeCodeToolProvider);
      console.log('✅ Anthropic Claude Code tools provider registered');

      // Register Terminal tools provider
      const terminalProvider = container.resolve(TerminalProvider);
      await this.toolRegistry.registerProvider(terminalProvider);
      console.log('✅ Terminal tools provider registered');

      // Register GitHub tools provider (with media upload support)
      const githubProvider = container.resolve(GitHubProvider);
      await this.toolRegistry.registerProvider(githubProvider);
      console.log('✅ GitHub tools provider registered');

      console.log(`🔧 Final providers map size: ${this.toolRegistry.getProviders().length}`);

    } catch (error) {
      console.error('❌ Error registering providers:', error);
      throw error;
    }
  }

  private setupExpressRoutes(): void {
    // Health check endpoint
    this.router.get('/health', (req, res) => {
      res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        service: 'mcp-router-service'
      });
    });

    // MCP tools endpoint - filter by agent configuration
    this.router.get('/tools', async (req, res) => {
      try {
        // Get all tools first
        const allTools = this.toolRegistry.getAllTools();

        // For MCP service route, need to determine agent from request context or use default
        // Get agent ID from request (set by middleware) or use default
        const agentId = (req as any).agentId || 'executive-assistant-default';

        try {
          // Get agent configuration to filter tools
          const agent = await this.agentManagementService.getAgent(agentId);

          if (!agent) {
            // If no agent found, return all tools as fallback
            const tools = allTools.map(tool => ({
              name: tool.name,
              description: tool.description,
              category: tool.category,
              inputSchema: tool.inputSchema
            }));
            res.json({ tools, total: tools.length });
            return;
          }

          // Filter tools based on agent configuration (same logic as HTTP endpoints)
          const agentTools = allTools.filter(tool => agent.toolIds.includes(tool.id as any));

          // System tools have been moved to frontend - no backend tools to exclude
          const systemTools: string[] = [];

          // Filter out system tools from MCP exposure (keep them internal only)
          const externalTools = agentTools.filter(tool => !systemTools.includes(tool.id));

          const tools = externalTools.map(tool => ({
            name: tool.name,
            description: tool.description,
            category: tool.category,
            inputSchema: tool.inputSchema
          }));

          res.json({ tools, total: tools.length });
        } catch (error) {
          console.error('Error filtering tools by agent configuration in MCP service route:', error);

          // Fallback to all tools if agent lookup fails
          const tools = allTools.map(tool => ({
            name: tool.name,
            description: tool.description,
            category: tool.category,
            inputSchema: tool.inputSchema
          }));
          res.json({ tools, total: tools.length });
        }
      } catch (error) {
        console.error('Error getting tools:', error);
        res.status(500).json({ error: 'Failed to get tools' });
      }
    });

    // MCP tool execution endpoint
    this.router.post('/tools/:toolName/execute', async (req, res) => {
      try {
        const { toolName } = req.params;
        const { arguments: args = {}, userId = 'mcp-user' } = req.body;

        const result = await this.toolRegistry.executeTool(
          toolName,
          args,
          userId,
          undefined,
          undefined,
          undefined,
          'executive-assistant-default'
        );

        res.json(result);
      } catch (error) {
        console.error(`Error executing tool ${req.params.toolName}:`, error);
        res.status(500).json({ error: 'Tool execution failed' });
      }
    });
  }

  // Getter methods for compatibility with existing code
  getRouter(): Router {
    return this.router;
  }

  getMCPServer(): Server | undefined {
    return this.mcpServer;
  }

  getOAuthManager(): OAuthManager {
    return this.oauthManager;
  }

  getToolRegistry(): ToolRegistry {
    return this.toolRegistry;
  }

  getAgentManagementService(): AgentManagementService {
    return this.agentManagementService;
  }

  async stopMCPServer(): Promise<void> {
    if (this.mcpServer) {
      try {
        // Close the MCP server connection
        await this.mcpServer.close?.();
        console.log('✅ MCP Server stopped successfully');
      } catch (error) {
        console.error('❌ Error stopping MCP Server:', error);
      }
    }
  }
}
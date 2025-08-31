import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { 
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { OAuthManager } from './mcp/auth/oauth-manager.js';
import { ToolRegistry } from './mcp/tools/tool-registry.js';
import { GoogleAuthProvider } from './mcp/providers/google-auth.js';
import { MicrosoftAuthProvider } from './mcp/providers/microsoft-auth.js';
import { GoogleToolsProvider } from './mcp/providers/google/google-tools.js';
import { MicrosoftToolsProvider } from './mcp/providers/microsoft/microsoft-tools.js';

export interface MCPServiceConfig {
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

export class MCPService {
  private mcpServer: Server;
  private oauthManager: OAuthManager;
  private toolRegistry: ToolRegistry;
  private isInitialized = false;

  constructor(private config: MCPServiceConfig) {
    this.oauthManager = new OAuthManager();
    this.toolRegistry = new ToolRegistry(this.oauthManager);
    
    this.mcpServer = new Server(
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

    this.setupMCPHandlers();
  }

  private setupMCPHandlers(): void {
    // MCP tool listing
    this.mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
      const tools = this.toolRegistry.getAllTools();
      return {
        tools: tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema
        }))
      };
    });

    // MCP tool execution
    this.mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
      try {
        const args = request.params.arguments || {};
        const result = await this.toolRegistry.executeTool(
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
    this.mcpServer.setRequestHandler(ListResourcesRequestSchema, async () => {
      return { resources: [] };
    });

    // MCP resource reading
    this.mcpServer.setRequestHandler(ReadResourceRequestSchema, async () => {
      throw new Error('Resource reading not implemented');
    });
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) {
      return;
    }

    try {
      console.log('🔧 Starting MCP service initialization...');
      
      // Initialize OAuth providers
      if (this.config.google?.clientId && this.config.google?.clientSecret) {
        const googleAuth = new GoogleAuthProvider(
          this.config.google.clientId,
          this.config.google.clientSecret,
          this.config.google.redirectUri
        );
        this.oauthManager.registerProvider(googleAuth);
        console.log('✅ Google OAuth provider initialized');
      }
      
      if (this.config.microsoft?.clientId && this.config.microsoft?.clientSecret) {
        const microsoftAuth = new MicrosoftAuthProvider(
          this.config.microsoft.clientId,
          this.config.microsoft.clientSecret,
          this.config.microsoft.redirectUri,
          this.config.microsoft.tenantId
        );
        this.oauthManager.registerProvider(microsoftAuth);
        console.log('✅ Microsoft OAuth provider initialized');
      }
      
      // Initialize tool providers
      const googleTools = new GoogleToolsProvider();
      const microsoftTools = new MicrosoftToolsProvider();
      
      await this.toolRegistry.registerProvider(googleTools);
      await this.toolRegistry.registerProvider(microsoftTools);
      
      console.log('🔧 Final providers map size:', this.toolRegistry.getProviders().length);
      
      // Log all available tools
      const allTools = this.toolRegistry.getAllTools();
      console.log('🔧 Total tools available after initialization:', allTools.map(t => t.name));

      this.isInitialized = true;
      console.log('✅ MCP service initialized successfully');

    } catch (error) {
      console.error('Failed to initialize MCP service:', error);
      throw error;
    }
  }

  async startMCPServer(): Promise<void> {
    try {
      const transport = new StdioServerTransport();
      await this.mcpServer.connect(transport);
      console.log('✅ MCP Server connected via stdio');
    } catch (error) {
      console.error('Failed to start MCP server:', error);
      throw error;
    }
  }

  async stopMCPServer(): Promise<void> {
    try {
      // The MCP server doesn't have a disconnect method, just log that it's stopping
      console.log('🛑 MCP server stopping');
    } catch (error) {
      console.error('Error stopping MCP server:', error);
    }
  }

  getOAuthManager(): OAuthManager {
    return this.oauthManager;
  }

  getToolRegistry(): ToolRegistry {
    return this.toolRegistry;
  }

  getMCPServer(): Server {
    return this.mcpServer;
  }

  isServiceInitialized(): boolean {
    return this.isInitialized;
  }
}

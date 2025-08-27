import { singleton, inject } from 'tsyringe';
import { ToolRegistry } from './tool-registry.js';

@singleton()
export class ToolExecutor {
  private mcpServers = new Map<string, any>();
  private mcpClients = new Map<string, any>();
  private Client: any = null;
  private StdioClientTransport: any = null;

  constructor(
    @inject(ToolRegistry) private toolManager: ToolRegistry
  ) {
    console.log('✅ MCPService constructed with injected dependencies');
  }

  getToolManager(): ToolRegistry {
    return this.toolManager;
  }

  async initialize() {
    try {
      console.log('🚀 Initializing MCP services...');
      
      // Load MCP SDK for filesystem
      try {
        console.log('🔧 Loading MCP SDK...');
        const mcpSdk = await import('@modelcontextprotocol/sdk/client/index.js');
        const stdioTransport = await import('@modelcontextprotocol/sdk/client/stdio.js');
        
        this.Client = mcpSdk.Client;
        this.StdioClientTransport = stdioTransport.StdioClientTransport;
        console.log('✅ MCP SDK loaded successfully');
      } catch (error) {
        console.error('❌ Failed to load MCP SDK:', error);
        return;
      }
      
      if (!this.Client || !this.StdioClientTransport) {
        console.error('❌ MCP SDK not available');
        return;
      }
      
      // Initialize Filesystem MCP server
      try {
        console.log('🔧 Starting Filesystem MCP server...');
        const filesystemTransport = new this.StdioClientTransport({
          command: 'npx',
          args: ['@modelcontextprotocol/server-filesystem']
        });
        
        const filesystemClient = new this.Client({
          name: 'browser-xyz-filesystem-client',
          version: '1.0.0'
        }, {
          capabilities: {
            tools: {}
          }
        });
        
        await filesystemClient.connect(filesystemTransport);
        this.mcpClients.set('filesystem', filesystemClient);
        console.log('✅ Filesystem MCP client connected');
      } catch (error) {
        console.error('❌ Failed to start Filesystem MCP server:', error);
      }
      
      console.log(`✅ MCP services initialized: ${this.mcpServers.size} servers running, ${this.mcpClients.size} clients connected`);
    } catch (error) {
      console.error('❌ Failed to initialize MCP services:', error);
    }
  }

  async executeTool(serverName: string, toolName: string, parameters: any, tabId?: string) {
    try {
      console.log(`🔧 executeTool called: serverName=${serverName}, toolName=${toolName}, tabId=${tabId}`);
      
      // For browser tools, use the tool manager directly
      console.log(`🔧 Executing browser tool ${toolName} via tool manager`);
      
      const result = await this.toolManager.executeTool(toolName, parameters);
      return {
        success: result.success,
        data: result.content,
        error: result.error
      };
      
      // Browser tools are disabled, so we don't need to call tool manager
              return {
          success: false,
          data: null,
          error: 'Browser automation system has been removed. Please use regular chat instead.'
        };
      
    } catch (error) {
      console.error('❌ Tool execution failed:', error);
      return {
        success: false,
        error: String(error)
      };
    }
  }

  async getStatus() {
    try {
      const serverStatus = {
        filesystem: this.mcpServers.has('filesystem') && this.mcpClients.has('filesystem'),
        totalServers: this.mcpServers.size,
        totalClients: this.mcpClients.size
      };
      
      console.log('📊 MCP Service Status:', serverStatus);
      console.log('🔧 Available clients:', Array.from(this.mcpClients.keys()));
      
      return {
        success: true,
        status: serverStatus
      };
    } catch (error) {
      console.error('❌ Failed to get service status:', error);
      return {
        success: false,
        error: String(error)
      };
    }
  }

  cleanup() {
    console.log('🧹 Cleaning up MCP services...');
    
    // Close MCP clients first
    for (const [name, client] of this.mcpClients) {
      try {
        if (client.close) {
          client.close();
        }
      } catch (error) {
        console.error(`❌ Failed to close ${name} client:`, error);
      }
    }
    
    // Clear maps
    this.mcpClients.clear();
    this.mcpServers.clear();
    
    console.log('✅ MCP services cleaned up');
  }
}

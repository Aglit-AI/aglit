import { singleton, inject } from 'tsyringe';
import { ToolRegistry } from './tool-registry.js';
import { BrowserManager } from '../core/browser-manager.js';

@singleton()
export class ToolExecutor {
  private mcpServers = new Map<string, any>();
  private mcpClients = new Map<string, any>();
  private Client: any = null;
  private StdioClientTransport: any = null;

  constructor(
    @inject(BrowserManager) private browserViewService: BrowserManager,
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
      
      // Get playwright page for the tab if needed
      let playwrightPage = null;
      if (tabId && this.browserViewService) {
        const tab = this.browserViewService.getTab(tabId);
        if (tab && tab.browserView) {
          try {
            // Use the browser view directly instead of CDP
            const webContents = tab.browserView.webContents;
            
            // Create a simple page object that wraps the webContents
            playwrightPage = {
              // Basic page methods
              goto: async (url: string, options?: any) => {
                await webContents.loadURL(url, options);
              },
              click: async (selector: string) => {
                await webContents.executeJavaScript(`
                  document.querySelector('${selector}').click();
                `);
              },
              fill: async (selector: string, text: string) => {
                await webContents.executeJavaScript(`
                  document.querySelector('${selector}').value = '${text}';
                `);
              },
              evaluate: async (fn: Function | string, ...args: any[]) => {
                if (typeof fn === 'function') {
                  return await webContents.executeJavaScript(`(${fn.toString()})(${args.map(arg => JSON.stringify(arg)).join(',')})`);
                } else {
                  return await webContents.executeJavaScript(fn);
                }
              },
              waitForLoadState: async (state: string, options?: any) => {
                // Simple wait implementation
                await new Promise(resolve => setTimeout(resolve, 1000));
              },
              waitForFunction: async (fn: Function | string, ...args: any[]) => {
                // Simple wait implementation
                await new Promise(resolve => setTimeout(resolve, 1000));
              },
              waitForTimeout: async (timeout: number) => {
                await new Promise(resolve => setTimeout(resolve, timeout));
              },
              url: () => webContents.getURL(),
              $: async (selector: string) => {
                const element = await webContents.executeJavaScript(`
                  document.querySelector('${selector}');
                `);
                return element ? { click: async () => await webContents.executeJavaScript(`document.querySelector('${selector}').click();`) } : null;
              },
              locator: (selector: string) => ({
                count: async () => {
                  const count = await webContents.executeJavaScript(`
                    document.querySelectorAll('${selector}').length;
                  `);
                  return count;
                }
              }),
              screenshot: async (options?: any) => {
                return await webContents.capturePage();
              }
            };
            
            console.log(`✅ Got playwright page for tab: ${tabId}`);
          } catch (error) {
            console.error(`❌ Failed to get playwright page for tab ${tabId}:`, error);
          }
        }
      }
      
      const result = await this.toolManager.executeTool(toolName, parameters, playwrightPage);
      return {
        success: result.success,
        data: result.content,
        error: result.error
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

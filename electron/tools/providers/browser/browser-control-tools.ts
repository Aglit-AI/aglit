import { spawn, ChildProcess } from 'child_process';
import { CallToolResult, TextContent } from '../../../../shared/types/api.js';
import { UserConnection } from '../../types/auth.js';
import { ExtendedTool, ToolProvider } from '../../types/tools.js';
import { ToolExecutionContext } from '../../tool-registry.js';

interface BrowserServerInstance {
  process: ChildProcess | null;
  port: number;
  status: 'starting' | 'running' | 'stopping' | 'stopped';
  pid?: number;
  tools?: ExtendedTool[];
}

export class BrowserControlToolsProvider extends ToolProvider {
  name = 'Browser Control';
  requiresAuth = false;
  authProviderId = '';
  
  private serverInstance: BrowserServerInstance | null = null;
  private readonly basePort = 9000; // Starting port for MCP servers
  private toolsCache: ExtendedTool[] = [];

  /**
   * Generate a random available port
   */
  private generatePort(): number {
    return this.basePort + Math.floor(Math.random() * 1000);
  }

  /**
   * Start MCP browser-use server and fetch tool definitions
   */
  private async startBrowserServer(): Promise<BrowserServerInstance> {
    if (this.serverInstance && this.serverInstance.status === 'running') {
      return this.serverInstance;
    }

    const port = this.generatePort();
    console.log(`🌐 Starting MCP browser-use server on port ${port}`);

    const serverInstance: BrowserServerInstance = {
      process: null,
      port,
      status: 'starting'
    };

    try {
      // Check if uvx and mcp-server-browser-use are available
      await this.executeCommand('which', ['uvx']);

      // Start the MCP server via stdio (standard MCP protocol)
      const childProcess = spawn('uvx', [
        'mcp-server-browser-use'
      ], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          MCP_BROWSER_USE_HEADLESS: 'false', // Default to visible browser
          MCP_BROWSER_USE_VISION: 'true',    // Enable vision by default
        }
      });

      serverInstance.process = childProcess;
      serverInstance.pid = childProcess.pid;

      // Handle process events
      childProcess.on('spawn', () => {
        console.log(`✅ MCP browser-use server started with PID ${childProcess.pid}`);
        serverInstance.status = 'running';
      });

      childProcess.on('error', (error: any) => {
        console.error(`❌ MCP browser-use server error:`, error);
        serverInstance.status = 'stopped';
        this.serverInstance = null;
      });

      childProcess.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        console.log(`🛑 MCP browser-use server exited with code ${code}, signal ${signal}`);
        serverInstance.status = 'stopped';
        this.serverInstance = null;
      });

      // Capture stderr for debugging
      childProcess.stderr?.on('data', (data: any) => {
        console.error(`⚠️ [MCP Browser Server Error]:`, data.toString().trim());
      });

      this.serverInstance = serverInstance;

      // Wait a moment for the server to start
      await new Promise(resolve => setTimeout(resolve, 2000));

      // Fetch tool definitions from the MCP server
      await this.fetchToolDefinitions(serverInstance);

      return serverInstance;

    } catch (error) {
      console.error('Failed to start MCP browser-use server:', error);
      serverInstance.status = 'stopped';
      throw error;
    }
  }

  /**
   * Fetch tool definitions from the running MCP server
   */
  private async fetchToolDefinitions(instance: BrowserServerInstance): Promise<void> {
    try {
      console.log('🔍 Fetching tool definitions from MCP browser-use server');

      // Send MCP list_tools request via stdio
      const listToolsRequest = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list'
      };

      const requestJson = JSON.stringify(listToolsRequest) + '\n';
      instance.process?.stdin?.write(requestJson);

      // Listen for the response
      const response = await this.waitForMCPResponse(instance, 1);
      
      if (response.result && response.result.tools) {
        const mcpTools = response.result.tools;
        console.log(`📋 Received ${mcpTools.length} tools from MCP server:`, mcpTools.map((t: any) => t.name));

        // Convert MCP tool definitions to our ExtendedTool format
        const tools: ExtendedTool[] = mcpTools.map((mcpTool: any) => ({
          id: mcpTool.name,
          name: mcpTool.name,
          description: mcpTool.description,
          category: 'browser',
          providerId: 'browser',
          requiresAuth: false,
          inputSchema: mcpTool.inputSchema || {
            type: 'object',
            properties: {},
            required: []
          }
        }));

        instance.tools = tools;
        this.toolsCache = tools;
        
        console.log(`✅ Successfully cached ${tools.length} browser tools`);
      } else {
        console.warn('⚠️ No tools found in MCP server response');
        instance.tools = [];
        this.toolsCache = [];
      }

    } catch (error) {
      console.error('Failed to fetch tool definitions from MCP server:', error);
      
      // Fallback to empty tools array
      instance.tools = [];
      this.toolsCache = [];
    }
  }

  /**
   * Wait for MCP response with specific ID
   */
  private async waitForMCPResponse(instance: BrowserServerInstance, requestId: number, timeoutMs: number = 10000): Promise<any> {
    return new Promise((resolve, reject) => {
      let responseData = '';
      const timeout = setTimeout(() => {
        reject(new Error('MCP response timeout'));
      }, timeoutMs);

      const onData = (data: any) => {
        responseData += data.toString();
        
        // Try to parse complete JSON responses
        const lines = responseData.split('\n');
        for (const line of lines) {
          if (line.trim()) {
            try {
              const response = JSON.parse(line);
              if (response.id === requestId) {
                clearTimeout(timeout);
                instance.process?.stdout?.off('data', onData);
                resolve(response);
                return;
              }
            } catch (e) {
              // Continue parsing, might be incomplete JSON
            }
          }
        }
      };

      instance.process?.stdout?.on('data', onData);
    });
  }

  /**
   * Stop browser server instance
   */
  private async stopBrowserServer(): Promise<void> {
    if (!this.serverInstance || this.serverInstance.status === 'stopped') {
      return;
    }

    console.log(`🛑 Stopping MCP browser-use server`);
    this.serverInstance.status = 'stopping';

    if (this.serverInstance.process && !this.serverInstance.process.killed) {
      this.serverInstance.process.kill('SIGTERM');
      
      // Force kill after 5 seconds if it doesn't stop gracefully
      setTimeout(() => {
        if (this.serverInstance?.process && !this.serverInstance.process.killed) {
          this.serverInstance.process.kill('SIGKILL');
        }
      }, 5000);
    }

    this.serverInstance = null;
    this.toolsCache = [];
  }

  /**
   * Execute MCP tool call to browser-use server
   */
  private async executeMCPCall(toolName: string, parameters: any): Promise<any> {
    if (!this.serverInstance || this.serverInstance.status !== 'running') {
      throw new Error('MCP browser server is not running');
    }

    try {
      console.log(`🔧 Executing MCP tool call: ${toolName}`, parameters);

      // Send MCP tools/call request
      const callRequest = {
        jsonrpc: '2.0',
        id: Date.now(), // Use timestamp as unique ID
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: parameters
        }
      };

      const requestJson = JSON.stringify(callRequest) + '\n';
      this.serverInstance.process?.stdin?.write(requestJson);

      // Wait for response
      const response = await this.waitForMCPResponse(this.serverInstance, callRequest.id, 300000); // 5 minute timeout

      if (response.error) {
        throw new Error(`MCP tool error: ${response.error.message}`);
      }

      return response.result;

    } catch (error) {
      console.error('MCP tool call execution failed:', error);
      throw error;
    }
  }

  /**
   * Execute command and return result
   */
  private async executeCommand(command: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const process = spawn(command, args, {
        stdio: ['pipe', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';

      process.stdout?.on('data', (data) => {
        stdout += data.toString();
      });

      process.stderr?.on('data', (data) => {
        stderr += data.toString();
      });

      process.on('close', (code) => {
        if (code === 0) {
          resolve(stdout);
        } else {
          reject(new Error(`Command failed with code ${code}: ${stderr}`));
        }
      });

      process.on('error', (error) => {
        reject(error);
      });
    });
  }

  /**
   * Get tools - either from cache or by starting server and fetching
   */
  getTools(): ExtendedTool[] {
    // If we have cached tools, return them
    if (this.toolsCache.length > 0) {
      return this.toolsCache;
    }

    // If no tools cached, start server async and return empty array for now
    // The tools will be available after server startup
    this.startBrowserServer().catch(error => {
      console.error('Failed to start browser server for tool discovery:', error);
    });

    return [];
  }

  /**
   * Initialize the provider - start server and fetch tools
   */
  async initialize(): Promise<void> {
    try {
      await this.startBrowserServer();
      console.log(`🌐 Browser control tools provider initialized with ${this.toolsCache.length} tools`);
    } catch (error) {
      console.error('Failed to initialize browser control tools provider:', error);
      throw error;
    }
  }

  /**
   * Helper to create MCP success response
   */
  private createSuccessResult(data: any, context?: ToolExecutionContext): CallToolResult {
    const content: TextContent = {
      type: 'text',
      text: typeof data === 'string' ? data : JSON.stringify(data, null, 2)
    };

    return {
      content: [content],
      isError: false,
      _meta: {
        contextVariables: context?.chat?.contextVariables,
        contextVectorSets: context?.chat?.contextVectorSets,
        toolName: 'browser_control'
      }
    };
  }

  /**
   * Helper to create MCP error response
   */
  private createErrorResult(error: string, meta?: any): CallToolResult {
    const content: TextContent = {
      type: 'text',
      text: `Browser automation error: ${error}`
    };

    return {
      content: [content],
      isError: true,
      _meta: meta
    };
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: UserConnection,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      console.log(`🌐 Executing browser tool: ${toolName}`, args);

      // Ensure server is running
      if (!this.serverInstance || this.serverInstance.status !== 'running') {
        await this.startBrowserServer();
      }

      // Execute the tool via MCP
      const result = await this.executeMCPCall(toolName, args);

      // Format the response
      let response: string;
      if (result.content) {
        // MCP content format
        response = result.content.map((item: any) => {
          if (item.type === 'text') {
            return item.text;
          } else if (item.type === 'image') {
            return `[Image: ${item.data || 'base64 data'}]`;
          }
          return JSON.stringify(item);
        }).join('\n');
      } else {
        // Direct result
        response = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
      }

      return this.createSuccessResult(response, context);

    } catch (error: any) {
      console.error(`❌ Browser tool ${toolName} execution failed:`, error);
      
      // Provide helpful error messages for common issues
      if (error.message?.includes('uvx')) {
        return this.createErrorResult(
          'UV package manager not found. Please install UV: curl -LsSf https://astral.sh/uv/install.sh | sh'
        );
      }
      
      if (error.message?.includes('mcp-server-browser-use')) {
        return this.createErrorResult(
          'mcp-server-browser-use not found. Please install: uvx --from mcp-server-browser-use@latest python -m playwright install'
        );
      }

      return this.createErrorResult(
        `Execution failed: ${error.message || 'Unknown error occurred'}`
      );
    }
  }

  /**
   * Cleanup method to stop server instance
   */
  async cleanup(): Promise<void> {
    console.log('🧹 Cleaning up browser server instance');
    await this.stopBrowserServer();
  }
}
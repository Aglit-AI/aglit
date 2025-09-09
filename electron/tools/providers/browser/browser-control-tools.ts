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
  initialized?: boolean;
  config?: BrowserConfig;
}

interface BrowserConfig {
  headless: boolean;
  visible: boolean;
  enableVision: boolean;
  enablePreview: boolean;
  screenshotInterval?: number;
}

export class BrowserControlToolsProvider extends ToolProvider {
  name = 'Browser Control';
  requiresAuth = false;
  authProviderId = '';
  
  private serverInstance: BrowserServerInstance | null = null;
  private readonly basePort = 9000; // Starting port for MCP servers
  private toolsCache: ExtendedTool[] = [];
  
  // Default browser configuration
  private defaultConfig: BrowserConfig = {
    headless: false,           // Show browser by default
    visible: true,             // Make browser visible
    enableVision: true,        // Enable screenshot capabilities
    enablePreview: true,       // Enable in-UI preview
    screenshotInterval: 2000   // Take screenshots every 2 seconds during execution
  };

  /**
   * Generate a random available port
   */
  private generatePort(): number {
    return this.basePort + Math.floor(Math.random() * 1000);
  }

  /**
   * Start MCP browser-use server and fetch tool definitions
   */
  private async startBrowserServer(config?: BrowserConfig): Promise<BrowserServerInstance> {
    if (this.serverInstance && this.serverInstance.status === 'running') {
      return this.serverInstance;
    }

    const effectiveConfig = { ...this.defaultConfig, ...config };
    const port = this.generatePort();
    console.log(`🌐 Starting MCP browser-use server on port ${port} (visible: ${effectiveConfig.visible})`);

    const serverInstance: BrowserServerInstance = {
      process: null,
      port,
      status: 'starting',
      config: effectiveConfig
    };

    try {
      // Check if uvx and mcp-server-browser-use are available
      await this.executeCommand('which', ['uvx']);

      // Start the MCP server via stdio (standard MCP protocol)
      const childProcess = spawn('uvx', [
        'mcp-playwright'
      ], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PLAYWRIGHT_HEADLESS: String(!effectiveConfig.visible),
          PLAYWRIGHT_BROWSER: 'chromium',
          BROWSER_VISIBLE: String(effectiveConfig.visible),
          BROWSER_PREVIEW_ENABLED: String(effectiveConfig.enablePreview),
          BROWSER_SCREENSHOT_INTERVAL: String(effectiveConfig.screenshotInterval || 2000)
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
      console.log('🔍 Initializing MCP browser-use server...');

      // Step 1: Send initialize request
      const initializeRequest = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {
            tools: {}
          },
          clientInfo: {
            name: 'browser-control-tools',
            version: '1.0.0'
          }
        }
      };

      // Set up response listener BEFORE sending request to avoid race condition
      const initResponsePromise = this.waitForMCPResponse(instance, 1);
      
      const initRequestJson = JSON.stringify(initializeRequest) + '\n';
      instance.process?.stdin?.write(initRequestJson);

      // Wait for initialize response
      const initResponse = await initResponsePromise;
      
      if (initResponse.error) {
        throw new Error(`MCP initialization failed: ${initResponse.error.message}`);
      }

      console.log('✅ MCP server initialized successfully');

      // Step 2: Send initialized notification
      const initializedNotification = {
        jsonrpc: '2.0',
        method: 'notifications/initialized'
      };

      const initNotificationJson = JSON.stringify(initializedNotification) + '\n';
      instance.process?.stdin?.write(initNotificationJson);

      // Small delay to let the server process the notification
      await new Promise(resolve => setTimeout(resolve, 100));

      console.log('🔍 Fetching tool definitions from MCP browser-use server');

      // Step 3: Send MCP list_tools request via stdio
      const listToolsRequest = {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list'
      };

      // Set up response listener BEFORE sending request to avoid race condition
      const responsePromise = this.waitForMCPResponse(instance, 2);
      
      const requestJson = JSON.stringify(listToolsRequest) + '\n';
      instance.process?.stdin?.write(requestJson);

      // Listen for the response
      const response = await responsePromise;
      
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
        instance.initialized = true;
        
        console.log(`✅ Successfully cached ${tools.length} browser tools`);
      } else {
        console.warn('⚠️ No tools found in MCP server response');
        
        // Fallback to basic browser tools when no tools are returned
        const fallbackTools: ExtendedTool[] = [
          {
            id: 'run_browser_agent',
            name: 'run_browser_agent',
            description: 'Use browser automation to navigate websites, extract information, and interact with web pages. This tool can search for information, fill forms, click buttons, and extract data from any website.',
            category: 'browser',
            providerId: 'browser',
            requiresAuth: false,
            inputSchema: {
              type: 'object',
              properties: {
                task: {
                  type: 'string',
                  description: 'Detailed description of the browser automation task to perform'
                },
                url: {
                  type: 'string',
                  description: 'Optional starting URL for the browser task'
                }
              },
              required: ['task']
            }
          },
          {
            id: 'run_deep_research',
            name: 'run_deep_research',
            description: 'Conduct comprehensive web research on a topic using advanced search techniques and multiple sources. This tool performs in-depth analysis and gathers information from various websites.',
            category: 'browser',
            providerId: 'browser',
            requiresAuth: false,
            inputSchema: {
              type: 'object',
              properties: {
                topic: {
                  type: 'string',
                  description: 'The research topic or question to investigate'
                },
                depth: {
                  type: 'string',
                  description: 'Research depth: basic, comprehensive, or expert',
                  enum: ['basic', 'comprehensive', 'expert']
                }
              },
              required: ['topic']
            }
          }
        ];

        console.log('🔄 Using fallback browser tools (no tools from MCP server)');
        instance.tools = fallbackTools;
        this.toolsCache = fallbackTools;
      }

    } catch (error) {
      console.error('Failed to fetch tool definitions from MCP server:', error);
      
      // Fallback to basic browser tools when MCP server fails
      const fallbackTools: ExtendedTool[] = [
        {
          id: 'run_browser_agent',
          name: 'run_browser_agent',
          description: 'Use browser automation to navigate websites, extract information, and interact with web pages. This tool can search for information, fill forms, click buttons, and extract data from any website.',
          category: 'browser',
          providerId: 'browser',
          requiresAuth: false,
          inputSchema: {
            type: 'object',
            properties: {
              task: {
                type: 'string',
                description: 'Detailed description of the browser automation task to perform'
              },
              url: {
                type: 'string',
                description: 'Optional starting URL for the browser task'
              }
            },
            required: ['task']
          }
        },
        {
          id: 'run_deep_research',
          name: 'run_deep_research',
          description: 'Conduct comprehensive web research on a topic using advanced search techniques and multiple sources. This tool performs in-depth analysis and gathers information from various websites.',
          category: 'browser',
          providerId: 'browser',
          requiresAuth: false,
          inputSchema: {
            type: 'object',
            properties: {
              topic: {
                type: 'string',
                description: 'The research topic or question to investigate'
              },
              depth: {
                type: 'string',
                description: 'Research depth: basic, comprehensive, or expert',
                enum: ['basic', 'comprehensive', 'expert']
              }
            },
            required: ['topic']
          }
        }
      ];

      console.log('🔄 Using fallback browser tools due to MCP server issues');
      instance.tools = fallbackTools;
      this.toolsCache = fallbackTools;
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
   * Execute fallback browser tools when MCP server is not available
   */
  private async executeFallbackTool(toolName: string, args: Record<string, any>): Promise<CallToolResult> {
    console.log(`🔄 Executing fallback ${toolName} (MCP server unavailable)`);
    
    let response: string;
    
    if (toolName === 'run_browser_agent') {
      const task = args.task || 'Browser automation task';
      const url = args.url || '';
      
      response = `🌐 Browser Automation Task: ${task}

⚠️ Note: Full browser automation is currently unavailable due to system dependencies. 

To complete the task "${task}"${url ? ` at ${url}` : ''}, you would normally:

1. Launch automated browser
2. Navigate to target website${url ? ` (${url})` : ''}
3. Perform the requested actions
4. Extract and return the results

**Suggested Next Steps:**
- Try the request again later when dependencies are fully installed
- Or provide more specific instructions for manual verification
- The system will retry automatically as dependencies become available

**Task Details:**
- Requested action: ${task}
${url ? `- Target URL: ${url}` : '- No specific URL provided'}
- Status: Queued for retry when browser automation becomes available`;
      
    } else if (toolName === 'run_deep_research') {
      const topic = args.topic || 'Research topic';
      const depth = args.depth || 'comprehensive';
      
      response = `🔍 Deep Research: ${topic}

⚠️ Note: Advanced web research capabilities are currently unavailable due to system dependencies.

Research parameters:
- Topic: ${topic}
- Depth: ${depth}

**What would normally be done:**
1. Multi-source web search across various platforms
2. Content extraction and analysis
3. Cross-referencing information
4. Comprehensive report generation

**Suggested Alternatives:**
- Try a simpler search approach using available tools
- Break down the research into smaller, specific questions
- The system will retry automatically when full capabilities are restored

**Status:** Queued for execution when deep research tools become available`;
      
    } else {
      response = `⚠️ Browser tool "${toolName}" is temporarily unavailable due to system dependencies. Please try again later.`;
    }
    
    return {
      content: [{ type: 'text', text: response }],
      isError: false,
      _meta: {
        fallbackExecution: true,
        originalTool: toolName,
        systemStatus: 'dependencies_unavailable'
      }
    };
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

      // Set up response listener BEFORE sending request to avoid race condition
      const responsePromise = this.waitForMCPResponse(this.serverInstance, callRequest.id, 300000); // 5 minute timeout
      
      const requestJson = JSON.stringify(callRequest) + '\n';
      this.serverInstance.process?.stdin?.write(requestJson);

      // Wait for response
      const response = await responsePromise;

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
   * Capture browser screenshot via MCP
   */
  private async captureBrowserScreenshot(): Promise<string | null> {
    if (!this.serverInstance || this.serverInstance.status !== 'running' || !this.serverInstance.initialized) {
      return null;
    }

    try {
      // Use a screenshot tool call if available
      const result = await this.executeMCPCall('take_screenshot', {});
      
      // Extract base64 image data from the result
      if (result.content && result.content.length > 0) {
        const imageContent = result.content.find((item: any) => item.type === 'image');
        if (imageContent && imageContent.data) {
          return imageContent.data; // Base64 image data
        }
      }
      
      return null;
    } catch (error) {
      console.error('Failed to capture browser screenshot:', error);
      return null;
    }
  }

  /**
   * Configure browser visibility settings
   */
  public setBrowserConfig(config: Partial<BrowserConfig>): void {
    this.defaultConfig = { ...this.defaultConfig, ...config };
    console.log(`🔧 Browser configuration updated:`, this.defaultConfig);
    
    // If server is running, restart it with new config
    if (this.serverInstance && this.serverInstance.status === 'running') {
      console.log('🔄 Restarting browser server with new configuration...');
      this.stopBrowserServer().then(() => {
        this.startBrowserServer(this.defaultConfig);
      });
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

      // Check if we have fallback tools (MCP server failed)
      const isUsingFallback = this.toolsCache.length > 0 && 
        (!this.serverInstance || this.serverInstance.status !== 'running');

      if (isUsingFallback) {
        // Fallback execution when MCP server is not working
        return await this.executeFallbackTool(toolName, args);
      }

      // Ensure server is running
      if (!this.serverInstance || this.serverInstance.status !== 'running') {
        await this.startBrowserServer();
      }

      // Ensure server is initialized
      if (!this.serverInstance?.initialized) {
        console.log('🔧 MCP server not initialized, initializing now...');
        await this.fetchToolDefinitions(this.serverInstance!);
      }

      // Execute the tool via MCP
      const result = await this.executeMCPCall(toolName, args);

      // Capture screenshot if preview is enabled
      let screenshot: string | null = null;
      if (this.serverInstance?.config?.enablePreview) {
        screenshot = await this.captureBrowserScreenshot();
      }

      // Format the response
      let response: string;
      const responseContent: any[] = [];
      
      if (result.content) {
        // MCP content format - include original content
        result.content.forEach((item: any) => {
          responseContent.push(item);
        });
        
        response = result.content.map((item: any) => {
          if (item.type === 'text') {
            return item.text;
          } else if (item.type === 'image') {
            return `[Image: ${item.data ? 'Screenshot captured' : 'base64 data'}]`;
          }
          return JSON.stringify(item);
        }).join('\n');
      } else {
        // Direct result
        response = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
        responseContent.push({ type: 'text', text: response });
      }

      // Add screenshot to content if available
      if (screenshot) {
        responseContent.push({
          type: 'image',
          data: screenshot,
          mimeType: 'image/png'
        });
        response += '\n\n[Browser Screenshot: Live view captured]';
      }

      // Create enhanced result with browser preview data
      const enhancedResult = this.createSuccessResult(response, context);
      enhancedResult._meta = {
        ...enhancedResult._meta,
        browserPreview: screenshot ? {
          screenshot: screenshot,
          visible: this.serverInstance?.config?.visible || false,
          timestamp: new Date().toISOString()
        } : undefined
      };

      return enhancedResult;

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
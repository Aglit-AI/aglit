import { spawn, ChildProcess } from 'child_process';
import { Tool, ToolProvider, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult, TextContent } from '../../../../shared/types/api.js';

export interface BrowserSession {
  id: string;
  chatId: string;
  mcpProcess?: ChildProcess;
  isActive: boolean;
  createdAt: Date;
  lastUsed: Date;
}

export interface BrowserConfig {
  visible: boolean;
  enablePreview: boolean;
  browser: 'chromium' | 'firefox' | 'webkit';
}

/**
 * Browser automation tools with proper session management.
 * Each chat gets its own browser session that persists across tool calls.
 */
export class BrowserSessionTools implements ToolProvider {
  name = 'Browser Session';
  requiresAuth = false;
  private sessions: Map<string, BrowserSession> = new Map();
  private config: BrowserConfig = {
    visible: true,
    enablePreview: true,
    browser: 'chromium'
  };

  constructor() {
    console.log('🌐 Browser session tools provider initialized');
    
    // Clean up sessions on exit
    process.on('exit', () => {
      this.cleanupAllSessions();
    });
  }

  getTools(): Tool[] {
    return [
      {
        id: 'navigate_to_url',
        name: 'navigate_to_url',
        description: 'Navigate the browser to a specific URL. Creates browser session if needed.',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'The URL to navigate to (must include http:// or https://)'
            }
          },
          required: ['url']
        }
      },
      {
        id: 'click_element',
        name: 'click_element',
        description: 'Click on an element in the browser page',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'CSS selector or text content to click on'
            }
          },
          required: ['selector']
        }
      },
      {
        id: 'fill_input',
        name: 'fill_input',
        description: 'Fill an input field or textarea in the browser',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'CSS selector for the input field'
            },
            text: {
              type: 'string',
              description: 'Text to type into the input field'
            }
          },
          required: ['selector', 'text']
        }
      },
      {
        id: 'wait_for_selector',
        name: 'wait_for_selector',
        description: 'Wait for an element to appear on the page',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'CSS selector to wait for'
            },
            timeout: {
              type: 'number',
              description: 'Timeout in milliseconds (default: 30000)',
              default: 30000
            }
          },
          required: ['selector']
        }
      },
      {
        id: 'get_text_content',
        name: 'get_text_content',
        description: 'Extract text content from elements on the page',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'CSS selector for elements to extract text from'
            }
          },
          required: ['selector']
        }
      },
      {
        id: 'get_element_attribute',
        name: 'get_element_attribute',
        description: 'Get an attribute value from an element',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'CSS selector for the element'
            },
            attribute: {
              type: 'string',
              description: 'Attribute name to get (e.g., "href", "src", "class")'
            }
          },
          required: ['selector', 'attribute']
        }
      },
      {
        id: 'get_page_title',
        name: 'get_page_title',
        description: 'Get the current page title',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {}
        }
      },
      {
        id: 'get_page_url',
        name: 'get_page_url',
        description: 'Get the current page URL',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {}
        }
      },
      {
        id: 'take_screenshot',
        name: 'take_screenshot',
        description: 'Take a screenshot of the current page',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            fullPage: {
              type: 'boolean',
              description: 'Capture full page height (default: true)',
              default: true
            }
          }
        }
      },
      {
        id: 'execute_javascript',
        name: 'execute_javascript',
        description: 'Execute JavaScript code on the current page',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            script: {
              type: 'string',
              description: 'JavaScript code to execute'
            }
          },
          required: ['script']
        }
      }
    ];
  }

  /**
   * Execute a browser tool with proper session management
   */
  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const chatId = context?.chatId || 'default';
      console.log(`🌐 Executing browser tool: ${toolName} for chat: ${chatId}`, args);

      // For all browser tools, ensure session exists and execute
      await this.ensureBrowserSession(chatId);
      return await this.executeBrowserTool(chatId, toolName, args);

    } catch (error: any) {
      console.error(`❌ Browser tool ${toolName} failed:`, error);
      
      return {
        content: [{
          type: 'text',
          text: `Browser tool execution failed: ${error.message}`
        }],
        isError: true
      };
    }
  }

  /**
   * Ensure a browser session exists for the given chat
   */
  private async ensureBrowserSession(chatId: string): Promise<BrowserSession> {
    let session = this.sessions.get(chatId);
    
    if (!session || !session.isActive) {
      console.log(`🚀 Creating new browser session for chat: ${chatId}`);
      await this.createBrowserSession(chatId, {});
      session = this.sessions.get(chatId)!;
    }
    
    session.lastUsed = new Date();
    return session;
  }

  /**
   * Create a new browser session for a chat
   */
  private async createBrowserSession(chatId: string, args: Record<string, any>): Promise<CallToolResult> {
    try {
      // Close existing session if it exists
      await this.closeBrowserSession(chatId);

      console.log(`🚀 Starting MCP playwright server for chat: ${chatId}`);

      // Start MCP playwright server process
      const mcpProcess = spawn('uvx', ['mcp-playwright'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PLAYWRIGHT_HEADLESS: String(!this.config.visible),
          PLAYWRIGHT_BROWSER: this.config.browser,
        }
      });

      // Create session object
      const session: BrowserSession = {
        id: `browser-${chatId}-${Date.now()}`,
        chatId,
        mcpProcess,
        isActive: true,
        createdAt: new Date(),
        lastUsed: new Date()
      };

      this.sessions.set(chatId, session);

      // Initialize MCP protocol
      await this.initializeMCPProtocol(session);

      console.log(`✅ Browser session created for chat: ${chatId}`);

      return {
        content: [{
          type: 'text',
          text: `Browser session created successfully. Session ID: ${session.id}`
        }],
        isError: false
      };

    } catch (error: any) {
      console.error(`❌ Failed to create browser session for chat ${chatId}:`, error);
      
      return {
        content: [{
          type: 'text',
          text: `Failed to create browser session: ${error.message}`
        }],
        isError: true
      };
    }
  }

  /**
   * Close browser session for a chat
   */
  private async closeBrowserSession(chatId: string): Promise<CallToolResult> {
    const session = this.sessions.get(chatId);
    
    if (session) {
      try {
        if (session.mcpProcess && !session.mcpProcess.killed) {
          session.mcpProcess.kill();
        }
        session.isActive = false;
        this.sessions.delete(chatId);
        
        console.log(`✅ Browser session closed for chat: ${chatId}`);
        
        return {
          content: [{
            type: 'text',
            text: 'Browser session closed successfully'
          }],
          isError: false
        };
      } catch (error: any) {
        console.error(`❌ Error closing browser session for chat ${chatId}:`, error);
      }
    }

    return {
      content: [{
        type: 'text',
        text: 'No active browser session to close'
      }],
      isError: false
    };
  }

  /**
   * Initialize MCP protocol with the browser session
   */
  private async initializeMCPProtocol(session: BrowserSession): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!session.mcpProcess) {
        reject(new Error('No MCP process available'));
        return;
      }

      const timeout = setTimeout(() => {
        reject(new Error('MCP initialization timeout'));
      }, 10000);

      // Send initialize request
      const initRequest = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: {
            name: 'enterprise-desktop',
            version: '1.0.0'
          }
        }
      };

      session.mcpProcess.stdin!.write(JSON.stringify(initRequest) + '\n');

      // Listen for initialize response
      const onData = (data: Buffer) => {
        const response = data.toString();
        try {
          const parsed = JSON.parse(response.trim());
          if (parsed.id === 1) {
            clearTimeout(timeout);
            session.mcpProcess!.stdout!.off('data', onData);
            
            // Send initialized notification
            const initializedNotification = {
              jsonrpc: '2.0',
              method: 'notifications/initialized'
            };
            session.mcpProcess!.stdin!.write(JSON.stringify(initializedNotification) + '\n');
            
            resolve();
          }
        } catch (error) {
          // Ignore parsing errors, wait for valid response
        }
      };

      session.mcpProcess.stdout!.on('data', onData);
    });
  }

  /**
   * Execute browser tool via MCP call
   */
  private async executeBrowserTool(
    chatId: string,
    toolName: string,
    args: Record<string, any>
  ): Promise<CallToolResult> {
    const session = this.sessions.get(chatId);
    
    if (!session || !session.isActive || !session.mcpProcess) {
      throw new Error('No active browser session available');
    }

    return new Promise(async (resolve, reject) => {
      const requestId = Date.now();
      const timeout = setTimeout(() => {
        reject(new Error(`Tool execution timeout for ${toolName}`));
      }, 60000); // 1 minute timeout

      // Prepare MCP call
      const callRequest = {
        jsonrpc: '2.0',
        id: requestId,
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: args
        }
      };

      // Listen for response
      const onData = async (data: Buffer) => {
        const response = data.toString();
        const lines = response.split('\n');
        
        for (const line of lines) {
          if (line.trim()) {
            try {
              const parsed = JSON.parse(line);
              if (parsed.id === requestId) {
                clearTimeout(timeout);
                session.mcpProcess!.stdout!.off('data', onData);
                
                if (parsed.error) {
                  resolve({
                    content: [{
                      type: 'text',
                      text: `Tool error: ${parsed.error.message || 'Unknown error'}`
                    }],
                    isError: true
                  });
                } else {
                  // Format successful response
                  const content: any[] = [];
                  
                  if (parsed.result && parsed.result.content) {
                    parsed.result.content.forEach((item: any) => {
                      content.push(item);
                    });
                  } else if (parsed.result) {
                    content.push({
                      type: 'text',
                      text: typeof parsed.result === 'string' ? parsed.result : JSON.stringify(parsed.result, null, 2)
                    });
                  }

                  // Auto-capture screenshot after actions (except for screenshot tool itself)
                  let screenshotData = null;
                  if (toolName !== 'take_screenshot' && this.config.enablePreview) {
                    try {
                      screenshotData = await this.captureScreenshot(session);
                      if (screenshotData) {
                        content.push({
                          type: 'image',
                          data: screenshotData,
                          mimeType: 'image/png'
                        });
                      }
                    } catch (error) {
                      console.warn('Failed to capture auto-screenshot:', error);
                    }
                  }

                  // Add browser session info for opening browser instance
                  const sessionInfo = {
                    type: 'text',
                    text: `\n🌐 **Browser Session Active**\nSession ID: ${session.id}\nChat: ${chatId}\nBrowser: ${this.config.browser} (${this.config.visible ? 'visible' : 'headless'})\n\n*Tip: This browser session will persist for the duration of this chat conversation.*`
                  };
                  content.push(sessionInfo);

                  // Prepare metadata for UI integration
                  const metadata: any = {
                    browserSession: {
                      sessionId: session.id,
                      chatId: chatId,
                      browser: this.config.browser,
                      visible: this.config.visible,
                      createdAt: session.createdAt.toISOString(),
                      lastUsed: session.lastUsed.toISOString()
                    }
                  };

                  // Add browserPreview data if we have a screenshot
                  if (screenshotData) {
                    metadata.browserPreview = {
                      screenshot: screenshotData,
                      visible: this.config.visible,
                      timestamp: new Date().toISOString(),
                      sessionId: session.id,
                      chatId: chatId
                    };
                  }
                  
                  resolve({
                    content: content.length > 0 ? content : [{
                      type: 'text',
                      text: `${toolName} executed successfully`
                    }],
                    isError: false,
                    _meta: metadata
                  });
                }
                return;
              }
            } catch (error) {
              // Ignore parsing errors for non-matching responses
            }
          }
        }
      };

      session.mcpProcess!.stdout!.on('data', onData);
      session.mcpProcess!.stdin!.write(JSON.stringify(callRequest) + '\n');
    });
  }

  /**
   * Capture screenshot from the browser session
   */
  private async captureScreenshot(session: BrowserSession): Promise<string | null> {
    return new Promise((resolve) => {
      if (!session.mcpProcess || !session.isActive) {
        resolve(null);
        return;
      }

      const requestId = Date.now();
      const timeout = setTimeout(() => {
        resolve(null);
      }, 5000); // 5 second timeout for screenshot

      const screenshotRequest = {
        jsonrpc: '2.0',
        id: requestId,
        method: 'tools/call',
        params: {
          name: 'take_screenshot',
          arguments: { fullPage: false }
        }
      };

      const onData = (data: Buffer) => {
        const response = data.toString();
        const lines = response.split('\n');
        
        for (const line of lines) {
          if (line.trim()) {
            try {
              const parsed = JSON.parse(line);
              if (parsed.id === requestId) {
                clearTimeout(timeout);
                session.mcpProcess!.stdout!.off('data', onData);
                
                if (parsed.result && parsed.result.content) {
                  const imageContent = parsed.result.content.find((item: any) => item.type === 'image');
                  if (imageContent && imageContent.data) {
                    resolve(imageContent.data);
                    return;
                  }
                }
                resolve(null);
                return;
              }
            } catch (error) {
              // Ignore parsing errors
            }
          }
        }
      };

      session.mcpProcess.stdout!.on('data', onData);
      session.mcpProcess.stdin!.write(JSON.stringify(screenshotRequest) + '\n');
    });
  }

  /**
   * Clean up all active browser sessions
   */
  private cleanupAllSessions(): void {
    for (const [chatId, session] of this.sessions.entries()) {
      if (session.mcpProcess && !session.mcpProcess.killed) {
        session.mcpProcess.kill();
      }
    }
    this.sessions.clear();
    console.log('🧹 Cleaned up all browser sessions');
  }

  /**
   * Configure browser settings
   */
  public setBrowserConfig(config: Partial<BrowserConfig>): void {
    this.config = { ...this.config, ...config };
    console.log('⚙️ Browser config updated:', this.config);
  }

  /**
   * Get active browser sessions
   */
  public getActiveSessions(): Array<{sessionId: string, chatId: string, createdAt: string, lastUsed: string}> {
    return Array.from(this.sessions.entries())
      .filter(([_, session]) => session.isActive)
      .map(([chatId, session]) => ({
        sessionId: session.id,
        chatId: chatId,
        createdAt: session.createdAt.toISOString(),
        lastUsed: session.lastUsed.toISOString()
      }));
  }

  /**
   * Get session info for a specific chat
   */
  public getSessionInfo(chatId: string): {sessionId: string, chatId: string, createdAt: string, lastUsed: string, browser: string, visible: boolean} | null {
    const session = this.sessions.get(chatId);
    if (!session || !session.isActive) {
      return null;
    }
    return {
      sessionId: session.id,
      chatId: chatId,
      createdAt: session.createdAt.toISOString(),
      lastUsed: session.lastUsed.toISOString(),
      browser: this.config.browser,
      visible: this.config.visible
    };
  }

  /**
   * Close a specific browser session
   */
  public async closeChatSession(chatId: string): Promise<boolean> {
    const session = this.sessions.get(chatId);
    if (session) {
      try {
        if (session.mcpProcess && !session.mcpProcess.killed) {
          session.mcpProcess.kill();
        }
        session.isActive = false;
        this.sessions.delete(chatId);
        console.log(`✅ Browser session closed for chat: ${chatId}`);
        return true;
      } catch (error) {
        console.error(`❌ Error closing browser session for chat ${chatId}:`, error);
      }
    }
    return false;
  }
}
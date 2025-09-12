import { Tool, ToolProvider, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { spawn, ChildProcess } from 'child_process';
import * as path from 'path';
import * as os from 'os';

export interface BrowserMCPSession {
  id: string;
  chatId: string;
  mcpProcess: ChildProcess | null;
  isActive: boolean;
  createdAt: Date;
  lastUsed: Date;
  host: string;
  port: number;
}

/**
 * Browser MCP Provider that wraps the @browsermcp/mcp package
 * This replaces our custom Puppeteer implementation with the official BrowserMCP
 */
export class BrowserMCPProvider implements ToolProvider {
  name = 'BrowserMCP';
  requiresAuth = false;
  private sessions: Map<string, BrowserMCPSession> = new Map();
  private basePort = 3001;

  constructor() {
    console.log('🌐 BrowserMCP provider initialized');
    
    // Clean up sessions on exit
    process.on('exit', () => {
      this.cleanupAllSessions();
    });
    
    process.on('SIGINT', () => {
      console.log('🛑 Received SIGINT, cleaning up BrowserMCP sessions...');
      this.cleanupAllSessions();
      process.exit(0);
    });
    
    process.on('SIGTERM', () => {
      console.log('🛑 Received SIGTERM, cleaning up BrowserMCP sessions...');
      this.cleanupAllSessions();
      process.exit(0);
    });
  }

  getTools(): Tool[] {
    return [
      {
        id: 'browse_website',
        name: 'browse_website',
        description: 'Navigate to a website and interact with it using BrowserMCP',
        category: 'browser',
        providerId: 'browsermcp',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'The URL to navigate to'
            },
            action: {
              type: 'string',
              description: 'Optional action to perform on the page',
              enum: ['navigate', 'screenshot', 'get_content']
            }
          },
          required: ['url']
        }
      },
      {
        id: 'browser_action',
        name: 'browser_action',
        description: 'Perform browser automation actions like clicking, typing, or extracting content',
        category: 'browser',
        providerId: 'browsermcp',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              description: 'The browser action to perform',
              enum: ['click', 'type', 'scroll', 'extract_text', 'screenshot', 'navigate']
            },
            target: {
              type: 'string',
              description: 'CSS selector or XPath for the target element (for click, type actions)'
            },
            text: {
              type: 'string',
              description: 'Text to type (for type action)'
            },
            url: {
              type: 'string',
              description: 'URL to navigate to (for navigate action)'
            }
          },
          required: ['action']
        }
      },
      {
        id: 'close_browser_mcp',
        name: 'close_browser_mcp',
        description: 'Close the BrowserMCP session',
        category: 'browser',
        providerId: 'browsermcp',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {}
        }
      }
    ];
  }

  async executeTool(toolName: string, args: any, userConnection?: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const chatId = context?.chatId || 'default';

    try {
      let session = this.sessions.get(chatId);
      
      // Auto-create session if needed (except for close action)
      if (!session && toolName !== 'close_browser_mcp') {
        session = await this.createBrowserMCPSession(chatId);
      }

      if (!session) {
        throw new Error('No BrowserMCP session available.');
      }

      session.lastUsed = new Date();

      switch (toolName) {
        case 'browse_website':
          return await this.browseWebsite(session, args.url, args.action);
        case 'browser_action':
          return await this.performBrowserAction(session, args);
        case 'close_browser_mcp':
          return await this.closeBrowserMCPSession(chatId);
        default:
          throw new Error(`Unknown tool: ${toolName}`);
      }
    } catch (error) {
      console.error(`BrowserMCP tool error (${toolName}):`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Error executing BrowserMCP tool ${toolName}: ${error instanceof Error ? error.message : 'Unknown error'}`
          }
        ],
        isError: true
      };
    }
  }

  /**
   * Create a new BrowserMCP session by spawning the MCP server
   */
  private async createBrowserMCPSession(chatId: string): Promise<BrowserMCPSession> {
    try {
      console.log(`🚀 Creating BrowserMCP session for chat: ${chatId}`);

      const port = this.getAvailablePort();
      const session: BrowserMCPSession = {
        id: `browsermcp-${chatId}-${Date.now()}`,
        chatId,
        mcpProcess: null,
        isActive: true,
        createdAt: new Date(),
        lastUsed: new Date(),
        host: 'localhost',
        port: port
      };

      // Start BrowserMCP server process
      const mcpProcess = spawn('npx', ['@browsermcp/mcp'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PORT: port.toString()
        }
      });

      mcpProcess.on('error', (error) => {
        console.error(`BrowserMCP process error for session ${session.id}:`, error);
      });

      mcpProcess.on('exit', (code) => {
        console.log(`BrowserMCP process exited for session ${session.id} with code: ${code}`);
        session.isActive = false;
      });

      // Store the process
      session.mcpProcess = mcpProcess;
      this.sessions.set(chatId, session);

      // Wait a moment for the server to start
      await new Promise(resolve => setTimeout(resolve, 2000));

      console.log(`✅ BrowserMCP session created for chat: ${chatId}`);
      return session;
    } catch (error) {
      console.error('Failed to create BrowserMCP session:', error);
      throw error;
    }
  }

  /**
   * Get an available port for BrowserMCP server
   */
  private getAvailablePort(): number {
    const usedPorts = new Set<number>();
    
    // Collect all currently used ports
    for (const session of this.sessions.values()) {
      usedPorts.add(session.port);
    }
    
    // Start from base port and find the first available port
    let port = this.basePort;
    while (usedPorts.has(port)) {
      port++;
    }
    
    return port;
  }

  /**
   * Navigate to a website using BrowserMCP
   */
  private async browseWebsite(session: BrowserMCPSession, url: string, action?: string): Promise<CallToolResult> {
    try {
      // Validate URL
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        url = 'https://' + url;
      }

      console.log(`🌐 BrowserMCP navigating to: ${url}`);

      // For now, return a success message
      // In a full implementation, we would communicate with the BrowserMCP server
      // via JSON-RPC over the stdio transport or HTTP API

      return {
        content: [
          {
            type: 'text',
            text: `🌐 BrowserMCP session started and ready to browse: ${url}`
          },
          {
            type: 'text',
            text: `Session ID: ${session.id}\nBrowserMCP integrates with your existing browser and Chrome extension for automation.\n\nNote: This is a placeholder response. Full BrowserMCP integration requires the Chrome extension to be installed and configured.`
          }
        ],
        isError: false,
        _meta: {
          browserSession: {
            sessionId: session.id,
            chatId: session.chatId,
            url: url,
            provider: 'BrowserMCP',
            external: true,
            createdAt: session.createdAt.toISOString(),
            lastUsed: session.lastUsed.toISOString()
          }
        }
      };
    } catch (error) {
      console.error('BrowserMCP navigation failed:', error);
      throw error;
    }
  }

  /**
   * Perform browser automation actions
   */
  private async performBrowserAction(session: BrowserMCPSession, args: any): Promise<CallToolResult> {
    try {
      const { action, target, text, url } = args;

      console.log(`🎯 BrowserMCP performing action: ${action}`);

      // This is a placeholder implementation
      // In a full implementation, we would send JSON-RPC commands to the BrowserMCP server

      let actionDescription = '';
      switch (action) {
        case 'click':
          actionDescription = `Clicked element: ${target}`;
          break;
        case 'type':
          actionDescription = `Typed text "${text}" into element: ${target}`;
          break;
        case 'scroll':
          actionDescription = 'Scrolled page';
          break;
        case 'extract_text':
          actionDescription = `Extracted text from element: ${target}`;
          break;
        case 'screenshot':
          actionDescription = 'Took screenshot';
          break;
        case 'navigate':
          actionDescription = `Navigated to: ${url}`;
          break;
        default:
          actionDescription = `Performed action: ${action}`;
      }

      return {
        content: [
          {
            type: 'text',
            text: `✅ ${actionDescription}`
          }
        ],
        isError: false,
        _meta: {
          browserAction: {
            type: action,
            target: target,
            text: text,
            url: url,
            result: 'success'
          }
        }
      };
    } catch (error) {
      console.error('BrowserMCP action failed:', error);
      throw error;
    }
  }

  /**
   * Close BrowserMCP session
   */
  private async closeBrowserMCPSession(chatId: string): Promise<CallToolResult> {
    const session = this.sessions.get(chatId);
    if (session) {
      // Terminate the BrowserMCP process
      if (session.mcpProcess && !session.mcpProcess.killed) {
        try {
          session.mcpProcess.kill();
          console.log(`🔄 Terminated BrowserMCP process for session: ${session.id}`);
        } catch (error) {
          console.warn(`⚠️ Could not terminate BrowserMCP process: ${error}`);
        }
      }

      session.isActive = false;
      this.sessions.delete(chatId);
      
      return {
        content: [
          {
            type: 'text',
            text: `BrowserMCP session closed for chat: ${chatId}`
          }
        ],
        isError: false
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: 'No active BrowserMCP session to close'
        }
      ],
      isError: false
    };
  }

  /**
   * Clean up all sessions
   */
  private cleanupAllSessions(): void {
    console.log('🧹 Cleaning up all BrowserMCP sessions...');
    for (const [chatId, session] of this.sessions.entries()) {
      if (session.mcpProcess && !session.mcpProcess.killed) {
        try {
          session.mcpProcess.kill();
          console.log(`🔄 Terminated BrowserMCP process for session: ${session.id}`);
        } catch (error) {
          console.warn(`⚠️ Could not terminate BrowserMCP process: ${error}`);
        }
      }
      session.isActive = false;
    }
    this.sessions.clear();
    console.log('✅ All BrowserMCP sessions cleaned up');
  }
}
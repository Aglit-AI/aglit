import { Tool, ToolProvider, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { BrowserSessionManager } from './session-manager.js';
import { SearchNetworkLogsTool } from './tools/search-network-logs.js';
import { NavigateTool } from './tools/navigate.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export class ModularBrowserProvider implements ToolProvider {
  name = 'ModularBrowser';
  requiresAuth = false;
  
  private sessionManager: BrowserSessionManager;
  private screenshotDir: string;
  
  // Tool instances
  private searchNetworkLogsTool: SearchNetworkLogsTool;
  private navigateTool: NavigateTool;

  constructor() {
    this.sessionManager = new BrowserSessionManager();
    
    // Create screenshots directory
    this.screenshotDir = path.join(os.tmpdir(), 'enterprise-desktop-screenshots');
    if (!fs.existsSync(this.screenshotDir)) {
      fs.mkdirSync(this.screenshotDir, { recursive: true });
    }
    
    // Initialize tool instances
    this.searchNetworkLogsTool = new SearchNetworkLogsTool();
    this.navigateTool = new NavigateTool();

    // Clean up old screenshots on startup
    this.cleanupOldScreenshots();

    console.log('🔧 [ModularBrowserProvider] Initialized with modular tool architecture');
  }

  private cleanupOldScreenshots(): void {
    try {
      const files = fs.readdirSync(this.screenshotDir);
      const cutoffTime = Date.now() - (24 * 60 * 60 * 1000); // 24 hours ago

      for (const file of files) {
        const filePath = path.join(this.screenshotDir, file);
        const stats = fs.statSync(filePath);
        
        if (stats.mtime.getTime() < cutoffTime) {
          fs.unlinkSync(filePath);
        }
      }
    } catch (error) {
      console.warn(`⚠️ [ModularBrowserProvider] Could not cleanup old screenshots: ${error}`);
    }
  }

  getTools(): Tool[] {
    return [
      {
        id: 'browse_website',
        name: 'browse_website',
        description: 'Navigate to a website using Playwright browser automation',
        category: 'browser',
        providerId: 'modular-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'The URL to navigate to'
            },
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            profileMode: {
              type: 'string',
              enum: ['existing', 'dedicated', 'isolated'],
              description: 'Browser profile mode: existing (use your Chrome profile), dedicated (automation profile), isolated (temporary)'
            }
          },
          required: ['url']
        }
      },
      {
        id: 'search_network_logs',
        name: 'search_network_logs',
        description: 'Search through captured network requests and responses with smart filtering and synonym expansion',
        category: 'browser',
        providerId: 'modular-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            filter: {
              type: 'string',
              description: 'Search filter (supports regex patterns, smart synonyms, and literal matching)'
            },
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            limit: {
              type: 'number',
              description: 'Maximum number of results to return (default: 50)',
              minimum: 1,
              maximum: 500
            }
          }
        }
      },
      {
        id: 'close_browser_session',
        name: 'close_browser_session',
        description: 'Close a browser session and clean up resources',
        category: 'browser',
        providerId: 'modular-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            }
          }
        }
      }
      // TODO: Add more tools as we create them
    ];
  }

  async executeTool(toolName: string, args: any, userConnection?: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const sessionId = args.sessionId || 'default';

      switch (toolName) {
        case 'browse_website':
          return await this.navigateToWebsite(args.url, sessionId, args.profileMode);

        case 'search_network_logs':
          const session = this.sessionManager.getSession(sessionId);
          if (!session) {
            return {
              content: [{
                type: 'text',
                text: `❌ No browser session found: ${sessionId}\n\nPlease navigate to a website first using the browse_website tool.`
              }],
              isError: true
            };
          }
          return await this.searchNetworkLogsTool.execute(session, args.filter, args.limit);

        case 'close_browser_session':
          return await this.closeBrowserSession(sessionId);

        default:
          return {
            content: [{
              type: 'text',
              text: `❌ Unknown tool: ${toolName}`
            }],
            isError: true
          };
      }
    } catch (error) {
      console.error(`❌ [ModularBrowserProvider] Error executing ${toolName}:`, error);
      return {
        content: [{
          type: 'text',
          text: `❌ Error executing ${toolName}: ${error instanceof Error ? error.message : String(error)}`
        }],
        isError: true
      };
    }
  }

  private async navigateToWebsite(url: string, sessionId: string, profileMode: 'existing' | 'dedicated' | 'isolated' = 'existing'): Promise<CallToolResult> {
    try {
      const session = await this.sessionManager.getOrCreateSession(sessionId, profileMode);
      return await this.navigateTool.execute(session, url);
    } catch (error) {
      console.error(`❌ [ModularBrowserProvider] Navigation failed:`, error);
      return {
        content: [{
          type: 'text',
          text: `❌ Failed to navigate to ${url}: ${error instanceof Error ? error.message : String(error)}`
        }],
        isError: true
      };
    }
  }

  private async closeBrowserSession(sessionId: string): Promise<CallToolResult> {
    try {
      await this.sessionManager.closeSession(sessionId);
      return {
        content: [{
          type: 'text',
          text: `✅ Browser session closed: ${sessionId}`
        }],
        isError: false
      };
    } catch (error) {
      console.error(`❌ [ModularBrowserProvider] Failed to close session:`, error);
      return {
        content: [{
          type: 'text',
          text: `❌ Failed to close session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`
        }],
        isError: true
      };
    }
  }
}
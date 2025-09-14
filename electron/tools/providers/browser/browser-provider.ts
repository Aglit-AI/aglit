import { CallToolResult } from '../../../../shared/types/api.js';
import { ToolProvider, Tool } from '../../tool-registry.js';
import { BrowserSessionManager } from './session-manager.js';
import { BrowserSession } from './types.js';
import { NavigateTool } from './tools/navigate.js';
import { SearchNetworkLogsTool } from './tools/search-network-logs.js';
import { GetPageElementsTool } from './tools/get-page-elements.js';
import { ClickElementTool } from './tools/click-element.js';
import { InputTextTool } from './tools/input-text.js';
import { ScrollActionsTool } from './tools/scroll-actions.js';
import { ExtractPageContentTool } from './tools/extract-page-content.js';
import { ExecuteJavaScriptTool } from './tools/execute-javascript.js';

export class ModularBrowserProvider implements ToolProvider {
  name = 'browser-provider';
  requiresAuth = false;
  private sessionManager: BrowserSessionManager;
  private navigateTool: NavigateTool;
  private searchNetworkLogsTool: SearchNetworkLogsTool;
  private getPageElementsTool: GetPageElementsTool;
  private clickElementTool: ClickElementTool;
  private inputTextTool: InputTextTool;
  private scrollActionsTool: ScrollActionsTool;
  private extractPageContentTool: ExtractPageContentTool;
  private executeJavaScriptTool: ExecuteJavaScriptTool;

  constructor() {
    this.sessionManager = new BrowserSessionManager();
    this.navigateTool = new NavigateTool();
    this.searchNetworkLogsTool = new SearchNetworkLogsTool();
    this.getPageElementsTool = new GetPageElementsTool();
    this.clickElementTool = new ClickElementTool();
    this.inputTextTool = new InputTextTool();
    this.scrollActionsTool = new ScrollActionsTool();
    this.extractPageContentTool = new ExtractPageContentTool();
    this.executeJavaScriptTool = new ExecuteJavaScriptTool();
    console.log('🔧 [ModularBrowserProvider] Initialized with enhanced browser automation tools');
  }

  async callTool(toolName: string, args: any): Promise<CallToolResult> {
    try {
      switch (toolName) {
        case 'browse_website':
          if (!args.url) {
            throw new Error('URL parameter is required');
          }
          // Handle sessionId and profileMode for browse_website (entry point)
          const sessionId = args.sessionId || this.sessionManager.generateUniqueSessionId();
          const profileMode = args.profileMode || 'existing';
          const session = await this.sessionManager.getOrCreateSession(sessionId, profileMode);
          return await this.navigateTool.execute(session, args.url);

        default:
          // Handle all other tools that require sessionId
          const browserSession = args.sessionId 
            ? this.sessionManager.getSession(args.sessionId) 
            : Array.from(this.sessionManager.sessions.values())[0]; // Fallback to any available session
          
          if (!browserSession) {
            throw new Error(`Session not found. Use 'browse_website' first to create a browser session${args.sessionId ? ` or provide a valid sessionId` : ''}`);
          }

          switch (toolName) {
            case 'search_network_logs':
              if (!args.query) {
                throw new Error('Query parameter is required');
              }
              return await this.searchNetworkLogsTool.execute(browserSession, args.query, args.limit);

            case 'get_page_elements':
              return await this.getPageElementsTool.execute(browserSession, args);

            case 'click_element':
              if (!args.index) {
                throw new Error('Index parameter is required');
              }
              return await this.clickElementTool.execute(browserSession, args);

            case 'input_text':
              if (!args.text) {
                throw new Error('Text parameter is required');
              }
              if (!args.index && !args.selector && !args.placeholder) {
                throw new Error('Must provide either index, selector, or placeholder to identify input field');
              }
              return await this.inputTextTool.execute(browserSession, args);

            case 'scroll_page':
              if (!args.action) {
                throw new Error('Action parameter is required');
              }
              return await this.scrollActionsTool.execute(browserSession, args);

            case 'extract_page_content':
              return await this.extractPageContentTool.execute(browserSession, args || {});

            case 'execute_javascript':
              if (!args.code) {
                throw new Error('Code parameter is required');
              }
              return await this.executeJavaScriptTool.execute(browserSession, args);

            case 'close_browser_session':
              const closeSessionId = args.sessionId || browserSession.sessionId;
              await this.sessionManager.closeSession(closeSessionId);
              return {
                content: [{
                  type: 'text',
                  text: `🔄 Browser session '${closeSessionId}' closed successfully.`
                }],
                isError: false
              };

            default:
              throw new Error(`Unknown tool: ${toolName}`);
          }
      }
    } catch (error) {
      console.error(`❌ [ModularBrowserProvider] Error in ${toolName}:`, error);
      return {
        content: [{
          type: 'text',
          text: `Error executing ${toolName}: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }

  getAvailableTools() {
    return [
      {
        name: 'browse_website',
        description: 'Navigate to a website and capture a screenshot. Entry point that creates a browser session and returns session ID for use with other browser tools.',
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'The URL to navigate to'
            },
            sessionId: {
              type: 'string',
              description: 'Optional session ID to reuse existing session. If not provided, generates unique session ID.'
            },
            profileMode: {
              type: 'string',
              enum: ['existing', 'dedicated', 'isolated'],
              description: 'Profile mode: "existing" uses your Chrome profile (cookies, logins), "dedicated" creates persistent automation profile, "isolated" creates temporary session',
              default: 'existing'
            }
          },
          required: ['url']
        }
      },
      {
        name: 'get_page_elements',
        description: 'Find all interactable elements on the current page (buttons, links, inputs, etc.). Each element gets an ID number that can be used with click_element.',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
            includeHidden: { type: 'boolean', description: 'Include hidden elements', default: false },
            maxResults: { type: 'number', description: 'Maximum number of elements to return', default: 50 },
            includeScreenshot: { type: 'boolean', description: 'Include page screenshot', default: true }
          }
        }
      },
      {
        name: 'click_element',
        description: 'Click on an element by ID number from get_page_elements',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
            index: { type: 'number', description: 'Element ID number from get_page_elements (e.g., 1, 2, 3)' },
            waitForNavigation: { type: 'boolean', description: 'Wait for page navigation', default: true },
            button: { type: 'string', enum: ['left', 'right', 'middle'], default: 'left' }
          },
          required: ['index']
        }
      },
      {
        name: 'input_text',
        description: 'Type text into an input field, textarea, or editable element',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
            text: { type: 'string', description: 'Text to input' },
            index: { type: 'number', description: 'Input element ID number from get_page_elements (e.g., 1, 2, 3)' },
            selector: { type: 'string', description: 'CSS selector or XPath for input element' },
            placeholder: { type: 'string', description: 'Find input by placeholder text' },
            clearFirst: { type: 'boolean', description: 'Clear existing content first', default: true },
            pressEnter: { type: 'boolean', description: 'Press Enter after typing', default: false },
            delay: { type: 'number', description: 'Delay between keystrokes (ms)', default: 100 }
          },
          required: ['text']
        }
      },
      {
        name: 'scroll_page',
        description: 'Scroll the page in various ways (top, bottom, percentage, to element, etc.)',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
            action: { 
              type: 'string', 
              enum: ['scroll_to_top', 'scroll_to_bottom', 'scroll_to_percent', 'scroll_to_element', 'scroll_to_text', 'scroll_by_pixels'],
              description: 'Type of scroll action to perform'
            },
            percent: { type: 'number', description: 'Percentage (0-100) for scroll_to_percent', minimum: 0, maximum: 100 },
            elementIndex: { type: 'number', description: 'Element ID number from get_page_elements for scroll_to_element (e.g., 1, 2, 3)' },
            elementSelector: { type: 'string', description: 'CSS selector for scroll_to_element' },
            searchText: { type: 'string', description: 'Text to find for scroll_to_text' },
            pixels: { 
              type: 'object', 
              description: 'Pixel offset for scroll_by_pixels',
              properties: { x: { type: 'number' }, y: { type: 'number' } }
            },
            smooth: { type: 'boolean', description: 'Use smooth scrolling', default: true }
          },
          required: ['action']
        }
      },
      {
        name: 'extract_page_content',
        description: 'Extract text content from the current page or a specific element',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
            selector: { type: 'string', description: 'CSS selector to extract text from specific element (optional - extracts from entire page if not provided)' },
            maxTextLength: { type: 'number', description: 'Maximum text length', default: 50000 },
            includeScreenshot: { type: 'boolean', description: 'Include screenshot', default: true }
          }
        }
      },
      {
        name: 'search_network_logs',
        description: 'Search through captured network requests and responses for specific content. Supports regex patterns (e.g., use * for wildcards).',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
            query: {
              type: 'string',
              description: 'Search query to find in network logs (supports regex patterns)'
            },
            limit: {
              type: 'number',
              description: 'Maximum number of results to return',
              default: 50
            }
          },
          required: ['query']
        }
      },
      {
        name: 'execute_javascript',
        description: 'Execute JavaScript code in the browser page context with access to user cookies and login sessions',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
            code: { type: 'string', description: 'JavaScript code to execute in the browser page' },
            context: { type: 'object', description: 'Context variables to make available in the code' },
            timeout: { type: 'number', description: 'Execution timeout in milliseconds (1000-60000)', default: 30000 }
          },
          required: ['code']
        }
      },
      {
        name: 'close_browser_session',
        description: 'Close a browser session',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Session ID to close (required)'
            }
          },
          required: ['sessionId']
        }
      }
    ];
  }

  async cleanup() {
    await this.sessionManager.closeAllSessions();
  }

  // ToolProvider interface implementation
  getTools(): Tool[] {
    return this.getAvailableTools().map(tool => ({
      id: tool.name,
      name: tool.name,
      description: tool.description,
      category: 'Browser Automation',
      inputSchema: tool.inputSchema as any, // Cast to avoid complex schema type issues
      providerId: this.name
    }));
  }

  async executeTool(toolName: string, args: Record<string, any>, userConnection?: any, context?: any): Promise<CallToolResult> {
    return await this.callTool(toolName, args);
  }
}
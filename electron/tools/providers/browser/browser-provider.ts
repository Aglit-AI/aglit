import { CallToolResult } from '../../../../shared/types/api.js';
import { ToolProvider, Tool } from '../../tool-registry.js';
import { injectable } from 'tsyringe';
import { BrowserSessionManager } from './session-manager.js';
import { BrowserSession } from './types.js';
import { BrowserTool } from './base-browser-tool.js';
import { NavigateTool } from './tools/navigate.js';
import { SearchNetworkLogsTool } from './tools/search-network-logs.js';
import { GetPageElementsTool } from './tools/get-page-elements.js';
import { ClickElementTool } from './tools/click-element.js';
import { InputTextTool } from './tools/input-text.js';
import { ScrollActionsTool } from './tools/scroll-actions.js';
import { ExtractPageContentTool } from './tools/extract-page-content.js';
import { ExecuteJavaScriptTool } from './tools/execute-javascript.js';
import { GetConsoleLogsTool } from './tools/get-console-logs.js';

@injectable()
export class BrowserProvider implements ToolProvider {
  name = 'browser-provider';
  requiresAuth = false;
  private sessionManager: BrowserSessionManager;
  private tools: Map<string, BrowserTool> = new Map();

  constructor() {
    this.sessionManager = new BrowserSessionManager();

    // Register all browser tools dynamically
    this.registerTools([
      NavigateTool,
      SearchNetworkLogsTool,
      GetPageElementsTool,
      ClickElementTool,
      InputTextTool,
      ScrollActionsTool,
      ExtractPageContentTool,
      ExecuteJavaScriptTool,
      GetConsoleLogsTool
    ]);

    console.log(`🔧 [ModularBrowserProvider] Initialized with ${this.tools.size} browser automation tools`);
  }

  /**
   * Register browser tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        const tool = new ToolClass();

        // Validate that tool implements the BrowserTool interface properly
        if (!tool.name || !tool.description || !tool.inputSchema || typeof tool.execute !== 'function') {
          throw new Error(`Tool ${ToolClass.name} does not implement BrowserTool interface properly. Missing: ${[
            !tool.name && 'name',
            !tool.description && 'description',
            !tool.inputSchema && 'inputSchema',
            typeof tool.execute !== 'function' && 'execute method'
          ].filter(Boolean).join(', ')
            }`);
        }

        this.tools.set(tool.id, tool);
        console.log(`✅ [ModularBrowserProvider] Registered tool: ${tool.name} (id: ${tool.id})`);
      } catch (error) {
        console.error(`❌ [ModularBrowserProvider] Failed to register tool ${ToolClass.name}:`, error);
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  async callTool(toolName: string, args: any): Promise<CallToolResult> {
    try {
      // Special handling for browse_website as it creates sessions
      if (toolName === 'browse_website') {
        const tool = this.tools.get(toolName);
        if (!tool) {
          throw new Error(`Tool '${toolName}' not found`);
        }

        // Validate arguments using tool's validation
        tool.validateArgs?.(args);

        // Handle session creation for browse_website
        const sessionId = args.sessionId || this.sessionManager.generateUniqueSessionId();
        const profileMode = args.profileMode || 'existing';
        const session = await this.sessionManager.getOrCreateSession(sessionId, profileMode);

        return await tool.execute(session, args);
      }

      // Handle close_browser_session specially as it doesn't need a tool
      if (toolName === 'close_browser_session') {
        const sessionId = args.sessionId;
        if (!sessionId) {
          throw new Error('sessionId parameter is required for close_browser_session');
        }

        await this.sessionManager.closeSession(sessionId);
        return {
          content: [{
            type: 'text',
            text: `🔄 Browser session '${sessionId}' closed successfully.`
          }],
          isError: false
        };
      }

      // Dynamic tool lookup and execution
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown tool: ${toolName}`);
      }

      // Validate arguments using tool's validation method
      tool.validateArgs?.(args);

      // Get session for the tool (all other tools require an existing session)
      const browserSession = args.sessionId
        ? this.sessionManager.getSession(args.sessionId)
        : Array.from(this.sessionManager.sessions.values())[0]; // Fallback to any available session

      if (!browserSession) {
        throw new Error(`Session not found. Use 'browse_website' first to create a browser session${args.sessionId ? ` or provide a valid sessionId` : ''}`);
      }

      return await tool.execute(browserSession, args);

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
    // Generate tools list dynamically from registered tools
    const toolsList = Array.from(this.tools.values()).map(tool => ({
      name: tool.id, // Use tool id for consistency with agent tool lists
      description: tool.description,
      inputSchema: tool.inputSchema
    }));

    // Add close_browser_session as it's handled specially
    toolsList.push({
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
    });

    return toolsList;
  }

  async cleanup() {
    await this.sessionManager.closeAllSessions();
  }

  // ToolProvider interface implementation
  getTools(): Tool[] {
    const tools = Array.from(this.tools.values()).map(tool => ({
      id: tool.id, // Use the tool's id (e.g., 'browse_website')
      name: tool.name, // Use the tool's display name (e.g., 'Browse Website')
      description: tool.description,
      category: 'Browser Automation',
      inputSchema: tool.inputSchema as any, // Cast to avoid complex schema type issues
      providerId: this.name
    }));

    // Add close_browser_session as it's handled specially
    tools.push({
      id: 'close_browser_session',
      name: 'close_browser_session',
      description: 'Close a browser session',
      category: 'Browser Automation',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: 'Session ID to close (required)'
          }
        },
        required: ['sessionId']
      } as any,
      providerId: this.name
    });

    return tools;
  }

  async executeTool(toolName: string, args: Record<string, any>, userConnection?: any, context?: any): Promise<CallToolResult> {
    return await this.callTool(toolName, args);
  }
}
import { CallToolResult } from '@aglit-ai/types';
import { singleton } from 'tsyringe';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { OSABrowserService } from './osa-browser-service';
import { OSABrowserTool } from './types';

// Import all OSA browser tools
import {
  OSANavigateTool,
  OSAClickTool,
  OSATypeTool,
  OSAScrollTool,
  OSAScreenshotTool,
  OSAExecuteJavaScriptTool,
  OSACloseBrowserTool,
  OSAGetPageInfoTool,
  OSAEnableJSAccessTool,
} from './tools';

/**
 * OSA Browser Provider - Provides browser automation tools via AppleScript
 *
 * This is a lightweight alternative to the Playwright-based BrowserProvider.
 * It uses native macOS AppleScript to control browsers like Chrome and Safari.
 *
 * Benefits:
 * - No additional dependencies (uses built-in macOS automation)
 * - Works with user's existing browser profiles
 * - Lighter weight than Playwright
 *
 * Limitations:
 * - macOS only
 * - No network logging (would need proxy)
 * - Chrome requires manual JS access enablement
 * - Less reliable than Playwright for complex interactions
 */
@singleton()
export class OSABrowserProvider {
  name = 'osa-browser';
  requiresAuth = false;
  private tools: Map<string, OSABrowserTool> = new Map();
  private osaBrowserService: OSABrowserService;

  constructor() {
    // Create the OSA browser service
    this.osaBrowserService = new OSABrowserService();

    // Only register on macOS
    if (process.platform !== 'darwin') {
      console.log('ℹ️  [OSABrowserProvider] OSA browser tools only available on macOS');
      return;
    }

    // Register all OSA browser tools
    this.registerTools([
      OSANavigateTool,
      OSAClickTool,
      OSATypeTool,
      OSAScrollTool,
      OSAScreenshotTool,
      OSAExecuteJavaScriptTool,
      OSACloseBrowserTool,
      OSAGetPageInfoTool,
      OSAEnableJSAccessTool,
    ]);

    console.log(`🍎 [OSABrowserProvider] Initialized with ${this.tools.size} OSA browser tools`);
  }

  /**
   * Register OSA browser tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }

        // Create tool instance with OSA browser service
        const tool = new ToolClass(this.osaBrowserService);

        // Validate that tool implements the required interface
        if (
          !tool.id ||
          !tool.name ||
          !tool.description ||
          !tool.inputSchema ||
          typeof tool.execute !== 'function'
        ) {
          throw new Error(
            `Tool ${ToolClass.name} does not implement OSABrowserTool interface properly`
          );
        }

        this.tools.set(tool.id, tool);
      } catch (error) {
        console.error(`❌ [OSABrowserProvider] Failed to register tool ${ToolClass?.name}:`, error);
        throw error;
      }
    }
  }

  /**
   * Call a tool by name
   */
  async callTool(
    toolName: string,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Check platform compatibility
      if (process.platform !== 'darwin') {
        return {
          content: [
            {
              type: 'text',
              text: '❌ OSA browser tools are only available on macOS.',
            },
          ],
          isError: true,
        };
      }

      // Get the tool
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown OSA browser tool: ${toolName}`);
      }

      // Validate arguments
      tool.validateArgs?.(args);

      // Add agent context to args
      const toolArgsWithContext = {
        ...args,
        agentId: context?.agentId,
        sessionId: context?.sessionId,
      };

      // Execute the tool
      const result = await tool.execute(toolArgsWithContext, context);

      return result;
    } catch (error) {
      console.error(`❌ [OSABrowserProvider] Error in ${toolName}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Error executing ${toolName}: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Get available tools list
   */
  getAvailableTools() {
    return Array.from(this.tools.values()).map(tool => ({
      name: tool.id,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
  }

  /**
   * Cleanup resources
   */
  async cleanup(): Promise<void> {
    await this.osaBrowserService.closeAllSessions();
  }

  // ToolProvider interface implementation
  getTools(): ProviderTool[] {
    // Only show tools on macOS
    if (process.platform !== 'darwin') {
      return [];
    }

    return Array.from(this.tools.values()).map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);

      return {
        id: tool.id,
        name: tool.name,
        displayName: tool.displayName,
        description: tool.description,
        shortDescription:
          tool.shortDescription ||
          (tool.description.length > 100
            ? `${tool.description.substring(0, 97)}...`
            : tool.description),
        categories: tool.categories || ['OSA Browser'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        autoExecute: tool.autoExecute,
        inputSchema: tool.inputSchema as any,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    return await this.callTool(toolName, args, context);
  }

  /**
   * Get the OSA browser service instance
   */
  getService(): OSABrowserService {
    return this.osaBrowserService;
  }
}

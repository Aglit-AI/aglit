import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { DesktopService } from '../../../core/desktop-service';
import { DesktopTool } from '../desktop/types';
import { DesktopCapturerService } from '../../../core/desktop-capturer-service';

// Import app-specific tools
import { AppClickTool } from './tools/click';
import { AppCloseTool } from './tools/close';
import { AppEnterStringTool } from './tools/enter-string';
import { GetAccessibilityTreeTool } from './tools/get-accessibility-tree';
import { GetMenuStructureTool } from './tools/get-menu-structure';
import { AppOpenApplicationTool } from './tools/open-application';
import { AppScreenshotTool } from './tools/screenshot';
import { AppScrollTool } from './tools/scroll';
import { AppSelectMenuItemTool } from './tools/select-menu-item';
import { SetWindowBoundsTool } from './tools/set-window-bounds';
import { AppTypeTool } from './tools/type';
import { AppVisualAnalysisTool } from './tools/visual-analysis';
import { AppStartRecordingTool } from './tools/start-recording';
import { AppStopRecordingTool } from './tools/stop-recording';

/**
 * App Provider - Provides app-specific automation tools
 * These tools target specific macOS applications by bundle ID
 */
@injectable()
export class AppProvider implements FirstPartyToolProvider {
  name = 'app';
  requiresAuth = false;
  private tools: Map<string, DesktopTool> = new Map();
  private desktopService: DesktopService;

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject(DesktopCapturerService) desktopCapturerService: DesktopCapturerService
  ) {
    // Initialize desktop service (shared with desktop provider)
    this.desktopService = new DesktopService(storageManager, desktopCapturerService);

    // Register all app-specific tools
    this.registerTools([
      AppClickTool,
      AppTypeTool,
      AppEnterStringTool,
      AppScrollTool,
      AppVisualAnalysisTool,
      AppScreenshotTool,
      AppSelectMenuItemTool,
      GetMenuStructureTool,
      GetAccessibilityTreeTool,
      SetWindowBoundsTool,
      AppCloseTool,
      AppOpenApplicationTool,
      AppStartRecordingTool,
      AppStopRecordingTool,
    ]);

    logger.log(`📱 [AppProvider] Initialized with ${this.tools.size} app-specific tools`);
  }

  /**
   * Register app tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        // logger.log(
        //   `📱 [AppProvider] Attempting to register tool class:`,
        //   ToolClass?.name || 'undefined'
        // );
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }

        // Create tool instance with desktop service
        const tool = new ToolClass(this.desktopService);

        // Validate that tool implements the DesktopTool interface properly
        if (
          !tool.id ||
          !tool.name ||
          !tool.description ||
          !tool.inputSchema ||
          typeof tool.execute !== 'function'
        ) {
          throw new Error(
            `Tool ${ToolClass.name} does not implement the required DesktopTool interface`
          );
        }

        this.tools.set(tool.id, tool);
        logger.log(`📱 [AppProvider] Registered tool:`, tool.id);
      } catch (error) {
        logger.error(
          `❌ [AppProvider] Failed to register tool ${ToolClass?.name}:`,
          error instanceof Error ? error.message : String(error)
        );
      }
    }
  }

  /**
   * Get all registered app tools
   */
  getTools(): ProviderTool[] {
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
        categories: tool.categories || ['App'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        autoExecute: tool.autoExecute,
        inputSchema: tool.inputSchema as any,
      };
    });
  }

  /**
   * Get a specific app tool by ID
   */
  getToolById(id: string): DesktopTool | undefined {
    return this.tools.get(id);
  }

  /**
   * Execute an app tool
   */
  async executeTool(
    id: string,
    args: Record<string, any>,
    _userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const tool = this.tools.get(id);
    if (!tool) {
      return {
        content: [{ type: 'text', text: `Tool not found: ${id}` }],
        isError: true,
      };
    }

    try {
      return await tool.execute(args, context);
    } catch (error: any) {
      logger.error(`❌ [AppProvider] Error executing tool ${id}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Error executing ${id}: ${error?.message || String(error)}`,
          },
        ],
        isError: true,
      };
    }
  }
}

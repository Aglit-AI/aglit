import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { DesktopService } from './desktop-service';
import { DesktopTool } from './types';
import { BaseDesktopTool } from './base-desktop-tool';
import { FileStorageManager } from '../../../core/file-storage-manager';
import * as logger from '../../../../utils/mcp-logger';

// Import all desktop tools
import { StartRecordingTool } from './tools/start-recording';
import { StopRecordingTool } from './tools/stop-recording';
import { AppClickTool } from './tools/click';
import { AppTypeTool } from './tools/type';
import { AppEnterStringTool } from './tools/enter-string';
import { DragTool } from './tools/drag';
import { AppScrollTool } from './tools/scroll';
import { MoveCursorTool } from './tools/move-cursor';
import { GetDisplaysTool } from './tools/get-displays';
import { GetCursorPositionTool } from './tools/get-cursor-position';
import { OpenApplicationTool } from './tools/open-application';
import { ListApplicationsTool } from './tools/list-applications';
import { ListOpenApplicationsTool } from './tools/list-open-applications';
import { AppViewApplicationTool } from './tools/view-application';
import { DesktopViewScreensTool } from './tools/view-screens';
import { DesktopClickTool } from './tools/desktop-click';
import { InstallAppTool } from './tools/install-app';
import { AppSelectMenuItemTool } from './tools/select-menu-item';
import { GetMenuStructureTool } from './tools/get-menu-structure';
import { GetAccessibilityTreeTool } from './tools/get-accessibility-tree';
import { SetWindowBoundsTool } from './tools/set-window-bounds';

/**
 * Desktop Provider - Provides desktop automation tools
 */
@injectable()
export class DesktopProvider {
  name = 'desktop';
  requiresAuth = false;
  private tools: Map<string, DesktopTool> = new Map();
  private desktopService: DesktopService;

  constructor(@inject('StorageManager') storageManager: FileStorageManager) {
    // Initialize desktop service
    this.desktopService = new DesktopService(storageManager);

    // Register all desktop tools
    this.registerTools([
      StartRecordingTool,
      StopRecordingTool,
      AppClickTool,
      AppTypeTool,
      AppEnterStringTool,
      DragTool,
      AppScrollTool,
      DesktopClickTool,
      DesktopViewScreensTool,
      MoveCursorTool,
      GetDisplaysTool,
      GetCursorPositionTool,
      OpenApplicationTool,
      ListApplicationsTool,
      ListOpenApplicationsTool,
      AppViewApplicationTool,
      InstallAppTool,
      AppSelectMenuItemTool,
      GetMenuStructureTool,
      GetAccessibilityTreeTool,
      SetWindowBoundsTool,
    ]);

    logger.log(`🖥️  [DesktopProvider] Initialized with ${this.tools.size} desktop tools`);
  }

  /**
   * Register desktop tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        logger.log(
          `🖥️  [DesktopProvider] Attempting to register tool class:`,
          ToolClass?.name || 'undefined'
        );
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
            `Tool ${ToolClass.name} does not implement DesktopTool interface properly. Missing: ${[
              !tool.id && 'id',
              !tool.name && 'name',
              !tool.description && 'description',
              !tool.inputSchema && 'inputSchema',
              typeof tool.execute !== 'function' && 'execute method',
            ]
              .filter(Boolean)
              .join(', ')}`
          );
        }

        this.tools.set(tool.id, tool);
        // logger.log(`✅ [DesktopProvider] Registered tool: ${tool.name} (id: ${tool.id})`);

        if (Array.isArray(tool.aliases)) {
          for (const alias of tool.aliases) {
            if (typeof alias === 'string' && alias.trim().length > 0) {
              this.tools.set(alias, tool);
              logger.log(
                `🔁 [DesktopProvider] Registered alias for ${tool.name}: ${alias} → ${tool.id}`
              );
            }
          }
        }
      } catch (error) {
        console.error(`❌ [DesktopProvider] Failed to register tool ${ToolClass.name}:`, error);
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  async callTool(
    toolName: string,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Check platform compatibility at the provider level
      const supportedPlatforms = ['darwin', 'win32', 'linux'];
      if (!supportedPlatforms.includes(process.platform)) {
        return {
          content: [
            {
              type: 'text',
              text: `❌ **Error**: Desktop automation tools are not available on ${process.platform}. Supported platforms: macOS, Windows, Linux.`,
            },
          ],
          isError: true,
        };
      }

      // Check if automation is available on this platform
      const isAvailable = await this.desktopService.isAvailable();
      if (!isAvailable) {
        return {
          content: [
            {
              type: 'text',
              text: `❌ **Error**: Desktop automation is not yet implemented for ${process.platform}. Coming soon!`,
            },
          ],
          isError: true,
        };
      }

      // Dynamic tool lookup and execution
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown desktop tool: ${toolName}`);
      }

      // Validate arguments using tool's validation method
      tool.validateArgs?.(args);

      logger.log(`🖥️  [DesktopProvider] Executing tool: ${tool.name}`);

      // Execute the tool
      let result = await tool.execute(args, context);

      if (tool instanceof BaseDesktopTool) {
        const meta = (result?._meta as Record<string, unknown> | undefined) ?? {};
        const bundleId =
          (typeof tool.desktopAppleBundleId === 'string' && tool.desktopAppleBundleId) ||
          (typeof meta.desktopAppleBundleId === 'string'
            ? (meta.desktopAppleBundleId as string)
            : undefined);
        const appName = typeof meta.appName === 'string' ? (meta.appName as string) : undefined;

        if (bundleId) {
          result = await tool.augmentWithScreenshotHint(result, context, {
            bundleId,
            appName,
          });
        }
      }

      return result;
    } catch (error) {
      console.error(`❌ [DesktopProvider] Error in ${toolName}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `❌ **Error executing ${toolName}**: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
      };
    }
  }

  // ToolProvider interface implementation
  getTools(): ProviderTool[] {
    // Filter tools by platform - only show on supported platforms
    const supportedPlatforms = ['darwin', 'win32', 'linux'];
    if (!supportedPlatforms.includes(process.platform)) {
      console.log(
        `ℹ️  [DesktopProvider] Desktop tools not available on platform: ${process.platform}`
      );
      return [];
    }

    // For Windows and Linux, show tools but they will return "not yet implemented" errors
    // This allows the UI to display them with appropriate messaging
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

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    console.log(`🖥️  [DesktopProvider] executeTool called: ${toolName}`);
    const result = await this.callTool(toolName, args, context);
    console.log(`✅ [DesktopProvider] executeTool completed: ${toolName}`);
    return result;
  }

  /**
   * Cleanup method - called on shutdown
   */
  async cleanup(): Promise<void> {
    logger.log(`🧹 [DesktopProvider] Cleaning up desktop resources`);
    try {
      await this.desktopService.cleanupAllRecordings();
    } catch (error) {
      console.error(`❌ [DesktopProvider] Cleanup error:`, error);
    }
  }
}

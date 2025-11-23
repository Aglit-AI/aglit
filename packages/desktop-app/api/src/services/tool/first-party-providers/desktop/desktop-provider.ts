import { CallToolResult } from '@aglit-ai/types';
import { container, inject, singleton, delay } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import { FileStorageManager } from '../../../core/file-storage-manager';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { BaseDesktopTool } from './base-desktop-tool';
import { DesktopService } from '../../../core/desktop-service';
import { DesktopTool } from './types';
import { DesktopCapturerService } from '../../../core/desktop-capturer-service';
import { deriveDesktopStreamId } from '../../../provider/utils/tool-event-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';

// Import desktop-level tools (not app-specific)
import { DesktopClickTool } from './tools/desktop-click';
import { DragTool } from './tools/drag';
import { GetCursorPositionTool } from './tools/get-cursor-position';
import { GetDisplaysTool } from './tools/get-displays';
import { InstallAppTool } from './tools/install-app';
import { ListApplicationsTool } from './tools/list-applications';
import { ListOpenApplicationsTool } from './tools/list-open-applications';
import { MoveCursorTool } from './tools/move-cursor';
import { DesktopScrollTool } from './tools/scroll';
import { StartRecordingTool } from './tools/start-recording';
import { StopRecordingTool } from './tools/stop-recording';
import { DesktopViewTool } from './tools/view-desktop';

/**
 * Desktop Provider - Provides desktop automation tools
 */
const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const providerLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

@singleton()
export class DesktopProvider {
  name = 'desktop';
  requiresAuth = false;
  private tools: Map<string, DesktopTool> = new Map();
  private desktopService: DesktopService;

  constructor(@inject(delay(() => DesktopService)) desktopService: DesktopService) {
    // Use the singleton DesktopService from the container
    this.desktopService = desktopService;

    // Register desktop-level tools (app-specific tools moved to AppProvider)
    this.registerTools([
      StartRecordingTool,
      StopRecordingTool,
      DragTool,
      DesktopClickTool,
      DesktopScrollTool,
      DesktopViewTool,
      MoveCursorTool,
      GetDisplaysTool,
      GetCursorPositionTool,
      ListApplicationsTool,
      ListOpenApplicationsTool,
      InstallAppTool,
    ]);

    logger.log(`🖥️  [DesktopProvider] Initialized with ${this.tools.size} desktop tools`);
  }

  /**
   * Register desktop tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        // logger.log(
        //   `🖥️  [DesktopProvider] Attempting to register tool class:`,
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
      const result = await tool.execute(args, context);

      await this.annotateDesktopAction(toolName, result, args, context);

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
    providerLog(`🖥️  [DesktopProvider] executeTool called: ${toolName}`);
    const result = await this.callTool(toolName, args, context);
    providerLog(`✅ [DesktopProvider] executeTool completed: ${toolName}`);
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

  private async annotateDesktopAction(
    toolId: string,
    result: CallToolResult,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<void> {
    try {
      if (result._meta && (result._meta as any).skipAutoAnnotation) {
        return;
      }
      const sessionId = context?.sessionId;
      const agentId = context?.agentId;
      if (!sessionId || !agentId) {
        return;
      }

      const metadata: Record<string, unknown> = {
        ...(result._meta as Record<string, unknown> | undefined),
        toolId,
      };
      if (!metadata.action) {
        metadata.action = toolId;
      }
      const bundleId =
        (typeof metadata.bundleId === 'string' ? metadata.bundleId : undefined) ??
        (typeof metadata.desktopAppleBundleId === 'string'
          ? (metadata.desktopAppleBundleId as string)
          : undefined) ??
        (typeof args?.bundleId === 'string' ? args.bundleId : undefined);
      if (bundleId) {
        metadata.bundleId = bundleId;
        if (!metadata.desktopAppleBundleId) {
          metadata.desktopAppleBundleId = bundleId;
        }
      }

      const streamId = deriveDesktopStreamId(sessionId, {
        metadata,
        bundleId,
        windowId: args?.windowId,
        display: args?.display ?? args?.displayId,
        displayId: args?.displayId,
        screenId: args?.screenId,
      });

      const desktopLabel =
        (typeof metadata.desktopStreamLabel === 'string' &&
        metadata.desktopStreamLabel.trim().length > 0
          ? metadata.desktopStreamLabel.trim()
          : 'Desktop Stream') ?? 'Desktop Stream';

      if (agentId && sessionId) {
        const displayCandidate =
          metadata.display ??
          metadata.displayId ??
          metadata.screenId ??
          (Array.isArray((metadata as any).desktopStreamDisplayIds) &&
          (metadata as any).desktopStreamDisplayIds.length > 0
            ? (metadata as any).desktopStreamDisplayIds[0]
            : undefined) ??
          args?.display ??
          args?.displayId ??
          args?.screenId;

        await this.desktopService.ensureDesktopStreamStarted({
          agentId,
          sessionId,
          streamId,
          label: desktopLabel,
          streamType: 'desktop',
          captureTarget:
            displayCandidate !== undefined
              ? {
                  type: 'display',
                  displayId: displayCandidate,
                }
              : undefined,
        });
      }

      const annotatedResult: CallToolResult = {
        ...result,
        _meta: metadata,
      };

      const streamControllerService = container.resolve(LiveStreamControllerService);
      await streamControllerService.annotateStreamAction({
        agentId,
        sessionId,
        streamId,
        streamType: 'desktop',
        toolResult: annotatedResult,
      });
    } catch (error) {
      logger.warn('⚠️ [DesktopProvider] Failed to annotate live stream action:', error);
    }
  }
}

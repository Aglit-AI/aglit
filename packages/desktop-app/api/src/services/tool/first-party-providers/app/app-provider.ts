import { CallToolResult } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import { DesktopService } from '../../../core/desktop-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { deriveDesktopStreamId } from '../../../provider/support/tool-event-service';
import { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { DesktopTool } from '../desktop/types';
import { formatAppStreamLabel } from '../desktop/base-desktop-tool';

// Import app-specific tools
import { AppClickTool } from './tools/click';
import { AppCloseTool } from './tools/close';
import { AppEnterStringTool } from './tools/enter-string';
// GetAccessibilityTreeTool removed - accessibility info is now included in AppViewTool
import { GetMenuStructureTool } from './tools/get-menu-structure';
import { AppOpenApplicationTool } from './tools/open-application';
import { AppScreenshotTool } from './tools/screenshot';
import { AppScrollTool } from './tools/scroll';
import { AppSelectMenuItemTool } from './tools/select-menu-item';
import { SetWindowBoundsTool } from './tools/set-window-bounds';
import { AppStartRecordingTool } from './tools/start-recording';
import { AppStopRecordingTool } from './tools/stop-recording';
import { AppTypeTool } from './tools/type';
import { AppViewTool } from './tools/view-application';
import { ListOpenTerminalsTool } from './tools/list-open-terminals';
import { ListOpenBrowsersTool } from './tools/list-open-browsers';
import { AppFocusWindowTool } from './tools/focus-window';

/**
 * App Provider - Provides app-specific automation tools
 * These tools target specific macOS applications by bundle ID
 */
@singleton()
export class AppProvider implements FirstPartyToolProvider {
  name = 'app';
  requiresAuth = false;
  private tools: Map<string, DesktopTool> = new Map();
  private desktopService: DesktopService;

  constructor(@inject(DesktopService) desktopService: DesktopService) {
    // Use the singleton DesktopService from the container (shared with desktop provider)
    this.desktopService = desktopService;

    // Register all app-specific tools
    // Note: GetAccessibilityTreeTool removed - accessibility info is now included in AppViewTool
    this.registerTools([
      AppClickTool,
      AppTypeTool,
      AppEnterStringTool,
      AppScrollTool,
      AppViewTool,
      AppScreenshotTool,
      AppSelectMenuItemTool,
      GetMenuStructureTool,
      SetWindowBoundsTool,
      AppCloseTool,
      AppOpenApplicationTool,
      AppFocusWindowTool,
      AppStartRecordingTool,
      AppStopRecordingTool,
      ListOpenTerminalsTool,
      ListOpenBrowsersTool,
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
      const result = await tool.execute(args, context);
      await this.annotateDesktopAction(id, result, args, context);
      return result;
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

  private async annotateDesktopAction(
    toolId: string,
    result: CallToolResult,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<void> {
    try {
      const sessionId = context?.sessionId;
      const agentId = context?.agentId;
      if (!sessionId || !agentId) {
        return;
      }

      const metadata: Record<string, unknown> = {
        ...(result._meta as Record<string, unknown> | undefined),
      };
      if (!metadata.action) {
        metadata.action = toolId;
      }
      if (!metadata.toolId) {
        metadata.toolId = toolId;
      }
      const bundleId =
        (typeof metadata.bundleId === 'string' ? metadata.bundleId : undefined) ??
        (typeof metadata.desktopAppleBundleId === 'string'
          ? (metadata.desktopAppleBundleId as string)
          : undefined) ??
        (typeof args?.bundleId === 'string' ? args.bundleId : undefined);
      const normalizedBundleId = this.normalizeBundleId(bundleId);
      if (!normalizedBundleId) {
        logger.warn(
          `⚠️ [AppProvider] Unable to resolve bundleId while annotating ${toolId}; skipping stream annotation.`
        );
        return;
      }
      metadata.bundleId = normalizedBundleId;
      metadata.desktopAppleBundleId = normalizedBundleId;

      const resolvedWindowId = await this.resolveAppWindowId(normalizedBundleId, metadata, args);
      if (resolvedWindowId === null) {
        logger.warn(
          `⚠️ [AppProvider] Unable to resolve windowId for bundle ${normalizedBundleId} while annotating ${toolId}; skipping stream annotation.`
        );
        return;
      }
      metadata.windowId = resolvedWindowId;

      const streamId = deriveDesktopStreamId(sessionId, {
        metadata,
        bundleId: normalizedBundleId,
        windowId: resolvedWindowId,
        display: args?.display ?? args?.displayId,
        displayId: args?.displayId,
        screenId: args?.screenId,
      });

      const appNameValue =
        typeof metadata.appName === 'string' && metadata.appName.trim().length > 0
          ? metadata.appName.trim()
          : null;
      const windowTitleValue =
        typeof metadata.windowTitle === 'string' && metadata.windowTitle.trim().length > 0
          ? metadata.windowTitle.trim()
          : null;
      const streamLabel = formatAppStreamLabel(appNameValue, windowTitleValue, normalizedBundleId);

      if (agentId && sessionId) {
        await this.desktopService.ensureDesktopStreamStarted({
          agentId,
          sessionId,
          streamId,
          label: streamLabel,
          streamType: 'app',
          captureTarget: {
            type: 'app',
            bundleId: normalizedBundleId,
            windowId: resolvedWindowId,
            appName: appNameValue || windowTitleValue || normalizedBundleId || 'App',
          },
        });
      }

      // Use existing toolReason if tool already set one, otherwise resolve from metadata
      const existingToolReason = (result._meta as any)?.toolReason;
      const toolReason =
        existingToolReason ||
        (metadata.x_aglit_ai_tool_reason as string) ||
        (metadata.reason as string) ||
        '';
      if (toolReason) {
        metadata.toolReason = toolReason;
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
        streamType: 'app',
        toolResult: annotatedResult,
      });
    } catch (error) {
      logger.warn('⚠️ [AppProvider] Failed to annotate live stream action:', error);
    }
  }

  private normalizeBundleId(value?: string): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private normalizeWindowIdentifier(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Math.trunc(value);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return null;
      }
      const directNumber = Number.parseInt(trimmed, 10);
      if (Number.isFinite(directNumber)) {
        return directNumber;
      }
      const match = trimmed.match(/window:(\d+)/i);
      if (match) {
        const parsed = Number.parseInt(match[1], 10);
        return Number.isFinite(parsed) ? parsed : null;
      }
    }
    return null;
  }

  private async resolveAppWindowId(
    bundleId: string,
    metadata: Record<string, unknown>,
    args?: Record<string, any>
  ): Promise<number | null> {
    const candidateSources: unknown[] = [
      metadata.windowId,
      metadata.windowIdentifier,
      metadata.windowSessionId,
      metadata.window && typeof metadata.window === 'object'
        ? (metadata.window as Record<string, unknown>).id
        : undefined,
      args?.windowId,
    ];

    for (const candidate of candidateSources) {
      const normalized = this.normalizeWindowIdentifier(candidate);
      if (normalized !== null) {
        return normalized;
      }
    }

    try {
      const windows = await this.desktopService.getWindows(bundleId);
      const frontmost = windows.find(w => w.isFrontmost) ?? windows[0];
      if (frontmost && typeof frontmost.id === 'number') {
        metadata.windowTitle =
          typeof frontmost.title === 'string' && frontmost.title.trim().length > 0
            ? frontmost.title
            : metadata.windowTitle;
        return frontmost.id;
      }
    } catch (error) {
      logger.warn(
        `⚠️ [AppProvider] Failed to enumerate windows for bundle ${bundleId}:`,
        error instanceof Error ? error.message : error
      );
    }

    return null;
  }
}

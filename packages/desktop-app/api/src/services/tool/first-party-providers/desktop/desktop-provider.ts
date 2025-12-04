import { CallToolResult } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { DesktopService } from '../../../core/desktop-service';
import { DesktopTool } from './types';
import { deriveDesktopStreamId } from '../../../provider/support/tool-event-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { buildDefaultToolReason } from '../../tool-reason';
// Import desktop-level tools (not app-specific)
import { DragTool } from './tools/drag';
import { GetCursorPositionTool } from './tools/get-cursor-position';
import { GetDisplaysTool } from './tools/get-displays';
import { ListOpenApplicationsTool } from './tools/list-open-applications';
import { MoveCursorTool } from './tools/move-cursor';
import { StartRecordingTool } from './tools/start-recording';
import { StopRecordingTool } from './tools/stop-recording';
import { DesktopSelectFileTool } from './tools/select-file';
// Import unified desktop tools (formerly app-specific)
import { DesktopClickTool } from '../app/tools/click';
import { DesktopTypeTool } from '../app/tools/type';
import { DesktopEnterStringTool } from '../app/tools/enter-string';
import { DesktopScrollTool } from '../app/tools/scroll';
import { DesktopViewTool } from '../app/tools/view-application';
import { DesktopScreenshotTool } from '../app/tools/screenshot';
import { DesktopSelectMenuItemTool } from '../app/tools/select-menu-item';
import { DesktopMenuStructureTool } from '../app/tools/get-menu-structure';
import { DesktopSetBoundsTool } from '../app/tools/set-window-bounds';
import { DesktopCloseTool } from '../app/tools/close';
import { DesktopOpenApplicationTool } from '../app/tools/open-application';
import { DesktopFocusWindowTool } from '../app/tools/focus-window';
import { DesktopStartRecordingTool } from '../app/tools/start-recording';
import { DesktopStopRecordingTool } from '../app/tools/stop-recording';
import { DesktopListTerminalsTool } from '../app/tools/list-open-terminals';
import { DesktopListBrowsersTool } from '../app/tools/list-open-browsers';

/**
 * Desktop Provider - Provides desktop automation tools
 */
const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const providerLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

const DISPLAY_IDENTIFIER_PATTERN = /display[:#\s-]*(\d+)/i;

const coerceDisplayOrdinal = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const normalized = Math.trunc(value);
    return normalized > 0 ? normalized : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    const direct = Number.parseInt(trimmed, 10);
    if (Number.isFinite(direct) && direct > 0) {
      return direct;
    }
    const match = trimmed.match(DISPLAY_IDENTIFIER_PATTERN);
    if (match && match[1]) {
      const parsed = Number.parseInt(match[1], 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
  }
  return null;
};

const buildDesktopLabelFromValues = (values: unknown[]): string | null => {
  if (!values || values.length === 0) {
    return null;
  }

  const ordinals = values
    .map(value => coerceDisplayOrdinal(value))
    .filter((value): value is number => typeof value === 'number');

  if (ordinals.length > 0) {
    const unique = Array.from(new Set(ordinals));
    if (unique.length === 1) {
      return `Desktop #${unique[0]}`;
    }
    return `Desktop ${unique.map(value => `#${value}`).join(', ')}`;
  }

  const textLabels = values
    .map(value => (typeof value === 'string' ? value.trim() : ''))
    .filter(label => label.length > 0);

  if (textLabels.length > 0) {
    if (textLabels.length === 1) {
      return `Desktop ${textLabels[0]}`;
    }
    return `Desktop ${textLabels.join(', ')}`;
  }

  return null;
};

const resolveDisplayOrdinalFromCandidates = (...candidates: unknown[]): number | null => {
  for (const candidate of candidates) {
    const ordinal = coerceDisplayOrdinal(candidate);
    if (ordinal !== null) {
      return ordinal;
    }
  }
  return null;
};

@singleton()
export class DesktopProvider {
  name = 'desktop';
  requiresAuth = false;
  private tools: Map<string, DesktopTool> = new Map();
  private desktopService: DesktopService;

  constructor(@inject(DesktopService) desktopService: DesktopService) {
    // Use the singleton DesktopService from the container
    this.desktopService = desktopService;

    // Register desktop + app-level tools (single provider handles both)
    this.registerTools([
      DragTool,
      MoveCursorTool,
      GetDisplaysTool,
      GetCursorPositionTool,
      ListOpenApplicationsTool,
      DesktopSelectFileTool,
      StartRecordingTool,
      StopRecordingTool,
      DesktopClickTool,
      DesktopTypeTool,
      DesktopEnterStringTool,
      DesktopScrollTool,
      DesktopViewTool,
      DesktopScreenshotTool,
      DesktopSelectMenuItemTool,
      DesktopMenuStructureTool,
      DesktopSetBoundsTool,
      DesktopCloseTool,
      DesktopOpenApplicationTool,
      DesktopFocusWindowTool,
      DesktopStartRecordingTool,
      DesktopStopRecordingTool,
      DesktopListTerminalsTool,
      DesktopListBrowsersTool,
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

      // Check detailed availability status including permission state
      const availabilityStatus = await this.desktopService.getAvailabilityStatus();
      if (!availabilityStatus.available) {
        // If permissions are denied, try to request and wait for them
        if (availabilityStatus.reason === 'permission_denied') {
          logger.log('🔐 [DesktopProvider] Accessibility permissions not granted, requesting...');

          // Request permissions and wait up to 60 seconds
          const granted = await this.desktopService.requestAndWaitForPermissions({
            timeoutMs: 60000,
            pollIntervalMs: 2000,
          });

          if (!granted) {
            return {
              content: [
                {
                  type: 'text',
                  text:
                    `❌ **Error**: ${availabilityStatus.message || 'Accessibility permissions are required.'}\n\n` +
                    `Please grant Aglit AI accessibility permissions in **System Settings > Privacy & Security > Accessibility**, ` +
                    `then try again.`,
                },
              ],
              isError: true,
            };
          }
          logger.log('✅ [DesktopProvider] Accessibility permissions granted!');
        } else {
          return {
            content: [
              {
                type: 'text',
                text: `❌ **Error**: ${availabilityStatus.message || 'Desktop automation is not available.'}`,
              },
            ],
            isError: true,
          };
        }
      }

      const isAppTool = toolName.startsWith('p1_app_');

      // Auto-start desktop stream for desktop-scoped tools
      if (!isAppTool && context?.agentId && context?.sessionId) {
        await this.ensureDesktopStreamStarted(context);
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

  /**
   * Ensure a desktop stream is started for the primary display
   */
  private async ensureDesktopStreamStarted(context: ToolExecutionContext): Promise<void> {
    if (!context.agentId || !context.sessionId) {
      return;
    }

    try {
      const displays = await this.desktopService.getDisplays();
      const primaryDisplay = displays.find(d => d.primary) ?? displays[0];

      if (!primaryDisplay) {
        return;
      }

      const streamId = deriveDesktopStreamId(context.sessionId, {
        displayId: primaryDisplay.id,
      });

      await this.desktopService.ensureDesktopStreamStarted({
        agentId: context.agentId,
        sessionId: context.sessionId,
        streamId,
        label: `Desktop #${primaryDisplay.id}`,
        streamType: 'desktop',
        captureTarget: {
          type: 'display',
          displayId: primaryDisplay.id,
        },
      });

      providerLog(
        `📺 [DesktopProvider] Auto-started desktop stream for display ${primaryDisplay.id}`
      );
    } catch (error) {
      console.warn('⚠️ [DesktopProvider] Failed to auto-start desktop stream:', error);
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
      const sessionId = context?.sessionId;
      const agentId = context?.agentId;
      if (!sessionId || !agentId) {
        return;
      }

      const metadata: Record<string, unknown> = {
        ...(result._meta as Record<string, unknown> | undefined),
        toolId,
        toolDisplayName: context?.toolDisplayName,
      };
      if (!metadata.action) {
        metadata.action = toolId;
      }
      const isAppTool = toolId.startsWith('p1_app_');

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

      if (isAppTool) {
        await this.annotateAppToolAction(toolId, metadata, result, args, context);
        return;
      }

      const streamId = deriveDesktopStreamId(sessionId, {
        metadata,
        bundleId,
        windowId: args?.windowId,
        display: args?.display ?? args?.displayId,
        displayId: args?.displayId,
        screenId: args?.screenId,
      });

      const desktopStreamDisplayIds =
        Array.isArray((metadata as any).desktopStreamDisplayIds) &&
        (metadata as any).desktopStreamDisplayIds.length > 0
          ? (metadata as any).desktopStreamDisplayIds
          : undefined;
      const fallbackDisplayIds =
        !desktopStreamDisplayIds &&
        Array.isArray((metadata as any).displayIds) &&
        (metadata as any).displayIds.length > 0
          ? (metadata as any).displayIds
          : undefined;
      const combinedDisplayIds = desktopStreamDisplayIds ?? fallbackDisplayIds;

      const primaryDisplayOrdinal = resolveDisplayOrdinalFromCandidates(
        metadata.display,
        metadata.displayId,
        metadata.screenId,
        combinedDisplayIds && combinedDisplayIds.length > 0 ? combinedDisplayIds[0] : undefined,
        args?.display,
        args?.displayId,
        args?.screenId
      );

      // Default to primary display (or 1) so desktop streams always have a capture target
      const displayCandidate =
        metadata.display ??
        metadata.displayId ??
        metadata.screenId ??
        (combinedDisplayIds && combinedDisplayIds.length > 0 ? combinedDisplayIds[0] : undefined) ??
        args?.display ??
        args?.displayId ??
        args?.screenId ??
        primaryDisplayOrdinal ??
        1;

      let desktopLabel: string | undefined;
      if (typeof metadata.desktopStreamLabel === 'string') {
        const trimmed = metadata.desktopStreamLabel.trim();
        desktopLabel = trimmed.length > 0 ? trimmed : undefined;
      }
      if (!desktopLabel) {
        const multiDisplayLabel =
          combinedDisplayIds && combinedDisplayIds.length > 1
            ? buildDesktopLabelFromValues(combinedDisplayIds)
            : null;
        if (multiDisplayLabel) {
          desktopLabel = multiDisplayLabel;
        } else if (primaryDisplayOrdinal !== null) {
          desktopLabel = `Desktop #${primaryDisplayOrdinal}`;
        } else if (typeof displayCandidate === 'string' && displayCandidate.trim().length > 0) {
          desktopLabel = `Desktop ${displayCandidate.trim()}`;
        } else {
          desktopLabel = 'Desktop';
        }
      }

      if (!metadata.desktopStreamLabel && desktopLabel) {
        metadata.desktopStreamLabel = desktopLabel;
      }
      if (
        primaryDisplayOrdinal !== null &&
        (!Array.isArray((metadata as any).desktopStreamDisplayIds) ||
          (metadata as any).desktopStreamDisplayIds.length === 0)
      ) {
        metadata.desktopStreamDisplayIds = [primaryDisplayOrdinal];
      }
      if (primaryDisplayOrdinal !== null && metadata.displayId === undefined) {
        metadata.displayId = primaryDisplayOrdinal;
      } else if (metadata.displayId === undefined) {
        metadata.displayId = displayCandidate ?? 1;
      }

      if (agentId && sessionId) {
        await this.desktopService.ensureDesktopStreamStarted({
          agentId,
          sessionId,
          streamId,
          label: desktopLabel,
          streamType: 'desktop',
          captureTarget: {
            type: 'display',
            displayId: displayCandidate ?? 1,
          },
        });
      }

      const actionType =
        typeof metadata.action === 'string' && metadata.action.trim().length > 0
          ? metadata.action
          : toolId;
      const reasonContext: Record<string, unknown> = { ...args, ...metadata };
      const toolReason = this.resolveToolReason(actionType, reasonContext);
      metadata.toolReason = toolReason;

      const annotatedResult: CallToolResult = {
        ...result,
        metadata: this.attachToolReasonToMetadata(result.metadata, toolReason),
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

  private normalizeToolReason(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private resolveToolReason(actionType: string, meta: Record<string, unknown>): string {
    const candidates: Array<string | null> = [
      this.normalizeToolReason((meta as any).toolReason),
      this.normalizeToolReason((meta as any).reason),
      this.normalizeToolReason((meta as any).x_aglit_ai_tool_reason),
    ];
    for (const candidate of candidates) {
      if (candidate) {
        return candidate;
      }
    }
    return buildDefaultToolReason(actionType, meta);
  }

  private attachToolReasonToMetadata(
    metadata: CallToolResult['metadata'],
    toolReason: string
  ): CallToolResult['metadata'] {
    if (!toolReason) {
      return metadata;
    }
    const baseMetadata =
      metadata && typeof metadata === 'object' ? { ...(metadata as Record<string, unknown>) } : {};
    baseMetadata.toolReason = toolReason;
    return baseMetadata;
  }
}

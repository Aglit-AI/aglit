import { CallToolResult } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { DesktopService } from '../../../core/desktop-automation-service';
import { DesktopTool } from './types';
import { DesktopAppSecurityService } from '../../../core/desktop/desktop-app-security-service';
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
import { DesktopClickTool } from './tools/click';
import { DesktopTypeTool } from './tools/type';
import { DesktopEnterStringTool } from './tools/enter-string';
import { DesktopScrollTool } from './tools/scroll';
import { DesktopViewTool } from './tools/view-application';
import { DesktopScreenshotTool } from './tools/screenshot';
import { DesktopSelectMenuItemTool } from './tools/select-menu-item';
import { DesktopMenuStructureTool } from './tools/get-menu-structure';
import { DesktopSetBoundsTool } from './tools/set-window-bounds';
import { DesktopCloseTool } from './tools/close';
import { DesktopOpenApplicationTool } from './tools/open-application';
import { DesktopFocusWindowTool } from './tools/focus-window';
import { DesktopListTerminalsTool } from './tools/list-open-terminals';
import { DesktopListBrowsersTool } from './tools/list-open-browsers';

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

const DESKTOP_SURFACE_TOOL_IDS = new Set<string>([
  'p1_desktop_drag',
  'p1_desktop_move_cursor',
  'p1_desktop_scroll',
  'p1_desktop_get_cursor_position',
  'p1_desktop_get_displays',
  'p1_desktop_select_file',
  'p1_desktop_view_desktop',
  'p1_desktop_start_recording',
  'p1_desktop_stop_recording',
]);

@singleton()
export class DesktopProvider {
  name = 'desktop';
  requiresAuth = false;
  private tools: Map<string, DesktopTool> = new Map();
  private desktopService: DesktopService;

  constructor(
    @inject(DesktopService) desktopService: DesktopService,
    @inject('DesktopAppSecurityService')
    private readonly desktopAppSecurityService: DesktopAppSecurityService
  ) {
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
        const tool = new ToolClass(this.desktopService, this.desktopAppSecurityService);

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

      // Auto-start desktop stream whenever possible so agents always have live context
      if (context?.agentId && context?.sessionId) {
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

      let bundleForSecurity: string | undefined;
      if (typeof args?.bundleId === 'string' && args.bundleId.trim().length > 0) {
        bundleForSecurity = args.bundleId.trim();
      } else {
        const toolBundle =
          typeof (tool as any)?.desktopAppleBundleId === 'string'
            ? ((tool as any).desktopAppleBundleId as string)
            : undefined;
        if (toolBundle && toolBundle.trim().length > 0) {
          bundleForSecurity = toolBundle.trim();
        }
      }
      if (!bundleForSecurity && DESKTOP_SURFACE_TOOL_IDS.has(tool.id)) {
        bundleForSecurity = 'desktop';
      }
      if (bundleForSecurity && context?.agentId) {
        await this.desktopAppSecurityService.ensureBundleAccess(
          context.agentId,
          bundleForSecurity,
          tool.displayName || tool.name
        );
      }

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

      const pickString = (...candidates: Array<unknown>): string | undefined => {
        for (const candidate of candidates) {
          if (typeof candidate === 'string') {
            const trimmed = candidate.trim();
            if (trimmed.length > 0) {
              return trimmed;
            }
          }
        }
        return undefined;
      };

      const normalizeWindowId = (...values: Array<unknown>): string | number | undefined => {
        for (const value of values) {
          if (typeof value === 'number' && Number.isFinite(value)) {
            return Math.trunc(value);
          }
          if (typeof value === 'string') {
            const trimmed = value.trim();
            if (!trimmed.length) {
              continue;
            }
            if (/^window:\d+/i.test(trimmed)) {
              return trimmed;
            }
            const parsed = Number.parseInt(trimmed, 10);
            if (Number.isFinite(parsed)) {
              return parsed;
            }
            return trimmed;
          }
        }
        return undefined;
      };

      const bundleId =
        pickString(
          metadata.bundleId,
          metadata.desktopAppleBundleId,
          metadata.appBundleId,
          metadata.applicationBundleId
        ) ?? pickString(args?.bundleId, args?.applicationBundleId);

      if (bundleId) {
        metadata.bundleId = bundleId;
        if (!metadata.desktopAppleBundleId) {
          metadata.desktopAppleBundleId = bundleId;
        }
      }

      const windowId = normalizeWindowId(
        (metadata as any)?.windowId,
        (metadata as any)?.window_id,
        (metadata as any)?.windowNumber,
        (metadata as any)?.windowIdentifier,
        args?.windowId,
        args?.window_id,
        args?.windowNumber,
        args?.window
      );
      if (windowId !== undefined) {
        metadata.windowId = windowId;
      }

      const appName =
        pickString(metadata.appName, (metadata as any)?.applicationName, args?.appName) ??
        (typeof context?.toolDisplayName === 'string' && context.toolDisplayName.trim().length > 0
          ? context.toolDisplayName.trim()
          : undefined);
      if (appName) {
        metadata.appName = appName;
      }

      const windowTitle = pickString(
        metadata.windowTitle,
        metadata.windowName,
        args?.windowTitle,
        args?.window_name,
        args?.title
      );
      if (windowTitle) {
        metadata.windowTitle = windowTitle;
        metadata.windowName = metadata.windowName ?? windowTitle;
      }

      const streamMode: 'app' | 'desktop' = bundleId ? 'app' : 'desktop';
      metadata.desktopStreamMode = metadata.desktopStreamMode ?? streamMode;
      metadata.visualTarget = metadata.visualTarget ?? (streamMode === 'app' ? 'app' : 'desktop');

      let streamLabel: string | undefined = streamMode === 'app' ? windowTitle ?? appName : undefined;
      let displayIdsForAnnotation: Array<string | number> | undefined;
      let displayIdForStream: string | number | undefined;

      if (streamMode === 'app') {
        metadata.bundleId = bundleId ?? metadata.bundleId;
        metadata.desktopAppleBundleId =
          metadata.desktopAppleBundleId ?? bundleId ?? metadata.desktopAppleBundleId;
        if (windowTitle && !metadata.windowName) {
          metadata.windowName = windowTitle;
        }
        if (bundleId && !streamLabel) {
          streamLabel = bundleId;
        }
        delete metadata.display;
        delete metadata.displayId;
        delete metadata.screenId;
        delete (metadata as any).desktopStreamDisplayIds;
      } else {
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
        displayIdsForAnnotation = desktopStreamDisplayIds ?? fallbackDisplayIds;

        const primaryDisplayOrdinal = resolveDisplayOrdinalFromCandidates(
          metadata.display,
          metadata.displayId,
          metadata.screenId,
          displayIdsForAnnotation && displayIdsForAnnotation.length > 0
            ? displayIdsForAnnotation[0]
            : undefined,
          args?.display,
          args?.displayId,
          args?.screenId
        );

        displayIdForStream =
          metadata.display ??
          metadata.displayId ??
          metadata.screenId ??
          (displayIdsForAnnotation && displayIdsForAnnotation.length > 0
            ? displayIdsForAnnotation[0]
            : undefined) ??
          args?.display ??
          args?.displayId ??
          args?.screenId ??
          primaryDisplayOrdinal ??
          1;

        let desktopLabel: string | undefined;
        if (typeof metadata.desktopStreamLabel === 'string') {
          const trimmed = metadata.desktopStreamLabel.trim();
          if (trimmed.length > 0) {
            desktopLabel = trimmed;
          }
        }
        if (!desktopLabel) {
          const multiDisplayLabel =
            displayIdsForAnnotation && displayIdsForAnnotation.length > 1
              ? buildDesktopLabelFromValues(displayIdsForAnnotation)
              : null;
          if (multiDisplayLabel) {
            desktopLabel = multiDisplayLabel;
          } else if (primaryDisplayOrdinal !== null) {
            desktopLabel = `Desktop #${primaryDisplayOrdinal}`;
          } else if (
            typeof displayIdForStream === 'string' &&
            displayIdForStream.trim().length > 0
          ) {
            desktopLabel = `Desktop ${displayIdForStream.trim()}`;
          } else {
            desktopLabel = 'Desktop';
          }
        }

        streamLabel = desktopLabel ?? 'Desktop';
        metadata.bundleId = 'desktop';
        metadata.desktopAppleBundleId = 'desktop';
        metadata.desktopStreamLabel = streamLabel;
        if (
          primaryDisplayOrdinal !== null &&
          (!Array.isArray((metadata as any).desktopStreamDisplayIds) ||
            (metadata as any).desktopStreamDisplayIds.length === 0)
        ) {
          metadata.desktopStreamDisplayIds = [primaryDisplayOrdinal];
        } else if (!metadata.desktopStreamDisplayIds && displayIdsForAnnotation) {
          metadata.desktopStreamDisplayIds = displayIdsForAnnotation;
        }
        if (primaryDisplayOrdinal !== null && metadata.displayId === undefined) {
          metadata.displayId = primaryDisplayOrdinal;
        } else if (metadata.displayId === undefined) {
          metadata.displayId = displayIdForStream ?? 1;
        }
        if (primaryDisplayOrdinal !== null && metadata.screenId === undefined) {
          metadata.screenId = primaryDisplayOrdinal;
        }
      }

      const derivePayload: Record<string, unknown> = {
        metadata,
        bundleId,
        windowId,
      };
      if (streamMode === 'desktop' && displayIdForStream !== undefined) {
        derivePayload.display = displayIdForStream;
        derivePayload.displayId = displayIdForStream;
        derivePayload.screenId = displayIdForStream;
      }

      const streamId = deriveDesktopStreamId(sessionId, derivePayload);

      if (agentId && sessionId) {
        if (streamMode === 'app' && bundleId && windowId !== undefined) {
          await this.desktopService.ensureDesktopStreamStarted({
            agentId,
            sessionId,
            streamId,
            label: streamLabel ?? appName ?? 'Application',
            streamType: 'app',
            captureTarget: {
              type: 'app',
              bundleId,
              windowId,
              appName,
              windowName: windowTitle ?? streamLabel ?? appName,
            },
          });
        } else if (streamMode === 'desktop') {
          await this.desktopService.ensureDesktopStreamStarted({
            agentId,
            sessionId,
            streamId,
            label: streamLabel ?? 'Desktop',
            streamType: 'desktop',
            captureTarget: {
              type: 'display',
              displayId: displayIdForStream ?? 1,
            },
          });
        }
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
        streamType: streamMode,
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

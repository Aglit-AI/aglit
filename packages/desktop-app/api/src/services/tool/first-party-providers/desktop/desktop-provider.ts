import { runDesktopSequence } from './desktop-sequence';
import { CallToolResult, DEFAULT_DESKTOP_APP_PROFILE_IDS, getToolSchema } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import { AgentManagementService } from '../../../agent/agent-management-service';
import { DesktopService } from '../../../core/desktop-automation-service';
import { DesktopAppSecurityService } from '../../../core/desktop/desktop-app-security-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { DesktopAppProfileService } from '../../../profile/desktop-app-profile-service';
import { deriveDesktopStreamId } from '../../../provider/support/tool-event-service';
import { PermissionManager } from '../../../../utils/permission-manager';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { buildDefaultToolReason } from '../../tool-reason';
import { DesktopTool } from './types';
// Import desktop-level tools (not app-specific)
import { ScreenVisionService } from '../../../vision/screen-vision-service';
import { DesktopWindowTool } from './tools/window';
import { prewarmMacWebRtcInputWorker } from '../../../core/desktop/macos-webrtc-input-worker';
import { prewarmWinWebRtcInputWorker } from '../../../core/desktop/windows-webrtc-input-worker';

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

const DESKTOP_SURFACE_TOOL_IDS = new Set<string>(['p1_desktop']);
const shouldPrewarmVisionOnStartup = () =>
  String(process.env.AGLIT_PREWARM_VISION_ON_STARTUP || '').trim() === '1';

type DesktopAvailabilityStatus = {
  available: boolean;
  reason?: 'permission_denied' | 'permission_unknown' | 'not_implemented' | 'platform_unsupported';
  message?: string;
};

@singleton()
export class DesktopProvider {
  private static readonly ACCESSIBILITY_PERMISSION_REQUEST_COOLDOWN_MS = 15_000;
  name = 'desktop';
  requiresAuth = false;
  private tools: Map<string, DesktopTool> = new Map();
  private desktopService: DesktopService;
  private lastAccessibilityPermissionRequestAt = 0;

  constructor(
    @inject(DesktopService) desktopService: DesktopService,
    @inject('DesktopAppSecurityService')
    private readonly desktopAppSecurityService: DesktopAppSecurityService,
    @inject('DesktopAppProfileService')
    private readonly desktopAppProfileService: DesktopAppProfileService
  ) {
    // Use the singleton DesktopService from the container
    this.desktopService = desktopService;

    // Register the consolidated desktop tool (single entry point for all actions)
    this.registerTools([DesktopWindowTool]);

    prewarmMacWebRtcInputWorker();
    prewarmWinWebRtcInputWorker();
    this.prewarmVisionWorker();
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
      if (toolName === 'p1_desktop' && args.action === 'run_sequence') {
        if (!context?.agentId || !context.sessionId)
          throw new Error('Desktop sequences require an authenticated agent and session');
        return await runDesktopSequence(
          JSON.stringify([context.agentId, context.sessionId]),
          args,
          step => {
            if (context.abortSignal?.aborted) throw new Error('Desktop sequence cancelled');
            return this.callTool(toolName, step, { ...context });
          }
        );
      }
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
      const availabilityStatus =
        (await this.desktopService.getAvailabilityStatus()) as DesktopAvailabilityStatus;
      if (!availabilityStatus.available) {
        if (
          availabilityStatus.reason === 'permission_denied' ||
          availabilityStatus.reason === 'permission_unknown'
        ) {
          // Do not proactively open Settings here. We request permissions only when
          // a tool action actually fails with a permission-related error signature.
          logger.log(
            'ℹ️ [DesktopProvider] Accessibility may be missing; deferring permission request until a permission error occurs.'
          );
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

      // Dynamic tool lookup and execution
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown desktop tool: ${toolName}`);
      }

      // Validate arguments using tool's validation method
      tool.validateArgs?.(args);

      logger.log(`🖥️  [DesktopProvider] Executing tool: ${tool.name}`);

      let bundleForSecurity: string | undefined;
      if (typeof args?.appId === 'string' && args.appId.trim().length > 0) {
        bundleForSecurity = args.appId.trim();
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

      const result = await tool.execute(args, context);

      await this.annotateDesktopAction(toolName, result, args, context);

      // Register/unregister app resources with profile service
      await this.handleResourceTracking(toolName, result, args, context);

      return await this.maybeRequestAccessibilityPermissionOnFailure(result);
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

  private async maybeRequestAccessibilityPermissionOnFailure(
    result: CallToolResult
  ): Promise<CallToolResult> {
    if (process.platform !== 'darwin' || !result.isError) {
      return result;
    }

    const errorText = this.getPrimaryResultText(result).toLowerCase();
    const permissionTextMatch =
      errorText.includes('accessibility permission') ||
      errorText.includes('privacy & security > accessibility') ||
      PermissionManager.isAccessibilityError(errorText);

    if (!permissionTextMatch) {
      return result;
    }

    const now = Date.now();
    if (
      now - this.lastAccessibilityPermissionRequestAt <
      DesktopProvider.ACCESSIBILITY_PERMISSION_REQUEST_COOLDOWN_MS
    ) {
      return result;
    }
    this.lastAccessibilityPermissionRequestAt = now;

    try {
      await this.desktopService.requestAndWaitForPermissions({
        timeoutMs: 1500,
        pollIntervalMs: 500,
      });
    } catch (error) {
      console.warn(
        '⚠️ [DesktopProvider] Failed to trigger accessibility permission request:',
        error
      );
    }

    return this.withAccessibilityPermissionHint(result);
  }

  private withAccessibilityPermissionHint(result: CallToolResult): CallToolResult {
    if (!result.isError) {
      return result;
    }

    const contentEntries = Array.isArray(result.content)
      ? (result.content as Array<{ type?: string; text?: string }>)
      : [];
    const firstTextContent = contentEntries.find(
      entry => entry.type === 'text' && typeof entry.text === 'string'
    );

    const hint =
      'Aglit AI requested macOS Accessibility permission because this action failed with a permission error. ' +
      'If macOS did not grant access, enable Aglit AI in System Settings > Privacy & Security > Accessibility and retry.';

    const normalizedCurrent = (firstTextContent?.text ?? '').toLowerCase();
    if (
      normalizedCurrent.includes('privacy & security > accessibility') &&
      normalizedCurrent.includes('requested')
    ) {
      return result;
    }

    if (firstTextContent && typeof firstTextContent.text === 'string') {
      return {
        ...result,
        content: contentEntries.map(entry =>
          entry === firstTextContent ? { ...entry, text: `${entry.text}\n\n${hint}` } : entry
        ),
      };
    }

    return {
      ...result,
      content: [...contentEntries, { type: 'text', text: hint }],
    };
  }

  private getPrimaryResultText(result: CallToolResult): string {
    if (!Array.isArray(result.content)) {
      return '';
    }
    const firstText = result.content.find(
      entry =>
        entry &&
        typeof entry === 'object' &&
        (entry as { type?: string }).type === 'text' &&
        typeof (entry as { text?: string }).text === 'string'
    ) as { text?: string } | undefined;
    return firstText?.text?.trim() ?? '';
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
      const spec = getToolSchema(tool.id);
      const description = spec?.description || tool.description || '';
      const shortDescription =
        description
          .split(/\r?\n/g)
          .map(line => line.trim())
          .filter(Boolean)[0] || '';

      return {
        id: tool.id,
        name: tool.name,
        displayName: spec?.displayName || tool.displayName,
        description,
        shortDescription,
        categories: tool.categories || ['App'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        isReadOnly: spec?.isReadOnly,
        inputSchema: (spec?.inputSchema ?? tool.inputSchema) as any,
        outputSchema: (spec?.outputSchema ?? tool.outputSchema) as any,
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
        platform: process.platform,
        displayName: context?.displayName,
        ...(typeof context?.appIcon === 'string' && context.appIcon.trim().length > 0
          ? { appIcon: context.appIcon.trim() }
          : {}),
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

      const appId =
        pickString(
          metadata.appId,
          metadata.desktopAppleBundleId,
          metadata.appBundleId,
          metadata.applicationBundleId
        ) ?? pickString(args?.appId, args?.applicationBundleId);

      if (appId) {
        metadata.appId = appId;
        if (!metadata.desktopAppleBundleId) {
          metadata.desktopAppleBundleId = appId;
        }
      }

      const windowId = normalizeWindowId(
        (metadata as any)?.windowId,
        (metadata as any)?.windowId,
        (metadata as any)?.windowNumber,
        (metadata as any)?.windowIdentifier,
        args?.windowId,
        args?.windowId,
        args?.windowNumber,
        args?.window
      );
      if (windowId !== undefined) {
        metadata.windowId = windowId;
      }

      const contextDisplayName =
        typeof context?.displayName === 'string' && context.displayName.trim().length > 0
          ? context.displayName.trim()
          : undefined;
      const shouldPreferContextPresentation =
        typeof context?.toolId === 'string' && context.toolId.trim().startsWith('custom_');
      const suppressControlIndicator =
        context?.suppressControlIndicator === true || context?.isRemoteSession === true;
      const appName =
        (shouldPreferContextPresentation ? contextDisplayName : undefined) ??
        pickString(metadata.appName, (metadata as any)?.applicationName, args?.appName) ??
        contextDisplayName;
      if (appName) {
        metadata.appName = appName;
      }

      if (suppressControlIndicator) {
        metadata.suppressControlIndicator = true;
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

      const normalizedAppId =
        typeof appId === 'string' && appId.trim().length > 0 ? appId.trim().toLowerCase() : null;
      const streamMode: 'app' | 'desktop' = normalizedAppId === 'desktop' ? 'desktop' : 'app';
      metadata.desktopStreamMode = metadata.desktopStreamMode ?? streamMode;
      metadata.visualTarget = metadata.visualTarget ?? (streamMode === 'app' ? 'app' : 'desktop');

      let streamLabel: string | undefined =
        streamMode === 'app' ? (windowTitle ?? appName) : undefined;
      let displayIdsForAnnotation: Array<string | number> | undefined;
      let displayIdForStream: string | number | undefined;

      if (streamMode === 'app') {
        metadata.appId = appId ?? metadata.appId;
        metadata.desktopAppleBundleId =
          metadata.desktopAppleBundleId ?? appId ?? metadata.desktopAppleBundleId;
        if (windowTitle && !metadata.windowName) {
          metadata.windowName = windowTitle;
        }
        if (appId && !streamLabel) {
          streamLabel = appId;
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
        metadata.appId = 'desktop';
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

      const desktopDisplayIdForStream =
        streamMode === 'desktop'
          ? typeof metadata.displayId === 'string' || typeof metadata.displayId === 'number'
            ? metadata.displayId
            : undefined
          : undefined;

      const derivePayload: Record<string, unknown> = {
        metadata,
        appId: streamMode === 'desktop' ? 'desktop' : appId,
      };
      if (streamMode === 'app' && windowId !== undefined) {
        derivePayload.windowId = windowId;
      } else if (streamMode === 'desktop' && desktopDisplayIdForStream !== undefined) {
        derivePayload.windowId = `display-${String(desktopDisplayIdForStream)}`;
      }

      const streamAnnotations: Array<{ streamId: string; streamType: 'app' | 'desktop' }> = [];

      if (agentId && sessionId) {
        if (streamMode === 'app' && appId && windowId !== undefined) {
          const streamId = deriveDesktopStreamId(sessionId, derivePayload);
          streamAnnotations.push({ streamId, streamType: 'app' });
          await this.desktopService.ensureDesktopStreamStarted({
            agentId,
            sessionId,
            streamId,
            label: streamLabel ?? appName ?? 'Application',
            streamType: 'app',
            captureTarget: {
              type: 'app',
              appId,
              windowId,
              appName,
              windowName: windowTitle ?? streamLabel ?? appName,
            },
          });
        } else if (streamMode === 'desktop') {
          const desktopDisplayIds = await this.resolveDesktopDisplayIds(
            displayIdsForAnnotation,
            displayIdForStream
          );
          const fallbackDisplayId =
            displayIdForStream !== undefined && displayIdForStream !== null
              ? displayIdForStream
              : 1;
          const targetDisplayIds =
            desktopDisplayIds.length > 0 ? desktopDisplayIds : [fallbackDisplayId];

          if (targetDisplayIds.length > 0) {
            metadata.desktopStreamDisplayIds = targetDisplayIds;
          }

          for (const displayId of targetDisplayIds) {
            const streamWindowId = `display-${String(displayId)}`;
            const streamPayload = {
              ...derivePayload,
              windowId: streamWindowId,
              display: displayId,
              displayId,
              screenId: displayId,
            };
            const streamId = deriveDesktopStreamId(sessionId, streamPayload);
            streamAnnotations.push({ streamId, streamType: 'desktop' });
            await this.desktopService.ensureDesktopStreamStarted({
              agentId,
              sessionId,
              streamId,
              label: streamLabel ?? 'Desktop',
              streamType: 'desktop',
              captureTarget: {
                type: 'display',
                displayId,
              },
            });
            metadata.windowId = streamWindowId;
          }
        }
      }

      if (!streamAnnotations.length) {
        if (derivePayload.windowId === undefined && streamMode === 'desktop') {
          derivePayload.windowId = `display-${String(displayIdForStream ?? 1)}`;
          metadata.windowId = derivePayload.windowId;
        }
        const fallbackStreamId = deriveDesktopStreamId(sessionId, derivePayload);
        streamAnnotations.push({ streamId: fallbackStreamId, streamType: streamMode });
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
      for (const annotation of streamAnnotations) {
        await streamControllerService.annotateStreamAction({
          agentId,
          sessionId,
          streamId: annotation.streamId,
          streamType: annotation.streamType,
          toolResult: annotatedResult,
        });
      }
    } catch (error) {
      logger.warn('⚠️ [DesktopProvider] Failed to annotate live stream action:', error);
    }
  }

  private async resolveDesktopDisplayIds(
    metadataDisplayIds?: Array<string | number>,
    fallback?: string | number
  ): Promise<Array<string | number>> {
    const resolved: Array<string | number> = [];
    const seen = new Set<string>();

    const track = (candidate: unknown) => {
      if (candidate === null || candidate === undefined) {
        return;
      }
      let normalized: string | number | null = null;
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        normalized = Math.trunc(candidate);
      } else if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (!trimmed) {
          return;
        }
        normalized = trimmed;
      }
      if (normalized === null) {
        return;
      }
      const key = typeof normalized === 'number' ? normalized.toString() : normalized.toLowerCase();
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      resolved.push(normalized);
    };

    if (Array.isArray(metadataDisplayIds)) {
      for (const candidate of metadataDisplayIds) {
        track(candidate);
      }
    }

    if (fallback !== undefined && fallback !== null) {
      track(fallback);
    }

    if (!resolved.length) {
      try {
        const displays = await this.desktopService.getDisplays();
        for (const display of displays) {
          track(display.id);
        }
      } catch (error) {
        logger.warn('⚠️ [DesktopProvider] Failed to enumerate displays for desktop stream:', error);
      }
    }

    return resolved;
  }

  private resolveToolReason(actionType: string, meta: Record<string, unknown>): string {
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

  /**
   * Handle resource tracking for app open/close operations
   */
  private async handleResourceTracking(
    toolName: string,
    result: CallToolResult,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<void> {
    if (result.isError || !context?.sessionId || !context?.agentId) {
      return;
    }

    try {
      // Get the desktop app profile ID from agent
      const agentService = container.resolve(AgentManagementService);
      const agent = await agentService.getAgent(context.agentId);
      const legacySecurity = (agent as any)?.security;
      const desktopAppProfileId =
        agent?.securityConfig?.desktopAppProfileId ||
        legacySecurity?.desktopAppProfileId ||
        DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP;

      const meta = (result._meta || {}) as Record<string, unknown>;

      const action = typeof args?.action === 'string' ? args.action : undefined;

      // Register app resource when opening an application
      if (toolName === 'p1_desktop' && action === 'open') {
        const appId =
          (meta.appId as string) || (meta.desktopAppleBundleId as string) || args?.appId;
        const windowId = meta.windowId ?? meta.windowId ?? args?.windowId;
        const appName = (meta.appName as string) || args?.appName;
        const windowName = (meta.windowName as string) || (meta.windowTitle as string);
        const streamId = meta.streamId as string | undefined;

        if (appId) {
          // Create a unique resource ID from appId + windowId
          const resourceId =
            windowId !== undefined ? `${appId}:${windowId}` : `${appId}:${Date.now()}`;

          this.desktopAppProfileService.registerResource(desktopAppProfileId, {
            resourceId,
            sessionId: context.sessionId,
            agentId: context.agentId,
            appId,
            windowId: windowId as string | number | undefined,
            windowName,
            appName,
            streamId,
          });

          logger.log(
            `📱 [DesktopProvider] Registered app resource: ${resourceId} for profile ${desktopAppProfileId}`
          );
        }
      }

      // Register app resource when interacting with an app (view, click, type, etc.)
      // This ensures we track apps even if they were already open
      const isWindowInteraction =
        toolName === 'p1_desktop' && ['view', 'screenshot'].includes(action ?? '');
      const isInputInteraction =
        toolName === 'p1_desktop' &&
        ['click', 'key', 'type', 'scroll', 'drag', 'move_cursor'].includes(action ?? '');
      if (isWindowInteraction || isInputInteraction) {
        const appId =
          (meta.appId as string) || (meta.desktopAppleBundleId as string) || args?.appId;
        const windowId = meta.windowId ?? meta.windowId ?? args?.windowId;

        if (appId && appId !== 'desktop' && windowId !== undefined) {
          const resourceId = `${appId}:${windowId}`;
          const appName = (meta.appName as string) || args?.appName;
          const windowName = (meta.windowName as string) || (meta.windowTitle as string);
          const streamId = meta.streamId as string | undefined;

          // Only register if not already tracked
          const existingResources =
            this.desktopAppProfileService.getActiveResources(desktopAppProfileId);
          const alreadyTracked = existingResources.some(r => r.resourceId === resourceId);

          if (!alreadyTracked) {
            this.desktopAppProfileService.registerResource(desktopAppProfileId, {
              resourceId,
              sessionId: context.sessionId,
              agentId: context.agentId,
              appId,
              windowId: windowId as string | number | undefined,
              windowName,
              appName,
              streamId,
            });

            logger.log(
              `📱 [DesktopProvider] Registered app resource on interaction: ${resourceId} for profile ${desktopAppProfileId}`
            );
          }
        }
      }

      // Unregister app resource when closing
      if (toolName === 'p1_desktop' && action === 'close') {
        const appId =
          (meta.appId as string) || (meta.desktopAppleBundleId as string) || args?.appId;
        const windowId = meta.windowId ?? meta.windowId ?? args?.windowId;

        if (appId) {
          if (windowId !== undefined) {
            // Close specific window
            const resourceId = `${appId}:${windowId}`;
            this.desktopAppProfileService.unregisterResource(desktopAppProfileId, resourceId);
            logger.log(
              `📱 [DesktopProvider] Unregistered app resource: ${resourceId} from profile ${desktopAppProfileId}`
            );
          } else {
            // Close all windows for this bundle
            const resources = this.desktopAppProfileService.getActiveResources(desktopAppProfileId);
            for (const resource of resources) {
              if (resource.appId === appId) {
                this.desktopAppProfileService.unregisterResource(
                  desktopAppProfileId,
                  resource.resourceId
                );
                logger.log(
                  `📱 [DesktopProvider] Unregistered app resource: ${resource.resourceId} from profile ${desktopAppProfileId}`
                );
              }
            }
          }
        }
      }
    } catch (error) {
      logger.warn('⚠️ [DesktopProvider] Failed to track app resource:', error);
    }
  }
  private prewarmVisionWorker(): void {
    if (!shouldPrewarmVisionOnStartup()) {
      return;
    }
    try {
      const visionService = container.resolve(ScreenVisionService);
      visionService.prewarmWorker();
    } catch (error) {
      console.warn('⚠️  [DesktopProvider] Failed to prewarm ScreenVisionService:', error);
    }
  }
}

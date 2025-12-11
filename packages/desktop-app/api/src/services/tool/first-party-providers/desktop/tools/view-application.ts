import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { container } from 'tsyringe';
import {
  AppScriptingInfo,
  getFullAppScriptingInfo
} from '../../../../core/app-scripting-registry';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { getAppIconBase64 } from '../../../../core/window';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { deriveDesktopStreamId } from '../../../../provider/support/tool-event-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  ensureDetachedSessionDirectories,
  SessionDirectoryInfo,
} from '../../../utils/session-desktop-artifacts';
import {
  BaseDesktopTool,
  extractReasonFromArgs,
  formatAppStreamLabel,
} from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, DEFAULT_PATHS, ERROR_MESSAGES } from '../../desktop/constants';
import type { DisplayInfo } from '../../desktop/types';
import {
  ScreenVisionPayload,
  ScreenVisionService,
} from '../../../../vision/screen-vision-service';

type WindowScreenshotCapture = Awaited<ReturnType<BaseDesktopTool['captureWindowScreenshot']>>;
type ScreenVisionAttachment = {
  indexPath: string;
  sessionAssetUri?: string;
  payload: ScreenVisionPayload;
} | null;

/** Structured result returned by p1_desktop_view */
interface AppViewResult {
  appName: string;
  appId: string;
  timestamp: string;
  windows: AppViewWindow[];
  /** All available windows for this app (use windowId to target specific windows) */
  availableWindows: { id: string; title: string }[];
  failedWindows: { windowId: number; title: string; reason: string }[];
  /** Accessibility tree for the frontmost window (if requested) */
  accessibilityTree?: any;
  /** Scripting capabilities and automation hints */
  scriptingInfo?: AppScriptingInfo;
}

interface AppViewWindow {
  windowId: string;
  title: string;
  isFrontmost: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  screenshotPath: string;
  screenshotUri: string;
  vision?: {
    indexPath: string;
    indexUri: string;
    status: string;
    elementCount: number;
  } | null;
}

export class DesktopViewTool extends BaseDesktopTool {
  private screenVisionService?: ScreenVisionService;
  private static readonly FRAME_VISION_CACHE_LIMIT = 32;
  private static frameVisionCache = new Map<string, ScreenVisionPayload>();

  get id(): string {
    return 'p1_desktop_view';
  }

  get name(): string {
    return 'p1_desktop_view';
  }

  get displayName(): string {
    return 'View Application';
  }

  get description(): string {
    return `Capture screenshots of macOS app windows and return structured JSON with window data, screenshot paths, accessibility tree, and scripting capabilities.

Returns:
- **Screenshots**: Visual captures of app windows
- **Accessibility tree**: UI element hierarchy (buttons, text fields, menus) for automation
- **Scripting info**: Available scripting languages (AppleScript, Python, VBA) with example code
- **Vision index**: Each capture writes an \`index.json\` next to the screenshot with OCR/detector hits. Use MCP shell tools (for example, open a terminal with \`p1_terminal_open_terminal\`, run commands via \`p1_terminal_type\`, and read output with \`p1_terminal_view_terminal\`) to inspect that file and pull the \`bbox\` center coordinates for the UI element you want to click (such as File -> Open Recent). Always rely on the JSON rather than estimating offsets.

Note: System-level dialogs (file pickers, permission prompts, system preferences) may not be captured by app tools. For these, use desktop tools (p1_desktop_view) which capture the entire screen.`;
  }

  get shortDescription(): string {
    return 'App screenshots, accessibility tree, and scripting info';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'View'];
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        appId: {
          type: 'string',
          description:
            'Bundle ID of the application to capture (e.g., "com.apple.reminders", "com.apple.mail"). Use \'desktop\' if you want to view the users desktop screen.',
        },
        windowId: {
          type: 'string',
          description:
            'Optional window ID to capture a specific window. If omitted, captures the frontmost/prioritized window. Use this when you need to target a specific window from a previous view result.',
        },
        format: {
          type: 'string',
          enum: ['webp', 'png', 'jpg'],
          description: 'Screenshot format (default: webp).',
          default: 'webp',
        },
      },
      required: ['appId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.appId || typeof args.appId !== 'string') {
      throw new Error('appId is required and must be a string');
    }
    if (args.windowId !== undefined && typeof args.windowId !== 'string') {
      throw new Error('windowId must be a string');
    }
    if (args.format && !['webp', 'png', 'jpg'].includes(args.format)) {
      throw new Error('format must be one of: webp, png, jpg');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const totalStart = performance.now();
    this.checkMacOS();
    this.validateArgs(args);

    if (!context?.agentId || !context?.sessionId) {
      return this.formatErrorResult(ERROR_MESSAGES.SESSION_CONTEXT_REQUIRED, {
        appId: args.appId,
      });
    }

    const appId: string = args.appId;
    const normalizedBundleId = appId.trim().toLowerCase();
    if (normalizedBundleId === 'desktop') {
      return this.executeDesktopView(args, context);
    }

    let appName: string | null = null;
    let streamErrorMarked = false;

    try {
      appName = await this.getAppNameFromBundleId(appId);
      const format: 'webp' | 'png' | 'jpg' = args.format || 'webp';
      const targetWindowIdStr: string | undefined = args.windowId;
      const targetWindowId: number | undefined = targetWindowIdStr
        ? parseInt(targetWindowIdStr, 10)
        : undefined;

      const windows = await this.desktopService.getWindows(appId);

      if (windows.length === 0) {
        return this.formatErrorResult(
          `No visible windows found for ${appName} (${appId}). Launch the app or open a window before retrying.`,
          { appId, appName }
        );
      }

      // Collect all available window IDs for the response
      const allWindowIds = windows.map(w => ({ id: String(w.id), title: w.title }));

      // If a specific windowId is requested, filter to just that window
      let prioritizedWindows: Array<{
        id: number;
        title: string;
        isFrontmost: boolean;
        bounds: any;
        ownerName?: string;
      }>;
      if (targetWindowId !== undefined && !isNaN(targetWindowId)) {
        const targetWindow = windows.find(w => w.id === targetWindowId);
        if (!targetWindow) {
          return this.formatErrorResult(
            `Window ${targetWindowId} not found for ${appName} (${appId}). Available windows: ${allWindowIds.map(w => `${w.id} (${w.title})`).join(', ')}`,
            { appId, appName, requestedWindowId: targetWindowIdStr, availableWindows: allWindowIds }
          );
        }
        prioritizedWindows = [targetWindow];
      } else {
        prioritizedWindows = this.prioritizeWindows(windows);
      }
      const sessionDirs =
        this.resolveSessionDirectories(context) ?? ensureDetachedSessionDirectories();

      const captures: Array<{
        windowId: number;
        title: string;
        isFrontmost: boolean;
        bounds: { x: number; y: number; width: number; height: number };
        screenshot: WindowScreenshotCapture;
        vision?: ScreenVisionAttachment;
      }> = [];
      const failures: Array<{ windowId: number; title: string; reason: string }> = [];

      // Capture only the top-priority window to keep latency low
      for (const [index, window] of prioritizedWindows.entries()) {
        const windowStart = performance.now();
        try {
          await this.prepareWindowForCapture({
            appId,
            appName,
            window,
          });
          let reusedVisionMetadata: Record<string, unknown> | undefined;
          let screenshot: WindowScreenshotCapture | null = null;

          const reusedCapture = await this.tryReuseLiveStreamWindowCapture({
            context,
            appId,
            appName,
            window,
            sessionDirs,
            recordLatest: index === 0,
          });

          if (reusedCapture) {
            screenshot = reusedCapture.capture;
            reusedVisionMetadata = reusedCapture.metadata;
          } else {
            // Augment the window object with appId for captureWindowScreenshot
            const windowWithBundleId = {
              ...window,
              appId,
              ownerName: window.ownerName ?? appName ?? appId,
            };
            screenshot = await this.captureWindowScreenshot(windowWithBundleId, context, {
              appName,
              appId,
              format,
              recordLatest: index === 0,
              sessionDirs,
            });
          }

          if (!screenshot) {
            throw new Error('Failed to obtain screenshot for window.');
          }

          const vision = await this.generateVisionIndex({
            screenshotPath: screenshot.screenshotPath,
            artifactPath: screenshot.artifactPath,
            metadata: {
              appId,
              windowId: screenshot.windowId,
              appName,
              ...(reusedVisionMetadata ?? {}),
            },
          });

          const normalizedWindowId =
            typeof screenshot.windowId === 'number' ? screenshot.windowId : window.id;

          captures.push({
            windowId: normalizedWindowId,
            title: screenshot.windowTitle,
            isFrontmost: screenshot.isFrontmost,
            bounds: screenshot.bounds,
            screenshot,
            vision: vision ?? undefined,
          });

          // Seed live stream frame - await to ensure stream exists before tool result
          if (screenshot.windowId) {
            const streamLabel = formatAppStreamLabel(appName, screenshot.windowTitle, appId);
            await this.captureAppFrameAfterAction(context, {
              appId,
              windowId: screenshot.windowId,
              appName: appName || appId || 'App',
              windowName: screenshot.windowTitle,
              label: streamLabel,
            });
          }

          break; // Only capture top window
        } catch (error: any) {
          console.warn(
            `⚠️ [DesktopView] Failed to capture window ${window.id} for ${appName}:`,
            error?.message || error
          );
          failures.push({
            windowId: window.id,
            title: window.title,
            reason: error?.message || String(error),
          });
        }
      }

      if (captures.length === 0) {
        await this.markAppStreamError(
          context,
          appId,
          appName,
          prioritizedWindows,
          'Screenshot capture failed. Ensure the window is visible and retry.'
        );
        streamErrorMarked = true;
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_CAPTURE_FAILED, {
          appId,
          appName,
          failures,
        });
      }

      // Fetch accessibility tree for the frontmost window (in parallel with scripting info)
      const frontmostCapture = captures[0];
      const [accessibilityResult, scriptingInfo] = await Promise.all([
        this.desktopService
          .getAccessibilityTree({
            appId,
            windowId: frontmostCapture.windowId,
            maxDepth: 4,
            includeAttributes: true,
          })
          .catch(err => {
            console.warn(`⚠️ [DesktopView] Failed to get accessibility tree:`, err?.message || err);
            return null;
          }),
        getFullAppScriptingInfo(appId).catch(err => {
          console.warn(`⚠️ [DesktopView] Failed to get scripting info:`, err?.message || err);
          return null;
        }),
      ]);

      // Build structured result
      const result: AppViewResult = {
        appName: appName || appId,
        appId,
        timestamp: new Date().toISOString(),
        windows: captures.map(capture => ({
          windowId: String(capture.windowId),
          title: capture.title,
          isFrontmost: capture.isFrontmost,
          bounds: capture.bounds,
          screenshotPath: capture.screenshot.screenshotPath,
          screenshotUri:
            capture.screenshot.screenshotSessionAssetUri ??
            this.toSessionAssetUri(capture.screenshot.screenshotPath) ??
            capture.screenshot.screenshotPath,
          vision: capture.vision
            ? {
                indexPath: capture.vision.indexPath,
                indexUri:
                  capture.vision.sessionAssetUri ??
                  this.toSessionAssetUri(capture.vision.indexPath) ??
                  capture.vision.indexPath,
                status: capture.vision.payload.analysisSummary.status,
                elementCount: capture.vision.payload.elements.length,
              }
            : null,
        })),
        // Include all available windows so agent knows what other windows exist
        availableWindows: allWindowIds,
        failedWindows: failures,
        accessibilityTree: accessibilityResult?.success ? accessibilityResult.tree : undefined,
        scriptingInfo: scriptingInfo || undefined,
      };

      // Annotate live streams
      await this.annotateLiveStreams(context, appId, captures, prioritizedWindows, result);

      const totalTime = performance.now() - totalStart;

      const toolReason = `View ${appName || appId}`;
      const appIcon = await getAppIconBase64(appId).catch(() => null);

      // Extract windowId from first captured window for stream matching (as string)
      const primaryWindowId = String(captures[0]?.windowId ?? prioritizedWindows[0]?.id ?? '');

      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        isError: false,
        _meta: {
          ...result,
          action: 'view_app',
          visualTarget: 'app',
          toolReason,
          appIcon: appIcon ?? undefined,
          // Include windowId at top level for stream matching
          windowId: primaryWindowId || undefined,
        },
      };
    } catch (error: any) {
      console.error('❌ [DesktopView] Error:', error);
      const fallbackAppName = appName ?? appId ?? 'Application';
      if (!streamErrorMarked) {
        await this.markAppStreamError(
          context,
          appId,
          fallbackAppName,
          [],
          error?.message || ERROR_MESSAGES.SCREENSHOT_FAILED
        );
      }
      return this.formatErrorResult(error?.message || ERROR_MESSAGES.SCREENSHOT_FAILED, {
        appId,
      });
    }
  }

  private async executeDesktopView(
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!context?.agentId || !context?.sessionId) {
      return this.formatErrorResult('Session context is required to capture desktop screens.');
    }

    const reason: string = extractReasonFromArgs(args, '');
    const toolReason = reason || 'View desktop';

    const reusedFrames = await this.collectLiveStreamFrames(context);
    const accessibilityTree = await this.fetchFrontmostAccessibilityTree().catch(() => null);
    if (reusedFrames.length > 0) {
      const lines: string[] = [];
      lines.push(
        `Reused ${reusedFrames.length} desktop stream frame${
          reusedFrames.length === 1 ? '' : 's'
        }:\n`
      );

      reusedFrames.forEach(frame => {
        const label = frame.label ?? `Display${frame.displayId ?? ''}`;
        lines.push(`**${label}**`);
        if (frame.bounds) {
          lines.push(
            `- Bounds: x:${frame.bounds.x}, y:${frame.bounds.y}, width:${frame.bounds.width}, height:${frame.bounds.height}`
          );
        }
        const screenshotRef =
          frame.sessionAssetUri ?? frame.screenshotPath ?? frame.localPath ?? 'Unavailable';
        lines.push(`- Screenshot: \`${screenshotRef}\``);
        lines.push('');
      });

      lines.push(
        'Screenshots are resized/compressed for context (target ≤50KB). Use the session asset paths for full fidelity.'
      );

      const captureTimestamp = new Date();
      const timestampIso = captureTimestamp.toISOString();
      const streamLabel = `Desktop ${timestampIso.substring(11, 19)}`;

      const metadata = {
        displays: reusedFrames.map(frame => ({
          displayId: frame.displayId,
          streamId: frame.streamId,
          bounds: frame.bounds,
          reusedFromLiveStream: true,
          screenshotPath: frame.screenshotPath ?? null,
        })),
        reusedFromLiveStream: true,
        timestamp: timestampIso,
        streamLabel,
        visualTarget: 'desktop',
        accessibilityTree,
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
      };

      const displayIds = reusedFrames
        .map(frame => frame.displayId)
        .filter((id): id is number => typeof id === 'number');

      const desktopLabel =
        displayIds.length === 1
          ? `Desktop #${displayIds[0]}`
          : displayIds.length > 1
            ? `Desktop ${displayIds.map(id => `#${id}`).join(', ')}`
            : 'Desktop';

      const baseResult = this.formatSuccessResult(lines.join('\n'), metadata, {
        action: 'view_desktop',
        visualTarget: 'desktop',
        toolReason,
        source: args?.initiatedBy === 'user' ? 'user' : 'automation',
        streamKind: 'desktop',
        desktopStreamMode: 'desktop',
        desktopStreamDisplayIds: displayIds.length > 0 ? displayIds : undefined,
        desktopStreamLabel: desktopLabel,
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
        reusedFromLiveStream: true,
      });

      const content: NonNullable<CallToolResult['content']> = Array.isArray(baseResult.content)
        ? [...baseResult.content]
        : [];

      const finalMeta: Record<string, unknown> = {
        ...(baseResult._meta ?? {}),
        action: 'view_desktop',
        visualTarget: 'desktop',
        toolReason,
        displayIds,
        displayId: displayIds[0],
        display: displayIds[0],
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
        accessibilityTree,
      };

      const finalResult = {
        ...baseResult,
        content,
        _meta: finalMeta,
      };

      if (context?.agentId && context?.sessionId && displayIds.length > 0) {
        try {
          const streamControllerService = container.resolve(LiveStreamControllerService);
          const desktopService = container.resolve<DesktopService>(DesktopService);

          for (const displayId of displayIds) {
            const streamId = deriveDesktopStreamId(context.sessionId, {
              displayId,
              metadata: finalResult._meta,
            });
            desktopService.touchStreamActivity(context.agentId, context.sessionId, streamId);
            await streamControllerService.annotateStreamAction({
              agentId: context.agentId,
              sessionId: context.sessionId,
              streamId,
              streamType: 'desktop',
              toolResult: finalResult,
            });
          }
        } catch (error: any) {
          console.warn(`⚠️ [DesktopView] Failed to annotate live stream:`, error?.message || error);
        }
      }

      return finalResult;
    }

    const format: 'webp' | 'png' | 'jpg' = args?.format || 'webp';
    const displays = await this.desktopService.getDisplays();

    if (!Array.isArray(displays) || displays.length === 0) {
      return this.formatErrorResult('No connected displays were detected.');
    }

    const captures = [] as Array<{
      displayId: string;
      primary: boolean;
      bounds: { x: number; y: number; width: number; height: number };
      screenshot: {
        filename: string;
        format: 'webp' | 'png' | 'jpg';
        screenshotPath: string;
        artifactPath?: string;
        screenshotSessionAssetUri?: string;
      };
      vision?: ScreenVisionAttachment;
    }>;

    for (const display of displays) {
      try {
        const capture = await this.captureDisplayScreenshot(display, context, {
          format,
          recordLatest: Boolean(display.primary),
        });
        const vision = await this.generateVisionIndex({
          screenshotPath: capture.screenshotPath,
          artifactPath: capture.artifactPath,
          metadata: {
            displayId: display.id,
            bounds: display.bounds,
          },
        });

        captures.push({
          displayId: display.id,
          primary: Boolean(display.primary),
          bounds: { ...display.bounds },
          screenshot: {
            filename: capture.filename,
            format: capture.format,
            screenshotPath: capture.screenshotPath,
            artifactPath: capture.artifactPath,
            screenshotSessionAssetUri: capture.screenshotSessionAssetUri,
          },
          vision: vision ?? undefined,
        });
      } catch (error: any) {
        return this.formatErrorResult(
          `Failed to capture display ${display.id}: ${error?.message || error}`,
          {
            displayId: display.id,
            bounds: display.bounds,
            format,
          }
        );
      }
    }

    const lines: string[] = [];
    lines.push(`Captured ${captures.length} display${captures.length === 1 ? '' : 's'}:\n`);

    for (const capture of captures) {
      const bounds = capture.bounds;
      const screenshotRef = capture.screenshot.screenshotPath ?? 'Unavailable';
      const label = capture.primary ? ' (Primary)' : '';
      lines.push(`**Display ${capture.displayId}${label}**`);
      lines.push(
        `- Bounds: x:${bounds.x}, y:${bounds.y}, width:${bounds.width}, height:${bounds.height}`
      );
      if (screenshotRef) {
        lines.push(`- Screenshot: \`${screenshotRef}\``);
        lines.push('  ℹ️ Screenshot stored under session assets for manual review if needed.');
      }
      lines.push('');
    }

    lines.push(
      'Screenshots are resized/compressed for context (target ≤50KB). Use the session asset paths for full fidelity.'
    );

    const displayIds = captures.map(capture => capture.displayId);
    const primaryDisplayId = displayIds.length === 1 ? displayIds[0] : undefined;
    const captureTimestamp = new Date();
    const timestampIso = captureTimestamp.toISOString();
    const streamLabel = `Desktop ${timestampIso.substring(11, 19)}`;

    const metadata = {
      displays: captures.map(capture => ({
        displayId: capture.displayId,
        primary: capture.primary,
        bounds: capture.bounds,
        screenshot: capture.screenshot,
        vision: capture.vision
          ? {
              indexPath: capture.vision.indexPath,
              indexUri:
                capture.vision.sessionAssetUri ??
                this.toSessionAssetUri(capture.vision.indexPath) ??
                capture.vision.indexPath,
              status: capture.vision.payload.analysisSummary.status,
              elementCount: capture.vision.payload.elements.length,
            }
          : null,
      })),
      format,
      timestamp: timestampIso,
      streamLabel,
      visualTarget: 'desktop',
      accessibilityTree,
      appId: 'desktop',
      desktopAppleBundleId: 'desktop',
      ...(primaryDisplayId !== undefined
        ? { displayId: primaryDisplayId, screenId: primaryDisplayId }
        : {}),
    };

    const baseResult = this.formatSuccessResult(lines.join('\n'), metadata, {
      action: 'view_desktop',
      visualTarget: 'desktop',
      toolReason,
      source: args?.initiatedBy === 'user' ? 'user' : 'automation',
      streamKind: 'desktop',
      desktopStreamMode: 'desktop',
      desktopStreamDisplayIds: displayIds,
      desktopStreamLabel:
        displayIds.length === 1
          ? `Desktop #${displayIds[0]}`
          : `Desktop ${displayIds.map(id => `#${id}`).join(', ')}`,
      appId: 'desktop',
      desktopAppleBundleId: 'desktop',
    });

    const content: NonNullable<CallToolResult['content']> = Array.isArray(baseResult.content)
      ? [...baseResult.content]
      : [];

    const finalMeta: Record<string, unknown> = {
      ...(baseResult._meta ?? {}),
      action: 'view_desktop',
      visualTarget: 'desktop',
      toolReason,
      displayIds,
      appId: 'desktop',
      desktopAppleBundleId: 'desktop',
      accessibilityTree,
    };
    if (primaryDisplayId !== undefined) {
      finalMeta.displayId = primaryDisplayId;
      finalMeta.screenId = primaryDisplayId;
    }

    const finalResult = {
      ...baseResult,
      content,
      _meta: finalMeta,
    };

    if (context?.agentId && context?.sessionId && displayIds.length > 0) {
      try {
        const streamControllerService = container.resolve(LiveStreamControllerService);

        for (const displayId of displayIds) {
          const streamId = deriveDesktopStreamId(context.sessionId, {
            displayId,
            metadata: finalResult._meta,
          });
          await streamControllerService.annotateStreamAction({
            agentId: context.agentId,
            sessionId: context.sessionId,
            streamId,
            streamType: 'desktop',
            toolResult: finalResult,
          });
        }
      } catch (error: any) {
        console.warn(`⚠️ [DesktopView] Failed to annotate live stream:`, error?.message || error);
      }
    }

    return finalResult;
  }

  private async tryReuseLiveStreamWindowCapture(params: {
    context?: ToolExecutionContext;
    appId: string;
    appName?: string | null;
    window: {
      id: number;
      title: string;
      isFrontmost: boolean;
      bounds: { x: number; y: number; width: number; height: number };
    };
    sessionDirs: SessionDirectoryInfo;
    recordLatest: boolean;
  }): Promise<{ capture: WindowScreenshotCapture; metadata: Record<string, unknown> } | null> {
    const { context, appId, appName, window, sessionDirs, recordLatest } = params;
    if (!context?.agentId || !context?.sessionId) {
      return null;
    }

    try {
      const streamControllerService = container.resolve(LiveStreamControllerService);
      const derivedStreamId = deriveDesktopStreamId(context.sessionId, {
        appId,
        windowId: window.id,
      });
      const { frame, stream } = await streamControllerService.getLatestVisualFrameForIdentity({
        agentId: context.agentId,
        sessionId: context.sessionId,
        streamId: derivedStreamId,
        appId,
        windowId: window.id,
        windowName: window.title,
        streamType: 'app',
      });

      if (!frame?.path) {
        return null;
      }

      const localPath = this.resolveLocalPathFromUri(frame.path);
      if (!localPath) {
        return null;
      }

      try {
        await fs.promises.access(localPath, fs.constants.R_OK);
      } catch {
        return null;
      }

      const extension = path.extname(localPath).replace('.', '').toLowerCase();
      const normalizedFormat: 'webp' | 'png' | 'jpg' =
        extension === 'png'
          ? 'png'
          : extension === 'jpg' || extension === 'jpeg'
            ? 'jpg'
            : 'webp';

      const bundleSegment = this.sanitizePathSegment(appId || 'app') || 'app';
      const windowSegment =
        this.sanitizePathSegment(`window-${window.id || 'unknown'}`) || 'window';
      const timestampSegment = this.generateTimestampedFolderName('capture');
      const assetSegments = ['apps', bundleSegment, windowSegment, timestampSegment];
      const filename = this.generateTimestampedFilename(
        DEFAULT_PATHS.SCREENSHOT_PREFIX,
        normalizedFormat
      );

      const persistedPath = await this.persistScreenshotAsset(
        localPath,
        filename,
        context,
        {
          appName: appName ?? stream?.appName ?? appId,
          appId,
          appBundleId: appId,
          windowTitle: window.title ?? stream?.windowName ?? appId,
        },
        sessionDirs,
        assetSegments
      );

      if (!persistedPath) {
        return null;
      }

      if (recordLatest) {
        const dimensions = await this.getImageDimensions(persistedPath);
        await this.recordLatestScreenshotMetadata(context, {
          appName: appName ?? stream?.appName ?? appId,
          appId,
          appBundleId: appId,
          windowTitle: window.title ?? stream?.windowName ?? appId,
          screenshotPath: persistedPath,
          timestamp: new Date().toISOString(),
          imageWidth: dimensions?.width,
          imageHeight: dimensions?.height,
        });
      }

      const normalizedBounds =
        window.bounds && typeof window.bounds === 'object'
          ? {
              x: typeof window.bounds.x === 'number' ? window.bounds.x : 0,
              y: typeof window.bounds.y === 'number' ? window.bounds.y : 0,
              width: typeof window.bounds.width === 'number' ? window.bounds.width : 0,
              height: typeof window.bounds.height === 'number' ? window.bounds.height : 0,
            }
          : { x: 0, y: 0, width: 0, height: 0 };
      const artifactPath = path.join(sessionDirs.sessionPath, ...assetSegments);
      const capture: WindowScreenshotCapture = {
        outputPath: persistedPath,
        filename,
        format: normalizedFormat,
        windowTitle: window.title ?? stream?.windowName ?? appId,
        appName: appName ?? stream?.appName ?? appId,
        appId,
        windowId: window.id,
        bounds: normalizedBounds,
        isFrontmost: Boolean(window.isFrontmost),
        screenshotPath: persistedPath,
        artifactPath,
        screenshotSessionAssetUri: this.toSessionAssetUri(persistedPath),
      };

      const metadata: Record<string, unknown> = {
        reusedFromLiveStream: true,
        sourceFrameUri: frame.path,
        sourceStreamId: stream?.streamId ?? derivedStreamId,
        sourceTimestamp: frame.timestamp ?? stream?.updatedAt ?? null,
      };

      console.log(
        `[DesktopView] Reused live stream screenshot for ${appId} window ${window.id} (${window.title || 'Untitled'})`
      );

      return { capture, metadata };
    } catch (error) {
      console.warn('⚠️ [DesktopView] Failed to reuse live stream capture:', error);
      return null;
    }
  }

  private async collectLiveStreamFrames(context?: ToolExecutionContext): Promise<
    Array<{
      streamId: string;
      displayId: number | null;
      label: string | null;
      localPath?: string;
      sessionAssetUri?: string;
      screenshotPath?: string;
      bounds?: { x: number; y: number; width: number; height: number } | null;
      metadata?: Record<string, unknown> | null;
    }>
  > {
    if (!context?.agentId || !context?.sessionId) {
      return [];
    }

    const agentId = context.agentId;
    const sessionId = context.sessionId;

    try {
      const liveStreamStateService =
        container.resolve<StreamStateRepository>(StreamStateRepository);
      const streamControllerService = container.resolve(LiveStreamControllerService);
      const state = liveStreamStateService.loadState(context.agentId, context.sessionId);
      const entries = Object.entries(state ?? {});

      const normalizeDisplayId = (candidate: unknown, fallbackStreamId?: string): number | null => {
        if (typeof candidate === 'number' && Number.isFinite(candidate)) {
          return candidate;
        }
        if (typeof candidate === 'string') {
          const numeric = Number.parseInt(candidate.replace(/[^0-9]/g, ''), 10);
          if (Number.isFinite(numeric)) {
            return numeric;
          }
        }
        if (fallbackStreamId) {
          const match = fallbackStreamId.match(/display(\d+)/i);
          if (match) {
            const numeric = Number.parseInt(match[1], 10);
            if (Number.isFinite(numeric)) {
              return numeric;
            }
          }
        }
        return null;
      };

      const frames = await Promise.all(
        entries.map(async ([streamId, rawEntry]) => {
          const entry = rawEntry as Record<string, any>;
          if (!entry || (entry.appId !== 'desktop' && entry.streamType !== 'desktop')) {
            return null;
          }

          const {
            frame,
            stream,
            streamId: resolvedStreamId,
          } = await streamControllerService.getLatestVisualFrameForIdentity({
            agentId,
            sessionId,
            appId: typeof entry.appId === 'string' ? entry.appId : 'desktop',
            windowId: entry.windowId ?? undefined,
            windowName: entry.windowName ?? undefined,
            streamId,
            streamType: entry.streamType ?? 'desktop',
          });

          if (!frame?.path) {
            return null;
          }

          const localPath = this.resolveLocalPathFromUri(frame.path);
          if (!localPath) {
            return null;
          }

          const displayId = normalizeDisplayId(
            stream?.windowId ?? entry.windowId,
            resolvedStreamId ?? streamId
          );

          const resolvedLabel: string | null =
            typeof stream?.windowName === 'string'
              ? stream.windowName
              : typeof entry.windowName === 'string'
                ? entry.windowName
                : displayId !== null
                  ? `Display ${displayId}`
                  : null;

          const normalizedBounds =
            frame.displayBounds && typeof frame.displayBounds.width === 'number'
              ? {
                  x: typeof frame.displayBounds.x === 'number' ? frame.displayBounds.x : 0,
                  y: typeof frame.displayBounds.y === 'number' ? frame.displayBounds.y : 0,
                  width: frame.displayBounds.width,
                  height: frame.displayBounds.height,
                }
              : null;

          const metadataRecord: Record<string, unknown> | null =
            stream && typeof stream === 'object'
              ? (stream as unknown as Record<string, unknown>)
              : entry && typeof entry === 'object'
                ? (entry as Record<string, unknown>)
                : null;

          return {
            streamId: resolvedStreamId ?? streamId,
            displayId,
            label: resolvedLabel,
            localPath,
            sessionAssetUri: frame.path,
            screenshotPath: undefined,
            bounds: normalizedBounds,
            metadata: metadataRecord ?? undefined,
          };
        })
      );

      const filteredFrames = frames.filter(
        (frame): frame is NonNullable<typeof frame> => frame !== null
      );

      filteredFrames.sort((a, b) => {
        const aDisplay = typeof a.displayId === 'number' ? a.displayId : Number.MAX_SAFE_INTEGER;
        const bDisplay = typeof b.displayId === 'number' ? b.displayId : Number.MAX_SAFE_INTEGER;
        if (aDisplay !== bDisplay) {
          return aDisplay - bDisplay;
        }
        return a.streamId.localeCompare(b.streamId);
      });

      return filteredFrames;
    } catch (error) {
      console.warn('⚠️ [DesktopView] Failed to reuse live stream frames:', error);
      return [];
    }
  }

  private async fetchFrontmostAccessibilityTree(): Promise<Record<string, unknown> | null> {
    try {
      const windows = await this.desktopService.getWindows();
      if (!Array.isArray(windows) || windows.length === 0) {
        return null;
      }
      const frontmost = windows.find(win => win.isFrontmost) ?? windows[0];
      if (!frontmost?.appId || !frontmost?.id) {
        return null;
      }
      const windowId =
        typeof frontmost.id === 'number'
          ? frontmost.id
          : typeof frontmost.numericId === 'number'
            ? frontmost.numericId
            : null;
      if (windowId === null) {
        return null;
      }
      const treeResult = await this.desktopService.getAccessibilityTree({
        appId: frontmost.appId,
        windowId,
        maxDepth: 3,
        includeAttributes: true,
      });
      if (treeResult?.success) {
        return treeResult.tree
          ? (JSON.parse(JSON.stringify(treeResult.tree)) as Record<string, unknown>)
          : null;
      }
      return null;
    } catch (error) {
      console.warn('⚠️ [DesktopView] Failed to fetch accessibility tree:', error);
      return null;
    }
  }

  private prioritizeWindows(
    windows: Array<{
      id: number;
      title: string;
      isFrontmost: boolean;
      bounds: any;
      ownerName?: string;
    }>
  ) {
    const uniquenessMap = new Map<number, (typeof windows)[0]>();
    const normalized: typeof windows = [];

    for (const window of windows) {
      const key = Number.isFinite(window.id) ? window.id : normalized.length;
      if (!uniquenessMap.has(key)) {
        uniquenessMap.set(key, window);
        normalized.push(window);
      }
    }

    normalized.sort((a, b) => {
      if (a.isFrontmost && !b.isFrontmost) return -1;
      if (!a.isFrontmost && b.isFrontmost) return 1;
      const areaA = (a.bounds?.width ?? 0) * (a.bounds?.height ?? 0);
      const areaB = (b.bounds?.width ?? 0) * (b.bounds?.height ?? 0);
      if (areaA !== areaB) return areaB - areaA;
      return (a.title ?? '').localeCompare(b.title ?? '');
    });

    return normalized;
  }

  private async prepareWindowForCapture({
    appId,
    appName,
    window,
  }: {
    appId: string;
    appName?: string | null;
    window: { id: number; ownerName?: string; bounds?: { x: number; y: number; width: number; height: number } };
  }): Promise<void> {
    if (!window || typeof window.id !== 'number') {
      return;
    }

    try {
      await this.desktopService.focusWindow(
        appId,
        window.id,
        window.ownerName || appName || appId
      );
    } catch (error: any) {
      console.warn(
        `⚠️ [DesktopView] Failed to focus window ${window.id} for ${appId}:`,
        error?.message || error
      );
    }

    await this.alignWindowForCapture(appId, window);

    // Allow the OS a brief moment to settle after focus/resize before capture
    await new Promise(resolve => setTimeout(resolve, 120));
  }

  private resolveCaptureDisplay(displays: DisplayInfo[]): DisplayInfo | null {
    if (!Array.isArray(displays) || displays.length === 0) {
      return null;
    }
    const primary = displays.find(display => display.primary);
    if (primary) {
      return primary;
    }
    return displays.reduce<DisplayInfo>((current, candidate) => {
      const currentX = current.bounds?.x ?? Number.MAX_SAFE_INTEGER;
      const candidateX = candidate.bounds?.x ?? Number.MAX_SAFE_INTEGER;
      return candidateX < currentX ? candidate : current;
    }, displays[0]);
  }

  private async alignWindowForCapture(
    appId: string,
    window: { id: number; bounds?: { x: number; y: number; width: number; height: number } }
  ): Promise<void> {
    if (process.env.AGLIT_DISABLE_VIEW_TOOL_ALIGNMENT === 'true') {
      return;
    }

    const bounds = window.bounds;
    if (
      !bounds ||
      typeof bounds.x !== 'number' ||
      typeof bounds.y !== 'number' ||
      typeof bounds.width !== 'number' ||
      typeof bounds.height !== 'number'
    ) {
      return;
    }

    try {
      const displays = await this.desktopService.getDisplays();
      if (!Array.isArray(displays) || displays.length === 0) {
        return;
      }
      const anchorDisplay = this.resolveCaptureDisplay(displays);
      if (!anchorDisplay || !anchorDisplay.bounds) {
        return;
      }
      const marginX = 24;
      const marginY = 60;
      const maxWidth = Math.max(320, anchorDisplay.bounds.width - marginX * 2);
      const maxHeight = Math.max(240, anchorDisplay.bounds.height - marginY - 40);
      const desiredBounds = {
        x: anchorDisplay.bounds.x + marginX,
        y: anchorDisplay.bounds.y + marginY,
        width: Math.min(bounds.width, maxWidth),
        height: Math.min(bounds.height, maxHeight),
      };
      const deltaX = Math.abs(bounds.x - desiredBounds.x);
      const deltaY = Math.abs(bounds.y - desiredBounds.y);
      if (deltaX < 6 && deltaY < 6) {
        return;
      }

      await this.desktopService.setWindowBounds(window.id, appId, desiredBounds, true);
      window.bounds = {
        ...window.bounds,
        ...desiredBounds,
      };
    } catch (error: any) {
      console.warn(
        `⚠️ [DesktopView] Could not align window ${window.id} for capture:`,
        error?.message || error
      );
    }
  }

  private async annotateLiveStreams(
    context: ToolExecutionContext,
    appId: string,
    captures: Array<{ windowId: number; title: string; screenshot: WindowScreenshotCapture }>,
    prioritizedWindows: Array<{ id: number; title: string }>,
    result: AppViewResult
  ): Promise<void> {
    if (!context?.agentId || !context?.sessionId) return;

    try {
      const { LiveStreamControllerService } = await import(
        '../../../../live-stream/live-stream-controller-service'
      );
      const streamControllerService = container.resolve(LiveStreamControllerService);
      const windowsToAnnotate = captures.length > 0 ? captures : prioritizedWindows;

      for (const window of windowsToAnnotate) {
        const windowId = 'windowId' in window ? window.windowId : window.id;
        if (!windowId) continue;

        const appStreamId = deriveDesktopStreamId(context.sessionId, {
          appId,
          windowId,
        });

        await streamControllerService.annotateStreamAction({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId: appStreamId,
          streamType: 'app',
          toolResult: {
            _meta: { ...result, windowTitle: window.title },
          },
        });
      }
    } catch (error: any) {
      console.warn(`⚠️ [DesktopView] Failed to annotate live stream:`, error?.message || error);
    }
  }

  private async markAppStreamError(
    context: ToolExecutionContext | undefined,
    appId: string,
    appName: string,
    windows: Array<{ id: string | number; title?: string }>,
    message: string
  ): Promise<void> {
    if (!context?.agentId || !context?.sessionId) return;

    try {
      const liveStreamStateService =
        container.resolve<StreamStateRepository>(StreamStateRepository);
      if (windows.length === 0) return;

      for (const window of windows) {
        const windowId = String(window.id);
        const streamId = deriveDesktopStreamId(context.sessionId, {
          metadata: { desktopAppleBundleId: appId, windowId },
        });

        const now = Date.now();

        // Create error annotation
        const errorAnnotation = {
          type: 'error' as const,
          message,
          timestamp: now,
          metadata: { desktopAppleBundleId: appId, windowId },
        };

        const state = liveStreamStateService.loadState(context.agentId, context.sessionId);
        const existingSnapshot = state?.[streamId] ?? null;
        const existingAnnotations = Array.isArray(existingSnapshot?.annotations)
          ? existingSnapshot.annotations
          : [];

        liveStreamStateService.persistLiveStreamSnapshot(
          context.agentId,
          context.sessionId,
          streamId,
          {
            streamId,
            sessionId: context.sessionId,
            agentId: context.agentId,
            appId: appId,
            appName: appName || 'App',
            windowId: windowId,
            windowName: window.title || appName || 'Window',
            timestamp: now,
            status: 'error',
            updatedAt: now,
            annotations: [...existingAnnotations, errorAnnotation],
          }
        );
      }
    } catch (error) {
      console.warn('⚠️ [DesktopView] Failed to mark app stream error:', error);
    }
  }

  private getVisionService(): ScreenVisionService | null {
    if (this.screenVisionService) {
      return this.screenVisionService;
    }
    try {
      this.screenVisionService = container.resolve(ScreenVisionService);
      return this.screenVisionService;
    } catch (error) {
      console.warn('⚠️ [DesktopView] ScreenVisionService unavailable:', error);
      return null;
    }
  }

  private async generateVisionIndex(
    params: {
      screenshotPath: string;
      artifactPath: string;
      metadata?: Record<string, unknown>;
    },
    options?: { defer?: boolean }
  ): Promise<ScreenVisionAttachment> {
    const service = this.getVisionService();
    if (!service || !params.screenshotPath || !params.artifactPath) {
      return null;
    }

    const frameCacheKey =
      typeof params.metadata?.sourceFrameUri === 'string'
        ? params.metadata.sourceFrameUri
        : undefined;

    if (frameCacheKey) {
      const cachedPayload =
        DesktopViewTool.getVisionPayloadFromFrameCache(frameCacheKey);
      if (cachedPayload) {
        const merged = this.mergeVisionMetadata(
          { ...cachedPayload, imagePath: params.screenshotPath },
          params.metadata
        );
        const cachedIndexPath = path.join(params.artifactPath, 'index.json');
        await fs.promises.writeFile(cachedIndexPath, JSON.stringify(merged, null, 2), 'utf8');
        return {
          indexPath: cachedIndexPath,
          sessionAssetUri: this.toSessionAssetUri(cachedIndexPath),
          payload: merged,
        };
      }
    }

    const analyze = async (): Promise<ScreenVisionAttachment> => {
      try {
        const result = await service.analyzeScreenshot({
          imagePath: params.screenshotPath,
          outputDir: params.artifactPath,
          metadata: params.metadata,
        });
        if (!result) {
          return null;
        }
        if (frameCacheKey) {
          DesktopViewTool.storeVisionPayloadInFrameCache(
            frameCacheKey,
            result.payload
          );
        }
        return {
          indexPath: result.indexPath,
          sessionAssetUri: this.toSessionAssetUri(result.indexPath),
          payload: result.payload,
        };
      } catch (error) {
        console.warn('⚠️ [DesktopView] Vision analysis failed:', error);
        return null;
      }
    };

    if (!options?.defer) {
      return await analyze();
    }

    const placeholderPayload: ScreenVisionPayload = {
      version: 1,
      generatedAt: new Date().toISOString(),
      imagePath: params.screenshotPath,
      imageSize: { width: 0, height: 0 },
      elements: [],
      analysisSummary: {
        status: 'pending',
        notes: ['Vision analysis running in the background. Refresh index.json for updates.'],
      },
      metadata: params.metadata,
    };
    const placeholderPath = path.join(params.artifactPath, 'index.json');
    try {
      await fs.promises.writeFile(
        placeholderPath,
        JSON.stringify(placeholderPayload, null, 2),
        'utf8'
      );
    } catch (error) {
      console.warn(
        '⚠️ [DesktopView] Failed to write deferred vision placeholder, falling back to synchronous analysis:',
        error
      );
      return await analyze();
    }

    void analyze().catch(error => {
      console.warn('⚠️ [DesktopView] Deferred vision analysis failed:', error);
    });

    return {
      indexPath: placeholderPath,
      sessionAssetUri: this.toSessionAssetUri(placeholderPath),
      payload: placeholderPayload,
    };
  }

  private mergeVisionMetadata(
    payload: ScreenVisionPayload,
    metadata?: Record<string, unknown>
  ): ScreenVisionPayload {
    if (!metadata || Object.keys(metadata).length === 0) {
      return payload;
    }
    return {
      ...payload,
      metadata: {
        ...(payload.metadata ?? {}),
        ...metadata,
      },
    };
  }

  private static cloneVisionPayload(payload: ScreenVisionPayload): ScreenVisionPayload {
    return JSON.parse(JSON.stringify(payload));
  }

  private static getVisionPayloadFromFrameCache(
    frameUri: string
  ): ScreenVisionPayload | null {
    const cached = this.frameVisionCache.get(frameUri);
    if (!cached) {
      return null;
    }
    return this.cloneVisionPayload(cached);
  }

  private static storeVisionPayloadInFrameCache(
    frameUri: string,
    payload: ScreenVisionPayload
  ): void {
    const normalized = this.cloneVisionPayload(payload);
    if (normalized.metadata) {
      normalized.metadata = undefined;
    }
    if (this.frameVisionCache.size >= this.FRAME_VISION_CACHE_LIMIT) {
      const oldestKey = this.frameVisionCache.keys().next().value;
      if (oldestKey) {
        this.frameVisionCache.delete(oldestKey);
      }
    }
    this.frameVisionCache.set(frameUri, normalized);
  }
}

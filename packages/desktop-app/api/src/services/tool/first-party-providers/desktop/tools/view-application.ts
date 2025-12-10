import { CallToolResult } from '@aglit-ai/types';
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
import { ensureDetachedSessionDirectories } from '../../../utils/session-desktop-artifacts';
import {
  BaseDesktopTool,
  extractReasonFromArgs,
  formatAppStreamLabel,
} from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';

type WindowScreenshotCapture = Awaited<ReturnType<BaseDesktopTool['captureWindowScreenshot']>>;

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
}

export class DesktopViewTool extends BaseDesktopTool {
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
      if (targetWindowId === undefined && prioritizedWindows.length > 0) {
        await this.ensureAppWindowStreams(context, appId, prioritizedWindows, appName);
      }

      const sessionDirs =
        this.resolveSessionDirectories(context) ?? ensureDetachedSessionDirectories();

      const captures: Array<{
        windowId: number;
        title: string;
        isFrontmost: boolean;
        bounds: { x: number; y: number; width: number; height: number };
        screenshot: WindowScreenshotCapture;
      }> = [];
      const failures: Array<{ windowId: number; title: string; reason: string }> = [];

      // Capture only the top-priority window to keep latency low
      for (const [index, window] of prioritizedWindows.entries()) {
        const windowStart = performance.now();
        try {
          // Augment the window object with appId for captureWindowScreenshot
          const windowWithBundleId = {
            ...window,
            appId,
            ownerName: window.ownerName ?? appName ?? appId,
          };
          const screenshot = await this.captureWindowScreenshot(windowWithBundleId, context, {
            appName,
            appId,
            format,
            recordLatest: index === 0,
            sessionDirs,
            dimensions: { width: 1280 },
          });

          const normalizedWindowId =
            typeof screenshot.windowId === 'number' ? screenshot.windowId : window.id;

          captures.push({
            windowId: normalizedWindowId,
            title: screenshot.windowTitle,
            isFrontmost: screenshot.isFrontmost,
            bounds: screenshot.bounds,
            screenshot,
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
        })),
        // Include all available windows so agent knows what other windows exist
        availableWindows: allWindowIds,
        failedWindows: failures,
        accessibilityTree: accessibilityResult?.success ? accessibilityResult.tree : undefined,
        scriptingInfo: scriptingInfo || undefined,
      };

      // Annotate live streams
      await this.annotateLiveStreams(
        context,
        appId,
        captures,
        prioritizedWindows,
        result,
        targetWindowId === undefined
      );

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
    }>;

    for (const display of displays) {
      try {
        const capture = await this.captureDisplayScreenshot(display, context, {
          format,
          recordLatest: Boolean(display.primary),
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

  private async annotateLiveStreams(
    context: ToolExecutionContext,
    appId: string,
    captures: Array<{ windowId: number; title: string; screenshot: WindowScreenshotCapture }>,
    prioritizedWindows: Array<{ id: number; title: string }>,
    result: AppViewResult,
    annotateAllWindows: boolean
  ): Promise<void> {
    if (!context?.agentId || !context?.sessionId) return;

    try {
      const { LiveStreamControllerService } = await import(
        '../../../../live-stream/live-stream-controller-service'
      );
      const streamControllerService = container.resolve(LiveStreamControllerService);
      const windowsToAnnotate = new Map<string, string>();

      const addWindow = (windowId: unknown, title: string | undefined) => {
        if (windowId === null || windowId === undefined) {
          return;
        }
        let normalized: string | null = null;
        if (typeof windowId === 'number' && Number.isFinite(windowId)) {
          normalized = String(Math.trunc(windowId));
        } else if (typeof windowId === 'string' && windowId.trim().length > 0) {
          normalized = windowId.trim();
        }
        if (!normalized || windowsToAnnotate.has(normalized)) {
          return;
        }
        const label = title && title.trim().length > 0 ? title : `Window ${normalized}`;
        windowsToAnnotate.set(normalized, label);
      };

      for (const window of captures) {
        addWindow(window.windowId, window.title);
      }

      if (annotateAllWindows || windowsToAnnotate.size === 0) {
        for (const window of prioritizedWindows) {
          addWindow(window.id, window.title);
        }
      }

      for (const [windowId, title] of windowsToAnnotate) {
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
            _meta: { ...result, windowTitle: title },
          },
        });
      }
    } catch (error: any) {
      console.warn(`⚠️ [DesktopView] Failed to annotate live stream:`, error?.message || error);
    }
  }

  private async ensureAppWindowStreams(
    context: ToolExecutionContext | undefined,
    appId: string,
    windows: Array<{ id: number; title: string; ownerName?: string }>,
    appName?: string | null
  ): Promise<void> {
    if (!context?.agentId || !context?.sessionId) {
      return;
    }

    const seen = new Set<string>();
    for (const window of windows) {
      if (typeof window.id !== 'number' || !Number.isFinite(window.id)) {
        continue;
      }
      const normalizedId = Math.trunc(window.id);
      const key = normalizedId.toString();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);

      try {
        const streamId = deriveDesktopStreamId(context.sessionId, {
          appId,
          windowId: normalizedId,
        });
        const label = formatAppStreamLabel(appName, window.title, appId);
        await this.desktopService.ensureDesktopStreamStarted({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId,
          label,
          streamType: 'app',
          captureTarget: {
            type: 'app',
            appId,
            windowId: normalizedId,
            appName: appName ?? appId,
            windowName: window.title,
          },
        });
      } catch (error: any) {
        console.warn(
          `⚠️ [DesktopView] Failed to ensure stream for window ${window.id}:`,
          error?.message || error
        );
      }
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
}

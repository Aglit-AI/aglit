import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { deriveDesktopStreamId } from '../../../../provider/support/tool-event-service';
import { getAppIconBase64 } from '../../../../core/window';
import {
  getFullAppScriptingInfo,
  formatScriptingInfoForDisplay,
  AppScriptingInfo,
} from '../../../../core/app-scripting-registry';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { ensureDetachedSessionDirectories } from '../../../utils/session-desktop-artifacts';
import { BaseDesktopTool, formatAppStreamLabel } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';

type WindowScreenshotCapture = Awaited<ReturnType<BaseDesktopTool['captureWindowScreenshot']>>;

/** Structured result returned by p1_desktop_view */
interface AppViewResult {
  appName: string;
  bundleId: string;
  timestamp: string;
  windows: AppViewWindow[];
  failedWindows: { windowId: number; title: string; reason: string }[];
  /** Accessibility tree for the frontmost window (if requested) */
  accessibilityTree?: any;
  /** Scripting capabilities and automation hints */
  scriptingInfo?: AppScriptingInfo;
}

interface AppViewWindow {
  windowId: number;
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
    return 'app';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        bundleId: {
          type: 'string',
          description:
            'Bundle ID of the application to capture (e.g., "com.apple.reminders", "com.apple.mail").',
        },
        format: {
          type: 'string',
          enum: ['webp', 'png', 'jpg'],
          description: 'Screenshot format (default: webp).',
          default: 'webp',
        },
      },
      required: ['bundleId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string');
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
        bundleId: args.bundleId,
      });
    }

    const bundleId: string = args.bundleId;

    let appName: string | null = null;
    let streamErrorMarked = false;

    try {
      appName = await this.getAppNameFromBundleId(bundleId);
      const format: 'webp' | 'png' | 'jpg' = args.format || 'webp';

      const windowEnumStart = performance.now();
      const windows = await this.desktopService.getWindows(bundleId);
      const windowEnumTime = performance.now() - windowEnumStart;
      console.log(`[Perf] Window enumeration took ${windowEnumTime.toFixed(2)}ms for ${bundleId}`);

      if (windows.length === 0) {
        return this.formatErrorResult(
          `No visible windows found for ${appName} (${bundleId}). Launch the app or open a window before retrying.`,
          { bundleId, appName }
        );
      }

      const prioritizedWindows = this.prioritizeWindows(windows);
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
          const numericWindowId = Number(window.id);
          const isFrontmost = window.isFrontmost === true;
          const shouldAttemptFocus =
            Number.isFinite(numericWindowId) &&
            (!isFrontmost || process.env.AGLIT_APP_VIEW_ALWAYS_FOCUS === '1');

          if (shouldAttemptFocus) {
            try {
              const focusStart = performance.now();
              await this.desktopService.focusWindow(
                bundleId,
                numericWindowId,
                window.ownerName || appName
              );
              console.log(
                `[Perf] Window focus took ${(performance.now() - focusStart).toFixed(2)}ms for window ${window.id}`
              );
            } catch (focusError) {
              console.warn(
                `⚠️ [DesktopView] focusWindow failed for ${appName} (${bundleId}), window ${window.id}:`,
                focusError
              );
            }
          }

          const screenshotStart = performance.now();
          // Augment the window object with bundleId for captureWindowScreenshot
          const windowWithBundleId = {
            ...window,
            bundleId,
            ownerName: window.ownerName ?? appName ?? bundleId,
          };
          const screenshot = await this.captureWindowScreenshot(windowWithBundleId, context, {
            appName,
            bundleId,
            format,
            recordLatest: index === 0,
            sessionDirs,
            allowFocus: true,
            dimensions: { width: 1280 },
          });
          console.log(
            `[Perf] Screenshot capture took ${(performance.now() - screenshotStart).toFixed(2)}ms for window ${window.id}`
          );

          captures.push({
            windowId: screenshot.windowId,
            title: screenshot.windowTitle,
            isFrontmost: screenshot.isFrontmost,
            bounds: screenshot.bounds,
            screenshot,
          });

          // Seed live stream frame
          if (screenshot.windowId) {
            const streamLabel = formatAppStreamLabel(appName, screenshot.windowTitle, bundleId);
            void this.captureAppFrameAfterAction(context, {
              bundleId,
              windowId: screenshot.windowId,
              appName: appName || bundleId || 'App',
              windowName: screenshot.windowTitle,
              label: streamLabel,
            });
          }

          console.log(
            `[Perf] Total window ${window.id} processing took ${(performance.now() - windowStart).toFixed(2)}ms`
          );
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
          bundleId,
          appName,
          prioritizedWindows,
          'Screenshot capture failed. Ensure the window is visible and retry.'
        );
        streamErrorMarked = true;
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_CAPTURE_FAILED, {
          bundleId,
          appName,
          failures,
        });
      }

      // Fetch accessibility tree for the frontmost window (in parallel with scripting info)
      const frontmostCapture = captures[0];
      const [accessibilityResult, scriptingInfo] = await Promise.all([
        this.desktopService
          .getAccessibilityTree({
            bundleId,
            windowId: frontmostCapture.windowId,
            maxDepth: 4,
            includeAttributes: true,
          })
          .catch(err => {
            console.warn(`⚠️ [DesktopView] Failed to get accessibility tree:`, err?.message || err);
            return null;
          }),
        getFullAppScriptingInfo(bundleId).catch(err => {
          console.warn(`⚠️ [DesktopView] Failed to get scripting info:`, err?.message || err);
          return null;
        }),
      ]);

      // Build structured result
      const result: AppViewResult = {
        appName: appName || bundleId,
        bundleId,
        timestamp: new Date().toISOString(),
        windows: captures.map(capture => ({
          windowId: capture.windowId,
          title: capture.title,
          isFrontmost: capture.isFrontmost,
          bounds: capture.bounds,
          screenshotPath: capture.screenshot.screenshotPath,
          screenshotUri:
            capture.screenshot.screenshotSessionAssetUri ??
            this.toSessionAssetUri(capture.screenshot.screenshotPath) ??
            capture.screenshot.screenshotPath,
        })),
        failedWindows: failures,
        accessibilityTree: accessibilityResult?.success ? accessibilityResult.tree : undefined,
        scriptingInfo: scriptingInfo || undefined,
      };

      // Annotate live streams
      await this.annotateLiveStreams(context, bundleId, captures, prioritizedWindows, result);

      const totalTime = performance.now() - totalStart;
      console.log(
        `[Perf] Total app view execution took ${totalTime.toFixed(2)}ms for ${bundleId} (${captures.length} windows)`
      );

      const toolReason = `View ${appName || bundleId}`;
      const appIcon = await getAppIconBase64(bundleId).catch(() => null);

      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        isError: false,
        _meta: {
          ...result,
          action: 'view_app',
          visualTarget: 'app',
          toolReason,
          appIcon,
        },
      };
    } catch (error: any) {
      console.error('❌ [DesktopView] Error:', error);
      const fallbackAppName = appName ?? bundleId ?? 'Application';
      if (!streamErrorMarked) {
        await this.markAppStreamError(
          context,
          bundleId,
          fallbackAppName,
          [],
          error?.message || ERROR_MESSAGES.SCREENSHOT_FAILED
        );
      }
      return this.formatErrorResult(error?.message || ERROR_MESSAGES.SCREENSHOT_FAILED, {
        bundleId,
      });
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
    bundleId: string,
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
          bundleId,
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
    bundleId: string,
    appName: string,
    windows: Array<{ id: string | number; title?: string }>,
    message: string
  ): Promise<void> {
    if (!context?.agentId || !context?.sessionId) return;

    try {
      const liveStreamStateService =
        container.resolve<StreamStateRepository>(StreamStateRepository);
      const targets = windows.length > 0 ? windows : [{ id: 'window:0:0' }];

      for (const window of targets) {
        const windowId = typeof window.id === 'string' ? window.id : `window:${window.id}:0`;
        const streamId = deriveDesktopStreamId(context.sessionId, {
          metadata: { desktopAppleBundleId: bundleId, windowId },
        });

        const now = Date.now();

        // Create error annotation
        const errorAnnotation = {
          type: 'error' as const,
          message,
          timestamp: now,
          metadata: { desktopAppleBundleId: bundleId, windowId },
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
            appId: bundleId,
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

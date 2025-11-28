import { CallToolResult } from '@aglit-ai/types';
import type { LiveStreamMedia } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { deriveDesktopStreamId } from '../../../../provider/support/tool-event-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { ensureDetachedSessionDirectories } from '../../../utils/session-desktop-artifacts';
import { BaseDesktopTool, formatAppStreamLabel } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';

type WindowScreenshotCapture = Awaited<ReturnType<BaseDesktopTool['captureWindowScreenshot']>>;

/** Structured result returned by p1_app_view */
interface AppViewResult {
  appName: string;
  bundleId: string;
  timestamp: string;
  windows: AppViewWindow[];
  failedWindows: { windowId: number; title: string; reason: string }[];
}

interface AppViewWindow {
  windowId: number;
  title: string;
  isFrontmost: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  screenshotPath: string;
  screenshotUri: string;
  vision: {
    indexPath: string;
    indexUri: string;
    status: string;
    elementCount: number;
  } | null;
}

export class AppViewTool extends BaseDesktopTool {
  get id(): string {
    return 'p1_app_view';
  }

  get name(): string {
    return 'p1_app_view';
  }

  get description(): string {
    return 'Capture screenshots of macOS app windows with visual element detection. Returns structured JSON with window data, screenshot paths, and vision analysis results.\n\nNote: System-level dialogs (file pickers, permission prompts, system preferences) may not be captured by app tools. For these, use desktop tools (p1_desktop_view) which capture the entire screen.';
  }

  get shortDescription(): string {
    return 'Mac app screenshot with element detection';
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
        skipVision: {
          type: 'boolean',
          description:
            'Skip visual element detection (vision/OCR) for faster execution. Default: false.',
          default: false,
        },
        deferVision: {
          type: 'boolean',
          description:
            'Return screenshot immediately and process vision in background. Default: false.',
          default: false,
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
    const skipVision = args.skipVision === true;
    const deferVision = args.deferVision === true;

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
                `⚠️ [AppView] focusWindow failed for ${appName} (${bundleId}), window ${window.id}:`,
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
            generateVision: !skipVision,
            deferVision,
            dimensions: { width: 1280 },
          });
          console.log(
            `[Perf] Screenshot capture took ${(performance.now() - screenshotStart).toFixed(2)}ms for window ${window.id} (vision: ${
              skipVision ? 'skipped' : deferVision ? 'deferred' : 'active'
            })`
          );

          captures.push({
            windowId: screenshot.windowId,
            title: screenshot.windowTitle,
            isFrontmost: screenshot.isFrontmost,
            bounds: screenshot.bounds,
            screenshot,
          });

          // Seed live stream frame
          if (Number.isFinite(screenshot.windowId)) {
            const captureStreamId = deriveDesktopStreamId(context.sessionId, {
              bundleId,
              windowId: screenshot.windowId,
              windowTitle: screenshot.windowTitle,
            });
            const streamLabel = formatAppStreamLabel(appName, screenshot.windowTitle, bundleId);
            void this.desktopService
              .captureAppFrame({
                agentId: context.agentId,
                sessionId: context.sessionId,
                streamId: captureStreamId,
                bundleId,
                windowId: screenshot.windowId,
                appName: appName || screenshot.windowTitle || bundleId || 'App',
                label: streamLabel,
              })
              .catch(err => console.warn('⚠️ [AppView] Failed to seed live stream frame:', err));
          }

          console.log(
            `[Perf] Total window ${window.id} processing took ${(performance.now() - windowStart).toFixed(2)}ms`
          );
          break; // Only capture top window
        } catch (error: any) {
          console.warn(
            `⚠️ [AppView] Failed to capture window ${window.id} for ${appName}:`,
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
          vision: capture.screenshot.vision
            ? {
                indexPath: capture.screenshot.vision.indexPath,
                indexUri:
                  capture.screenshot.vision.sessionAssetUri ??
                  this.toSessionAssetUri(capture.screenshot.vision.indexPath) ??
                  capture.screenshot.vision.indexPath,
                status: capture.screenshot.vision.payload.analysisSummary.status,
                elementCount: capture.screenshot.vision.payload.elements.length,
              }
            : null,
        })),
        failedWindows: failures,
      };

      // Annotate live streams
      await this.annotateLiveStreams(context, bundleId, captures, prioritizedWindows, result);

      const totalTime = performance.now() - totalStart;
      console.log(
        `[Perf] Total app view execution took ${totalTime.toFixed(2)}ms for ${bundleId} (${captures.length} windows)`
      );

      const toolReason = `View ${appName || bundleId}`;

      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        isError: false,
        _meta: {
          ...result,
          action: 'view_app',
          visualTarget: 'app',
          toolReason,
        },
      };
    } catch (error: any) {
      console.error('❌ [AppView] Error:', error);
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
      console.warn(`⚠️ [AppView] Failed to annotate live stream:`, error?.message || error);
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

        const state = liveStreamStateService.loadState(context.agentId, context.sessionId);
        const existingSnapshot = state?.[streamId] ?? null;
        const existingMedia = existingSnapshot?.media as LiveStreamMedia | undefined;

        const metadataBase =
          existingMedia?.metadata && typeof existingMedia.metadata === 'object'
            ? { ...(existingMedia.metadata as Record<string, unknown>) }
            : { desktopAppleBundleId: bundleId, windowId };

        const mediaPayload: LiveStreamMedia =
          existingMedia && existingMedia.kind !== 'text'
            ? { ...existingMedia, metadata: { ...metadataBase, statusMessage: message } }
            : {
                kind: 'text',
                text: message,
                format: 'plain',
                metadata: { ...metadataBase, statusMessage: message },
              };

        const now = Date.now();
        liveStreamStateService.persistLiveStreamSnapshot(
          context.agentId,
          context.sessionId,
          streamId,
          {
            streamId,
            appId: bundleId,
            appName: appName || 'App',
            windowId: windowId,
            windowName: window.title || appName || 'Window',
            timestamp: now,
            status: 'error',
            updatedAt: now,
            media: mediaPayload,
          }
        );
      }
    } catch (error) {
      console.warn('⚠️ [AppView] Failed to mark app stream error:', error);
    }
  }
}

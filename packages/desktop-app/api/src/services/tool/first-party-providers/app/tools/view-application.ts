import { CallToolResult } from '@aglit-ai/types';
import type { LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';
import * as path from 'path';
import { container } from 'tsyringe';
import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { deriveDesktopStreamId } from '../../../../provider/support/tool-event-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { ensureDetachedSessionDirectories } from '../../../utils/session-desktop-artifacts';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';

const FORMAT_MIME_TYPE: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

const DEFAULT_MIME_TYPE = 'image/webp';

type WindowScreenshotCapture = Awaited<ReturnType<BaseDesktopTool['captureWindowScreenshot']>>;

const DEFAULT_FOCUS_SETTLE_DELAY_MS = 350;
const MIN_FOCUS_SETTLE_DELAY_MS = 0;
const MIN_NONZERO_FOCUS_SETTLE_DELAY_MS = 150;
const MAX_FOCUS_SETTLE_DELAY_MS = 3000;
const resolveFocusSettleDelay = (): number => {
  const raw = Number(process.env.AGLIT_APP_VIEW_FOCUS_DELAY_MS);
  if (!Number.isFinite(raw)) {
    return DEFAULT_FOCUS_SETTLE_DELAY_MS;
  }
  if (raw <= MIN_FOCUS_SETTLE_DELAY_MS) {
    return 0;
  }
  const clamped = Math.min(
    Math.max(raw, MIN_NONZERO_FOCUS_SETTLE_DELAY_MS),
    MAX_FOCUS_SETTLE_DELAY_MS
  );
  return clamped;
};
const APP_VIEW_FOCUS_SETTLE_DELAY_MS = resolveFocusSettleDelay();

const inferMimeType = (format?: string | null, filePath?: string): string => {
  if (format) {
    const normalized = format.toLowerCase();
    if (FORMAT_MIME_TYPE[normalized]) {
      return FORMAT_MIME_TYPE[normalized];
    }
  }
  if (filePath) {
    const ext = path.extname(filePath).replace('.', '').toLowerCase();
    if (FORMAT_MIME_TYPE[ext]) {
      return FORMAT_MIME_TYPE[ext];
    }
  }
  return DEFAULT_MIME_TYPE;
};

export class AppViewTool extends BaseDesktopTool {
  get id(): string {
    return 'p1_app_view';
  }

  get name(): string {
    return 'p1_app_view';
  }

  get description(): string {
    return 'Capture screenshots of macOS app windows with visual element detection. Returns structured UI data (index.json) without AI analysis. Use this for fast snapshots when you need window captures and element coordinates but not LLM interpretation.\n\nNote: System-level dialogs (file pickers, permission prompts, system preferences) may not be captured by app tools. For these, use desktop tools (p1_desktop_view) which capture the entire screen.';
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

      const prioritizeWindows = () => {
        const uniquenessMap = new Map<number, (typeof windows)[0]>();
        const normalized: typeof windows = [];
        for (const window of windows) {
          const key = Number.isFinite(window.id) ? window.id : normalized.length;
          if (uniquenessMap.has(key)) {
            continue;
          }
          uniquenessMap.set(key, window);
          normalized.push(window);
        }

        normalized.sort((a, b) => {
          // Prefer frontmost windows first
          if (a.isFrontmost && !b.isFrontmost) return -1;
          if (!a.isFrontmost && b.isFrontmost) return 1;

          const areaA = (a.bounds?.width ?? 0) * (a.bounds?.height ?? 0);
          const areaB = (b.bounds?.width ?? 0) * (b.bounds?.height ?? 0);
          if (areaA !== areaB) {
            return areaB - areaA;
          }

          return (a.title ?? '').localeCompare(b.title ?? '');
        });

        return normalized; // Return all windows, not just first one
      };

      const prioritizedWindows = prioritizeWindows();

      const sessionDirs =
        this.resolveSessionDirectories(context) ?? ensureDetachedSessionDirectories();

      const captures: Array<{
        windowId: number;
        title: string;
        isFrontmost: boolean;
        bounds: { x: number; y: number; width: number; height: number };
        screenshot: WindowScreenshotCapture;
        accessibilityTree?: Record<string, unknown> | null;
      }> = [];
      const failures: Array<{ windowId: number; title: string; reason: string }> = [];

      for (const [index, window] of prioritizedWindows.entries()) {
        const windowStart = performance.now();
        try {
          const numericWindowId = Number(window.id);
          const shouldAttemptFocus =
            Number.isFinite(numericWindowId) &&
            (!window.isFrontmost || process.env.AGLIT_APP_VIEW_ALWAYS_FOCUS === '1');
          if (shouldAttemptFocus) {
            try {
              const focusStart = performance.now();
              const focused = await this.desktopService.focusWindow(
                bundleId,
                numericWindowId,
                window.ownerName || appName
              );
              const focusTime = performance.now() - focusStart;
              console.log(
                `[Perf] Window focus took ${focusTime.toFixed(2)}ms for window ${window.id}`
              );
              if (!focused) {
                if (process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true') {
                  console.log(
                    `ℹ️ [AppView] focusWindow returned false for ${appName} (${bundleId}), window ${window.id}`
                  );
                }
              }
              if (APP_VIEW_FOCUS_SETTLE_DELAY_MS > 0) {
                await new Promise(resolve => setTimeout(resolve, APP_VIEW_FOCUS_SETTLE_DELAY_MS));
              }
            } catch (focusError) {
              console.warn(
                `⚠️ [AppView] focusWindow failed for ${appName} (${bundleId}), window ${window.id}:`,
                focusError
              );
            }
          }

          const screenshotStart = performance.now();
          const screenshot = await this.captureWindowScreenshot(window, context, {
            appName,
            bundleId,
            format,
            recordLatest: index === 0,
            sessionDirs,
            allowFocus: true,
          });
          const screenshotTime = performance.now() - screenshotStart;
          console.log(
            `[Perf] Screenshot capture took ${screenshotTime.toFixed(2)}ms for window ${window.id}`
          );

          let accessibilityTree: Record<string, unknown> | null = null;
          try {
            const treeResult = await this.desktopService.getAccessibilityTree({
              bundleId,
              windowId: screenshot.windowId,
              maxDepth: 3,
              includeAttributes: true,
            });
            if (treeResult?.success) {
              accessibilityTree = treeResult.tree
                ? (JSON.parse(JSON.stringify(treeResult.tree)) as Record<string, unknown>)
                : null;
            } else if (treeResult?.error || treeResult?.message) {
              console.warn(
                `⚠️ [AppView] Accessibility tree unavailable for window ${window.id}:`,
                treeResult?.error || treeResult?.message
              );
            }
          } catch (accError) {
            console.warn(
              `⚠️ [AppView] Failed to retrieve accessibility tree for window ${window.id}:`,
              accError
            );
          }

          captures.push({
            windowId: screenshot.windowId,
            title: screenshot.windowTitle,
            isFrontmost: screenshot.isFrontmost,
            bounds: screenshot.bounds,
            screenshot,
            accessibilityTree,
          });

          if (context?.agentId && context?.sessionId && Number.isFinite(screenshot.windowId)) {
            const captureStreamId = deriveDesktopStreamId(context.sessionId, {
              bundleId,
              windowId: screenshot.windowId,
            });

            void this.desktopService
              .captureAppFrame({
                agentId: context.agentId,
                sessionId: context.sessionId,
                streamId: captureStreamId,
                bundleId,
                windowId: screenshot.windowId,
                appName: screenshot.windowTitle || appName || bundleId,
                label: screenshot.windowTitle || appName || bundleId || 'App',
              })
              .catch(err => {
                console.warn('⚠️ [AppView] Failed to seed live stream frame:', err);
              });
          }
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
        const windowTime = performance.now() - windowStart;
        console.log(`[Perf] Total window ${window.id} processing took ${windowTime.toFixed(2)}ms`);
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

      const summaryLines: string[] = [];

      summaryLines.push(
        `Captured ${captures.length} window${captures.length === 1 ? '' : 's'} for ${appName}.`
      );
      summaryLines.push('');

      for (const capture of captures) {
        const screenshotRef = capture.screenshot.screenshotPath ?? 'Unavailable';
        const bounds = capture.bounds;
        const frontmostTag = capture.isFrontmost ? ' (frontmost)' : '';
        const visionIndexPath = capture.screenshot.vision?.indexPath ?? null;

        summaryLines.push(
          `**Window ID ${capture.windowId}**${frontmostTag}: "${capture.title || 'Untitled'}"`
        );
        summaryLines.push(
          `Bounds → x:${bounds.x}, y:${bounds.y}, width:${bounds.width}, height:${bounds.height}`
        );
        summaryLines.push(`Screenshot → \`${screenshotRef}\``);
        if (capture.accessibilityTree) {
          summaryLines.push(`Accessibility tree captured (depth ≤3).`);
        }
        if (visionIndexPath) {
          summaryLines.push(`Elements JSON → \`${visionIndexPath}\``);
        }
        summaryLines.push(
          `ℹ️ Use p1_terminal_read to inspect this window's screenshot (files must be ≤100KB).`
        );
        summaryLines.push('');
      }

      if (failures.length > 0) {
        summaryLines.push(
          `⚠️ Failed to capture ${failures.length} window${failures.length === 1 ? '' : 's'} (see metadata for details).`
        );
        summaryLines.push('');
      }

      summaryLines.push(
        `To interact with a specific window, use its **Window ID** with \`p1_app_click\` or \`p1_app_type\`.`
      );
      summaryLines.push(
        `Example: \`p1_app_click\` with \`windowId: ${captures[0]?.windowId}\` to click in "${captures[0]?.title || 'this window'}"`
      );
      summaryLines.push(
        '',
        'Screenshots are resized/compressed for context (target ≤50KB). Use the session asset paths for full fidelity.'
      );

      const windowsData = captures.map(capture => ({
        windowId: capture.windowId,
        title: capture.title,
        isFrontmost: capture.isFrontmost,
        bounds: capture.bounds,
        accessibilityTree: capture.accessibilityTree ?? null,
        screenshot: {
          filename: capture.screenshot.filename,
          format: capture.screenshot.format,
          screenshotPath: capture.screenshot.screenshotPath,
          artifactPath: capture.screenshot.artifactPath,
          screenshotSessionAssetUri: capture.screenshot.screenshotSessionAssetUri,
          vision: capture.screenshot.vision
            ? {
                indexPath: capture.screenshot.vision.indexPath,
                sessionAssetUri:
                  capture.screenshot.vision.sessionAssetUri ??
                  this.toSessionAssetUri(capture.screenshot.vision.indexPath),
                status: capture.screenshot.vision.payload.analysisSummary.status,
                elementCount: capture.screenshot.vision.payload.elements.length,
              }
            : null,
        },
      }));

      const captureTimestamp = new Date();
      const timestampIso = captureTimestamp.toISOString();
      const streamLabel = timestampIso.substring(11, 19);

      const metadata = {
        action: 'view_app',
        visualTarget: 'app',
        appName,
        bundleId,
        appBundleId: bundleId,
        format,
        windows: windowsData,
        failedWindows: failures,
        timestamp: timestampIso,
        desktopAppleBundleId: bundleId,
        latestScreenshot: captures[0]?.screenshot.screenshotPath,
        streamLabel,
      };

      const baseResult = this.formatSuccessResult(summaryLines.join('\n'), undefined, metadata);
      const content = Array.isArray(baseResult.content) ? [...baseResult.content] : [];

      // Add resource_links for app window screenshots and vision data
      for (const capture of captures) {
        const screenshotUri =
          capture.screenshot.screenshotSessionAssetUri ??
          this.toSessionAssetUri(capture.screenshot.screenshotPath) ??
          capture.screenshot.screenshotPath;

        // Add screenshot resource_link
        content.push({
          type: 'resource_link',
          name: capture.title || appName || 'Screenshot',
          uri: screenshotUri,
          description: capture.title || appName || 'Application screenshot',
          _meta: {
            'x-type-subtype': 'image',
            sessionAssetUri: screenshotUri,
            screenshotPath: capture.screenshot.screenshotPath,
            bundleId,
            appName,
            windowId: capture.windowId,
          },
        });

        // Add vision index.json resource_link if available
        const visionUri =
          capture.screenshot.vision?.sessionAssetUri ??
          (capture.screenshot.vision?.indexPath
            ? this.toSessionAssetUri(capture.screenshot.vision.indexPath)
            : undefined) ??
          capture.screenshot.vision?.indexPath;

        if (visionUri && capture.screenshot.vision?.indexPath) {
          content.push({
            type: 'resource_link',
            name: 'Vision index (index.json)',
            uri: visionUri,
            description: 'Structured UI elements plus OCR text extracted from this screenshot.',
            _meta: {
              bundleId,
              windowId: capture.windowId,
              windowTitle: capture.title,
              screenshotPath: capture.screenshot.screenshotPath,
              sessionAssetUri: visionUri,
              visionIndexPath: capture.screenshot.vision.indexPath,
              visionSummary: capture.screenshot.vision.payload.analysisSummary,
              visionElementCount: capture.screenshot.vision.payload.elements.length,
            },
          });
        }
      }

      const finalMeta: Record<string, unknown> = {
        ...(baseResult._meta ?? {}),
        action: 'view_app',
        appName,
        bundleId,
        windows: windowsData,
      };
      finalMeta.skipAutoAnnotation = true;

      const finalResult = {
        ...baseResult,
        content,
        _meta: finalMeta,
      };

      // Annotate app live streams with the view action
      if (context?.agentId && context?.sessionId && bundleId) {
        try {
          const { LiveStreamControllerService } = await import(
            '../../../../live-stream/live-stream-controller-service'
          );
          const streamControllerService = container.resolve(LiveStreamControllerService);

          // Annotate windows
          const windowsToAnnotate = captures.length > 0 ? captures : prioritizedWindows;

          for (const window of windowsToAnnotate) {
            const windowId = 'windowId' in window ? window.windowId : window.id;

            // Skip if no windowId (defensive check)
            if (!windowId) {
              console.warn(`⚠️ [AppView] Skipping window with no ID`);
              continue;
            }

            const appStreamId = deriveDesktopStreamId(context.sessionId, {
              bundleId,
              windowId: windowId,
              metadata: finalResult._meta,
            });

            // Add window title to metadata for better context
            const annotationResult = {
              ...finalResult,
              _meta: {
                ...finalResult._meta,
                windowTitle: window.title,
              },
            };

            // Annotate the app stream
            await streamControllerService.annotateStreamAction({
              agentId: context.agentId,
              sessionId: context.sessionId,
              streamId: appStreamId,
              streamType: 'app',
              toolResult: annotationResult,
            });
          }
        } catch (error: any) {
          console.warn(`⚠️ [AppView] Failed to annotate live stream:`, error?.message || error);
        }
      }

      const totalTime = performance.now() - totalStart;
      console.log(
        `[Perf] Total app view execution took ${totalTime.toFixed(2)}ms for ${bundleId} (${captures.length} windows)`
      );
      return finalResult;
    } catch (error: any) {
      console.error('❌ [AppView] Error:', error);
      const bundleId: string = args.bundleId;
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

  private async markAppStreamError(
    context: ToolExecutionContext | undefined,
    bundleId: string,
    appName: string,
    windows: Array<{ id: string | number; title?: string }>,
    message: string
  ): Promise<void> {
    if (!context?.agentId || !context?.sessionId) {
      return;
    }
    try {
      const liveStreamStateService =
        container.resolve<StreamStateRepository>(StreamStateRepository);
      const targets = windows.length > 0 ? windows : [{ id: 'window:0:0' }];
      for (const window of targets) {
        // Ensure windowId is the full identifier string, not just the numeric ID
        // Window objects from getWindows() have id as "window:62980:0" format
        const windowId = typeof window.id === 'string' ? window.id : `window:${window.id}:0`;

        const streamId = deriveDesktopStreamId(context.sessionId, {
          metadata: {
            desktopAppleBundleId: bundleId,
            windowId: windowId,
          },
        });

        const state = liveStreamStateService.loadState(context.agentId, context.sessionId);
        const existingSnapshot = state?.[streamId] ?? null;
        const existingMedia = existingSnapshot?.media as LiveStreamMedia | undefined;

        const metadataBase =
          existingMedia?.metadata && typeof existingMedia.metadata === 'object'
            ? { ...(existingMedia.metadata as Record<string, unknown>) }
            : {
                desktopAppleBundleId: bundleId,
                windowId: windowId,
              };

        const errorMetadata = {
          ...metadataBase,
          statusMessage: message,
        };

        const mediaPayload: LiveStreamMedia =
          existingMedia && existingMedia.kind !== 'text'
            ? {
                ...existingMedia,
                metadata: errorMetadata,
              }
            : {
                kind: 'text',
                text: message,
                label: appName,
                format: 'plain',
                metadata: errorMetadata,
              };

        liveStreamStateService.persistLiveStreamSnapshot(
          context.agentId,
          context.sessionId,
          streamId,
          {
            streamType: 'app',
            title: window.title || appName,
            status: 'error',
            updatedAt: Date.now(),
            media: mediaPayload,
          }
        );
      }
    } catch (error) {
      console.warn('⚠️ [AppView] Failed to mark app stream error:', error);
    }
  }
}

import { CallToolResult } from '@aglit-ai/types';
import type { LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';
import * as path from 'path';
import { container } from 'tsyringe';
import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { deriveDesktopStreamId } from '../../../../provider/utils/tool-event-utils';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { ensureDetachedSessionDirectories } from '../../../utils/session-desktop-artifacts';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { analyzeImageAttachment } from '../../common/capture-analysis-helper';

const FORMAT_MIME_TYPE: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

const DEFAULT_MIME_TYPE = 'image/webp';

type WindowScreenshotCapture = Awaited<ReturnType<BaseDesktopTool['captureWindowScreenshot']>>;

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

export class AppVisualAnalysisTool extends BaseDesktopTool {
  get id(): string {
    return '1p_app_visual_analysis';
  }

  get name(): string {
    return '1p_app_visual_analysis';
  }

  get description(): string {
    return 'Last-resort visual inspection for a macOS app window. Only call this after native automation (click/type, accessibility tree, AppleScript helpers) cannot answer your question. It captures a screenshot and asks an LLM to interpret it, so use it sparingly to confirm visual states when scripted inspection truly can’t.';
  }

  get shortDescription(): string {
    return 'Mac app screenshot (visual analysis)';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Visual Analysis'];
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
        query: {
          type: 'string',
          description:
            'What do you need to confirm from this window capture? Example: "Did Xcode finish compiling?" Be concise and specific.',
        },
      },
      required: ['bundleId', 'query'],
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string');
    }
    if (args.format && !['webp', 'png', 'jpg'].includes(args.format)) {
      throw new Error('format must be one of: webp, png, jpg');
    }
    if (typeof args?.query !== 'string' || args.query.trim().length === 0) {
      throw new Error(
        'query is required and must describe the verification you need from the capture.'
      );
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.checkMacOS();
    this.validateArgs(args);

    if (!context?.agentId || !context?.sessionId) {
      return this.formatErrorResult(ERROR_MESSAGES.SESSION_CONTEXT_REQUIRED, {
        bundleId: args.bundleId,
      });
    }

    const bundleId: string = args.bundleId;
    const query: string = args.query.trim();
    let appName: string | null = null;
    let streamErrorMarked = false;

    try {
      appName = await this.getAppNameFromBundleId(bundleId);
      const format: 'webp' | 'png' | 'jpg' = args.format || 'webp';

      const windows = await this.desktopService.getWindows(bundleId);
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
      }> = [];
      const failures: Array<{ windowId: number; title: string; reason: string }> = [];

      for (const [index, window] of prioritizedWindows.entries()) {
        try {
          if (Number.isFinite(window.id)) {
            try {
              const focused = await this.desktopService.focusWindow(
                bundleId,
                Number(window.id),
                window.ownerName || appName
              );
              if (!focused) {
                if (process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true') {
                  console.log(
                    `ℹ️ [AppVisualAnalysis] focusWindow returned false for ${appName} (${bundleId}), window ${window.id}`
                  );
                }
              }
              await new Promise(resolve => setTimeout(resolve, 1500));
            } catch (focusError) {
              console.warn(
                `⚠️ [AppVisualAnalysis] focusWindow failed for ${appName} (${bundleId}), window ${window.id}:`,
                focusError
              );
            }
          }

          const screenshot = await this.captureWindowScreenshot(window, context, {
            appName,
            bundleId,
            format,
            recordLatest: index === 0,
            sessionDirs,
          });

          captures.push({
            windowId: screenshot.windowId,
            title: screenshot.windowTitle,
            isFrontmost: screenshot.isFrontmost,
            bounds: screenshot.bounds,
            screenshot,
          });
        } catch (error: any) {
          console.warn(
            `⚠️ [AppVisualAnalysis] Failed to capture window ${window.id} for ${appName}:`,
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

      const desktopVisionCaptures = await this.captureDesktopVisionSnapshots(context, format);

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
        if (visionIndexPath) {
          summaryLines.push(`Elements JSON → \`${visionIndexPath}\``);
        }
        summaryLines.push(
          `ℹ️ Use 1p_terminal_read to inspect this window's screenshot (files must be ≤100KB).`
        );
        summaryLines.push('');
      }

      if (desktopVisionCaptures.length > 0) {
        summaryLines.push('Desktop snapshot analysis:');
        summaryLines.push('');
        for (const capture of desktopVisionCaptures) {
          summaryLines.push(
            `Display ${capture.displayId}: Screenshot → \`${capture.screenshotPath}\``
          );
          if (capture.vision?.indexPath) {
            summaryLines.push(`Elements JSON → \`${capture.vision.indexPath}\``);
          }
          summaryLines.push('');
        }
      }

      if (failures.length > 0) {
        summaryLines.push(
          `⚠️ Failed to capture ${failures.length} window${failures.length === 1 ? '' : 's'} (see metadata for details).`
        );
        summaryLines.push('');
      }

      summaryLines.push(
        `To interact with a specific window, use its **Window ID** with \`1p_app_click\` or \`1p_app_type\`.`
      );
      summaryLines.push(
        `Example: \`1p_app_click\` with \`windowId: ${captures[0]?.windowId}\` to click in "${captures[0]?.title || 'this window'}"`
      );
      summaryLines.push(`Query: ${query}`);
      summaryLines.push(
        '',
        'Screenshots analyzed by this tool are resized/compressed for context (target ≤50KB). Use the session asset paths for full fidelity.'
      );

      const windowsData = captures.map(capture => ({
        windowId: capture.windowId,
        title: capture.title,
        isFrontmost: capture.isFrontmost,
        bounds: capture.bounds,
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

      const desktopVisionMetadata = desktopVisionCaptures.map(capture => ({
        displayId: capture.displayId,
        bounds: capture.bounds,
        screenshotPath: capture.screenshotPath,
        vision: capture.vision
          ? {
              indexPath: capture.vision.indexPath,
              sessionAssetUri:
                capture.vision.sessionAssetUri ?? this.toSessionAssetUri(capture.vision.indexPath),
              elementCount: capture.vision.payload.elements.length,
              status: capture.vision.payload.analysisSummary.status,
            }
          : null,
      }));

      const metadata = {
        action: 'visual_analysis',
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
        query,
        streamLabel,
        desktopVision: desktopVisionMetadata,
      };

      const baseResult = this.formatSuccessResult(summaryLines.join('\n'), undefined, metadata);
      const content = Array.isArray(baseResult.content) ? [...baseResult.content] : [];
      let analysisFailure: string | undefined;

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

      for (const capture of desktopVisionCaptures) {
        const screenshotUri =
          capture.screenshotSessionAssetUri ??
          this.toSessionAssetUri(capture.screenshotPath) ??
          capture.screenshotPath;
        content.push({
          type: 'resource_link',
          name: `Display ${capture.displayId} Screenshot`,
          uri: screenshotUri,
          description: 'Desktop display screenshot',
          _meta: {
            displayId: capture.displayId,
            bounds: capture.bounds,
            screenshotPath: capture.screenshotPath,
            sessionAssetUri: screenshotUri,
          },
        });

        if (capture.vision?.indexPath) {
          const visionUri =
            capture.vision.sessionAssetUri ??
            this.toSessionAssetUri(capture.vision.indexPath) ??
            capture.vision.indexPath;
          content.push({
            type: 'resource_link',
            name: `Display ${capture.displayId} Elements (index.json)`,
            uri: visionUri,
            description: 'Structured UI map for this desktop display.',
            _meta: {
              displayId: capture.displayId,
              sessionAssetUri: visionUri,
              visionSummary: capture.vision.payload.analysisSummary,
              visionElementCount: capture.vision.payload.elements.length,
            },
          });
        }
      }

      const primaryCapture = captures[0];
      if (!primaryCapture?.screenshot?.screenshotPath) {
        return this.formatErrorResult(
          'Captured windows, but the primary screenshot path is unavailable. Try again or inspect manually.',
          { bundleId, appName }
        );
      }

      try {
        const analysisAnswer = await analyzeImageAttachment({
          agentId: context.agentId,
          sessionId: context.sessionId,
          query,
          imagePath: primaryCapture.screenshot.screenshotPath,
        });

        content.unshift({
          type: 'text',
          text: [`🧠 Window analysis for query:\n${query}`, '', analysisAnswer].join('\n'),
        });
      } catch (analysisError: any) {
        console.error(
          `❌ [AppVisualAnalysis] Analysis failed for ${bundleId} (${context.sessionId}):`,
          analysisError
        );
        analysisFailure = analysisError?.message || String(analysisError);
        content.unshift({
          type: 'text',
          text: `⚠️ Captured ${appName ?? bundleId}, but automated analysis failed (${analysisFailure}). Review the metadata below or rerun when the helper is available.`,
        });
      }

      const finalMeta: Record<string, unknown> = {
        ...(baseResult._meta ?? {}),
        action: 'view_app',
        appName,
        bundleId,
        windows: windowsData, // All windows metadata with their unique IDs
        query,
        analysisFailure,
        desktopVision: desktopVisionMetadata,
      };
      finalMeta.skipAutoAnnotation = true;

      const finalResult = {
        ...baseResult,
        content,
        _meta: finalMeta,
      };

      // Annotate both app and desktop live streams with the view action
      // Annotate even if captures failed, so the tool action appears in frame history
      if (context?.agentId && context?.sessionId && bundleId) {
        try {
          const { LiveStreamControllerService } = await import(
            '../../../../live-stream/live-stream-controller-service'
          );
          const streamControllerService = container.resolve(LiveStreamControllerService);

          // Annotate windows - use captures if successful, otherwise use prioritizedWindows
          const windowsToAnnotate = captures.length > 0 ? captures : prioritizedWindows;

          // Get displays once for all windows
          let displays: any[] = [];
          try {
            displays = await this.desktopService.getDisplays();
          } catch (error) {
            console.warn('⚠️ [AppVisualAnalysis] Failed to get displays:', error);
          }

          const annotatedDisplays = new Set<string>();

          for (const window of windowsToAnnotate) {
            const windowId = 'windowId' in window ? window.windowId : window.id;

            // Skip if no windowId (defensive check)
            if (!windowId) {
              console.warn(`⚠️ [AppVisualAnalysis] Skipping window with no ID`);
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

            // Also annotate the desktop stream (for desktop full screen view)
            // Find which display contains the window's center point
            const windowBounds = window.bounds;
            if (windowBounds && displays.length > 0) {
              const centerX = windowBounds.x + windowBounds.width / 2;
              const centerY = windowBounds.y + windowBounds.height / 2;

              for (const display of displays) {
                const bounds = display.bounds;
                if (
                  centerX >= bounds.x &&
                  centerX < bounds.x + bounds.width &&
                  centerY >= bounds.y &&
                  centerY < bounds.y + bounds.height
                ) {
                  // Only annotate each display once (avoid duplicates for multiple windows on same display)
                  if (!annotatedDisplays.has(display.id)) {
                    annotatedDisplays.add(display.id);
                    const desktopStreamId = deriveDesktopStreamId(context.sessionId, {
                      displayId: display.id,
                      metadata: finalResult._meta,
                    });
                    await streamControllerService.annotateStreamAction({
                      agentId: context.agentId,
                      sessionId: context.sessionId,
                      streamId: desktopStreamId,
                      streamType: 'desktop',
                      toolResult: annotationResult,
                    });
                    console.log(
                      `✅ [AppVisualAnalysis] Annotated desktop stream ${desktopStreamId} for display ${display.id}`
                    );
                  }
                  break;
                }
              }
            }
          }
        } catch (error: any) {
          console.warn(
            `⚠️ [AppVisualAnalysis] Failed to annotate live stream:`,
            error?.message || error
          );
        }
      }

      return finalResult;
    } catch (error: any) {
      console.error('❌ [AppVisualAnalysis] Error:', error);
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
      console.warn('⚠️ [AppVisualAnalysis] Failed to mark app stream error:', error);
    }
  }
}

import { CallToolResult } from '@aglit-ai/types';
import type { LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';
import { container } from 'tsyringe';
import * as fs from 'fs/promises';
import { LiveStreamStateService } from '../../../../live-stream/live-stream-state-service';
import { deriveDesktopStreamId } from '../../../../provider-invocation/execution/utils/tool-event-utils';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { ensureDetachedSessionDirectories } from '../../../utils/session-desktop-artifacts';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';

export class AppViewApplicationTool extends BaseDesktopTool {
  get id(): string {
    return '1p_app_view';
  }

  get name(): string {
    return '1p_app_view';
  }

  get description(): string {
    return 'Capture the current window of a macOS application by bundle ID and return a screenshot reference for verification. Also shows a live stream of the app for the user to see (recommended to use for viewing any application).';
  }

  get shortDescription(): string {
    return 'View application snapshot';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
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
        screenshot: {
          outputPath: string;
          filename: string;
          format: 'webp' | 'png' | 'jpg';
          windowTitle: string;
          appName: string;
          bundleId: string;
          windowId: number;
          bounds: { x: number; y: number; width: number; height: number };
          isFrontmost: boolean;
          screenshotPath: string;
        };
      }> = [];
      const failures: Array<{ windowId: number; title: string; reason: string }> = [];
      let usedCachedScreenshot = false;
      let cachedScreenshotMetadata: { screenshotPath?: string; timestamp?: string; windowTitle?: string; appName?: string } | null = null;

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
                    `ℹ️ [AppViewApplication] focusWindow returned false for ${appName} (${bundleId}), window ${window.id}`
                  );
                }
              }
              await new Promise(resolve => setTimeout(resolve, 1500));
            } catch (focusError) {
              console.warn(
                `⚠️ [AppViewApplication] focusWindow failed for ${appName} (${bundleId}), window ${window.id}:`,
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
            `⚠️ [AppViewApplication] Failed to capture window ${window.id} for ${appName}:`,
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
        cachedScreenshotMetadata = await this.readLatestScreenshotMetadata(context);
        if (cachedScreenshotMetadata?.screenshotPath) {
          const fallbackBounds =
            prioritizedWindows[0]?.bounds ?? { x: 0, y: 0, width: 0, height: 0 };
          const fallbackWindowIdRaw = prioritizedWindows[0]?.id;
          const fallbackWindowId =
            typeof fallbackWindowIdRaw === 'number' && Number.isFinite(fallbackWindowIdRaw)
              ? fallbackWindowIdRaw
              : Date.now();
          const fallbackTitle =
            cachedScreenshotMetadata.windowTitle ||
            prioritizedWindows[0]?.title ||
            appName ||
            'Cached window';
          const fallbackFilename =
            cachedScreenshotMetadata.screenshotPath.split('/').pop() || 'cached-screenshot.webp';
          const fallbackExt = fallbackFilename.split('.').pop()?.toLowerCase();
          const fallbackFormat: 'webp' | 'png' | 'jpg' =
            fallbackExt === 'png'
              ? 'png'
              : fallbackExt === 'jpg' || fallbackExt === 'jpeg'
                ? 'jpg'
                : 'webp';

          captures.push({
            windowId: fallbackWindowId,
            title: fallbackTitle,
            isFrontmost: false,
            bounds: fallbackBounds,
            screenshot: {
              outputPath: cachedScreenshotMetadata.screenshotPath,
              filename: fallbackFilename,
              format: fallbackFormat,
              windowTitle: fallbackTitle,
              appName: cachedScreenshotMetadata.appName ?? appName,
              bundleId,
              windowId: fallbackWindowId,
              bounds: fallbackBounds,
              isFrontmost: false,
              screenshotPath: cachedScreenshotMetadata.screenshotPath,
            },
          });
          usedCachedScreenshot = true;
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

      const summaryLines: string[] = [];

      if (usedCachedScreenshot) {
        summaryLines.push('⚠️ Live capture failed. Showing cached screenshot instead.');
        if (cachedScreenshotMetadata?.timestamp) {
          summaryLines.push(`Cached at: ${cachedScreenshotMetadata.timestamp}`);
        }
        if (failures.length > 0) {
          summaryLines.push(`Last capture error: ${failures[0].reason}`);
        }
        summaryLines.push('');
      }

      summaryLines.push(
        `Captured ${captures.length} window${captures.length === 1 ? '' : 's'} for ${appName}.`
      );
      summaryLines.push('');

      for (const capture of captures) {
        const screenshotRef = capture.screenshot.screenshotPath ?? 'Unavailable';
        const bounds = capture.bounds;
        const frontmostTag = capture.isFrontmost ? ' (frontmost)' : '';

        summaryLines.push(
          `**Window ID ${capture.windowId}**${frontmostTag}: "${capture.title || 'Untitled'}"`
        );
        summaryLines.push(
          `Bounds → x:${bounds.x}, y:${bounds.y}, width:${bounds.width}, height:${bounds.height}`
        );
        summaryLines.push(`Screenshot → \`${screenshotRef}\``);
        summaryLines.push('');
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

      const windowsData = captures.map(capture => ({
        windowId: capture.windowId,
        title: capture.title,
        isFrontmost: capture.isFrontmost,
        bounds: capture.bounds,
        screenshot: {
          filename: capture.screenshot.filename,
          format: capture.screenshot.format,
          screenshotPath: capture.screenshot.screenshotPath,
        },
      }));

      const metadata = {
        appName,
        bundleId,
        appBundleId: bundleId,
        format,
        windows: windowsData,
        failedWindows: failures,
        timestamp: new Date().toISOString(),
        desktopAppleBundleId: bundleId,
        latestScreenshot: captures[0]?.screenshot.screenshotPath,
        cachedScreenshot: usedCachedScreenshot,
      };

      const baseResult = this.formatSuccessResult(summaryLines.join('\n'), undefined, metadata);
      const content = Array.isArray(baseResult.content) ? [...baseResult.content] : [];

      // Add base64 encoded images for each capture
      for (const [index, capture] of captures.entries()) {
        const screenshotPath = capture.screenshot?.screenshotPath;
        if (!screenshotPath) {
          continue;
        }

        try {
          // Read screenshot and convert to base64
          const buffer = await fs.readFile(screenshotPath);
          const base64 = buffer.toString('base64');

          // Determine MIME type based on format
          const mimeType =
            format === 'webp' ? 'image/webp' : format === 'jpg' ? 'image/jpeg' : 'image/png';

          // Add image content with base64 data (for Claude to see)
          content.push({
            type: 'image',
            mimeType,
            data: base64,
            description: capture.title || appName || `Captured window #${index + 1}`,
            _meta: {
              source: 'app_view',
              screenshotPath,
              desktopAppleBundleId: bundleId,
              bundleId,
              appName,
              windowId: capture.windowId,
              windowTitle: capture.title,
              bounds: capture.bounds,
            },
          } as any);

          // Add resource_link with data URI (for UI to render in tool dialog)
          const dataUri = `data:${mimeType};base64,${base64}`;
          content.push({
            type: 'resource_link',
            name: capture.title || appName || `Window ${index + 1}`,
            description: capture.title || appName || `Captured window #${index + 1}`,
            uri: dataUri,
            _meta: {
              'x-type-subtype': 'image',
              source: 'app_view',
              screenshotPath,
              desktopAppleBundleId: bundleId,
              bundleId,
              appName,
              windowId: capture.windowId,
              windowTitle: capture.title,
              bounds: capture.bounds,
            },
          });
        } catch (error) {
          console.warn(
            `⚠️ [AppViewApplication] Failed to read screenshot for base64 encoding: ${screenshotPath}`,
            error
          );
        }
      }

      const finalResult = {
        ...baseResult,
        content,
        _meta: {
          ...baseResult._meta,
          action: 'view_app',
          appName,
          bundleId,
          windows: windowsData, // All windows metadata with their unique IDs
        },
      };

      // Annotate both app and desktop live streams with the view action
      // Annotate even if captures failed, so the tool action appears in frame history
      if (context?.agentId && context?.sessionId && bundleId) {
        try {
          const { LiveStreamActionService } = await import(
            '../../../../live-stream/live-stream-action-service'
          );
          const liveStreamActionService = container.resolve(LiveStreamActionService);

          // Annotate windows - use captures if successful, otherwise use prioritizedWindows
          const windowsToAnnotate = captures.length > 0 ? captures : prioritizedWindows;

          // Get displays once for all windows
          let displays: any[] = [];
          try {
            displays = await this.desktopService.getDisplays();
          } catch (error) {
            console.warn('⚠️ [AppViewApplication] Failed to get displays:', error);
          }

          const annotatedDisplays = new Set<string>();

          for (const window of windowsToAnnotate) {
            const windowId = 'windowId' in window ? window.windowId : window.id;
            
            // Skip if no windowId (defensive check)
            if (!windowId) {
              console.warn(`⚠️ [AppViewApplication] Skipping window with no ID`);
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
            await liveStreamActionService.annotateLiveStreamWithAction(
              context.agentId,
              context.sessionId,
              appStreamId,
              annotationResult
            );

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
                    await liveStreamActionService.annotateLiveStreamWithAction(
                      context.agentId,
                      context.sessionId,
                      desktopStreamId,
                      annotationResult
                    );
                    console.log(
                      `✅ [AppViewApplication] Annotated desktop stream ${desktopStreamId} for display ${display.id}`
                    );
                  }
                  break;
                }
              }
            }
          }
        } catch (error: any) {
          console.warn(
            `⚠️ [AppViewApplication] Failed to annotate live stream:`,
            error?.message || error
          );
        }
      }

      return finalResult;
    } catch (error: any) {
      console.error('❌ [AppViewApplication] Error:', error);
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
        container.resolve<LiveStreamStateService>(LiveStreamStateService);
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
      console.warn('⚠️ [AppViewApplication] Failed to mark app stream error:', error);
    }
  }
}

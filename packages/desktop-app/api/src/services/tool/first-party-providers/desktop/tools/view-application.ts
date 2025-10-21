import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { ensureDetachedSessionDirectories } from '../../../utils/session-desktop-artifacts';

export class ViewApplicationTool extends BaseDesktopTool {
  get id(): string {
    return '1p_desktop_view_application';
  }

  get name(): string {
    return '1p_desktop_view_application';
  }

  get description(): string {
    return 'Capture the current window of a macOS application by bundle ID and return a screenshot reference for verification.';
  }

  get shortDescription(): string {
    return 'View application snapshot';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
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
        bundleId: {
          type: 'string',
          description:
            'Bundle ID of the application to capture (e.g., "com.apple.reminders", "com.apple.mail").',
        },
        format: {
          type: 'string',
          enum: ['png', 'jpg'],
          description: 'Screenshot format (default: png).',
          default: 'png',
        },
      },
      required: ['bundleId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string');
    }
    if (args.format && !['png', 'jpg'].includes(args.format)) {
      throw new Error('format must be one of: png, jpg');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.checkMacOS();
      this.validateArgs(args);

      const bundleId: string = args.bundleId;
      const appName = await this.getAppNameFromBundleId(bundleId);
      const format: 'png' | 'jpg' = args.format || 'png';

      const windows = await this.desktopService.getWindows(bundleId);
      if (windows.length === 0) {
        return this.formatErrorResult(
          `No visible windows found for ${appName} (${bundleId}). Launch the app or open a window before retrying.`,
          { bundleId, appName }
        );
      }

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
          format: 'png' | 'jpg';
          windowTitle: string;
          appName: string;
          bundleId: string;
          windowId: number;
          bounds: { x: number; y: number; width: number; height: number };
          isFrontmost: boolean;
          fileUri: string;
          sessionAssetUri?: string;
          sharedPath?: string;
          assetPath?: string;
        };
      }> = [];
      const failures: Array<{ windowId: number; title: string; reason: string }> = [];

      for (const [index, window] of windows.entries()) {
        try {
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
            `⚠️ [ViewApplication] Failed to capture window ${window.id} for ${appName}:`,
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
        return this.formatErrorResult(
          ERROR_MESSAGES.WINDOW_CAPTURE_FAILED,
          {
            bundleId,
            appName,
            failures,
          }
        );
      }

      const summaryLines: string[] = [];

      summaryLines.push(
        `Captured ${captures.length} window${captures.length === 1 ? '' : 's'} for ${appName}.`
      );
      summaryLines.push('');

      for (const capture of captures) {
        const screenshotRef = capture.screenshot.sessionAssetUri ?? capture.screenshot.fileUri;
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
        'Use `windowId` with `1p_desktop_click` or `1p_desktop_type` to target a specific window.'
      );

      const windowsData = captures.map(capture => ({
        windowId: capture.windowId,
        title: capture.title,
        isFrontmost: capture.isFrontmost,
        bounds: capture.bounds,
        screenshot: {
          filename: capture.screenshot.filename,
          format: capture.screenshot.format,
          outputPath: capture.screenshot.outputPath,
          fileUri: capture.screenshot.fileUri,
          sessionAssetUri: capture.screenshot.sessionAssetUri,
          sharedPath: capture.screenshot.sharedPath,
          assetPath: capture.screenshot.assetPath,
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
        latestScreenshot:
          captures[0]?.screenshot.sessionAssetUri ?? captures[0]?.screenshot.fileUri,
      };

      return this.formatSuccessResult(
        summaryLines.join('\n'),
        metadata
      );
    } catch (error: any) {
      console.error('❌ [ViewApplication] Error:', error);
      return this.formatErrorResult(error.message || ERROR_MESSAGES.SCREENSHOT_FAILED, {
        bundleId: args.bundleId,
      });
    }
  }
}

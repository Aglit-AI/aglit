import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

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

      const capture = await this.captureApplicationScreenshot(bundleId, context, {
        appName,
        format: args.format,
      });

      if (!capture) {
        return this.formatErrorResult(
          `Unable to capture a visible window for ${appName} (${bundleId}). The app may not be running or may not have an active window.`,
          { bundleId, appName }
        );
      }

      return this.formatSuccessResult(
        `Captured current view of ${appName}\n\n` +
          `**App:** ${appName}\n` +
          `**Bundle ID:** ${bundleId}\n` +
          `**Window:** ${capture.windowTitle}\n` +
          `**Format:** ${capture.format}\n` +
          `**File:** ${capture.fileUri}\n` +
          (capture.sessionAssetUri
            ? `**Session Asset:** ${capture.sessionAssetUri}\n`
            : '') +
          (capture.sharedPath ? `**Shared Path:** ${capture.sharedPath}\n` : ''),
        {
          appName,
          bundleId,
          appBundleId: bundleId,
          windowTitle: capture.windowTitle,
          fileUri: capture.fileUri,
          sessionAssetUri: capture.sessionAssetUri,
          sharedPath: capture.sharedPath,
          format: capture.format,
          desktopAppleBundleId: bundleId,
          timestamp: new Date().toISOString(),
          latestScreenshot: capture.sessionAssetUri ?? capture.fileUri,
        }
      );
    } catch (error: any) {
      console.error('❌ [ViewApplication] Error:', error);
      return this.formatErrorResult(error.message || ERROR_MESSAGES.SCREENSHOT_FAILED, {
        bundleId: args.bundleId,
      });
    }
  }
}

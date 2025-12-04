import { CallToolResult } from '@aglit-ai/types';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool, extractReasonFromArgs } from '../../desktop/base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';

export class DesktopScreenshotTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_screenshot';
  }

  get name(): string {
    return 'p1_desktop_screenshot';
  }

  get displayName(): string {
    return 'Take Application Screenshot';
  }

  get description(): string {
    return 'Capture a fresh screenshot of an application window by bundle ID. Saves the image to the session assets so you can verify the current UI.';
  }

  get shortDescription(): string {
    return 'Capture application screenshot';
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
            'Bundle identifier of the application to capture (for example "org.blenderfoundation.blender").',
        },
        reason: {
          type: 'string',
          description:
            'Brief explanation of why you are taking this screenshot (e.g. "checking current form state", "verifying button clicked").',
        },
        format: {
          type: 'string',
          enum: ['png', 'jpg'],
          description: 'Image format for the screenshot (default: png).',
          default: 'png',
        },
        filename: {
          type: 'string',
          description:
            'Optional custom filename without extension. A timestamped name is used when omitted.',
        },
        windowId: {
          type: 'number',
          description:
            'Window ID to capture. Use the App View tool to enumerate available windows.',
        },
      },
      required: ['bundleId', 'windowId'],
    };
  }

  public override validateArgs(args: any): void {
    super.validateArgs(args);
    if (!args?.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string');
    }
    if (args.format && !['png', 'jpg'].includes(args.format)) {
      throw new Error('format must be one of: png, jpg');
    }
    if (args.filename && typeof args.filename !== 'string') {
      throw new Error('filename must be a string when provided');
    }
    const normalizedWindowId = this.normalizeWindowId(args.windowId);
    if (normalizedWindowId === undefined) {
      throw new Error('windowId is required and must be a valid window identifier');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.checkMacOS();
      this.validateArgs(args);

      const bundleId: string = args.bundleId.trim();
      const reason: string = extractReasonFromArgs(args, 'Screenshot requested');
      const format: 'png' | 'jpg' = args.format || 'png';
      const filename: string | undefined = args.filename;
      const appName = await this.getAppNameFromBundleId(bundleId);
      const normalizedWindowId = this.normalizeWindowId(args.windowId);
      if (normalizedWindowId === undefined) {
        throw new Error('windowId is required and must be a valid window identifier');
      }
      const targetWindow = await this.desktopService.getWindowById(normalizedWindowId, bundleId);
      const windowId = normalizedWindowId;
      if (!targetWindow) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
          bundleId,
          windowId,
          appName,
        });
      }

      const capture = await this.captureWindowScreenshot(targetWindow, context, {
        appName,
        bundleId,
        format,
        filename,
        recordLatest: true,
      });

      if (!capture) {
        return this.formatErrorResult(
          `No visible windows found for ${appName || bundleId}. Ensure the application is open and Screen Recording permission is enabled for Aglit AI, then try again.`,
          {
            bundleId,
            appName,
            windowId,
            desktopAppleBundleId: bundleId,
          }
        );
      }

      const screenshotPath = capture.screenshotPath;
      if (!screenshotPath) {
        throw new Error('Screenshot path unavailable after capture.');
      }

      const summaryLines = [
        `📷 **${reason}**`,
        `✅ Captured "${capture.windowTitle || 'Untitled'}" from ${capture.appName} (${bundleId}).`,
        `**Bounds:** x:${capture.bounds.x}, y:${capture.bounds.y}, width:${capture.bounds.width}, height:${capture.bounds.height}`,
        `**Screenshot:** \`${screenshotPath}\``,
        'Use this screenshot to verify the current UI state before taking additional actions.',
      ];

      const captureTimestamp = new Date();
      const timestampIso = captureTimestamp.toISOString();
      const streamLabel = timestampIso.substring(11, 19);

      const metadata = {
        action: 'visual_analysis',
        visualTarget: 'app',
        reason,
        bundleId,
        appName: capture.appName,
        windowId: capture.windowId,
        windowTitle: capture.windowTitle,
        bounds: capture.bounds,
        format: capture.format,
        screenshotPath,
        desktopAppleBundleId: bundleId,
        timestamp: timestampIso,
        streamLabel,
      };

      const baseResult = this.formatSuccessResult(summaryLines.join('\n'), undefined, metadata);
      const content = Array.isArray(baseResult.content) ? [...baseResult.content] : [];
      const screenshotSessionUri =
        capture.screenshotSessionAssetUri ??
        this.toSessionAssetUri(screenshotPath) ??
        screenshotPath;
      content.push({
        type: 'resource_link',
        name: capture.windowTitle || capture.appName || 'Screenshot',
        uri: screenshotSessionUri,
        description: capture.windowTitle || capture.appName || 'Application screenshot',
        _meta: {
          'x-type-subtype': 'image',
          sessionAssetUri: screenshotSessionUri,
          screenshotPath,
          desktopAppleBundleId: bundleId,
          bundleId,
          appName: capture.appName,
          windowId: capture.windowId,
        },
      });

      return {
        ...baseResult,
        content,
      };
    } catch (error: any) {
      console.error('❌ [DesktopScreenshot] Error:', error);
      const message =
        error?.message && typeof error.message === 'string'
          ? error.message
          : ERROR_MESSAGES.SCREENSHOT_FAILED;
      return this.formatErrorResult(message, {
        bundleId: args?.bundleId,
        desktopAppleBundleId: args?.bundleId,
      });
    }
  }
}

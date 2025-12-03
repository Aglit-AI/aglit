import { CallToolResult } from '@aglit-ai/types';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool, extractReasonFromArgs } from '../../desktop/base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';

export class AppScreenshotTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_app_screenshot';
  }

  get name(): string {
    return 'p1_app_screenshot';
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
      const windowId = this.normalizeWindowId(args.windowId)!;

      const targetWindow = await this.desktopService.getWindowById(windowId, bundleId);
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
        allowFocus: true,
        // App screenshot should not run vision analysis (keep that in App View)
        generateVision: false,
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

      const desktopVisionCaptures = await this.captureDesktopVisionSnapshots(context, format);

      const summaryLines = [
        `📷 **${reason}**`,
        `✅ Captured "${capture.windowTitle || 'Untitled'}" from ${capture.appName} (${bundleId}).`,
        `**Bounds:** x:${capture.bounds.x}, y:${capture.bounds.y}, width:${capture.bounds.width}, height:${capture.bounds.height}`,
        `**Screenshot:** \`${screenshotPath}\``,
        capture.vision?.indexPath ? `**Elements JSON:** \`${capture.vision.indexPath}\`` : '',
        'Use this screenshot to verify the current UI state before taking additional actions.',
      ].filter(Boolean);

      if (desktopVisionCaptures.length > 0) {
        summaryLines.push('');
        summaryLines.push('Desktop snapshot analysis:');
        desktopVisionCaptures.forEach(capture => {
          summaryLines.push(
            `• Display ${capture.displayId}: Screenshot → \`${capture.screenshotPath}\``
          );
          if (capture.vision?.indexPath) {
            summaryLines.push(`  Elements JSON → \`${capture.vision.indexPath}\``);
          }
        });
      }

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
        reason,
        bundleId,
        appName: capture.appName,
        windowId: capture.windowId,
        windowTitle: capture.windowTitle,
        bounds: capture.bounds,
        format: capture.format,
        screenshotPath,
        elementsJsonPath: capture.vision?.indexPath ?? null,
        visionElementCount: capture.vision?.payload.elements.length ?? 0,
        desktopAppleBundleId: bundleId,
        timestamp: timestampIso,
        streamLabel,
        desktopVision: desktopVisionMetadata,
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

      const visionUri =
        capture.vision?.sessionAssetUri ??
        (capture.vision?.indexPath
          ? this.toSessionAssetUri(capture.vision.indexPath)
          : undefined) ??
        capture.vision?.indexPath;
      if (visionUri && capture.vision?.indexPath) {
        content.push({
          type: 'resource_link',
          name: 'Vision index (index.json)',
          uri: visionUri,
          description: 'Structured UI elements plus OCR text extracted from this screenshot.',
          _meta: {
            bundleId,
            windowId: capture.windowId,
            windowTitle: capture.windowTitle,
            screenshotPath,
            sessionAssetUri: visionUri,
            visionIndexPath: capture.vision.indexPath,
            visionSummary: capture.vision.payload.analysisSummary,
            visionElementCount: capture.vision.payload.elements.length,
          },
        });
      }

      for (const dvCapture of desktopVisionCaptures) {
        const screenshotUri =
          dvCapture.screenshotSessionAssetUri ??
          this.toSessionAssetUri(dvCapture.screenshotPath) ??
          dvCapture.screenshotPath;
        content.push({
          type: 'resource_link',
          name: `Display ${dvCapture.displayId} Screenshot`,
          uri: screenshotUri,
          description: 'Desktop display screenshot',
          _meta: {
            displayId: dvCapture.displayId,
            bounds: dvCapture.bounds,
            screenshotPath: dvCapture.screenshotPath,
            sessionAssetUri: screenshotUri,
          },
        });

        if (dvCapture.vision?.indexPath) {
          const visionUri =
            dvCapture.vision.sessionAssetUri ??
            this.toSessionAssetUri(dvCapture.vision.indexPath) ??
            dvCapture.vision.indexPath;
          content.push({
            type: 'resource_link',
            name: `Display ${dvCapture.displayId} Elements (index.json)`,
            uri: visionUri,
            description: 'Structured UI map for this desktop display.',
            _meta: {
              displayId: dvCapture.displayId,
              sessionAssetUri: visionUri,
              visionSummary: dvCapture.vision.payload.analysisSummary,
              visionElementCount: dvCapture.vision.payload.elements.length,
            },
          });
        }
      }

      return {
        ...baseResult,
        content,
      };
    } catch (error: any) {
      console.error('❌ [AppScreenshot] Error:', error);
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

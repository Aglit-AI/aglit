import { CallToolResult } from '@aglit-ai/types';

import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

export class DesktopViewScreensTool extends BaseDesktopTool {
  get id(): string {
    return '1p_desktop_view_screens';
  }

  get name(): string {
    return '1p_desktop_view_screens';
  }

  get description(): string {
    return 'Capture the current state of every connected display and return per-screen screenshots plus metadata. Ideal for multi-monitor diagnostics or verifying desktop-wide automations.';
  }

  get shortDescription(): string {
    return 'Capture all desktop displays';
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
        format: {
          type: 'string',
          enum: ['png', 'jpg'],
          description: 'Screenshot format for each display capture (default: png).',
          default: 'png',
        },
      },
    };
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.checkMacOS();

    const format: 'png' | 'jpg' = args?.format === 'jpg' ? 'jpg' : 'png';
    const displays = await this.desktopService.getDisplays();

    if (!Array.isArray(displays) || displays.length === 0) {
      return this.formatErrorResult('No connected displays were detected.');
    }

    const captures = [] as Array<{
      displayId: number;
      primary: boolean;
      bounds: { x: number; y: number; width: number; height: number };
      screenshot: {
        fileUri: string;
        sessionAssetUri?: string;
        sharedPath?: string;
        assetPath?: string;
        filename: string;
        format: 'png' | 'jpg';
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
            fileUri: capture.fileUri,
            sessionAssetUri: capture.sessionAssetUri,
            sharedPath: capture.sharedPath,
            assetPath: capture.assetPath,
            filename: capture.filename,
            format: capture.format,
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
      const screenshotRef =
        capture.screenshot.sessionAssetUri ?? capture.screenshot.sharedPath ?? capture.screenshot.fileUri;
      const label = capture.primary ? ' (Primary)' : '';
      lines.push(`**Display ${capture.displayId}${label}**`);
      lines.push(
        `- Bounds: x:${bounds.x}, y:${bounds.y}, width:${bounds.width}, height:${bounds.height}`
      );
      if (screenshotRef) {
        lines.push(`- Screenshot: \`${screenshotRef}\``);
      }
      lines.push('');
    }

    const displayIds = captures.map(capture => capture.displayId);
    const metadata = {
      displays: captures.map(capture => ({
        displayId: capture.displayId,
        primary: capture.primary,
        bounds: capture.bounds,
        screenshot: capture.screenshot,
      })),
      format,
      timestamp: new Date().toISOString(),
    };

    return this.formatSuccessResult(lines.join('\n'), metadata, {
      action: 'view_desktop_screens',
      source: args?.initiatedBy === 'user' ? 'user' : 'automation',
      desktopStreamMode: 'all_displays',
      desktopStreamDisplayIds: displayIds,
      desktopStreamLabel: 'Desktop Screen',
      desktopAppleBundleId: 'desktop.fullscreen',
    });
  }
}

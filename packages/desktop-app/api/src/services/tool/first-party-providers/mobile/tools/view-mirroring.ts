import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { DesktopService } from '../../desktop/desktop-service';
import { BaseMobileTool } from '../base-mobile-tool';
import { MobileService } from '../mobile-service';
import { IPHONE_MIRRORING_APP_NAME, IPHONE_MIRRORING_BUNDLE_ID } from '../constants';

export class ViewIPhoneMirroringTool extends BaseMobileTool {
  constructor(desktopService: DesktopService, mobileService: MobileService) {
    super(desktopService, mobileService);
  }

  get id(): string {
    return '1p_mobile_view_mirroring';
  }

  get name(): string {
    return '1p_mobile_view_mirroring';
  }

  get description(): string {
    return 'Capture the current iPhone Mirroring window to verify the physical device UI.';
  }

  get shortDescription(): string {
    return 'Snapshot mirrored device';
  }

  get autoExecute(): boolean {
    return true;
  }

  override get desktopAppleBundleId(): string | undefined {
    return IPHONE_MIRRORING_BUNDLE_ID;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        format: {
          type: 'string',
          enum: ['png', 'jpg'],
          description: 'Screenshot format (default: png).',
          default: 'png',
        },
        windowId: {
          type: 'number',
          description: 'Optional target window ID if multiple mirrored devices are open.',
        },
      },
    };
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const format: 'png' | 'jpg' = args?.format === 'jpg' ? 'jpg' : 'png';
      const windowId = typeof args?.windowId === 'number' ? args.windowId : undefined;

      const bundleId = IPHONE_MIRRORING_BUNDLE_ID;
      const appName = IPHONE_MIRRORING_APP_NAME;
      const windows = await this.desktopService.getWindows(bundleId);
      const targetWindow = windowId
        ? windows.find(win => win.id === windowId)
        : windows[0];

      if (!targetWindow) {
        return this.formatErrorResult(
          'No active mirroring window found. Make sure iPhone Mirroring is open and a device is connected.',
          { bundleId, windowId }
        );
      }

      const capture = await this.captureWindowScreenshot(targetWindow, context, {
        bundleId,
        appName,
        format,
        recordLatest: true,
      });

      const summary = [
        `📸 Captured ${appName} window \`${capture.windowId}\`.`,
        `• Screenshot: \`${capture.sessionAssetUri ?? capture.fileUri}\``,
        `• Bounds: ${capture.bounds.width}×${capture.bounds.height} at (${capture.bounds.x}, ${capture.bounds.y})`,
      ];

      return {
        content: [
          {
            type: 'text',
            text: summary.join('\n'),
            mimeType: 'text/markdown',
          },
        ],
        isError: false,
        _meta: {
          desktopAppleBundleId: bundleId,
          windowId: capture.windowId,
          screenshot: {
            sessionAssetUri: capture.sessionAssetUri,
            fileUri: capture.fileUri,
            sharedPath: capture.sharedPath,
            format: capture.format,
          },
        },
      };
    } catch (error: any) {
      return this.formatErrorResult(error?.message || String(error));
    }
  }
}

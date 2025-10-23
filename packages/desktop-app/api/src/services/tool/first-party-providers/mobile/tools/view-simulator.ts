import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseMobileTool } from '../base-mobile-tool';
import { DesktopService } from '../../desktop/desktop-service';
import { MobileService } from '../mobile-service';

export class ViewSimulatorTool extends BaseMobileTool {
  public readonly browserStreamLabel = 'Mobile Simulator';

  constructor(desktopService: DesktopService, mobileService: MobileService) {
    super(desktopService, mobileService);
  }

  get id(): string {
    return '1p_mobile_view_simulator';
  }

  get name(): string {
    return '1p_mobile_view_simulator';
  }

  get description(): string {
    return 'Capture a fresh screenshot of the active simulator/emulator for visual verification.';
  }

  get shortDescription(): string {
    return 'View simulator screenshot';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        platform: {
          type: 'string',
          enum: ['ios', 'android'],
          description: 'Platform to capture (default: ios).',
          default: 'ios',
        },
        udidOrSerial: {
          type: 'string',
          description: 'Optional simulator UDID or Android serial if multiple devices are attached.',
        },
        format: {
          type: 'string',
          enum: ['png', 'jpg'],
          description: 'Screenshot format (default: png).',
          default: 'png',
        },
        label: {
          type: 'string',
          description: 'Optional label included in metadata to help identify the screenshot.',
        },
      },
    };
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const platform = this.resolvePlatform(args.platform);
      const bundleId = this.resolveBundleId(platform);
      const asset = await this.captureAndPersistScreenshot(
        platform,
        {
          udidOrSerial:
            typeof args.udidOrSerial === 'string' && args.udidOrSerial.trim().length > 0
              ? args.udidOrSerial.trim()
              : undefined,
          format: args.format === 'jpg' ? 'jpg' : 'png',
          label: typeof args.label === 'string' ? args.label : undefined,
        },
        context
      );

      const infoLines = [
        `📸 Captured ${platform === 'ios' ? 'iOS Simulator' : 'Android Emulator'} screenshot.`,
        '',
        asset.sessionAssetUri
          ? `• Session asset: \`${asset.sessionAssetUri}\``
          : `• File URI: \`${asset.fileUri}\``,
        asset.sharedPath ? `• Shared path: \`${asset.sharedPath}\`` : '',
        typeof args.label === 'string' && args.label.trim().length > 0
          ? `• Label: ${args.label.trim()}`
          : '',
      ].filter(Boolean);

      return {
        content: [
          {
            type: 'text',
            text: infoLines.join('\n'),
            mimeType: 'text/markdown',
          },
        ],
        isError: false,
        _meta: {
          desktopAppleBundleId: bundleId,
          screenshot: asset,
          platform,
        },
      };
    } catch (error: any) {
      return this.formatErrorResult(error?.message || String(error), {
        platform: args?.platform ?? 'ios',
      });
    }
  }
}

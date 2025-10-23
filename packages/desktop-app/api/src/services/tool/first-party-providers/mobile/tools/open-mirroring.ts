import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { DesktopService } from '../../desktop/desktop-service';
import { BaseMobileTool } from '../base-mobile-tool';
import { MobileService } from '../mobile-service';
import { IPHONE_MIRRORING_APP_NAME, IPHONE_MIRRORING_BUNDLE_ID } from '../constants';

export class OpenIPhoneMirroringTool extends BaseMobileTool {
  constructor(desktopService: DesktopService, mobileService: MobileService) {
    super(desktopService, mobileService);
  }

  get id(): string {
    return '1p_mobile_open_mirroring';
  }

  get name(): string {
    return '1p_mobile_open_mirroring';
  }

  get description(): string {
    return 'Launch and focus the macOS iPhone Mirroring app so you can interact with a physical iPhone using existing desktop automation tools.';
  }

  get shortDescription(): string {
    return 'Open iPhone Mirroring';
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
        waitForWindow: {
          type: 'boolean',
          description: 'Wait until a mirrored window appears before returning.',
          default: true,
        },
        timeoutMs: {
          type: 'number',
          description: 'Maximum time in milliseconds to wait for the mirrored window (default 20s).',
        },
      },
    };
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const waitForWindow = args?.waitForWindow !== false;
      const timeoutMs =
        typeof args?.timeoutMs === 'number' && args.timeoutMs > 0 ? args.timeoutMs : undefined;

      const info = await this.mobileService.openIPhoneMirroringApp({
        waitForWindow,
        timeoutMs,
      });

      const lines = [
        `🪄 **${IPHONE_MIRRORING_APP_NAME} ready**`,
        '',
        `• Bundle ID: \`${info.bundleId}\``,
        `• Mirrored windows detected: ${info.windowCount}`,
        '',
        'Use desktop automation tools (click, type, scroll, screenshots) with this bundle ID to control the mirrored device.',
      ];

      return {
        content: [
          {
            type: 'text',
            text: lines.join('\n'),
            mimeType: 'text/markdown',
          },
        ],
        isError: false,
        _meta: {
          desktopAppleBundleId: info.bundleId,
          appName: info.appName,
        },
      };
    } catch (error: any) {
      return this.formatErrorResult(error?.message || String(error));
    }
  }
}

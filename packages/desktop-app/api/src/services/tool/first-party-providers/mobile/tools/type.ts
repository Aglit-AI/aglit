import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseMobileTool } from '../base-mobile-tool';
import { DesktopService } from '../../desktop/desktop-service';
import { MobileService } from '../mobile-service';

export class TypeMobileTool extends BaseMobileTool {
  constructor(desktopService: DesktopService, mobileService: MobileService) {
    super(desktopService, mobileService);
  }

  get id(): string {
    return '1p_mobile_type';
  }

  get name(): string {
    return '1p_mobile_type';
  }

  get description(): string {
    return 'Type text into the focused element within the simulator or emulator. Optionally submit with Return/Enter.';
  }

  get shortDescription(): string {
    return 'Type on device keyboard';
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
          description: 'Platform to control (default: ios).',
          default: 'ios',
        },
        text: {
          type: 'string',
          description: 'Text to type into the currently focused field.',
        },
        udidOrSerial: {
          type: 'string',
          description: 'Optional simulator UDID or Android serial if multiple devices are attached.',
        },
        pressReturn: {
          type: 'boolean',
          description: 'Press Return/Enter after typing.',
          default: false,
        },
      },
      required: ['text'],
    };
  }

  validateArgs(args: any): void {
    if (!args.text || typeof args.text !== 'string') {
      throw new Error('text is required and must be a string.');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const platform = this.resolvePlatform(args.platform);
      const targetId: string | undefined =
        typeof args.udidOrSerial === 'string' && args.udidOrSerial.trim().length > 0
          ? args.udidOrSerial.trim()
          : undefined;

      if (platform === 'ios') {
        await this.mobileService.typeIOS(args.text, {
          udid: targetId,
          pressReturn: Boolean(args.pressReturn),
        });
      } else {
        await this.mobileService.typeAndroid(args.text, {
          serial: targetId,
          pressEnter: Boolean(args.pressReturn),
        });
      }

      const bundleIdForStreaming = this.resolveBundleId(platform);
      const messageLines = [
        `⌨️ Typed \`${args.text}\` on the ${platform === 'ios' ? 'iOS Simulator' : 'Android Emulator'}.`,
        args.pressReturn ? '↩️ Return/Enter key was also pressed.' : '',
      ].filter(Boolean);

      return {
        content: [
          {
            type: 'text',
            text: messageLines.join('\n'),
            mimeType: 'text/markdown',
          },
        ],
        isError: false,
        _meta: {
          desktopAppleBundleId: bundleIdForStreaming,
          text: args.text,
          platform,
          udidOrSerial: targetId,
        },
      };
    } catch (error: any) {
      return this.formatErrorResult(error?.message || String(error), {
        platform: args?.platform ?? 'ios',
      });
    }
  }
}

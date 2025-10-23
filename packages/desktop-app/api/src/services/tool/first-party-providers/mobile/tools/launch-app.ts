import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseMobileTool } from '../base-mobile-tool';
import { DesktopService } from '../../desktop/desktop-service';
import { MobileService } from '../mobile-service';

export class LaunchMobileAppTool extends BaseMobileTool {
  constructor(desktopService: DesktopService, mobileService: MobileService) {
    super(desktopService, mobileService);
  }

  get id(): string {
    return '1p_mobile_launch_app';
  }

  get name(): string {
    return '1p_mobile_launch_app';
  }

  get description(): string {
    return 'Launch a specific bundle/package inside the active simulator or emulator.';
  }

  get shortDescription(): string {
    return 'Launch simulator app';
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
          description: 'Mobile platform to target (default: ios).',
          default: 'ios',
        },
        bundleId: {
          type: 'string',
          description:
            'App bundle identifier (iOS) or package name (Android). Examples: "com.apple.Preferences", "com.example.myapp".',
        },
        udidOrSerial: {
          type: 'string',
          description: 'Specific simulator UDID or Android device serial. Defaults to the first booted device.',
        },
        waitForDebugger: {
          type: 'boolean',
          description: 'Wait for a debugger to attach before continuing (iOS only).',
          default: false,
        },
      },
      required: ['bundleId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string.');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const platform = this.resolvePlatform(args.platform);
      const bundleId: string = args.bundleId;
      const targetId =
        typeof args.udidOrSerial === 'string' && args.udidOrSerial.trim().length > 0
          ? args.udidOrSerial.trim()
          : undefined;

      if (platform === 'ios') {
        await this.mobileService.launchIOSApp(bundleId, {
          udid: targetId,
          waitForDebugger: Boolean(args.waitForDebugger),
        });
      } else {
        await this.mobileService.launchAndroidApp(bundleId, { serial: targetId });
      }

      const bundleIdForStreaming = this.resolveBundleId(platform);
      const messageLines = [
        `🚀 Launched \`${bundleId}\` on the ${platform === 'ios' ? 'iOS Simulator' : 'Android Emulator'}.`,
        '',
        'Use tap/type/mobile scripting tools to continue the flow.',
      ];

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
          bundleId,
          targetId,
        },
      };
    } catch (error: any) {
      return this.formatErrorResult(error?.message || String(error), {
        bundleId: args?.bundleId,
        platform: args?.platform ?? 'ios',
      });
    }
  }
}

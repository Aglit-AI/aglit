import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseMobileTool } from '../base-mobile-tool';
import { DesktopService } from '../../desktop/desktop-service';
import { MobileService } from '../mobile-service';

export class OpenSimulatorTool extends BaseMobileTool {
  constructor(desktopService: DesktopService, mobileService: MobileService) {
    super(desktopService, mobileService);
  }

  get id(): string {
    return '1p_mobile_open_simulator';
  }

  get name(): string {
    return '1p_mobile_open_simulator';
  }

  get description(): string {
    return 'Boot and focus an iOS Simulator or Android Emulator so you can automate native app flows. Automatically waits for the simulator to be ready.';
  }

  get shortDescription(): string {
    return 'Open mobile simulator';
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
        deviceName: {
          type: 'string',
          description: 'Exact simulator device name (iOS only). Example: "iPhone 15 Pro".',
        },
        osVersion: {
          type: 'string',
          description: 'Optional runtime version filter (iOS only). Example: "iOS 17".',
        },
        eraseBeforeBoot: {
          type: 'boolean',
          description: 'Erase simulator data before boot (iOS only).',
          default: false,
        },
        androidAvdName: {
          type: 'string',
          description: 'Android Virtual Device name. Defaults to the first available AVD.',
        },
        coldBoot: {
          type: 'boolean',
          description: 'Perform a clean boot without loading snapshots (Android only).',
          default: false,
        },
        waitForBoot: {
          type: 'boolean',
          description: 'Wait for the simulator/emulator to finish booting before returning.',
          default: true,
        },
        timeoutMs: {
          type: 'number',
          description: 'Maximum time to wait for boot completion in milliseconds.',
        },
      },
    };
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const platform = this.resolvePlatform(args.platform);
      const waitForBoot =
        typeof args.waitForBoot === 'boolean' ? args.waitForBoot : true;
      const timeoutMs =
        typeof args.timeoutMs === 'number' && args.timeoutMs > 0 ? args.timeoutMs : undefined;

      const simulator =
        platform === 'ios'
          ? await this.mobileService.ensureIOSSimulator({
              deviceName: typeof args.deviceName === 'string' ? args.deviceName : undefined,
              osVersion: typeof args.osVersion === 'string' ? args.osVersion : undefined,
              eraseBeforeBoot: Boolean(args.eraseBeforeBoot),
              waitForBoot,
              timeoutMs,
            })
          : await this.mobileService.ensureAndroidEmulator({
              avdName: typeof args.androidAvdName === 'string' ? args.androidAvdName : undefined,
              coldBoot: Boolean(args.coldBoot),
              waitForBoot,
              timeoutMs,
            });

      const bundleId = this.resolveBundleId(platform);
      const summaryLines = [
        `✅ **${platform === 'ios' ? 'iOS Simulator' : 'Android Emulator'} ready**`,
        '',
        `• Device: ${simulator.name}`,
        `• Runtime: ${simulator.runtime}`,
        `• State: ${simulator.state}`,
        `• Identifier: \`${simulator.udid}\``,
        '',
        'You can now launch apps, tap UI elements, and capture screenshots with other mobile tools.',
      ];

      return {
        content: [
          {
            type: 'text',
            text: summaryLines.join('\n'),
            mimeType: 'text/markdown',
          },
        ],
        isError: false,
        _meta: {
          simulator,
          desktopAppleBundleId: bundleId,
          appName: platform === 'ios' ? 'iOS Simulator' : 'Android Emulator',
        },
      };
    } catch (error: any) {
      return this.formatErrorResult(error?.message || String(error), {
        platform: args?.platform ?? 'ios',
      });
    }
  }
}

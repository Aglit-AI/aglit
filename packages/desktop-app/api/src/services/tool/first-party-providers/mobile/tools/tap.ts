import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseMobileTool } from '../base-mobile-tool';
import { DesktopService } from '../../desktop/desktop-service';
import { MobileService } from '../mobile-service';

export class TapMobileTool extends BaseMobileTool {
  constructor(desktopService: DesktopService, mobileService: MobileService) {
    super(desktopService, mobileService);
  }

  get id(): string {
    return '1p_mobile_tap';
  }

  get name(): string {
    return '1p_mobile_tap';
  }

  get description(): string {
    return 'Tap anywhere on the simulator/emulator screen using absolute coordinates.';
  }

  get shortDescription(): string {
    return 'Tap on device screen';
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
        x: {
          type: 'number',
          description: 'X coordinate in screen pixels.',
        },
        y: {
          type: 'number',
          description: 'Y coordinate in screen pixels.',
        },
        udidOrSerial: {
          type: 'string',
          description: 'Optional simulator UDID or Android serial if multiple devices are attached.',
        },
        gesture: {
          type: 'string',
          enum: ['tap', 'doubleTap', 'twoFingerTap'],
          description: 'iOS-only: gesture type to perform (default: tap).',
          default: 'tap',
        },
      },
      required: ['x', 'y'],
    };
  }

  validateArgs(args: any): void {
    if (typeof args.x !== 'number' || typeof args.y !== 'number') {
      throw new Error('x and y coordinates are required and must be numbers.');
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
        await this.mobileService.tapIOS(args.x, args.y, {
          udid: targetId,
          gesture: args.gesture,
        });
      } else {
        await this.mobileService.tapAndroid(args.x, args.y, { serial: targetId });
      }

      const bundleIdForStreaming = this.resolveBundleId(platform);
      const message = `👆 Tap at (${Math.round(args.x)}, ${Math.round(args.y)}) sent to ${
        platform === 'ios' ? 'iOS Simulator' : 'Android Emulator'
      }.`;

      return {
        content: [
          {
            type: 'text',
            text: message,
            mimeType: 'text/markdown',
          },
        ],
        isError: false,
        _meta: {
          desktopAppleBundleId: bundleIdForStreaming,
          x: args.x,
          y: args.y,
          platform,
          udidOrSerial: targetId,
        },
      };
    } catch (error: any) {
      return this.formatErrorResult(error?.message || String(error), {
        platform: args?.platform ?? 'ios',
        x: args?.x,
        y: args?.y,
      });
    }
  }
}

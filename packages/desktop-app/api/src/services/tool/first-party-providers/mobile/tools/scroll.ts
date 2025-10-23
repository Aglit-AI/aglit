import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseMobileTool } from '../base-mobile-tool';
import { DesktopService } from '../../desktop/desktop-service';
import { MobileService } from '../mobile-service';

type ScrollDirection = 'up' | 'down' | 'left' | 'right';

export class ScrollMobileTool extends BaseMobileTool {
  constructor(desktopService: DesktopService, mobileService: MobileService) {
    super(desktopService, mobileService);
  }

  get id(): string {
    return '1p_mobile_scroll';
  }

  get name(): string {
    return '1p_mobile_scroll';
  }

  get description(): string {
    return 'Perform a swipe/scroll gesture on the simulator or emulator.';
  }

  get shortDescription(): string {
    return 'Swipe/scroll gesture';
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
        fromX: {
          type: 'number',
          description: 'Start X coordinate in screen pixels. Required if direction is not provided.',
        },
        fromY: {
          type: 'number',
          description: 'Start Y coordinate in screen pixels. Required if direction is not provided.',
        },
        toX: {
          type: 'number',
          description: 'End X coordinate in screen pixels. Required if direction is not provided.',
        },
        toY: {
          type: 'number',
          description: 'End Y coordinate in screen pixels. Required if direction is not provided.',
        },
        direction: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          description:
            'Optional direction helper. When set, the tool calculates from/to coordinates using the provided distance.',
        },
        distance: {
          type: 'number',
          description: 'Pixel distance for directional swipes (default: 220).',
        },
        durationMs: {
          type: 'number',
          description: 'Swipe duration in milliseconds (default: 500).',
        },
        udidOrSerial: {
          type: 'string',
          description: 'Optional simulator UDID or Android serial if multiple devices are attached.',
        },
      },
    };
  }

  validateArgs(args: any): void {
    const hasDirection = typeof args.direction === 'string';
    const hasCoordinates =
      typeof args.fromX === 'number' &&
      typeof args.fromY === 'number' &&
      typeof args.toX === 'number' &&
      typeof args.toY === 'number';

    if (!hasDirection && !hasCoordinates) {
      throw new Error(
        'Provide either explicit coordinates (fromX/fromY/toX/toY) or a direction with optional distance.'
      );
    }
  }

  private computeCoordinates(args: any): { fromX: number; fromY: number; toX: number; toY: number } {
    const hasDirection = typeof args.direction === 'string';
    if (!hasDirection) {
      return {
        fromX: args.fromX,
        fromY: args.fromY,
        toX: args.toX,
        toY: args.toY,
      };
    }

    const direction = args.direction as ScrollDirection;
    const distance = typeof args.distance === 'number' ? args.distance : 220;
    const originX = typeof args.fromX === 'number' ? args.fromX : 200;
    const originY = typeof args.fromY === 'number' ? args.fromY : 400;

    switch (direction) {
      case 'up':
        return {
          fromX: originX,
          fromY: originY,
          toX: originX,
          toY: originY - distance,
        };
      case 'down':
        return {
          fromX: originX,
          fromY: originY,
          toX: originX,
          toY: originY + distance,
        };
      case 'left':
        return {
          fromX: originX,
          fromY: originY,
          toX: originX - distance,
          toY: originY,
        };
      case 'right':
      default:
        return {
          fromX: originX,
          fromY: originY,
          toX: originX + distance,
          toY: originY,
        };
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const platform = this.resolvePlatform(args.platform);
      const targetId: string | undefined =
        typeof args.udidOrSerial === 'string' && args.udidOrSerial.trim().length > 0
          ? args.udidOrSerial.trim()
          : undefined;

      const { fromX, fromY, toX, toY } = this.computeCoordinates(args);
      const durationMs =
        typeof args.durationMs === 'number' && args.durationMs > 0 ? args.durationMs : 500;

      if (platform === 'ios') {
        await this.mobileService.swipeIOS(fromX, fromY, toX, toY, {
          udid: targetId,
          durationMs,
        });
      } else {
        await this.mobileService.swipeAndroid(fromX, fromY, toX, toY, {
          serial: targetId,
          durationMs,
        });
      }

      const bundleIdForStreaming = this.resolveBundleId(platform);
      const message = `🌀 Swipe ${platform === 'ios' ? 'on iOS Simulator' : 'on Android Emulator'}: (${Math.round(
        fromX
      )}, ${Math.round(fromY)}) → (${Math.round(toX)}, ${Math.round(toY)}) in ${durationMs}ms.`;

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
          fromX,
          fromY,
          toX,
          toY,
          durationMs,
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

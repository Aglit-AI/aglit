import { CallToolResult } from '@aglit-ai/types';

import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/**
 * Desktop scroll tool - scrolls anywhere on the desktop using absolute coordinates
 */
export class DesktopScrollTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_scroll';
  }

  get name(): string {
    return 'p1_desktop_scroll';
  }

  get displayName(): string {
    return 'Scroll on Desktop';
  }

  get description(): string {
    return 'Scroll anywhere on the desktop. Useful for panning long documents, image viewers, or canvas surfaces when no specific app context is required.';
  }

  get shortDescription(): string {
    return 'Desktop scroll';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        direction: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          description: 'Direction to scroll',
        },
        amount: {
          type: 'number',
          description: 'Amount to scroll in pixels (default: 100, range: 1-1000)',
          default: 100,
          minimum: 1,
          maximum: 1000,
        },
        x: {
          type: 'number',
          description:
            'Optional X coordinate where the scroll should originate (defaults to current cursor position)',
        },
        y: {
          type: 'number',
          description:
            'Optional Y coordinate where the scroll should originate (defaults to current cursor position)',
        },
      },
      required: ['direction'],
    };
  }

  validateArgs(args: any): void {
    if (!args.direction || !['up', 'down', 'left', 'right'].includes(args.direction)) {
      throw new Error('direction must be one of: up, down, left, right');
    }

    if (args.amount !== undefined) {
      if (typeof args.amount !== 'number' || args.amount < 1 || args.amount > 1000) {
        throw new Error('amount must be a number between 1 and 1000 pixels');
      }
    }

    if (args.x !== undefined && (typeof args.x !== 'number' || args.x < 0)) {
      throw new Error('x must be a non-negative number');
    }

    if (args.y !== undefined && (typeof args.y !== 'number' || args.y < 0)) {
      throw new Error('y must be a non-negative number');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.desktopService.checkPlatformSupported();
      this.validateArgs(args);

      const direction = args.direction as ScrollDirection;
      const amount: number = typeof args.amount === 'number' ? args.amount : 100;
      const x = typeof args.x === 'number' ? args.x : undefined;
      const y = typeof args.y === 'number' ? args.y : undefined;

      if (x !== undefined && y !== undefined) {
        const validation = await this.desktopService.validateCoordinates(x, y);
        if (!validation.valid) {
          return this.formatErrorResult(
            `Invalid coordinates: ${validation.reason || ERROR_MESSAGES.INVALID_COORDINATES}`,
            { direction, amount, x, y, validation }
          );
        }

        await this.desktopService.moveCursor(x, y);
        await new Promise(resolve => setTimeout(resolve, 50));
      }

      await this.desktopService.scroll(amount, direction);
      const method = this.desktopService.getAutomationMethod();
      const locationSummary =
        x !== undefined && y !== undefined
          ? `at (${Math.round(x)}, ${Math.round(y)})`
          : 'at cursor';

      // Capture desktop frame after scroll if we have context
      if (context?.agentId && context?.sessionId) {
        try {
          const { deriveDesktopStreamId } = await import(
            '../../../../provider/support/tool-event-service'
          );

          // Determine which display to capture based on scroll location
          let displayId = '1'; // Default to primary display
          if (x !== undefined && y !== undefined) {
            const displays = await this.desktopService.getDisplays();
            for (const display of displays) {
              const bounds = display.bounds;
              if (
                x >= bounds.x &&
                x < bounds.x + bounds.width &&
                y >= bounds.y &&
                y < bounds.y + bounds.height
              ) {
                displayId = display.id;
                break;
              }
            }
          }

          const streamId = deriveDesktopStreamId(context.sessionId, { displayId });
          await this.desktopService.captureDesktopFrame({
            agentId: context.agentId,
            sessionId: context.sessionId,
            streamId,
            displayId,
          });
        } catch (error) {
          console.warn('⚠️  [DesktopScroll] Failed to capture frame:', error);
        }
      }

      const source = args?.initiatedBy === 'user' ? 'user' : 'automation';
      const toolReason = `Scroll ${direction} ${amount}px`;

      // Determine displayId for frontend stream matching
      let resolvedDisplayId: string | undefined;
      if (x !== undefined && y !== undefined) {
        const displays = await this.desktopService.getDisplays();
        for (const display of displays) {
          const bounds = display.bounds;
          if (
            x >= bounds.x &&
            x < bounds.x + bounds.width &&
            y >= bounds.y &&
            y < bounds.y + bounds.height
          ) {
            resolvedDisplayId = display.id;
            break;
          }
        }
      }
      if (!resolvedDisplayId) {
        const displays = await this.desktopService.getDisplays();
        const primary = displays.find(d => d.primary) ?? displays[0];
        resolvedDisplayId = primary?.id ?? '1';
      }

      return this.formatSuccessResult(
        `Scrolled ${direction} by ${amount}px ${locationSummary}\n\n` +
          `**Direction:** ${direction}\n` +
          `**Amount:** ${amount}px\n` +
          `**Location:** ${locationSummary}\n` +
          `**Method:** ${method}`,
        {
          direction,
          amount,
          x,
          y,
          method,
          timestamp: new Date().toISOString(),
        },
        {
          action: 'scroll',
          direction,
          amount,
          source,
          toolReason,
          // Include displayId at top level for frontend stream matching
          displayId: resolvedDisplayId,
          display: resolvedDisplayId,
        }
      );
    } catch (error: any) {
      console.error('❌ [DesktopScroll] Error performing scroll:', error);
      return this.formatErrorResult(error?.message || 'Scroll operation failed', {
        direction: args?.direction,
        amount: args?.amount,
        x: args?.x,
        y: args?.y,
      });
    }
  }
}

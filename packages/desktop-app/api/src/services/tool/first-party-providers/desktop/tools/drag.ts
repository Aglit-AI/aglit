import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';

/**
 * Drag tool - performs drag operation from start to end coordinates
 */
export class DragTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_drag';
  }

  get name(): string {
    return 'p1_desktop_drag';
  }

  get displayName(): string {
    return 'Drag on Desktop';
  }

  get description(): string {
    return 'Drag from start coordinates to end coordinates on the desktop. Useful for drag-and-drop operations, reordering items, or moving UI elements. Use get_displays to see display bounds and get_cursor_position to find coordinates.';
  }

  get shortDescription(): string {
    return 'Drag between desktop coordinates';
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
        startX: {
          type: 'number',
          description: 'Starting X coordinate (pixels from left edge of primary display)',
        },
        startY: {
          type: 'number',
          description: 'Starting Y coordinate (pixels from top edge of primary display)',
        },
        endX: {
          type: 'number',
          description: 'Ending X coordinate (pixels from left edge of primary display)',
        },
        endY: {
          type: 'number',
          description: 'Ending Y coordinate (pixels from top edge of primary display)',
        },
        duration: {
          type: 'number',
          description: 'Duration of drag in milliseconds (default: 500, range: 100-2000)',
          default: 500,
          minimum: 100,
          maximum: 2000,
        },
      },
      required: ['startX', 'startY', 'endX', 'endY'],
    };
  }

  validateArgs(args: any): void {
    if (typeof args.startX !== 'number' || typeof args.startY !== 'number') {
      throw new Error('startX and startY must be numbers');
    }

    if (typeof args.endX !== 'number' || typeof args.endY !== 'number') {
      throw new Error('endX and endY must be numbers');
    }

    if (args.startX < 0 || args.startY < 0 || args.endX < 0 || args.endY < 0) {
      throw new Error('Coordinates must be non-negative');
    }

    if (args.duration !== undefined) {
      if (typeof args.duration !== 'number' || args.duration < 100 || args.duration > 2000) {
        throw new Error('duration must be a number between 100 and 2000 milliseconds');
      }
    }
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check platform compatibility
      this.desktopService.checkPlatformSupported();

      // Validate arguments
      this.validateArgs(args);

      const startX = args.startX;
      const startY = args.startY;
      const endX = args.endX;
      const endY = args.endY;
      const duration = args.duration || 500;

      // Validate both start and end coordinates
      const startValidation = await this.desktopService.validateCoordinates(startX, startY);
      if (!startValidation.valid) {
        return this.formatErrorResult(
          `Invalid start coordinates: ${startValidation.reason || ERROR_MESSAGES.INVALID_COORDINATES}`,
          { startX, startY, validation: startValidation }
        );
      }

      const endValidation = await this.desktopService.validateCoordinates(endX, endY);
      if (!endValidation.valid) {
        return this.formatErrorResult(
          `Invalid end coordinates: ${endValidation.reason || ERROR_MESSAGES.INVALID_COORDINATES}`,
          { endX, endY, validation: endValidation }
        );
      }

      console.log(
        `🖱️  [Drag] Dragging from (${startX}, ${startY}) to (${endX}, ${endY}) over ${duration}ms`
      );

      // Delegate to platform-specific automation implementation
      await this.desktopService.drag(startX, startY, endX, endY);

      const method = this.desktopService.getAutomationMethod();
      console.log(`✅ [Drag] Drag performed using ${method}`);

      const distance = Math.sqrt(Math.pow(endX - startX, 2) + Math.pow(endY - startY, 2));

      return this.formatSuccessResult(
        `Drag operation completed\n\n` +
          `**Start:** (${startX}, ${startY})\n` +
          `**End:** (${endX}, ${endY})\n` +
          `**Distance:** ${Math.round(distance)}px\n` +
          `**Duration:** ${duration}ms\n` +
          `**Method:** ${method}`,
        {
          startX,
          startY,
          endX,
          endY,
          distance: Math.round(distance),
          duration,
          method,
          timestamp: new Date().toISOString(),
        }
      );
    } catch (error: any) {
      console.error(`❌ [Drag] Error:`, error);
      return this.formatErrorResult(error.message || 'Drag operation failed', {
        startX: args.startX,
        startY: args.startY,
        endX: args.endX,
        endY: args.endY,
        duration: args.duration,
      });
    }
  }
}

import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { dispatchDirectMacDrag } from '../utils/direct-macos-input';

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
    return 'Drag from (startX,startY) to (endX,endY). Use get_displays for display bounds.';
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

      let method = this.desktopService.getAutomationMethod();
      let inputMode: 'direct' | 'global_event' = 'global_event';
      try {
        const dispatched = await dispatchDirectMacDrag(startX, startY, endX, endY);
        if (dispatched) {
          method = 'direct_macos_helper';
          inputMode = 'direct';
        } else {
          await this.desktopService.drag(startX, startY, endX, endY);
          method = this.desktopService.getAutomationMethod();
        }
      } catch (directError) {
        console.warn(
          '⚠️  [Drag] Direct macOS drag failed; falling back to standard automation:',
          directError instanceof Error ? directError.message : directError
        );
        await this.desktopService.drag(startX, startY, endX, endY);
        method = this.desktopService.getAutomationMethod();
      }
      console.log(`✅ [Drag] Drag performed using ${method}`);

      const distance = Math.sqrt(Math.pow(endX - startX, 2) + Math.pow(endY - startY, 2));

      return this.formatSuccessResult(
        `Drag operation completed\n\n` +
          `**Start:** (${startX}, ${startY})\n` +
          `**End:** (${endX}, ${endY})\n` +
          `**Distance:** ${Math.round(distance)}px\n` +
          `**Duration:** ${duration}ms\n` +
          `**Method:** ${method}\n` +
          `**Input Mode:** ${
            inputMode === 'direct'
              ? 'Direct macOS helper (no explicit focus)'
              : 'Global event stream'
          }`,
        {
          startX,
          startY,
          endX,
          endY,
          distance: Math.round(distance),
          duration,
          method,
          inputMode,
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

import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';

/**
 * Drag tool - performs drag operation from start to end coordinates
 */
export class DragTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_drag';
  }

  get name(): string {
    return '1p_desktop_drag';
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
    return true;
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
      // Check macOS compatibility
      this.checkMacOS();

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

      console.log(`🖱️  [Drag] Dragging from (${startX}, ${startY}) to (${endX}, ${endY}) over ${duration}ms`);

      // Try cliclick first for better multi-monitor support
      const hasCliclick = await this.desktopService.hasCliclick();
      let method = 'unknown';

      if (hasCliclick) {
        await this.performCliclickDrag(startX, startY, endX, endY, duration);
        method = 'cliclick';
        console.log(`✅ [Drag] Drag performed using cliclick`);
      } else {
        await this.performAppleScriptDrag(startX, startY, endX, endY);
        method = 'applescript';
        console.log(`✅ [Drag] Drag performed using AppleScript`);
        console.log(
          `ℹ️  [Drag] For better multi-monitor support, install cliclick: brew install cliclick`
        );
      }

      const distance = Math.sqrt(Math.pow(endX - startX, 2) + Math.pow(endY - startY, 2));

      return this.formatSuccessResult(
        `Drag operation completed\n\n` +
          `**Start:** (${startX}, ${startY})\n` +
          `**End:** (${endX}, ${endY})\n` +
          `**Distance:** ${Math.round(distance)}px\n` +
          `**Duration:** ${duration}ms\n` +
          `**Method:** ${method}\n` +
          `${!hasCliclick ? '\n**Tip:** Install cliclick for better multi-monitor support: `brew install cliclick`' : ''}`,
        {
          startX,
          startY,
          endX,
          endY,
          distance: Math.round(distance),
          duration,
          method,
          hasCliclick,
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

  /**
   * Perform drag using cliclick
   */
  private async performCliclickDrag(
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    duration: number
  ): Promise<void> {
    // cliclick drag: dd (drag down) followed by movement and du (drag up)
    // Move to start position
    await this.executeCliclick(`m:${startX},${startY}`);

    // Small delay to ensure cursor is at start position
    await new Promise(resolve => setTimeout(resolve, 50));

    // Press down (start drag)
    await this.executeCliclick(`dd:${startX},${startY}`);

    // Calculate intermediate steps for smooth drag
    const steps = Math.max(5, Math.floor(duration / 50)); // At least 5 steps
    const stepDuration = duration / steps;
    const deltaX = (endX - startX) / steps;
    const deltaY = (endY - startY) / steps;

    // Move in steps to end position
    for (let i = 1; i <= steps; i++) {
      const currentX = Math.round(startX + deltaX * i);
      const currentY = Math.round(startY + deltaY * i);
      await this.executeCliclick(`m:${currentX},${currentY}`);
      await new Promise(resolve => setTimeout(resolve, stepDuration));
    }

    // Release (end drag)
    await this.executeCliclick(`du:${endX},${endY}`);
  }

  /**
   * Perform drag using AppleScript (fallback)
   */
  private async performAppleScriptDrag(
    startX: number,
    startY: number,
    endX: number,
    endY: number
  ): Promise<void> {
    // AppleScript doesn't have native drag support, so we simulate it with mouse events
    const script = `
      tell application "System Events"
        set startPos to {${startX}, ${startY}}
        set endPos to {${endX}, ${endY}}

        -- Move to start position
        set the position of the mouse to startPos
        delay 0.1

        -- Mouse down (start drag)
        click at startPos holding {shift down}

        -- Move to end position
        set the position of the mouse to endPos
        delay 0.1

        -- Mouse up (end drag)
        key code 56 using {shift up}
      end tell
    `.trim();

    await this.executeAppleScript(script);
  }
}

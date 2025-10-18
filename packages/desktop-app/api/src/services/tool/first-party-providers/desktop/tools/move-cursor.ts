import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';

/**
 * Move Cursor tool - moves the mouse cursor to specific coordinates
 */
export class MoveCursorTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_move_cursor';
  }

  get name(): string {
    return '1p_desktop_move_cursor';
  }

  get description(): string {
    return 'Move the mouse cursor to specific x,y coordinates without clicking. Works across all displays in the unified coordinate space. Use get_displays to see display bounds.';
  }

  get shortDescription(): string {
    return 'Move mouse cursor to coordinates';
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
        x: {
          type: 'number',
          description: 'X coordinate (pixels from left edge of primary display)',
        },
        y: {
          type: 'number',
          description: 'Y coordinate (pixels from top edge of primary display)',
        },
      },
      required: ['x', 'y'],
    };
  }

  validateArgs(args: any): void {
    if (typeof args.x !== 'number' || typeof args.y !== 'number') {
      throw new Error('x and y must be numbers');
    }

    if (args.x < 0 || args.y < 0) {
      throw new Error('x and y must be non-negative');
    }
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      const x = args.x;
      const y = args.y;

      // Validate coordinates are within screen bounds
      const validation = await this.desktopService.validateCoordinates(x, y);
      if (!validation.valid) {
        let errorMsg = validation.reason || ERROR_MESSAGES.INVALID_COORDINATES;
        if (validation.suggestedBounds) {
          const bounds = validation.suggestedBounds;
          errorMsg +=
            `\n\nValid coordinate range:\n` +
            `X: ${bounds.minX} to ${bounds.maxX}\n` +
            `Y: ${bounds.minY} to ${bounds.maxY}`;
        }
        return this.formatErrorResult(errorMsg, { x, y, validation });
      }

      console.log(`🖱️  [MoveCursor] Moving cursor to (${x}, ${y})`);

      // Try cliclick first for better multi-monitor support
      const hasCliclick = await this.desktopService.hasCliclick();
      let method = 'unknown';

      if (hasCliclick) {
        await this.performCliclickMove(x, y);
        method = 'cliclick';
        console.log(`✅ [MoveCursor] Cursor moved using cliclick`);
      } else {
        await this.performAppleScriptMove(x, y);
        method = 'applescript';
        console.log(`✅ [MoveCursor] Cursor moved using AppleScript`);
        console.log(
          `ℹ️  [MoveCursor] For better multi-monitor support, install cliclick: brew install cliclick`
        );
      }

      return this.formatSuccessResult(
        `Cursor moved to (${x}, ${y})\n\n` +
          `**Method:** ${method}\n` +
          `**Coordinates:** (${x}, ${y})\n` +
          `${!hasCliclick ? '\n**Tip:** Install cliclick for better multi-monitor support: `brew install cliclick`' : ''}`,
        {
          x,
          y,
          method,
          hasCliclick,
          timestamp: new Date().toISOString(),
        }
      );
    } catch (error: any) {
      console.error(`❌ [MoveCursor] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to move cursor', {
        x: args.x,
        y: args.y,
      });
    }
  }

  /**
   * Move cursor using cliclick
   */
  private async performCliclickMove(x: number, y: number): Promise<void> {
    await this.executeCliclick(`m:${x},${y}`);
  }

  /**
   * Move cursor using AppleScript (fallback)
   */
  private async performAppleScriptMove(x: number, y: number): Promise<void> {
    // AppleScript doesn't have a built-in way to move the cursor without clicking
    // We need to use Python with Quartz
    const script = `
      do shell script "python3 -c 'import Quartz; Quartz.CGWarpMouseCursorPosition((${x}, ${y}))'"
    `.trim();

    await this.executeAppleScript(script);
  }
}

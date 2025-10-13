import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { ClickType } from '../types';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';

/**
 * Click tool - clicks at specific coordinates on the desktop
 */
export class ClickTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_click';
  }

  get name(): string {
    return '1p_desktop_click';
  }

  get description(): string {
    return 'Click at specific x,y coordinates on the desktop. Works across all displays in the unified coordinate space. Use get_displays to see display bounds and get_cursor_position to find coordinates.';
  }

  get shortDescription(): string {
    return 'Click at desktop coordinates';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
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
        clickType: {
          type: 'string',
          enum: ['left', 'right', 'double'],
          description: 'Type of click to perform (default: left)',
          default: 'left',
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

    if (args.clickType && !['left', 'right', 'double'].includes(args.clickType)) {
      throw new Error('clickType must be one of: left, right, double');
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
      const clickType: ClickType = args.clickType || 'left';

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

      console.log(`🖱️  [Click] Clicking at (${x}, ${y}) - type: ${clickType}`);

      // Try cliclick first for better multi-monitor support
      const hasCliclick = await this.desktopService.hasCliclick();
      let method = 'unknown';

      if (hasCliclick) {
        await this.performCliclickClick(x, y, clickType);
        method = 'cliclick';
        console.log(`✅ [Click] Click performed using cliclick`);
      } else {
        await this.performAppleScriptClick(x, y, clickType);
        method = 'applescript';
        console.log(`✅ [Click] Click performed using AppleScript`);
        console.log(
          `ℹ️  [Click] For better multi-monitor support, install cliclick: brew install cliclick`
        );
      }

      return this.formatSuccessResult(
        `Click performed at (${x}, ${y})\n\n` +
          `**Type:** ${clickType}\n` +
          `**Method:** ${method}\n` +
          `**Coordinates:** (${x}, ${y})\n` +
          `${!hasCliclick ? '\n**Tip:** Install cliclick for better multi-monitor support: `brew install cliclick`' : ''}`,
        {
          x,
          y,
          clickType,
          method,
          hasCliclick,
          timestamp: new Date().toISOString(),
        }
      );
    } catch (error: any) {
      console.error(`❌ [Click] Error:`, error);
      return this.formatErrorResult(error.message || ERROR_MESSAGES.CLICK_FAILED, {
        x: args.x,
        y: args.y,
        clickType: args.clickType,
      });
    }
  }

  /**
   * Perform click using cliclick
   */
  private async performCliclickClick(x: number, y: number, clickType: ClickType): Promise<void> {
    let command: string;

    switch (clickType) {
      case 'right':
        command = `rc:${x},${y}`;
        break;
      case 'double':
        command = `dc:${x},${y}`;
        break;
      case 'left':
      default:
        command = `c:${x},${y}`;
        break;
    }

    await this.executeCliclick(command);
  }

  /**
   * Perform click using AppleScript (fallback)
   */
  private async performAppleScriptClick(x: number, y: number, clickType: ClickType): Promise<void> {
    let script: string;

    switch (clickType) {
      case 'right':
        script = `
          tell application "System Events"
            tell application process "Finder"
              set frontmost to true
              do shell script "osascript -e 'tell application \\"System Events\\" to click at {${x}, ${y}} holding {control down}'"
            end tell
          end tell
        `.trim();
        break;
      case 'double':
        script = `
          tell application "System Events"
            click at {${x}, ${y}}
            delay 0.1
            click at {${x}, ${y}}
          end tell
        `.trim();
        break;
      case 'left':
      default:
        script = `
          tell application "System Events"
            click at {${x}, ${y}}
          end tell
        `.trim();
        break;
    }

    await this.executeAppleScript(script);
  }
}

import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { DESKTOP_CATEGORIES } from '../constants';

/**
 * Get Cursor Position tool - returns the current mouse cursor position
 */
export class GetCursorPositionTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_get_cursor_position';
  }

  get name(): string {
    return '1p_desktop_get_cursor_position';
  }

  get description(): string {
    return 'Get the current mouse cursor position in screen coordinates. Useful for finding coordinates to use with the click tool.';
  }

  get shortDescription(): string {
    return 'Get cursor position';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return true; // Read operation, safe to auto-execute
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      console.log(`🖱️  [GetCursorPosition] Fetching cursor position`);

      // Try cliclick first
      const hasCliclick = await this.desktopService.hasCliclick();
      let x: number;
      let y: number;
      let method: string;

      if (hasCliclick) {
        const position = await this.getPositionWithCliclick();
        x = position.x;
        y = position.y;
        method = 'cliclick';
      } else {
        const position = await this.getPositionWithAppleScript();
        x = position.x;
        y = position.y;
        method = 'applescript';
      }

      console.log(`✅ [GetCursorPosition] Cursor at (${x}, ${y}) using ${method}`);

      return this.formatSuccessResult(
        `Current cursor position: **(${x}, ${y})**\n\n` +
          `**X:** ${x}\n` +
          `**Y:** ${y}\n` +
          `**Method:** ${method}\n\n` +
          `Use these coordinates with the \`click\` tool to click at this location.`,
        {
          x,
          y,
          method,
          timestamp: new Date().toISOString(),
        }
      );
    } catch (error: any) {
      console.error(`❌ [GetCursorPosition] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to get cursor position');
    }
  }

  /**
   * Get cursor position using cliclick
   */
  private async getPositionWithCliclick(): Promise<{ x: number; y: number }> {
    const output = await this.executeCliclick('p');

    // cliclick returns format: "x,y"
    const parts = output.trim().split(',');
    if (parts.length !== 2) {
      throw new Error('Unexpected cliclick output format');
    }

    const x = parseInt(parts[0]);
    const y = parseInt(parts[1]);

    if (isNaN(x) || isNaN(y)) {
      throw new Error('Could not parse cursor position');
    }

    return { x, y };
  }

  /**
   * Get cursor position using AppleScript (fallback)
   */
  private async getPositionWithAppleScript(): Promise<{ x: number; y: number }> {
    const script = `
      tell application "System Events"
        set mouseLocation to (do shell script "python3 -c 'import Quartz; pos = Quartz.NSEvent.mouseLocation(); print(int(pos.x), int(pos.y))'")
        return mouseLocation
      end tell
    `.trim();

    try {
      const output = await this.executeAppleScript(script);
      const parts = output.trim().split(' ');

      if (parts.length !== 2) {
        throw new Error('Unexpected AppleScript output format');
      }

      const x = parseInt(parts[0]);
      const y = parseInt(parts[1]);

      if (isNaN(x) || isNaN(y)) {
        throw new Error('Could not parse cursor position');
      }

      return { x, y };
    } catch (error) {
      // Alternative AppleScript method using CGEvent
      const altScript = `
        do shell script "python3 -c 'import Quartz; pos = Quartz.NSEvent.mouseLocation(); print(str(int(pos.x)) + \\",\\" + str(int(pos.y)))'"
      `.trim();

      const output = await this.executeAppleScript(altScript);
      const parts = output.trim().split(',');

      if (parts.length !== 2) {
        throw new Error('Could not determine cursor position');
      }

      const x = parseInt(parts[0]);
      const y = parseInt(parts[1]);

      if (isNaN(x) || isNaN(y)) {
        throw new Error('Could not parse cursor position');
      }

      return { x, y };
    }
  }
}

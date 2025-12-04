import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES } from '../constants';

/**
 * Get Cursor Position tool - returns the current mouse cursor position
 */
export class GetCursorPositionTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_get_cursor_position';
  }

  get name(): string {
    return 'p1_desktop_get_cursor_position';
  }

  get displayName(): string {
    return 'Get Cursor Position';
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

  async execute(_args: any): Promise<CallToolResult> {
    try {
      // Check platform compatibility
      this.desktopService.checkPlatformSupported();

      console.log(`🖱️  [GetCursorPosition] Fetching cursor position`);

      // Delegate to platform-specific automation implementation
      const position = await this.desktopService.getCursorPosition();
      const x = position.x;
      const y = position.y;

      const method = this.desktopService.getAutomationMethod();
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
}

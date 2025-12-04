import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES } from '../constants';
import type { DisplayInfo } from '../types';

/**
 * Get Displays tool - returns information about all connected displays
 */
export class GetDisplaysTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_get_displays';
  }

  get name(): string {
    return 'p1_desktop_get_displays';
  }

  get displayName(): string {
    return 'Get Display Information';
  }

  get description(): string {
    return 'Get information about all connected displays including resolution, bounds, and coordinate space. Useful for determining valid coordinates for click and screenshot operations.';
  }

  get shortDescription(): string {
    return 'Get display information';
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
      // Check macOS compatibility
      this.checkMacOS();

      console.log(`🖥️  [GetDisplays] Fetching display information`);

      // Get display information from service
      const displays = await this.desktopService.getDisplays();

      console.log(`✅ [GetDisplays] Found ${displays.length} display(s)`);

      // Format display information for output
      let displayInfo = `**Connected Displays:** ${displays.length}\n\n`;

      for (const display of displays) {
        displayInfo += `**Display ${display.id}** ${display.primary ? '(Primary)' : ''}\n`;
        displayInfo += `- Resolution: ${display.resolution}\n`;
        displayInfo +=
          `- Bounds: X: ${display.bounds.x} to ${display.bounds.x + display.bounds.width}, ` +
          `Y: ${display.bounds.y} to ${display.bounds.y + display.bounds.height}\n`;
        displayInfo +=
          `- Coordinate Range: (${display.bounds.x}, ${display.bounds.y}) to ` +
          `(${display.bounds.x + display.bounds.width - 1}, ${display.bounds.y + display.bounds.height - 1})\n\n`;
      }

      // Calculate total coordinate space
      const totalBounds = displays.reduce(
        (
          acc: { minX: number; minY: number; maxX: number; maxY: number },
          display: DisplayInfo
        ) => ({
          minX: Math.min(acc.minX, display.bounds.x),
          minY: Math.min(acc.minY, display.bounds.y),
          maxX: Math.max(acc.maxX, display.bounds.x + display.bounds.width),
          maxY: Math.max(acc.maxY, display.bounds.y + display.bounds.height),
        }),
        { minX: 0, minY: 0, maxX: 0, maxY: 0 }
      );

      displayInfo += `**Total Coordinate Space:**\n`;
      displayInfo += `- X: ${totalBounds.minX} to ${totalBounds.maxX - 1}\n`;
      displayInfo += `- Y: ${totalBounds.minY} to ${totalBounds.maxY - 1}\n\n`;
      displayInfo +=
        `**Note:** macOS uses a unified coordinate space across all displays. ` +
        `The primary display starts at (0, 0) and other displays extend the coordinate space.`;

      return this.formatSuccessResult(displayInfo, {
        displays,
        totalBounds,
        count: displays.length,
      });
    } catch (error: any) {
      console.error(`❌ [GetDisplays] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to get display information');
    }
  }
}

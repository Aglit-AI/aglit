import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { ScreenshotFormat, ScreenshotRegion } from '../types';
import { DESKTOP_CATEGORIES, DEFAULT_PATHS, ERROR_MESSAGES } from '../constants';
import * as path from 'path';
import * as os from 'os';

/**
 * Screenshot tool - captures screenshots of the desktop
 */
export class ScreenshotTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_screenshot';
  }

  get name(): string {
    return '1p_desktop_screenshot';
  }

  get description(): string {
    return 'Capture a screenshot of the desktop. Supports capturing all displays, specific displays, or a region. Screenshots are saved to the session folder.';
  }

  get shortDescription(): string {
    return 'Capture desktop screenshot';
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
        display: {
          type: ['number', 'string'],
          description:
            'Which display to capture: 1, 2, 3, etc., or "all" for all displays (default: "all")',
          default: 'all',
        },
        region: {
          type: 'object',
          description:
            'Capture a specific region instead of full screen. Format: {x, y, width, height}',
          properties: {
            x: { type: 'number', description: 'X coordinate of region' },
            y: { type: 'number', description: 'Y coordinate of region' },
            width: { type: 'number', description: 'Width of region' },
            height: { type: 'number', description: 'Height of region' },
          },
          required: ['x', 'y', 'width', 'height'],
        },
        format: {
          type: 'string',
          enum: ['png', 'jpg', 'pdf'],
          description: 'Screenshot format (default: png)',
          default: 'png',
        },
        filename: {
          type: 'string',
          description:
            'Custom filename (without extension). If not provided, a timestamped name will be used',
        },
      },
    };
  }

  validateArgs(args: any): void {
    if (args.display !== undefined && args.display !== 'all') {
      const displayNum = parseInt(args.display);
      if (isNaN(displayNum) || displayNum < 1) {
        throw new Error('display must be a positive number or "all"');
      }
    }

    if (args.region) {
      const { x, y, width, height } = args.region;
      if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        typeof width !== 'number' ||
        typeof height !== 'number'
      ) {
        throw new Error('region must have numeric x, y, width, and height properties');
      }
      if (width <= 0 || height <= 0) {
        throw new Error('region width and height must be positive');
      }
    }

    if (args.format && !['png', 'jpg', 'pdf'].includes(args.format)) {
      throw new Error('format must be one of: png, jpg, pdf');
    }
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      const display = args.display || 'all';
      const region: ScreenshotRegion | undefined = args.region;
      const format: ScreenshotFormat = args.format || 'png';
      const customFilename = args.filename;

      console.log(`📸 [Screenshot] Capturing screenshot (display: ${display}, format: ${format})`);

      // Generate filename
      const filename = customFilename
        ? `${customFilename}.${format}`
        : this.generateTimestampedFilename(DEFAULT_PATHS.SCREENSHOT_PREFIX, format);

      // Save to desktop folder in user's home directory for easy access
      const desktopPath = path.join(os.homedir(), 'Desktop');
      const outputPath = path.join(desktopPath, filename);

      // Build screencapture command
      let command = 'screencapture';

      // Options
      command += ' -x'; // No sound

      // Display option
      if (display !== 'all') {
        command += ` -D ${display}`;
      }

      // Region option
      if (region) {
        command += ` -R ${region.x},${region.y},${region.width},${region.height}`;
      }

      // Format option (screencapture determines format from extension)
      command += ` "${outputPath}"`;

      console.log(`🔍 [Screenshot] Command: ${command}`);

      // Execute screenshot command
      await this.executeCommand(command);

      console.log(`✅ [Screenshot] Screenshot saved to: ${outputPath}`);

      return this.formatSuccessResult(
        `Screenshot captured successfully!\n\n` +
          `**Display:** ${display}\n` +
          `**Format:** ${format}\n` +
          `${region ? `**Region:** (${region.x}, ${region.y}) ${region.width}x${region.height}\n` : ''}` +
          `**Saved to:** ${outputPath}\n\n` +
          `The screenshot has been saved to your Desktop for easy access.`,
        {
          outputPath,
          filename,
          display,
          format,
          region,
          timestamp: new Date().toISOString(),
        }
      );
    } catch (error: any) {
      console.error(`❌ [Screenshot] Error:`, error);
      return this.formatErrorResult(error.message || ERROR_MESSAGES.SCREENSHOT_FAILED, {
        display: args.display,
        format: args.format,
        region: args.region,
      });
    }
  }
}

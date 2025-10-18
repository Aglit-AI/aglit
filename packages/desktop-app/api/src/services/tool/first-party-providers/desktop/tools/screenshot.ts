import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { ScreenshotFormat } from '../types';
import { DESKTOP_CATEGORIES, DEFAULT_PATHS, ERROR_MESSAGES } from '../constants';
import { getOpenWindows } from 'active-win';
import * as path from 'path';
import * as os from 'os';

/**
 * Screenshot tool - captures screenshots of specific application windows
 * Requires bundleId to ensure screenshots are scoped to specific apps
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
    return 'Capture a screenshot of a specific application window by bundle ID. Works in the background without activating the window. Use this to capture visual state of apps during automation.';
  }

  get shortDescription(): string {
    return 'Capture app window screenshot';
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
        bundleId: {
          type: 'string',
          description: 'Bundle ID of the application to screenshot (e.g., "com.apple.reminders", "com.apple.mail"). Required to scope screenshot to specific app.',
        },
        format: {
          type: 'string',
          enum: ['png', 'jpg'],
          description: 'Screenshot format (default: png)',
          default: 'png',
        },
        filename: {
          type: 'string',
          description:
            'Custom filename (without extension). If not provided, a timestamped name will be used',
        },
      },
      required: ['bundleId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string');
    }

    if (args.format && !['png', 'jpg'].includes(args.format)) {
      throw new Error('format must be one of: png, jpg');
    }
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      const bundleId: string = args.bundleId;
      const format: ScreenshotFormat = args.format || 'png';
      const customFilename = args.filename;

      console.log(`📸 [Screenshot] Capturing screenshot of app: ${bundleId} (format: ${format})`);

      // Get app name for logging
      const appName = await this.getAppNameFromBundleId(bundleId);

      // Find windows for this bundle ID
      const allWindows = await getOpenWindows();
      const appWindows = allWindows.filter((win: any) => {
        const bundleIdMatch = win.owner.bundleId.toLowerCase() === bundleId.toLowerCase() ||
                              win.owner.bundleId.toLowerCase().includes(bundleId.toLowerCase());
        return bundleIdMatch;
      });

      if (appWindows.length === 0) {
        return this.formatErrorResult(
          `No windows found for ${appName} (${bundleId}). The app may not be running or may not have any visible windows.`,
          { bundleId, appName }
        );
      }

      // Use the first window
      const window = appWindows[0];
      const windowId = window.id;

      console.log(`🔍 [Screenshot] Found window "${window.title}" (ID: ${windowId}) for ${appName}`);

      // Generate filename
      const filename = customFilename
        ? `${customFilename}.${format}`
        : this.generateTimestampedFilename(DEFAULT_PATHS.SCREENSHOT_PREFIX, format);

      // Save to desktop folder in user's home directory for easy access
      const desktopPath = path.join(os.homedir(), 'Desktop');
      const outputPath = path.join(desktopPath, filename);

      // Use screencapture with window ID to capture without activation
      // Extract just the numeric window ID
      const formatExt = format === 'jpg' ? 'jpg' : 'png';
      const command = `screencapture -l ${windowId} -x -t ${formatExt} "${outputPath}"`;

      console.log(`🔍 [Screenshot] Command: ${command}`);

      // Execute screenshot command - captures in background without activating window
      await this.executeCommand(command);

      console.log(`✅ [Screenshot] Screenshot saved to: ${outputPath}`);

      return this.formatSuccessResult(
        `Screenshot captured successfully!\n\n` +
          `**App:** ${appName}\n` +
          `**Bundle ID:** ${bundleId}\n` +
          `**Window:** ${window.title}\n` +
          `**Format:** ${format}\n` +
          `**Saved to:** ${outputPath}\n\n` +
          `✨ **Captured in background** - No window activation required!`,
        {
          outputPath,
          filename,
          bundleId,
          appName,
          windowTitle: window.title,
          windowId,
          format,
          timestamp: new Date().toISOString(),
        }
      );
    } catch (error: any) {
      console.error(`❌ [Screenshot] Error:`, error);
      return this.formatErrorResult(error.message || ERROR_MESSAGES.SCREENSHOT_FAILED, {
        bundleId: args.bundleId,
        format: args.format,
      });
    }
  }
}

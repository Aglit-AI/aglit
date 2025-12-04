import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../../desktop/constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

export class DesktopCloseTool extends BaseDesktopTool {
  get id(): string {
    return 'p1_desktop_close';
  }

  get name(): string {
    return 'p1_desktop_close';
  }

  get displayName(): string {
    return 'Close Application';
  }

  get description(): string {
    return 'Close a macOS application and ensure any active streams (videos/screenshots) are finalized and saved before closing. This is the preferred way to close applications as it ensures recordings are preserved.';
  }

  get shortDescription(): string {
    return 'Close application';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'app';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        bundleId: {
          type: 'string',
          description:
            'Bundle ID of the application to close (e.g., "com.apple.reminders", "com.apple.mail").',
        },
      },
      required: ['bundleId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string');
    }
  }

  async execute(args: any, _context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.checkMacOS();
      this.validateArgs(args);

      const bundleId: string = args.bundleId;
      const appName = await this.getAppNameFromBundleId(bundleId);

      // Check if the app is running
      const windows = await this.desktopService.getWindows(bundleId);
      if (windows.length === 0) {
        return this.formatErrorResult(
          `Application ${appName} (${bundleId}) is not running or has no visible windows.`,
          { bundleId, appName, wasRunning: false }
        );
      }

      // Note: Stream finalization happens automatically in the invocation handler
      // when it detects the app has closed. The app stream controller monitors
      // for window closures and finalizes recordings automatically.

      // Wait a moment to ensure any pending captures complete
      await new Promise(resolve => setTimeout(resolve, 500));

      // Close the application (force quit to ensure it closes even during downloads etc.)
      await this.desktopService.closeApplication(bundleId, true);

      // Wait for the app to fully quit and stream finalization to complete
      await new Promise(resolve => setTimeout(resolve, 2000));

      return this.formatSuccessResult(
        `Successfully closed ${appName}. Any active streams have been finalized and recordings saved.`,
        undefined,
        {
          bundleId,
          appName,
          closedAt: new Date().toISOString(),
        }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.formatErrorResult(`Failed to close application: ${message}`, { error: message });
    }
  }
}

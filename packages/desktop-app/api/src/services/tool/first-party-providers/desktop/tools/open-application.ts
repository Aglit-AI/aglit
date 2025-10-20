import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Tool for opening macOS applications by bundle ID or app name
 * Useful for app-tool-builder to launch apps before automating them
 */
export class OpenApplicationTool extends BaseDesktopTool {
  get id(): string {
    return '1p_desktop_open_application';
  }

  get name(): string {
    return '1p_desktop_open_application';
  }

  get description(): string {
    return 'Open a macOS application by bundle ID (e.g., "com.apple.reminders") or app name (e.g., "Reminders"). The app will be brought to the foreground and ready for automation.';
  }

  get shortDescription(): string {
    return 'Open macOS application';
  }

  get categories(): string[] {
    return ['Desktop', 'Automation', 'macOS'];
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return true; // Safe operation - just opens an app
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        bundleId: {
          type: 'string',
          description: 'Bundle ID of the application (e.g., "com.apple.reminders", "com.apple.mail"). Preferred method as it\'s more reliable.'
        },
        appName: {
          type: 'string',
          description: 'Name of the application (e.g., "Reminders", "Mail"). Used as fallback if bundleId is not provided.'
        },
        waitForLaunch: {
          type: 'boolean',
          description: 'Wait for app to fully launch before returning (default: true)',
          default: true
        },
        activateApp: {
          type: 'boolean',
          description: 'Bring app to foreground after launching (default: true)',
          default: true
        }
      }
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId && !args.appName) {
      throw new Error('Either bundleId or appName must be provided');
    }
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean', description: 'Whether app was opened successfully' },
        bundleId: { type: 'string', description: 'Bundle ID of the opened app' },
        appName: { type: 'string', description: 'Name of the opened app' },
        message: { type: 'string', description: 'Status message' },
        desktopAppleBundleId: { type: 'string', description: 'Bundle ID for desktop streaming' }
      },
      required: ['success', 'message']
    };
  }

  get desktopAppleBundleId(): string | undefined {
    // This will be set dynamically based on the tool execution
    return undefined;
  }

  async execute(rawArgs: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Validate arguments
      this.validateArgs(rawArgs);

      const { bundleId, appName, waitForLaunch = true, activateApp = true } = rawArgs;

      // Build AppleScript to open and activate the app
      let script = '';
      let identifier = '';
      let resolvedBundleId = bundleId;
      let resolvedAppName = appName;

      if (bundleId) {
        // Use bundle ID - more reliable
        identifier = bundleId;
        script = `tell application id "${bundleId}"`;

        // Get app name from bundle ID if not provided
        if (!appName) {
          try {
            const { stdout } = await execAsync(`osascript -e 'tell application id "${bundleId}" to get name'`);
            resolvedAppName = stdout.trim();
          } catch (error) {
            // If we can't get the name, continue anyway
            resolvedAppName = bundleId;
          }
        }
      } else if (appName) {
        // Use app name as fallback
        identifier = appName;
        script = `tell application "${appName}"`;

        // Get bundle ID from app name if not provided
        try {
          const { stdout } = await execAsync(`osascript -e 'id of application "${appName}"'`);
          resolvedBundleId = stdout.trim();
        } catch (error) {
          // If we can't get bundle ID, continue anyway
          console.warn(`[OpenApplicationTool] Could not resolve bundle ID for ${appName}`);
        }
      }

      // Build the complete AppleScript
      const activateCommand = activateApp ? '\n\tactivate' : '';
      const waitCommand = waitForLaunch ? '\n\tdelay 0.5' : '';

      const fullScript = `${script}${activateCommand}${waitCommand}\nend tell`;

      // Execute the AppleScript
      try {
        await execAsync(`osascript -e '${fullScript.replace(/'/g, "'\\''")}'`);

        const screenshot =
          resolvedBundleId &&
          (await this.captureApplicationScreenshot(resolvedBundleId, context, {
            appName: resolvedAppName ?? resolvedBundleId ?? identifier,
          }));

        const successData = {
          success: true,
          bundleId: resolvedBundleId || undefined,
          appName: resolvedAppName || undefined,
          message: `Successfully opened ${resolvedAppName || resolvedBundleId || identifier}${activateApp ? ' and brought to foreground' : ''}`,
          desktopAppleBundleId: resolvedBundleId || undefined, // Include for desktop streaming
        };

        return {
          content: [
            {
              type: 'text',
              text: `✅ App opened: ${resolvedAppName || resolvedBundleId || identifier}${activateApp ? ' (active)' : ''}\n\n🎥 **Desktop streaming enabled** - You can now see the application window in real-time.\n\n💡 *App Builder Tip*: If you need to confirm which apps are running, call \`1p_desktop_list_applications\` before continuing.${screenshot?.sessionAssetUri ? `\n\n📸 Screenshot saved at \`${screenshot.sessionAssetUri}\`` : ''}`,
            },
          ],
          isError: false,
          _meta: {
            ...successData,
            // Add metadata for desktop streaming
            desktopAppleBundleId: resolvedBundleId,
            latestScreenshot: screenshot?.sessionAssetUri ?? screenshot?.fileUri,
          },
        };
      } catch (error: any) {
        const errorMsg = error.stderr || error.message || 'Unknown error';

        // Check if app doesn't exist
        if (errorMsg.includes("Can't get application") || errorMsg.includes('not found')) {
          return this.formatErrorResult(
            `Application not found: ${identifier}. Make sure the app is installed.`
          );
        }

        return this.formatErrorResult(`Failed to open application: ${errorMsg}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.formatErrorResult(`Failed to open application: ${message}`);
    }
  }
}

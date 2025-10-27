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
          description:
            'Bundle ID of the application (e.g., "com.apple.reminders", "com.apple.mail"). Preferred method as it\'s more reliable.',
        },
        appName: {
          type: 'string',
          description:
            'Name of the application (e.g., "Reminders", "Mail"). Used as fallback if bundleId is not provided.',
        },
        waitForLaunch: {
          type: 'boolean',
          description: 'Wait for app to fully launch before returning (default: true)',
          default: true,
        },
        activateApp: {
          type: 'boolean',
          description: 'Bring app to foreground after launching (default: true)',
          default: true,
        },
      },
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
        desktopAppleBundleId: { type: 'string', description: 'Bundle ID for desktop streaming' },
      },
      required: ['success', 'message'],
    };
  }

  get desktopAppleBundleId(): string | undefined {
    // This will be set dynamically based on the tool execution
    return undefined;
  }

  async execute(
    rawArgs: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.validateArgs(rawArgs);

      const { bundleId, appName, waitForLaunch = true, activateApp = true } = rawArgs;
      const timeoutMs = 5000;

      let resolvedBundleId: string | null = bundleId ?? null;
      let resolvedAppName: string | null = appName ?? null;

      // Prefer Hammerspoon-based automation for reliability (macOS only)
      let automationResult = null;
      try {
        automationResult = await this.desktopService.openApplicationWithAutomation({
          bundleId: resolvedBundleId,
          appName: resolvedAppName,
          waitForLaunch,
          activate: activateApp,
          timeoutMs,
        });
      } catch (automationError) {
        console.warn('[OpenApplicationTool] Automation launch attempt failed:', automationError);
      }

      if (automationResult?.success) {
        resolvedBundleId = automationResult.bundleId ?? resolvedBundleId;
        resolvedAppName = automationResult.appName ?? resolvedAppName;
        return await this.buildSuccessResponse({
          bundleId: resolvedBundleId,
          appName: resolvedAppName,
          activateApp,
          launchConfirmed: automationResult.launchConfirmed !== false,
          frontmost: automationResult.frontmost ?? null,
          message: automationResult.message ?? undefined,
          context,
        });
      }

      // Fallback to AppleScript when automation is unavailable (non-macOS or Hammerspoon missing)
      return await this.openWithAppleScript({
        bundleId: resolvedBundleId,
        appName: resolvedAppName,
        waitForLaunch,
        activateApp,
        timeoutMs,
        context,
        automationMessage: automationResult?.message,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.formatErrorResult(`Failed to open application: ${message}`);
    }
  }

  private async openWithAppleScript(options: {
    bundleId: string | null;
    appName: string | null;
    waitForLaunch: boolean;
    activateApp: boolean;
    timeoutMs: number;
    context?: ToolExecutionContext;
    automationMessage?: string | null;
  }): Promise<CallToolResult> {
    const { bundleId, appName, waitForLaunch, activateApp, context, automationMessage } = options;

    let resolvedBundleId = bundleId;
    let resolvedAppName = appName;
    let identifier = bundleId || appName || 'Application';

    const escapedBundleId = resolvedBundleId
      ? this.escapeForAppleScript(resolvedBundleId)
      : undefined;
    const escapedAppName = resolvedAppName ? this.escapeForAppleScript(resolvedAppName) : undefined;

    let script = '';
    if (resolvedBundleId) {
      script = `tell application id "${escapedBundleId}"`;
      identifier = resolvedBundleId;
      if (!resolvedAppName) {
        try {
          const { stdout } = await execAsync(
            `osascript -e 'tell application id "${escapedBundleId}" to get name'`
          );
          resolvedAppName = stdout.trim();
        } catch {
          resolvedAppName = resolvedBundleId;
        }
      }
    } else if (resolvedAppName) {
      script = `tell application "${escapedAppName}"`;
      identifier = resolvedAppName;
      try {
        const { stdout } = await execAsync(`osascript -e 'id of application "${escapedAppName}"'`);
        resolvedBundleId = stdout.trim();
      } catch {
        console.warn(`[OpenApplicationTool] Could not resolve bundle ID for ${resolvedAppName}`);
      }
    }

    const activateCommand = activateApp ? '\n\tactivate' : '';
    const waitCommand = waitForLaunch ? '\n\tdelay 0.5' : '';
    const fullScript = `${script}${activateCommand}${waitCommand}\nend tell`;

    try {
      await execAsync(`osascript -e '${fullScript.replace(/'/g, "'\\''")}'`);

      const launchConfirmed = waitForLaunch
        ? await this.waitForProcessLaunch({
            bundleId: resolvedBundleId,
            appName: resolvedAppName ?? identifier,
          })
        : true;

      if (!launchConfirmed) {
        const warningMessage = [
          `⚠️ Attempted to open ${resolvedAppName || resolvedBundleId || identifier}, but macOS did not report the process as running.`,
          'Confirm that the application is installed and accessible, then try again. You can also run `1p_desktop_list_applications` to inspect active processes.',
        ]
          .concat(automationMessage ? [`Automation note: ${automationMessage}`] : [])
          .join('\n\n');

        return {
          content: [
            {
              type: 'text',
              text: warningMessage,
            },
          ],
          isError: true,
          _meta: {
            success: false,
            bundleId: resolvedBundleId || null,
            appName: resolvedAppName || null,
            message:
              'Application launch command executed, but the process was not detected as running.',
            desktopAppleBundleId: resolvedBundleId || undefined,
            launchConfirmed: false,
          },
        };
      }

      const frontmost = activateApp
        ? await this.isFrontmostProcess({
            bundleId: resolvedBundleId,
            appName: resolvedAppName ?? identifier,
          })
        : null;

      return await this.buildSuccessResponse({
        bundleId: resolvedBundleId,
        appName: resolvedAppName ?? identifier,
        activateApp,
        launchConfirmed: true,
        frontmost,
        context,
        message: automationMessage ?? undefined,
      });
    } catch (error: any) {
      const errorMsg = error.stderr || error.message || 'Unknown error';

      if (errorMsg.includes("Can't get application") || errorMsg.includes('not found')) {
        return this.formatErrorResult(
          `Application not found: ${identifier}. Make sure the app is installed.`
        );
      }

      return this.formatErrorResult(`Failed to open application: ${errorMsg}`);
    }
  }

  private async buildSuccessResponse(options: {
    bundleId: string | null;
    appName: string | null;
    activateApp: boolean;
    launchConfirmed: boolean;
    frontmost: boolean | null;
    context?: ToolExecutionContext;
    message?: string;
  }): Promise<CallToolResult> {
    const { bundleId, appName, activateApp, launchConfirmed, frontmost, context, message } =
      options;

    const identifier = appName || bundleId || 'Application';
    const screenshot = bundleId
      ? await this.captureApplicationScreenshot(bundleId, context, {
          appName: appName ?? bundleId ?? identifier,
        })
      : null;

    const contentLines: string[] = [
      `✅ App opened: ${identifier}${activateApp && frontmost === true ? ' (active)' : ''}`,
    ];

    if (!launchConfirmed) {
      contentLines.push(
        '⚠️ macOS did not confirm that the application is running. Confirm installation manually.'
      );
    }

    if (activateApp && frontmost === false) {
      contentLines.push(
        '⚠️ macOS did not confirm that the application is frontmost. Click the app icon manually if needed.'
      );
    } else if (activateApp && frontmost === null) {
      contentLines.push(
        'ℹ️ Could not verify whether the application reached the foreground. Grant “Accessibility” permissions to Aglit AI for more accurate detection.'
      );
    }

    contentLines.push(
      bundleId
        ? '🎥 **Desktop streaming enabled** - You can now see the application window in real-time.'
        : '🎥 Provide a bundle identifier to enable desktop streaming for this application.'
    );

    if (message) {
      contentLines.push(message);
    }

    if (screenshot?.sessionAssetUri) {
      contentLines.push(`📸 Screenshot saved at \`${screenshot.sessionAssetUri}\``);
    } else if (screenshot?.fileUri) {
      contentLines.push(`📸 Screenshot saved at \`${screenshot.fileUri}\``);
    }

    return {
      content: [
        {
          type: 'text',
          text: contentLines.join('\n\n'),
        },
      ],
      isError: false,
      _meta: {
        success: true,
        bundleId: bundleId || undefined,
        appName: appName || undefined,
        message: message ?? undefined,
        desktopAppleBundleId: bundleId || undefined,
        frontmost,
        launchConfirmed,
        latestScreenshot: screenshot?.sessionAssetUri ?? screenshot?.fileUri,
      },
    };
  }

  private escapeForAppleScript(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, ms));
  }

  private async waitForProcessLaunch(options: {
    bundleId?: string | null;
    appName?: string | null;
    attempts?: number;
    delayMs?: number;
  }): Promise<boolean> {
    const attempts = options.attempts ?? 10;
    const delayMs = options.delayMs ?? 500;

    for (let index = 0; index < attempts; index += 1) {
      if (await this.isProcessRunning(options)) {
        return true;
      }
      await this.sleep(delayMs);
    }

    return false;
  }

  private async isProcessRunning(options: {
    bundleId?: string | null;
    appName?: string | null;
  }): Promise<boolean> {
    const bundleId = options.bundleId?.trim();
    const appName = options.appName?.trim();

    if (!bundleId && !appName) {
      return false;
    }

    const criteria = bundleId
      ? `bundle identifier is "${this.escapeForAppleScript(bundleId)}"`
      : `name is "${this.escapeForAppleScript(appName!)}"`;

    const script = `tell application "System Events" to (count of (processes whose ${criteria}))`;

    try {
      const { stdout } = await execAsync(`osascript -e '${script.replace(/'/g, "'\\''")}'`);
      const count = parseInt(stdout.trim(), 10);
      return Number.isFinite(count) && count > 0;
    } catch (error) {
      console.warn('[OpenApplicationTool] Process check failed:', error);
      return false;
    }
  }

  private async isFrontmostProcess(options: {
    bundleId?: string | null;
    appName?: string | null;
  }): Promise<boolean | null> {
    const bundleId = options.bundleId?.trim();
    const appName = options.appName?.trim();

    try {
      if (bundleId) {
        const { stdout } = await execAsync(
          `osascript -e 'tell application "System Events" to (bundle identifier of first process whose frontmost is true)'`
        );
        const frontBundle = stdout.trim();
        if (frontBundle) {
          return frontBundle === bundleId;
        }
      }
    } catch (error) {
      console.warn('[OpenApplicationTool] Frontmost bundle check failed:', error);
    }

    if (!appName) {
      return null;
    }

    try {
      const { stdout } = await execAsync(
        `osascript -e 'tell application "System Events" to (name of first process whose frontmost is true)'`
      );
      const frontName = stdout.trim();
      if (!frontName) {
        return null;
      }
      return frontName.toLowerCase() === appName.toLowerCase();
    } catch (error) {
      console.warn('[OpenApplicationTool] Frontmost name check failed:', error);
      return null;
    }
  }
}

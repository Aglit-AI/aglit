import { CallToolResult } from '@aglit-ai/types';
import { exec, execFile } from 'child_process';
import { promisify } from 'util';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DesktopWindow } from '../../desktop/types';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

/**
 * Tool for opening macOS applications by bundle ID or app name.
 * Once the app launches, the tool enables the app live stream so the UI can display it.
 */
export class AppOpenApplicationTool extends BaseDesktopTool {
  get id(): string {
    return 'p1_app_open';
  }

  get name(): string {
    return 'p1_app_open';
  }

  get displayName(): string {
    return 'Open Application';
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
    return 'app';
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
    const perfStart = Date.now();
    console.log('[PERF] open_app: Starting execution');

    try {
      this.validateArgs(rawArgs);

      const { bundleId, appName, waitForLaunch = true, activateApp = true } = rawArgs;
      const timeoutMs = waitForLaunch ? 6000 : 2000;

      let resolvedBundleId: string | null = bundleId ?? null;
      let resolvedAppName: string | null = appName ?? null;

      // Prefer the dedicated desktop automation backend (AppleScript) for reliability
      let automationResult = null;
      const automationStart = Date.now();
      try {
        automationResult = await this.desktopService.openApplicationWithAutomation({
          bundleId: resolvedBundleId,
          appName: resolvedAppName,
          waitForLaunch,
          activate: activateApp,
          timeoutMs,
        });
        console.log(`[PERF] open_app: Automation completed in ${Date.now() - automationStart}ms`);
      } catch (automationError) {
        console.warn('[AppOpenApplicationTool] Automation launch attempt failed:', automationError);
      }

      if (automationResult?.success) {
        resolvedBundleId = automationResult.bundleId ?? resolvedBundleId;
        resolvedAppName = automationResult.appName ?? resolvedAppName;
        const responseStart = Date.now();
        const result = await this.buildSuccessResponse({
          bundleId: resolvedBundleId,
          appName: resolvedAppName,
          activateApp,
          launchConfirmed: automationResult.launchConfirmed !== false,
          frontmost: automationResult.frontmost ?? null,
          message: automationResult.message ?? undefined,
          context,
        });
        console.log(
          `[PERF] open_app: buildSuccessResponse completed in ${Date.now() - responseStart}ms`
        );
        console.log(`[PERF] open_app: Total execution time: ${Date.now() - perfStart}ms`);
        return result;
      }

      // Fallback to a direct AppleScript invocation when the automation backend is unavailable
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
    const { bundleId, appName, activateApp, context, automationMessage } = options;
    const timeoutMs = Math.max(options.timeoutMs ?? 2000, 1000);

    let resolvedBundleId = bundleId ? bundleId.trim() : null;
    let resolvedAppName = appName ? appName.trim() : null;
    const identifier = resolvedBundleId || resolvedAppName || 'Application';

    if (!resolvedBundleId && resolvedAppName) {
      const resolveStart = Date.now();
      try {
        const { stdout } = await execAsync(
          `osascript -e 'id of application "${this.escapeForAppleScript(resolvedAppName)}"'`
        );
        resolvedBundleId = stdout.trim() || null;
        console.log(`[PERF] open_app: Bundle ID resolution took ${Date.now() - resolveStart}ms`);
      } catch {
        console.warn(`[AppOpenApplicationTool] Could not resolve bundle ID for ${resolvedAppName}`);
      }
    } else if (resolvedBundleId && !resolvedAppName) {
      const resolveStart = Date.now();
      try {
        const { stdout } = await execAsync(
          `osascript -e 'tell application id "${this.escapeForAppleScript(resolvedBundleId)}" to get name'`
        );
        resolvedAppName = stdout.trim() || resolvedBundleId;
        console.log(`[PERF] open_app: App name resolution took ${Date.now() - resolveStart}ms`);
      } catch {
        resolvedAppName = resolvedBundleId;
      }
    }

    if (!resolvedBundleId && !resolvedAppName) {
      throw new Error('Either bundleId or appName must be provided');
    }

    const openArgs: string[] = [];
    if (!activateApp) {
      openArgs.push('-g');
    }

    if (resolvedBundleId) {
      openArgs.push('-b', resolvedBundleId);
    } else if (resolvedAppName) {
      openArgs.push('-a', resolvedAppName);
    }

    // Remove quarantine attribute to bypass Gatekeeper "downloaded from Internet" prompts
    if (resolvedAppName) {
      try {
        // Try to find the app path and remove quarantine
        const { stdout: appPath } = await execAsync(
          `mdfind "kMDItemKind == 'Application'" -name "${this.escapeForAppleScript(resolvedAppName)}" | head -1`
        );
        const trimmedPath = appPath.trim();
        if (trimmedPath && trimmedPath.endsWith('.app')) {
          await execAsync(`xattr -d com.apple.quarantine "${trimmedPath}" 2>/dev/null || true`);
        }
      } catch {
        // Ignore errors - quarantine removal is best-effort
      }
    } else if (resolvedBundleId) {
      try {
        // Find app by bundle ID and remove quarantine
        const { stdout: appPath } = await execAsync(
          `mdfind "kMDItemCFBundleIdentifier == '${this.escapeForAppleScript(resolvedBundleId)}'" | head -1`
        );
        const trimmedPath = appPath.trim();
        if (trimmedPath && trimmedPath.endsWith('.app')) {
          await execAsync(`xattr -d com.apple.quarantine "${trimmedPath}" 2>/dev/null || true`);
        }
      } catch {
        // Ignore errors - quarantine removal is best-effort
      }
    }

    try {
      await execFileAsync('open', openArgs, { timeout: timeoutMs });
    } catch (error: any) {
      const errorMsg = error.stderr || error.message || 'Unknown error';
      const details = [
        `Failed to open ${resolvedAppName || resolvedBundleId || identifier}`,
        errorMsg,
      ];
      if (automationMessage) {
        details.push(`Automation note: ${automationMessage}`);
      }
      return this.formatErrorResult(details.join('\n\n'), {
        bundleId: resolvedBundleId || null,
        appName: resolvedAppName || identifier,
      });
    }

    // Note: Launch verification is already done by MacOSDesktopAutomation.openApplication()
    // when it's available. This fallback path is only used when automation is unavailable.
    // We assume success here since the 'open' command succeeded without errors.

    // Fetch windows once and cache for reuse
    let cachedWindows = null;
    if (resolvedBundleId) {
      const windowsStart = Date.now();
      try {
        cachedWindows = await this.desktopService.getWindows(resolvedBundleId);
        console.log(
          `[PERF] open_app: getWindows (fallback) completed in ${Date.now() - windowsStart}ms (found ${cachedWindows.length} windows)`
        );
      } catch (error) {
        console.warn('[AppOpenApplicationTool] Failed to get windows:', error);
      }
    }

    let frontmost: boolean | null = null;
    if (activateApp) {
      const frontmostStart = Date.now();
      try {
        frontmost = await this.isFrontmostProcess({
          bundleId: resolvedBundleId,
          appName: resolvedAppName ?? identifier,
        });
        console.log(
          `[PERF] open_app: isFrontmostProcess check took ${Date.now() - frontmostStart}ms (frontmost: ${frontmost})`
        );
      } catch (error) {
        console.warn('[AppOpenApplicationTool] Frontmost process check failed:', error);
        frontmost = null;
      }
    }

    const responseStart = Date.now();
    const result = await this.buildSuccessResponse({
      bundleId: resolvedBundleId,
      appName: resolvedAppName ?? identifier,
      activateApp,
      launchConfirmed: true, // Assuming success since 'open' command succeeded
      frontmost,
      context,
      message: automationMessage ?? undefined,
      cachedWindows,
    });
    console.log(
      `[PERF] open_app: buildSuccessResponse (fallback path) took ${Date.now() - responseStart}ms`
    );

    // Add action field for live stream annotation
    const openAppName = resolvedAppName ?? resolvedBundleId ?? 'app';
    result._meta = {
      ...result._meta,
      action: 'open_app',
      toolReason: `Open ${openAppName}`,
    };

    // Annotate live stream with open action
    if (context?.agentId && context?.sessionId && resolvedBundleId) {
      const streamStart = Date.now();
      try {
        const { LiveStreamControllerService } = await import(
          '../../../../live-stream/live-stream-controller-service'
        );
        const { deriveDesktopStreamId } = await import(
          '../../../../provider/support/tool-event-service'
        );
        const { container } = await import('tsyringe');

        const streamControllerService = container.resolve(LiveStreamControllerService);
        const agentId = context.agentId;
        const sessionId = context.sessionId;

        // Get windows for the newly opened app (use cached if available from fallback path)
        try {
          let windows;
          if (cachedWindows) {
            console.log(
              `[PERF] open_app: Reusing cached windows (${cachedWindows.length} windows)`
            );
            windows = cachedWindows;
          } else {
            const windowsStart = Date.now();
            windows = await this.desktopService.getWindows(resolvedBundleId);
            console.log(
              `[PERF] open_app: getWindows completed in ${Date.now() - windowsStart}ms (found ${windows.length} windows)`
            );
          }

          const contentFallback: CallToolResult['content'] =
            result.content && result.content.length > 0
              ? result.content
              : [
                  {
                    type: 'text',
                    text: `Opened ${resolvedAppName ?? resolvedBundleId ?? 'application'}`,
                  },
                ];

          const baseToolResult: CallToolResult = {
            ...result,
            content: contentFallback,
            _meta: {
              ...(result._meta ?? {}),
            },
          };

          const annotationTasks = windows.map(async window => {
            if (!window.id) {
              console.warn(`⚠️ [AppOpenApplication] Skipping window with no ID`);
              return;
            }

            const streamId = deriveDesktopStreamId(sessionId, {
              bundleId: resolvedBundleId,
              windowId: window.id,
              metadata: baseToolResult._meta,
            });

            // Kick off an initial frame capture, but don't block the tool completion on it
            void this.desktopService
              .captureAppFrame({
                agentId,
                sessionId,
                streamId,
                bundleId: resolvedBundleId,
                windowId: window.id,
                appName: resolvedAppName || undefined,
                windowName: window.title,
              })
              .catch(captureError => {
                console.warn(
                  '⚠️ [AppOpenApplication] Failed to capture initial frame for app stream:',
                  captureError
                );
              });

            await streamControllerService.annotateStreamAction({
              agentId,
              sessionId,
              streamId,
              streamType: 'app',
              toolResult: {
                ...baseToolResult,
                _meta: {
                  ...result._meta,
                  windowTitle: window.title,
                },
              },
            });
          });

          await Promise.all(annotationTasks);
          console.log(
            `[PERF] open_app: Stream annotation completed in ${Date.now() - streamStart}ms`
          );
        } catch (error: any) {
          console.warn(
            `⚠️ [AppOpenApplication] Could not get windows for annotation:`,
            error?.message || error
          );
        }
      } catch (error: any) {
        console.warn(
          `⚠️ [AppOpenApplication] Failed to annotate live stream:`,
          error?.message || error
        );
      }
    }

    return result;
  }

  private async buildSuccessResponse(options: {
    bundleId: string | null;
    appName: string | null;
    activateApp: boolean;
    launchConfirmed: boolean;
    frontmost: boolean | null;
    context?: ToolExecutionContext;
    message?: string;
    cachedWindows?: DesktopWindow[] | null;
  }): Promise<CallToolResult> {
    const { bundleId, appName, activateApp, launchConfirmed, frontmost, context, message } =
      options;

    const identifier = appName || bundleId || 'Application';

    // Capture screenshot for opened app (vision analysis disabled - view_app handles that)
    let screenshotCapture = null;
    if (bundleId && context) {
      const screenshotStart = Date.now();
      try {
        screenshotCapture = await this.captureApplicationScreenshot(bundleId, context, {
          appName: identifier,
          format: 'webp',
          generateVision: false, // Disable vision - view_app tool will handle it
        });
        console.log(
          `[PERF] open_app: Screenshot capture completed in ${Date.now() - screenshotStart}ms`
        );
      } catch (error) {
        console.warn('[AppOpenApplicationTool] Screenshot capture failed:', error);
      }
    }

    const contentLines: string[] = [
      `✅ App opened: ${identifier}${activateApp && frontmost === true ? ' (active)' : ''}`,
      'ℹ️ Note: Some apps might take a while to fully open.',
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
        ? '🎥 **App live stream enabled** - You can now see the application window in real-time.'
        : '🎥 Provide a bundle identifier to enable live streaming for this application.'
    );

    if (message) {
      contentLines.push(message);
    }

    const content: any[] = [
      {
        type: 'text',
        text: contentLines.join('\n\n'),
      },
    ];

    // Add screenshot and vision resource_links if captured
    if (screenshotCapture) {
      const screenshotUri =
        screenshotCapture.screenshotSessionAssetUri ??
        this.toSessionAssetUri(screenshotCapture.screenshotPath) ??
        screenshotCapture.screenshotPath;

      content.push({
        type: 'resource_link',
        name: screenshotCapture.windowTitle || screenshotCapture.appName || 'Screenshot',
        uri: screenshotUri,
        description:
          screenshotCapture.windowTitle || screenshotCapture.appName || 'Application screenshot',
        _meta: {
          'x-type-subtype': 'image',
          sessionAssetUri: screenshotUri,
          screenshotPath: screenshotCapture.screenshotPath,
          bundleId: screenshotCapture.bundleId,
          appName: screenshotCapture.appName,
          windowId: screenshotCapture.windowId,
        },
      });

      // Vision analysis is disabled for open_app - use view_app tool for UI element inspection
    }

    return {
      content,
      isError: false,
      _meta: {
        success: true,
        bundleId: bundleId || undefined,
        appName: appName || undefined,
        message: message ?? undefined,
        desktopAppleBundleId: bundleId || undefined,
        frontmost,
        launchConfirmed,
        screenshotPath: screenshotCapture?.screenshotPath,
      },
    };
  }

  private escapeForAppleScript(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  private async isFrontmostProcess(options: {
    bundleId?: string | null;
    appName?: string | null;
  }): Promise<boolean | null> {
    const bundleId = options.bundleId?.trim();
    const appName = options.appName?.trim();

    if (!bundleId && !appName) {
      return null;
    }

    // Fallback: check by app name using AppleScript (less reliable)
    if (appName) {
      const script = `tell application "System Events" to (name of (process 1 whose frontmost is true))`;
      try {
        const { stdout } = await execAsync(`osascript -e '${script.replace(/'/g, "'\\''")}'`);
        const frontmostAppName = stdout.trim();
        if (frontmostAppName.length === 0) {
          return null;
        }
        return frontmostAppName.toLowerCase() === appName.toLowerCase();
      } catch (error) {
        console.warn('[AppOpenApplicationTool] Frontmost name check failed:', error);
        return null;
      }
    }

    return null;
  }
}

import { CallToolResult, EntityMemory } from '@aglit-ai/types';
import { exec, execFile } from 'child_process';
import * as fs from 'fs';
import { promisify } from 'util';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DesktopWindow } from '../../desktop/types';
import * as appMemoryService from '../../../../memory/app-memory-service';
import { perfLog } from '../../../../../utils/perf-log';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const escapeSingleQuotes = (value: string): string => value.replace(/'/g, "'\\''");
const escapeDoubleQuotes = (value: string): string => value.replace(/"/g, '\\"');
const WINDOWS_CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

/**
 * Tool for opening macOS applications by bundle ID or app name.
 * Once the app launches, the tool enables the app live stream so the UI can display it.
 */
export class DesktopOpenApplicationTool extends BaseDesktopTool {
  get id(): string {
    return 'p1_desktop_open';
  }

  get name(): string {
    return 'p1_desktop_open';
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
    return 'desktop';
  }

  validateArgs(args: any): void {
    if (!args.appId && !args.appName) {
      throw new Error('appId or appName must be provided');
    }
  }

  async execute(
    rawArgs: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const perfStart = Date.now();
    perfLog('[PERF] open_app: Starting execution');

    try {
      this.validateArgs(rawArgs);

      const { appId, appName, waitForLaunch = true, activateApp = false } = rawArgs;
      const url = typeof rawArgs.url === 'string' && rawArgs.url.trim() ? rawArgs.url.trim() : null;
      if (url) {
        try {
          const parsed = new URL(url);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('url must use http or https.');
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return this.formatErrorResult(`Failed to open application URL: ${message}`);
        }
      }
      const timeoutMs = waitForLaunch ? 15000 : 2000;

      let resolvedBundleId: string | null = appId ?? null;
      let resolvedAppName: string | null = appName ?? null;

      if (url) {
        return await this.openWithShellFallback({
          appId: resolvedBundleId,
          appName: resolvedAppName,
          url,
          waitForLaunch,
          activateApp,
          timeoutMs,
          context,
        });
      }

      // `open` is also the common "reuse this app" entry point. Resolve an existing visible
      // window before asking LaunchServices to open the bundle again; Electron helpers and apps
      // with multiple processes can share one bundle ID, and relaunching may activate an internal
      // bridge window instead of the user's current window.
      const existingWindowInfo = await this.resolveOpenedWindows({
        appId: resolvedBundleId,
        appName: resolvedAppName,
        timeoutMs: 100,
      });
      if (existingWindowInfo.topWindow) {
        resolvedBundleId = existingWindowInfo.topWindow.appId || resolvedBundleId;
        resolvedAppName = existingWindowInfo.topWindow.ownerName || resolvedAppName;
        return await this.buildSuccessResponse({
          appId: resolvedBundleId,
          appName: resolvedAppName,
          activateApp,
          launchConfirmed: true,
          frontmost: existingWindowInfo.topWindow.isFrontmost,
          cachedWindows: existingWindowInfo.windows,
          context,
        });
      }

      // Prefer the dedicated desktop automation backend (AppleScript) for reliability
      let automationResult = null;
      const automationStart = Date.now();
      try {
        automationResult = await this.desktopService.openApplicationWithAutomation({
          appId: resolvedBundleId,
          appName: resolvedAppName,
          waitForLaunch,
          activate: activateApp,
          timeoutMs,
        });
        perfLog(`[PERF] open_app: Automation completed in ${Date.now() - automationStart}ms`);
      } catch (automationError) {
        console.warn(
          '[DesktopOpenApplicationTool] Automation launch attempt failed:',
          automationError
        );
      }

      if (automationResult?.success) {
        resolvedBundleId = automationResult.appId ?? resolvedBundleId;
        resolvedAppName = automationResult.appName ?? resolvedAppName;
        const responseStart = Date.now();
        const result = await this.buildSuccessResponse({
          appId: resolvedBundleId,
          appName: resolvedAppName,
          activateApp,
          launchConfirmed: automationResult.launchConfirmed !== false,
          frontmost: automationResult.frontmost ?? null,
          message: automationResult.message ?? undefined,
          context,
        });
        perfLog(
          `[PERF] open_app: buildSuccessResponse completed in ${Date.now() - responseStart}ms`
        );
        perfLog(`[PERF] open_app: Total execution time: ${Date.now() - perfStart}ms`);
        return result;
      }

      // Fallback to a direct shell invocation when the automation backend is unavailable
      return await this.openWithShellFallback({
        appId: resolvedBundleId,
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

  private async openWithShellFallback(options: {
    appId: string | null;
    appName: string | null;
    url?: string | null;
    waitForLaunch: boolean;
    activateApp: boolean;
    timeoutMs: number;
    context?: ToolExecutionContext;
    automationMessage?: string | null;
  }): Promise<CallToolResult> {
    const { waitForLaunch, activateApp, timeoutMs, context, automationMessage, url } = options;
    let resolvedBundleId = options.appId?.trim() ?? null;
    let resolvedAppName = options.appName?.trim() ?? null;
    const identifier = resolvedBundleId || resolvedAppName || 'Application';

    if (process.platform === 'win32') {
      return await this.openWithWindowsShellFallback({
        appId: resolvedBundleId,
        appName: resolvedAppName,
        url,
        waitForLaunch,
        activateApp,
        timeoutMs,
        context,
        automationMessage,
      });
    }

    const openArgs: string[] = [];
    if (!activateApp) {
      openArgs.push('-g');
    }
    if (resolvedBundleId) {
      openArgs.push('-b', resolvedBundleId);
    } else if (resolvedAppName) {
      openArgs.push('-a', resolvedAppName);
    } else {
      throw new Error('Either appId or appName must be provided');
    }
    if (url) {
      openArgs.push(url);
    }

    if (resolvedAppName) {
      try {
        const escapedName = escapeDoubleQuotes(resolvedAppName);
        const { stdout: appPath } = await execAsync(
          `mdfind "kMDItemKind == 'Application'" -name "${escapedName}" | head -1`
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
        const escapedBundle = escapeSingleQuotes(resolvedBundleId);
        const { stdout: appPath } = await execAsync(
          `mdfind "kMDItemCFBundleIdentifier == '${escapedBundle}'" | head -1`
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
        appId: resolvedBundleId || null,
        appName: resolvedAppName || identifier,
      });
    }

    const pollStart = Date.now();
    const pollResult = await this.pollForApplicationWindows({
      appId: resolvedBundleId,
      appName: resolvedAppName,
      waitForLaunch,
      timeoutMs,
    });
    perfLog(
      `[PERF] open_app: Fallback window polling completed in ${Date.now() - pollStart}ms (found ${pollResult.windows.length} windows)`
    );

    resolvedBundleId = pollResult.resolvedBundleId ?? resolvedBundleId;
    resolvedAppName = pollResult.resolvedAppName ?? resolvedAppName;
    const cachedWindows = pollResult.windows.length > 0 ? pollResult.windows : null;

    if (activateApp && cachedWindows && cachedWindows.length > 0) {
      try {
        await this.desktopService.focusWindow(
          cachedWindows[0].appId,
          cachedWindows[0].id,
          cachedWindows[0].ownerName || resolvedAppName || identifier
        );
      } catch (error) {
        console.warn('[DesktopOpenApplicationTool] Focus attempt failed:', error);
      }
    }

    let frontmost: boolean | null = null;
    if (activateApp) {
      const frontmostStart = Date.now();
      frontmost = await this.isFrontmostProcess({
        appId: resolvedBundleId,
        appName: resolvedAppName ?? identifier,
      });
      perfLog(
        `[PERF] open_app: isFrontmostProcess check took ${Date.now() - frontmostStart}ms (frontmost: ${frontmost})`
      );
    }

    const responseStart = Date.now();
    const result = await this.buildSuccessResponse({
      appId: resolvedBundleId,
      appName: resolvedAppName ?? identifier,
      activateApp,
      launchConfirmed: pollResult.launchConfirmed,
      frontmost,
      context,
      message:
        automationMessage ?? (pollResult.timedOut ? 'Application launch timed out' : undefined),
      cachedWindows,
    });
    perfLog(
      `[PERF] open_app: buildSuccessResponse (fallback path) took ${Date.now() - responseStart}ms`
    );

    const openAppName = resolvedAppName ?? resolvedBundleId ?? 'app';
    const enrichedMeta: Record<string, unknown> = {
      ...(result._meta ?? {}),
      action: 'open_app',
      toolReason: `Open ${openAppName}`,
    };
    if (resolvedBundleId) {
      enrichedMeta.appId = resolvedBundleId;
    }
    result._meta = enrichedMeta;

    if (context?.agentId && context?.sessionId && resolvedBundleId) {
      const streamStart = Date.now();
      try {
        const { LiveStreamControllerService } =
          await import('../../../../live-stream/live-stream-controller-service');
        const { deriveDesktopStreamId } =
          await import('../../../../provider/support/tool-event-service');
        const { container } = await import('tsyringe');

        const streamControllerService = container.resolve(LiveStreamControllerService);
        const agentId = context.agentId;
        const sessionId = context.sessionId;

        let windows: DesktopWindow[] = [];
        if (cachedWindows) {
          windows = cachedWindows;
        } else {
          const windowsStart = Date.now();
          windows = await this.desktopService.getWindows(resolvedBundleId);
          perfLog(
            `[PERF] open_app: getWindows completed in ${Date.now() - windowsStart}ms (found ${windows.length} windows)`
          );
        }

        const contentArray = Array.isArray(result.content) ? result.content : [];
        const contentFallback: CallToolResult['content'] =
          contentArray.length > 0
            ? contentArray
            : [
                {
                  type: 'text',
                  text: `Opened ${resolvedAppName ?? resolvedBundleId ?? 'application'}`,
                },
              ];

        const baseToolResult: CallToolResult = {
          ...result,
          content: contentFallback,
          _meta: enrichedMeta,
        };

        const annotationTasks = windows.map(async window => {
          if (!window.id) {
            console.warn(`⚠️ [DesktopOpenApplication] Skipping window with no ID`);
            return;
          }

          const streamId = deriveDesktopStreamId(sessionId, {
            appId: resolvedBundleId,
            windowId: window.id,
            metadata: baseToolResult._meta,
          });

          try {
            await this.desktopService.captureAppFrame({
              agentId,
              sessionId,
              streamId,
              appId: resolvedBundleId || '',
              windowId: window.id,
              appName: resolvedAppName || undefined,
              windowName: window.title,
            });
          } catch (captureError) {
            console.warn(
              '⚠️ [DesktopOpenApplication] Failed to capture initial frame for app stream:',
              captureError
            );
          }

          await streamControllerService.annotateStreamAction({
            agentId,
            sessionId,
            streamId,
            streamType: 'app',
            toolResult: {
              ...baseToolResult,
              _meta: {
                ...enrichedMeta,
                windowTitle: window.title,
                windowId: String(window.id),
              },
            },
          });
        });

        await Promise.all(annotationTasks);
        perfLog(`[PERF] open_app: Stream annotation completed in ${Date.now() - streamStart}ms`);
      } catch (error: any) {
        console.warn(
          `⚠️ [DesktopOpenApplication] Failed to annotate live stream:`,
          error?.message || error
        );
      }
    }

    return result;
  }

  private async openWithWindowsShellFallback(options: {
    appId: string | null;
    appName: string | null;
    url?: string | null;
    waitForLaunch: boolean;
    activateApp: boolean;
    timeoutMs: number;
    context?: ToolExecutionContext;
    automationMessage?: string | null;
  }): Promise<CallToolResult> {
    const { waitForLaunch, activateApp, timeoutMs, context, automationMessage, url } = options;
    let resolvedAppId = options.appId?.trim() ?? null;
    let resolvedAppName = options.appName?.trim() ?? null;
    const identifier = resolvedAppId || resolvedAppName || 'Application';
    const executable = this.resolveWindowsExecutable(resolvedAppId, resolvedAppName);
    const launchTarget = executable ?? resolvedAppId ?? resolvedAppName;

    if (!launchTarget) {
      throw new Error('Either appId or appName must be provided');
    }

    try {
      if (executable) {
        await execFileAsync(executable, url ? [url] : [], { timeout: timeoutMs });
        resolvedAppId = executable;
        resolvedAppName = resolvedAppName ?? this.inferWindowsAppName(executable);
      } else {
        const command = url
          ? `start "" "${launchTarget}" "${url}"`
          : `start "" "${launchTarget}"`;
        await execFileAsync('cmd.exe', ['/c', command], { timeout: timeoutMs });
      }
    } catch (error: any) {
      const errorMsg = error.stderr || error.message || 'Unknown error';
      const details = [`Failed to open ${resolvedAppName || resolvedAppId || identifier}`, errorMsg];
      if (automationMessage) {
        details.push(`Automation note: ${automationMessage}`);
      }
      return this.formatErrorResult(details.join('\n\n'), {
        appId: resolvedAppId || null,
        appName: resolvedAppName || identifier,
      });
    }

    const pollStart = Date.now();
    const pollResult = await this.pollForApplicationWindows({
      appId: resolvedAppId,
      appName: resolvedAppName,
      waitForLaunch,
      timeoutMs,
    });
    perfLog(
      `[PERF] open_app: Windows fallback window polling completed in ${Date.now() - pollStart}ms (found ${pollResult.windows.length} windows)`
    );

    const result = await this.buildSuccessResponse({
      appId: pollResult.resolvedBundleId ?? resolvedAppId,
      appName: pollResult.resolvedAppName ?? resolvedAppName ?? identifier,
      activateApp,
      launchConfirmed: pollResult.launchConfirmed,
      frontmost: null,
      context,
      message:
        automationMessage ?? (pollResult.timedOut ? 'Application launch timed out' : undefined),
      cachedWindows: pollResult.windows.length > 0 ? pollResult.windows : null,
    });

    result._meta = {
      ...(result._meta ?? {}),
      action: 'open_app',
      toolReason: `Open ${resolvedAppName ?? resolvedAppId ?? identifier}`,
      ...(resolvedAppId ? { appId: resolvedAppId } : {}),
    };

    return result;
  }

  private resolveWindowsExecutable(appId: string | null, appName: string | null): string | null {
    const candidates = [appId, appName]
      .filter((value): value is string => Boolean(value && value.trim()))
      .map(value => value.trim());

    for (const candidate of candidates) {
      if (candidate.toLowerCase().endsWith('.exe') && fs.existsSync(candidate)) {
        return candidate;
      }
    }

    const normalized = candidates.map(candidate => candidate.toLowerCase());
    const wantsChrome = normalized.some(candidate =>
      ['chrome', 'chrome.exe', 'google chrome', 'google-chrome', 'com.google.chrome'].includes(
        candidate
      )
    );
    if (wantsChrome) {
      return WINDOWS_CHROME_PATHS.find(candidate => fs.existsSync(candidate)) ?? 'chrome.exe';
    }

    const executableName = candidates.find(candidate => candidate.toLowerCase().endsWith('.exe'));
    return executableName ?? null;
  }

  private inferWindowsAppName(executable: string): string {
    const normalized = executable.replace(/\\/g, '/').toLowerCase();
    if (normalized.endsWith('/chrome.exe') || normalized === 'chrome.exe') {
      return 'chrome';
    }
    const parts = executable.replace(/\\/g, '/').split('/');
    return parts[parts.length - 1] || executable;
  }

  private async buildSuccessResponse(options: {
    appId: string | null;
    appName: string | null;
    activateApp: boolean;
    launchConfirmed: boolean;
    frontmost: boolean | null;
    context?: ToolExecutionContext;
    message?: string;
    cachedWindows?: DesktopWindow[] | null;
  }): Promise<CallToolResult> {
    const { appId, appName, activateApp, launchConfirmed, frontmost, context, message } = options;

    const identifier = appName || appId || 'Application';

    const resolvedWindowInfo = await this.resolveOpenedWindows({
      appId,
      appName: identifier,
      cachedWindows: options.cachedWindows,
      timeoutMs: launchConfirmed ? 2000 : 800,
    });
    const resolvedWindows = resolvedWindowInfo.windows;
    const topWindow = resolvedWindowInfo.topWindow;
    const topWindowId = topWindow?.id !== undefined ? String(topWindow.id) : undefined;

    // Capture the exact same ranked window returned in metadata. App-level capture used to run
    // its own selection first, allowing the proof stream to show a different window.
    let screenshotCapture = null;
    if (appId && context && topWindow) {
      const screenshotStart = Date.now();
      try {
        screenshotCapture = await this.captureWindowScreenshot(topWindow, context, {
          appName: identifier,
          appId,
          format: 'webp',
          recordLatest: true,
        });
        perfLog(
          `[PERF] open_app: Screenshot capture completed in ${Date.now() - screenshotStart}ms`
        );
      } catch (error) {
        console.warn('[DesktopOpenApplicationTool] Screenshot capture failed:', error);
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
      appId
        ? '🎥 **App live stream enabled** - You can now see the application window in real-time.'
        : '🎥 Provide a bundle identifier to enable live streaming for this application.'
    );
    if (topWindowId) {
      contentLines.push(`🪟 Window ID: ${topWindowId}`);
    } else if (launchConfirmed) {
      contentLines.push(
        '⚠️ No windowId detected yet. Run `p1_desktop` action=`list` to resolve windowId before click/type.'
      );
    }

    if (message) {
      contentLines.push(message);
    }

    const content: any[] = [
      {
        type: 'text',
        text: contentLines.join('\n\n'),
      },
    ];

    // Add screenshot resource link if captured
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
          appId: screenshotCapture.appId,
          appName: screenshotCapture.appName,
          windowId: screenshotCapture.windowId,
        },
      });
    }

    const windowIds = resolvedWindows
      .map(w => w.id)
      .filter((id): id is number => id != null)
      .map(id => String(id));
    const topWindowPid =
      typeof topWindow?.ownerProcessId === 'number' && Number.isFinite(topWindow.ownerProcessId)
        ? topWindow.ownerProcessId
        : undefined;

    // Fetch app memories for this agent
    let appMemories: EntityMemory[] = [];
    if (appId && context?.agentId) {
      try {
        appMemories = await appMemoryService.getAppMemories(context.agentId, appId);
      } catch (error) {
        console.warn('[DesktopOpenApplicationTool] Failed to fetch app memories:', error);
      }
    }

    return {
      content,
      isError: false,
      _meta: {
        success: true,
        appId: appId || undefined,
        appName: identifier,
        windowIds,
        windowId: topWindowId,
        windowTitle: topWindow?.title ?? undefined,
        pid: topWindowPid,
        message: message ?? undefined,
        frontmost,
        launchConfirmed,
        screenshotPath: screenshotCapture?.screenshotPath,
        memories: appMemories.length > 0 ? appMemories : undefined,
      },
    };
  }

  private async resolveOpenedWindows(options: {
    appId: string | null;
    appName: string | null;
    cachedWindows?: DesktopWindow[] | null;
    timeoutMs?: number;
  }): Promise<{ windows: DesktopWindow[]; topWindow: DesktopWindow | null }> {
    const normalizeName = (value: string): string =>
      value
        .trim()
        .toLowerCase()
        .replace(/\.app$/i, '')
        .replace(/\.exe$/i, '');
    const targetAppName = options.appName ? normalizeName(options.appName) : '';
    const deadline = Date.now() + Math.max(100, options.timeoutMs ?? 1200);

    const pickTopWindow = (windows: DesktopWindow[]): DesktopWindow | null => {
      if (!windows.length) return null;
      const frontmost = windows.find(win => win.isFrontmost);
      if (frontmost) return frontmost;
      const sortedByZ = [...windows].sort((a, b) => {
        const aZ = typeof a.zOrderIndex === 'number' ? a.zOrderIndex : Number.MAX_SAFE_INTEGER;
        const bZ = typeof b.zOrderIndex === 'number' ? b.zOrderIndex : Number.MAX_SAFE_INTEGER;
        return aZ - bZ;
      });
      return sortedByZ[0] ?? windows[0] ?? null;
    };

    const collectWindows = async (): Promise<DesktopWindow[]> => {
      if (Array.isArray(options.cachedWindows) && options.cachedWindows.length > 0) {
        return options.cachedWindows;
      }
      if (options.appId) {
        const direct = await this.desktopService.getWindows(options.appId).catch(() => []);
        if (direct.length > 0) {
          return direct;
        }
      }
      const allWindows = await this.desktopService.getWindows().catch(() => []);
      if (!targetAppName) {
        return allWindows;
      }
      return allWindows.filter(win => {
        const owner = typeof win.ownerName === 'string' ? normalizeName(win.ownerName) : '';
        const appId = typeof win.appId === 'string' ? win.appId.toLowerCase() : '';
        if (options.appId && appId && appId === options.appId.toLowerCase()) {
          return true;
        }
        return owner === targetAppName;
      });
    };

    while (true) {
      const windows = await collectWindows();
      if (windows.length > 0 || Date.now() >= deadline) {
        return { windows, topWindow: pickTopWindow(windows) };
      }
      await wait(140);
    }
  }

  private async pollForApplicationWindows(options: {
    appId: string | null;
    appName: string | null;
    waitForLaunch: boolean;
    timeoutMs: number;
  }): Promise<{
    windows: DesktopWindow[];
    resolvedBundleId: string | null;
    resolvedAppName: string | null;
    launchConfirmed: boolean;
    timedOut: boolean;
  }> {
    const deadline = Date.now() + Math.max(options.timeoutMs, 500);
    let attempt = 0;
    let resolvedBundleId = options.appId;
    let resolvedAppName = options.appName;

    while (true) {
      const info = await this.findApplicationWindows({
        appId: resolvedBundleId,
        appName: resolvedAppName,
      });
      resolvedBundleId = info.resolvedBundleId;
      resolvedAppName = info.resolvedAppName;

      if (info.windows.length > 0 || !options.waitForLaunch) {
        return {
          windows: info.windows,
          resolvedBundleId,
          resolvedAppName,
          launchConfirmed: info.windows.length > 0,
          timedOut: options.waitForLaunch && info.windows.length === 0,
        };
      }

      if (Date.now() >= deadline) {
        return {
          windows: [],
          resolvedBundleId,
          resolvedAppName,
          launchConfirmed: false,
          timedOut: true,
        };
      }

      const delay = Math.min(50 * Math.pow(2, attempt), 500);
      attempt += 1;
      await wait(delay);
    }
  }

  private async findApplicationWindows(options: {
    appId: string | null;
    appName: string | null;
  }): Promise<{
    windows: DesktopWindow[];
    resolvedBundleId: string | null;
    resolvedAppName: string | null;
  }> {
    const normalizedBundleId = options.appId?.trim() || null;
    const normalizedAppName = options.appName?.trim() || null;

    try {
      if (normalizedBundleId) {
        const windows = await this.desktopService.getWindows(normalizedBundleId);
        const resolvedAppName = windows[0]?.ownerName ?? normalizedAppName;
        return { windows, resolvedBundleId: normalizedBundleId, resolvedAppName };
      }

      if (normalizedAppName) {
        const allWindows = await this.desktopService.getWindows();
        const matches = allWindows.filter(
          window => window.ownerName?.toLowerCase() === normalizedAppName.toLowerCase()
        );
        const resolvedBundleId = matches[0]?.appId ?? null;
        const resolvedAppName = matches[0]?.ownerName ?? normalizedAppName;
        return { windows: matches, resolvedBundleId, resolvedAppName };
      }
    } catch (error) {
      console.warn('[DesktopOpenApplicationTool] Failed to enumerate windows:', error);
    }

    return {
      windows: [],
      resolvedBundleId: normalizedBundleId,
      resolvedAppName: normalizedAppName,
    };
  }

  private async isFrontmostProcess(options: {
    appId?: string | null;
    appName?: string | null;
  }): Promise<boolean | null> {
    const appId = options.appId?.trim();
    const appName = options.appName?.trim()?.toLowerCase();

    if (!appId && !appName) {
      return null;
    }

    try {
      const frontmostWindow = await this.desktopService.getFrontmostWindow();
      if (!frontmostWindow) {
        return null;
      }

      if (appId && frontmostWindow.appId) {
        return frontmostWindow.appId === appId;
      }

      if (appName && frontmostWindow.ownerName) {
        return frontmostWindow.ownerName.toLowerCase() === appName;
      }

      return null;
    } catch (error) {
      console.warn('[DesktopOpenApplicationTool] Frontmost process check failed:', error);
      return null;
    }
  }
}

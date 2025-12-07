import { CallToolResult, WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool, extractReasonFromArgs } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../../desktop/constants';

export class DesktopCloseTool extends BaseDesktopTool {
  private browserService: BrowserService | null = null;

  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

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
    return 'Close a macOS application and ensure any active streams (videos/screenshots) are finalized and saved. When appId is "browser", this will close Playwright-driven browser sessions.';
  }

  get shortDescription(): string {
    return 'Close application';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        appId: {
          type: 'string',
          description:
            'Bundle ID of the application to close (e.g., "com.apple.reminders"). Use "browser" to close Playwright browser sessions.',
        },
        windowId: {
          type: 'string',
          description:
            'Specific window ID to close. If provided, only the window with this ID will be closed instead of the entire application. For browser sessions (appId = "browser"), this is the browser session identifier.',
        },
        sessionId: {
          type: 'string',
          description:
            'When appId = "browser", optionally scope closing to a specific session ID.',
        },
        closeAll: {
          type: 'boolean',
          description:
            'When appId = "browser", close all browser sessions instead of a single one.',
          default: false,
        },
        saveFinalCapture: {
          type: 'boolean',
          description:
            'Reserved for backwards compatibility. Browser sessions automatically capture their last frame before closing.',
          default: true,
        },
      },
      required: ['appId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.appId || typeof args.appId !== 'string') {
      throw new Error('appId is required and must be a string');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.checkMacOS();
    this.validateArgs(args);

    const appId: string = args.appId.trim();
    const normalizedBundle = appId.toLowerCase();
    const windowId: string | undefined =
      typeof args.windowId === 'string' && args.windowId.trim().length > 0
        ? args.windowId.trim()
        : typeof args.windowId === 'number'
          ? String(args.windowId)
          : undefined;

    if (normalizedBundle === WELL_KNOWN_APP_IDS.BROWSER) {
      return this.closeBrowserSessions(args, context);
    }

    const appName = await this.getAppNameFromBundleId(appId);
    const windows = await this.desktopService.getWindows(appId);
    if (windows.length === 0) {
      return this.formatErrorResult(
        `Application ${appName} (${appId}) is not running or has no visible windows.`,
        { appId, appName, wasRunning: false }
      );
    }

    // If windowId is specified, try to close just that window
    if (windowId) {
      const targetWindow = windows.find(w => String(w.id) === windowId || w.title === windowId);
      if (!targetWindow) {
        return this.formatErrorResult(
          `Window ${windowId} not found in ${appName}. Available windows: ${windows.map(w => `${w.id} (${w.title || 'untitled'})`).join(', ')}`,
          {
            appId,
            appName,
            windowId,
            availableWindows: windows.map(w => ({ id: w.id, title: w.title })),
          }
        );
      }

      // Close specific window using AppleScript
      try {
        await this.desktopService.closeWindow(appId, targetWindow.id);
        await new Promise(resolve => setTimeout(resolve, 500));

        return this.formatSuccessResult(
          `Successfully closed window "${targetWindow.title || windowId}" in ${appName}.`,
          undefined,
          {
            appId,
            appName,
            windowId: targetWindow.id,
            windowTitle: targetWindow.title,
            closedAt: new Date().toISOString(),
          }
        );
      } catch (error) {
        console.warn(
          `⚠️ [DesktopClose] Failed to close specific window, falling back to app close:`,
          error
        );
        // Fall through to close entire app
      }
    }

    await new Promise(resolve => setTimeout(resolve, 500));
    await this.desktopService.closeApplication(appId, true);
    await new Promise(resolve => setTimeout(resolve, 2000));

    return this.formatSuccessResult(
      `Successfully closed ${appName}. Any active streams have been finalized and recordings saved.`,
      undefined,
      {
        appId,
        appName,
        windowId,
        closedAt: new Date().toISOString(),
      }
    );
  }

  private resolveBrowserService(): BrowserService | null {
    if (this.browserService) {
      return this.browserService;
    }
    try {
      this.browserService = container.resolve<BrowserService>('BrowserService');
      return this.browserService;
    } catch (error) {
      console.warn('⚠️ [DesktopClose] BrowserService unavailable:', error);
      return null;
    }
  }

  private async closeBrowserSessions(
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const browserService = this.resolveBrowserService();
    if (!browserService) {
      return this.formatErrorResult(
        'Browser automation service is unavailable, so browser sessions cannot be closed from this platform.',
        { appId: 'browser' }
      );
    }

    const closeAll = args?.closeAll === true;
    const reason = extractReasonFromArgs(args, 'Close browser session');

    if (closeAll) {
      const activeSessions = browserService.listSessions().filter(session => {
        if (!args?.sessionId || typeof args.sessionId !== 'string') {
          return true;
        }
        const trimmed = args.sessionId.trim();
        return !trimmed || session.sessionId === trimmed;
      });

      await browserService.closeAllSessions();

      const lines = [
        `Closed ${activeSessions.length} browser session${activeSessions.length === 1 ? '' : 's'}.`,
      ];
      if (activeSessions.length > 0) {
        lines.push(
          '',
          ...activeSessions.map((session, index) => {
            const url = session.currentUrl ?? 'about:blank';
            return `${index + 1}. Session \`${session.sessionId}\` (windowId: ${session.windowId}) — ${url}`;
          })
        );
      }

      return this.formatSuccessResult(lines.join('\n'), undefined, {
        action: 'close_browser',
        reason,
        closedSessions: activeSessions.length,
        sessionIds: activeSessions.map(session => session.sessionId),
      });
    }

    const agentId =
      (typeof args?.agentId === 'string' && args.agentId.trim().length > 0
        ? args.agentId.trim()
        : undefined) ?? context?.agentId;
    if (!agentId) {
      return this.formatErrorResult('agentId is required to close a specific browser session.', {});
    }

    const requestedSessionId =
      typeof args?.sessionId === 'string' && args.sessionId.trim().length > 0
        ? args.sessionId.trim()
        : context?.sessionId;
    const requestedBrowserId =
      typeof args?.windowId === 'string' && args.windowId.trim().length > 0
        ? args.windowId.trim()
        : context?.windowId;

    const resolvedSessionId =
      requestedSessionId ??
      browserService.resolveSessionIdForAgent(agentId, undefined, requestedBrowserId);
    if (!resolvedSessionId) {
      return this.formatErrorResult(
        'No active browser session is available to close. Start a session with the navigate tool first.',
        {
          agentId,
          windowId: requestedBrowserId,
        }
      );
    }

    const sessionInfo = browserService.getSessionInfo(resolvedSessionId);
    const windowId = requestedBrowserId ?? sessionInfo?.windowId ?? 'default';
    const sessionStats = browserService.getSessionStats(resolvedSessionId);

    const closeResult = await browserService.closeSession(resolvedSessionId, agentId, windowId);
    const result = this.formatSuccessResult(
      `Closed browser session ${resolvedSessionId} (${windowId}).\n\n` +
        `• URL: ${sessionStats?.currentUrl ?? 'about:blank'}\n` +
        `• Agent: ${sessionStats?.agentId ?? agentId}\n` +
        `• Total Requests: ${sessionStats?.networkRequests ?? 0}\n` +
        `• Total Console Logs: ${sessionStats?.consoleLogs ?? 0}`,
      undefined,
      {
        action: 'close_browser',
        reason,
        sessionId: resolvedSessionId,
        windowId,
        sessionStats,
      }
    );

    if (closeResult.recordingPath) {
      result._meta = { ...(result._meta ?? {}), recordingPath: closeResult.recordingPath };
    }
    if (closeResult.thumbnailPath) {
      result._meta = { ...(result._meta ?? {}), thumbnailPath: closeResult.thumbnailPath };
    }

    return result;
  }
}

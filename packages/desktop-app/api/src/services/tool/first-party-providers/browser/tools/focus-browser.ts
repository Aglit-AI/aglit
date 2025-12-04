import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { DesktopService } from '../../../../core/desktop-automation-service';

/**
 * Focus browser tool - brings browser window to foreground
 */
@singleton()
export class FocusBrowserTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService,
    @inject(DesktopService) private readonly desktopService: DesktopService
  ) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_focus_browser';
  }

  get name(): string {
    return 'p1_browser_focus_browser';
  }

  get displayName(): string {
    return 'Focus Browser Window';
  }

  get description(): string {
    return 'Bring the browser window to the foreground. Use this when encountering interaction issues, stale sessions, or when the browser needs user attention. Particularly helpful when automated actions are blocked or when manual user interaction may be needed.';
  }

  get shortDescription(): string {
    return 'Bring browser to foreground';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Utility'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
      },
      required: [],
    };
  }

  validateArgs(_args: any): void {
    // No specific validation needed
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const browserId = this.getBrowserId(args, context);
    let sessionId: string | undefined;

    try {
      const agentId = this.resolveAgentId(args, context);
      const session = this.getSessionForAgent(agentId, browserId, context);
      if (!session) {
        throw new Error(`No active browser session found for browserId "${browserId}" to focus.`);
      }

      sessionId = session.sessionId;

      console.log(`🎯 [FocusBrowser] Bringing browser to foreground: ${sessionId}`);

      if (session.runtime === 'chrome') {
        const focused = await this.focusBrowserWindowByPid(session.browserPid);
        if (!focused && typeof session.page?.bringToFront === 'function') {
          await session.page.bringToFront().catch(() => undefined);
        }
      } else if (session.runtime === 'electron') {
        if (session.electronApp) {
          const windows = await session.electronApp.windows();
          if (windows.length > 0) {
            await windows[0].evaluate(() => {
              (window as any).electronAPI?.focusWindow?.();
            });
          }
        }
      } else if (typeof session.page?.bringToFront === 'function') {
        await session.page.bringToFront().catch(() => undefined);
      }

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🎯 Browser window brought to foreground\n\nSession: ${sessionId}\nBrowser ID: ${browserId}\n\nThe browser is now in focus and ready for interaction.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          agentId,
          browserId,
          action: 'focus_browser',
        },
      };

      return {
        result,
        sessionId,
        captureUrl: session.page.url(),
      };
    } catch (error) {
      console.error(`❌ [FocusBrowser] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error focusing browser: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'focus_browser',
          browserId,
          agentId: args.agentId || context?.agentId,
        },
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }

  private async focusBrowserWindowByPid(browserPid?: number): Promise<boolean> {
    if (!browserPid) {
      return false;
    }

    try {
      const windows = await this.desktopService.getWindows();
      const targetWindow = windows.find(window => window.ownerProcessId === browserPid);
      if (!targetWindow) {
        return false;
      }

      return await this.desktopService.focusWindow(
        targetWindow.bundleId,
        targetWindow.id,
        targetWindow.ownerName || 'Browser'
      );
    } catch (error) {
      console.warn('⚠️ [FocusBrowser] Failed to focus browser via desktop service:', error);
      return false;
    }
  }
}

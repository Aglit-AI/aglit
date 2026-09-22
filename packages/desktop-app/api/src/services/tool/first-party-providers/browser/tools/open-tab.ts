import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import {
  BACKGROUND_BROWSER_UNAVAILABLE,
  isBackgroundBrowserUnavailable,
} from '../browser-unavailable';

/**
 * Open Tab tool - creates a new tab in a browser session
 */
@singleton()
export class OpenTabTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_open_tab';
  }

  get name(): string {
    return 'p1_browser_open_tab';
  }

  get shortDescription(): string {
    return 'Open new browser tabs';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const windowId = this.getBrowserTabOrWindowId(args, context);
    let sessionId: string | undefined;
    const explicitBackgroundPreference =
      args.openInBackground === true || args.background === true || args.active === false;
    const explicitForegroundPreference =
      args.openInBackground === false || args.background === false || args.active === true;
    const openInBackground = explicitBackgroundPreference
      ? true
      : explicitForegroundPreference
        ? false
        : true;
    try {
      const agentId = this.resolveAgentId(args, context);
      const requestedSessionId =
        typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
          ? context.sessionId.trim()
          : undefined;
      if (requestedSessionId) {
        const ensured = await this.browserService.ensureSessionForAgent({
          sessionId: requestedSessionId,
          agentId,
          windowId,
          createNewTab: true,
          browserProfileId: args?.browserProfileId,
          suppressControlIndicator:
            context?.suppressControlIndicator === true || context?.isRemoteSession === true,
        });
        sessionId = ensured.sessionId;
      }
      if (!sessionId) {
        const session = this.getSessionForAgent(agentId, windowId, context);
        sessionId = session?.sessionId;
      }
      if (!sessionId) {
        sessionId = this.browserService.resolveSessionIdForAgent(
          agentId,
          requestedSessionId,
          windowId
        );
      }
      if (!sessionId) {
        throw new Error(BACKGROUND_BROWSER_UNAVAILABLE.error);
      }
      // Opening a tab allocates an independent target even when another session has the same URL.
      const result = await this.browserService.createNewPage(sessionId, args.url, {
        active: !openInBackground,
      });

      if (!result.success) {
        throw new Error(
          result.error || 'Browser runtime did not confirm that a new tab was opened'
        );
      }

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(sessionId);

      const tabIdLine = typeof result.tabId === 'number' ? `**Tab ID**: ${result.tabId}\n` : '';

      const activationNote = openInBackground
        ? 'New tab created in the background; current tab remains active.'
        : 'New tab created and is now the active tab.';

      const response: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🆕 **New Tab Created**

**Tab Index**: ${result.pageIndex}
${tabIdLine}**Title**: ${result.title}
**URL**: ${result.url}
**Browser ID**: ${windowId}
**Total Tabs**: ${tabs.length}

${activationNote} Use other browser tools to interact with the page.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          streamWindowId: windowId,
          action: 'open_tab',
          active: !openInBackground,
          background: openInBackground,
          tabId: result.tabId,
          targetTabId:
            typeof result.tabId === 'number' && Number.isFinite(result.tabId)
              ? String(Math.trunc(result.tabId))
              : undefined,
          result,
          tabs,
        },
      };
      return {
        result: response,
        sessionId,
        captureUrl: openInBackground ? undefined : result.url,
        skipAutomaticCapture: openInBackground,
      };
    } catch (error) {
      const backgroundUnavailable = openInBackground && isBackgroundBrowserUnavailable(error);
      const errorMessage = backgroundUnavailable
        ? BACKGROUND_BROWSER_UNAVAILABLE.error
        : error instanceof Error
          ? error.message
          : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Failed to create new tab for windowId "${windowId}": ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'open_tab',
          ...(backgroundUnavailable ? BACKGROUND_BROWSER_UNAVAILABLE : {}),
          windowId,
          agentId: context?.agentId || args.agentId,
        },
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }
}

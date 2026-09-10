import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

/**
 * Close Tab tool - closes a specific tab in a browser session
 */
@singleton()
export class CloseTabTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_close_tab';
  }

  get name(): string {
    return 'p1_browser_close_tab';
  }

  get shortDescription(): string {
    return 'Close specific browser tabs';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: any): void {
    const tabId = this.getTabId(args);
    const hasTabIndex = typeof args.tabIndex === 'number';

    if (!hasTabIndex && tabId === undefined) {
      throw new Error('tabIndex or tabId parameter is required and must be a number');
    }

    if (hasTabIndex && (args.tabIndex < 0 || !Number.isInteger(args.tabIndex))) {
      throw new Error('tabIndex must be a non-negative integer');
    }

    if (args.tabId !== undefined && tabId === undefined) {
      throw new Error('tabId must be a number');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const windowId = this.getBrowserTabOrWindowId(args, context);
    const tabId = this.getTabId(args);
    const tabIndex = typeof args.tabIndex === 'number' ? args.tabIndex : tabId!;
    let sessionId: string | undefined;

    try {
      const agentId = this.resolveAgentId(args, context);
      const session = this.getSessionForAgent(agentId, windowId, context);
      sessionId = session?.sessionId;
      if (!sessionId) {
        sessionId = this.browserService.resolveSessionIdForAgent(
          agentId,
          context?.sessionId,
          windowId
        );
      }
      if (!sessionId) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ No active browser session found for windowId "${windowId}". Use 'navigate' to create one before closing tabs.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'close_tab',
            windowId,
            agentId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      const result = await this.browserService.closePage(sessionId, tabIndex, { tabId });
      if (!result.success) {
        throw new Error('Browser runtime did not confirm that the requested tab was closed');
      }

      const tabLabel = typeof tabId === 'number' ? `tabId ${tabId}` : `tabIndex ${tabIndex}`;
      const summary: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🗑️ **Tab Closed**

**Closed Tab**: ${tabLabel}
**Remaining Tabs**: ${result.remainingPages}
**Browser ID**: ${windowId}

${result.remainingPages > 0 ? 'Browser session continues with remaining tabs.' : 'All tabs have been closed.'}`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          action: 'close_tab',
          closedTabIndex: tabIndex,
          tabId,
          targetTabId: tabId !== undefined ? String(tabId) : undefined,
          result,
        },
      };
      return {
        result: summary,
        sessionId,
        // The tab being closed is gone, so a post-action capture would target a different tab.
        // On macOS that capture can surface the Chrome window even when the closed tab was opened
        // in the background. The close result already confirms the closed target; avoid a
        // misleading capture and preserve the user's foreground application.
        skipAutomaticCapture: true,
      };
    } catch (error) {
      const failedTabLabel = typeof tabId === 'number' ? `tabId ${tabId}` : `tabIndex ${tabIndex}`;
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Failed to close ${failedTabLabel}: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'close_tab',
          windowId,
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
}

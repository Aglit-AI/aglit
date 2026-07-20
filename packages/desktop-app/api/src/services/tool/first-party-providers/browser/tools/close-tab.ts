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

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(sessionId, { includeAllWindows: true });
      const activeTab = tabs.find(tab => tab.isActive);
      const resolvedWindowId =
        typeof activeTab?.windowId === 'number' ? String(activeTab.windowId) : windowId;
      const resolvedTabId = typeof activeTab?.tabId === 'number' ? activeTab.tabId : tabId;

      const tabLabel = typeof tabId === 'number' ? `tabId ${tabId}` : `tabIndex ${tabIndex}`;
      const summary: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🗑️ **Tab Closed**

**Closed Tab**: ${tabLabel}
**Remaining Tabs**: ${result.remainingPages}
**Browser ID**: ${resolvedWindowId}

${result.remainingPages > 0 ? 'Browser session continues with remaining tabs.' : 'All tabs have been closed.'}

**Current Tabs**:
${tabs.map(tab => `${tab.index}: ${tab.isActive ? '👉 ' : '   '}${tab.title} - ${tab.url}`).join('\n')}`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId: resolvedWindowId,
          action: 'close_tab',
          closedTabIndex: tabIndex,
          tabId: resolvedTabId,
          result,
          tabs,
        },
      };
      return {
        result: summary,
        sessionId,
        // The tab being closed is gone, so a post-action capture would target a different tab.
        // On macOS that capture can surface the Chrome window even when the closed tab was opened
        // in the background. The close result already contains the updated tab inventory; avoid a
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

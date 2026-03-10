import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

/**
 * List Tabs tool - displays all open tabs in a browser session
 */
@singleton()
export class ListTabsTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_list_tabs';
  }

  get name(): string {
    return 'p1_browser_list_tabs';
  }

  get shortDescription(): string {
    return 'List all open browser tabs';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(_args: any): void {
    if (
      _args?.browserWindowId !== undefined &&
      !(
        (typeof _args.browserWindowId === 'number' && Number.isFinite(_args.browserWindowId)) ||
        (typeof _args.browserWindowId === 'string' &&
          _args.browserWindowId.trim().length > 0 &&
          /^\d+$/.test(_args.browserWindowId.trim()))
      )
    ) {
      throw new Error('browserWindowId must be a numeric browser window id');
    }
    if (_args?.includeAllWindows !== undefined && typeof _args.includeAllWindows !== 'boolean') {
      throw new Error('includeAllWindows must be a boolean when provided');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    let sessionId: string | undefined;
    try {
      const agentId = this.resolveAgentId(args, context);
      const parsedBrowserWindowId =
        typeof args?.browserWindowId === 'number' && Number.isFinite(args.browserWindowId)
          ? Math.trunc(args.browserWindowId)
          : typeof args?.browserWindowId === 'string' &&
              args.browserWindowId.trim().length > 0 &&
              /^\d+$/.test(args.browserWindowId.trim())
            ? Number(args.browserWindowId.trim())
            : undefined;
      const includeAllWindows = args?.includeAllWindows === true;
      const windowId = this.getBrowserTabOrWindowId(args, context);
      const session = this.getSessionForAgent(agentId, windowId, context);
      sessionId = session?.sessionId;
      if (!sessionId) {
        const contextSessionId =
          typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
            ? context.sessionId.trim()
            : undefined;
        const preferredBrowserSessionId =
          contextSessionId && this.browserService.getSessionInfo(contextSessionId)
            ? contextSessionId
            : undefined;
        sessionId = this.browserService.resolveSessionIdForAgent(
          agentId,
          preferredBrowserSessionId,
          windowId
        );
      }
      if (!sessionId) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ No active browser session found for windowId "${windowId}". Run p1_browser with action "navigate" to create one.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'list_tabs',
            agentId,
            windowId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      const tabs = await this.browserService.getAllPages(sessionId, {
        browserWindowId: parsedBrowserWindowId,
        includeAllWindows,
      });

      if (tabs.length === 0) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `📋 **No Tabs Found**

Session: ${sessionId}
Browser ID: ${windowId}

No tabs are currently open in this browser session.`,
            },
          ],
          isError: false,
          _meta: {
            sessionId: sessionId,
            windowId,
            action: 'list',
            tabs: [],
            totalTabs: 0,
            activeTabIndex: -1,
            ...(typeof parsedBrowserWindowId === 'number'
              ? { browserWindowId: parsedBrowserWindowId }
              : {}),
            includeAllWindows,
          },
        };
        return {
          result,
          sessionId,
          captureUrl: session?.page.url() ?? '',
        };
      }

      const activeTabIndex = tabs.findIndex(tab => tab.isActive);

      // Format tabs list with clear indicators
      const windowsSummary = includeAllWindows
        ? (() => {
            const counts = new Map<number, number>();
            for (const tab of tabs) {
              if (typeof tab.windowId !== 'number') {
                continue;
              }
              counts.set(tab.windowId, (counts.get(tab.windowId) ?? 0) + 1);
            }
            if (counts.size === 0) {
              return '';
            }
            return `\n**Windows**:\n${[...counts.entries()]
              .sort((a, b) => a[0] - b[0])
              .map(
                ([browserWindowId, tabCount]) => `- Window ${browserWindowId}: ${tabCount} tab(s)`
              )
              .join('\n')}\n`;
          })()
        : '';

      const tabsList = tabs
        .map(tab => {
          const activeIndicator = tab.isActive ? '👉 **ACTIVE**' : '   ';
          const title = tab.title || 'Untitled';
          const url = tab.url || 'about:blank';
          const tabIdLabel = typeof tab.tabId === 'number' ? ` (tabId ${tab.tabId})` : '';
          const tabWindowLabel =
            typeof tab.windowId === 'number' ? ` [window ${tab.windowId}]` : '';

          // Truncate long titles and URLs for readability
          const truncatedTitle = title.length > 50 ? title.substring(0, 47) + '...' : title;
          const truncatedUrl = url.length > 60 ? url.substring(0, 57) + '...' : url;

          return `**${tab.index}**${tabIdLabel}${tabWindowLabel}: ${activeIndicator}\n   📄 ${truncatedTitle}\n   🔗 ${truncatedUrl}`;
        })
        .join('\n\n');

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `📋 **Browser Tabs**

Session: ${sessionId}
Browser ID: ${windowId}

**Total Tabs**: ${tabs.length}
**Active Tab**: ${activeTabIndex >= 0 ? activeTabIndex : 'None'}
${typeof parsedBrowserWindowId === 'number' ? `\n**Filtered Window**: ${parsedBrowserWindowId}` : ''}
${includeAllWindows ? '\n**Mode**: All browser windows' : ''}
${windowsSummary}

${tabsList}

**Next Steps**:
- Use \`switch_tab\` with tabIndex or tabId to switch to a different tab
- Use \`open_tab\` to create a new tab
- Use \`close_tab\` with tabIndex or tabId to close a specific tab

👉 = Frontmost tab used by default; pass \`tabId\` to target a background tab`,
          },
        ],
        isError: false,
        _meta: {
          sessionId: sessionId,
          windowId,
          action: 'list',
          tabs,
          totalTabs: tabs.length,
          activeTabIndex,
          ...(typeof parsedBrowserWindowId === 'number'
            ? { browserWindowId: parsedBrowserWindowId }
            : {}),
          includeAllWindows,
        },
      };
      return {
        result,
        sessionId,
        captureUrl: tabs.find(tab => tab.isActive)?.url ?? session?.page.url() ?? '',
      };
    } catch (error) {
      const windowId = this.getBrowserTabOrWindowId(args, context);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Failed to list tabs for windowId "${windowId}": ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'list_tabs',
          windowId,
          agentId: args.agentId || context?.agentId,
        },
      };
      return {
        result,
        sessionId: undefined,
        skipAutomaticCapture: true,
      };
    }
  }
}

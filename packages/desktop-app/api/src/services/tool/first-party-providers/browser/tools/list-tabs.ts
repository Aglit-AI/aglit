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

  get displayName(): string {
    return 'List Browser Tabs';
  }

  get description(): string {
    return 'List all open tabs in a browser session with their titles, URLs, and active status. Shows which tab is currently active for interaction.';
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
    // No arguments to validate
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    let sessionId: string | undefined;
    try {
      const agentId = this.resolveAgentId(args, context);
      const browserId = this.getBrowserId(args, context);
      const session = this.getSessionForAgent(agentId, browserId, context);
      sessionId = session?.sessionId;
      if (!sessionId) {
        sessionId = this.browserService.resolveSessionIdForAgent(
          agentId,
          context?.sessionId,
          browserId
        );
      }
      if (!sessionId) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ No active browser session found for browserId "${browserId}". Run the navigate tool first to create one.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'list_tabs',
            agentId,
            browserId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      const tabs = await this.browserService.getAllPages(sessionId);

      if (tabs.length === 0) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `📋 **No Tabs Found**

Session: ${sessionId}
Browser ID: ${browserId}

No tabs are currently open in this browser session.`,
            },
          ],
          isError: false,
          _meta: {
            sessionId: sessionId,
            browserId,
            action: 'list',
            tabs: [],
            totalTabs: 0,
            activeTabIndex: -1,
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
      const tabsList = tabs
        .map(tab => {
          const activeIndicator = tab.isActive ? '👉 **ACTIVE**' : '   ';
          const title = tab.title || 'Untitled';
          const url = tab.url || 'about:blank';

          // Truncate long titles and URLs for readability
          const truncatedTitle = title.length > 50 ? title.substring(0, 47) + '...' : title;
          const truncatedUrl = url.length > 60 ? url.substring(0, 57) + '...' : url;

          return `**${tab.index}**: ${activeIndicator}\n   📄 ${truncatedTitle}\n   🔗 ${truncatedUrl}`;
        })
        .join('\n\n');

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `📋 **Browser Tabs**

Session: ${sessionId}
Browser ID: ${browserId}

**Total Tabs**: ${tabs.length}
**Active Tab**: ${activeTabIndex >= 0 ? activeTabIndex : 'None'}

${tabsList}

**Next Steps**:
- Use \`switch_tab\` with tabIndex to switch to a different tab
- Use \`open_tab\` to create a new tab
- Use \`close_tab\` with tabIndex to close a specific tab

👉 = Currently active tab where actions like \`click\` and \`type\` will be performed`,
          },
        ],
        isError: false,
        _meta: {
          sessionId: sessionId,
          browserId,
          action: 'list',
          tabs,
          totalTabs: tabs.length,
          activeTabIndex,
        },
      };
      return {
        result,
        sessionId,
        captureUrl: tabs.find(tab => tab.isActive)?.url ?? session?.page.url() ?? '',
      };
    } catch (error) {
      const browserId = this.getBrowserId(args, context);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Failed to list tabs for browserId "${browserId}": ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'list_tabs',
          browserId,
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

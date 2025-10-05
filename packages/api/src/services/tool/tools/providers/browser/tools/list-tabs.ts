import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../../core/browser-service';

/**
 * List Tabs tool - displays all open tabs in a browser session
 */
@injectable()
export class ListTabsTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return '1p_browser_list_tabs';
  }

  get name(): string {
    return '1p_browser_list_tabs';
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
      properties: {},
      required: []
    };
  }

  validateArgs(args: any): void {
    // No arguments to validate
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        return {
          content: [{
            type: 'text',
            text: 'Agent ID is required to list browser tabs. This should be provided automatically by the MCP server.'
          }],
          isError: true
        };
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      const session = this.browserService.getSessionForAgent(agentId, requestedSessionId);
      if (!session) {
        const missingIdText = requestedSessionId
          ? `Browser session not found: ${requestedSessionId}.`
          : 'No active browser session found for this agent.';
        return {
          content: [{
            type: 'text',
            text: `❌ ${missingIdText} Use 'open_browser' or 'navigate' before listing tabs.`
          }],
          isError: true
        };
      }

      const sessionId = session.sessionId;

      const tabs = await this.browserService.getAllPages(sessionId);

      if (tabs.length === 0) {
        return {
          content: [{
            type: 'text',
            text: `📋 **No Tabs Found**

Session: ${sessionId}

No tabs are currently open in this browser session.`
          }],
          isError: false,
          _meta: {
            sessionId: sessionId,
            action: 'list',
            tabs: [],
            totalTabs: 0,
            activeTabIndex: -1
          }
        };
      }

      const activeTabIndex = tabs.findIndex(tab => tab.isActive);

      // Format tabs list with clear indicators
      const tabsList = tabs.map(tab => {
        const activeIndicator = tab.isActive ? '👉 **ACTIVE**' : '   ';
        const title = tab.title || 'Untitled';
        const url = tab.url || 'about:blank';

        // Truncate long titles and URLs for readability
        const truncatedTitle = title.length > 50 ? title.substring(0, 47) + '...' : title;
        const truncatedUrl = url.length > 60 ? url.substring(0, 57) + '...' : url;

        return `**${tab.index}**: ${activeIndicator}\n   📄 ${truncatedTitle}\n   🔗 ${truncatedUrl}`;
      }).join('\n\n');

      return {
        content: [{
          type: 'text',
          text: `📋 **Browser Tabs** (Session: ${sessionId})

**Total Tabs**: ${tabs.length}
**Active Tab**: ${activeTabIndex >= 0 ? activeTabIndex : 'None'}

${tabsList}

**Next Steps**:
- Use \`switch_tab\` with tabIndex to switch to a different tab
- Use \`open_tab\` to create a new tab
- Use \`close_tab\` with tabIndex to close a specific tab

👉 = Currently active tab where actions like \`click\` and \`type\` will be performed`
        }],
        isError: false,
        _meta: {
          sessionId: sessionId,
          action: 'list',
          tabs,
          totalTabs: tabs.length,
          activeTabIndex
        }
      };
    } catch (error) {
      throw new Error(`Failed to list tabs: ${error instanceof Error ? error.message : error}`);
    }
  }
}

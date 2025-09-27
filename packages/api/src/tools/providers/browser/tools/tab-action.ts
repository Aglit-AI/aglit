import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../services/core/browser-service';

/**
 * Tab Action tool - switches between browser tabs/pages and manages multi-tab sessions
 */
@injectable()
export class TabActionTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'tab_action';
  }

  get name(): string {
    return 'Tab Action';
  }

  get description(): string {
    return 'Manage browser tabs: list all tabs, switch to a specific tab by index, create new tabs, or close tabs. Essential for multi-tab navigation.';
  }

  get suggestedTimeout(): number {
    return 10000; // 10 seconds
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Browser session ID to manage tabs for'
        },
        action: {
          type: 'string',
          enum: ['list', 'switch', 'new', 'close'],
          description: 'Action to perform: "list" (show all tabs), "switch" (switch to tab), "new" (create new tab), "close" (close tab)'
        },
        tabIndex: {
          type: 'number',
          description: 'Tab index to switch to or close (0-based, required for "switch" and "close" actions)'
        },
        url: {
          type: 'string',
          description: 'URL to navigate to when creating a new tab (optional for "new" action)'
        }
      },
      required: ['sessionId', 'action']
    };
  }

  validateArgs(args: any): void {
    if (!args.sessionId) {
      throw new Error('sessionId parameter is required');
    }

    if (!args.action) {
      throw new Error('action parameter is required');
    }

    const validActions = ['list', 'switch', 'new', 'close'];
    if (!validActions.includes(args.action)) {
      throw new Error(`action must be one of: ${validActions.join(', ')}`);
    }

    if ((args.action === 'switch' || args.action === 'close') && typeof args.tabIndex !== 'number') {
      throw new Error(`tabIndex parameter is required for ${args.action} action`);
    }

    if (args.tabIndex !== undefined && (args.tabIndex < 0 || !Number.isInteger(args.tabIndex))) {
      throw new Error('tabIndex must be a non-negative integer');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const session = this.browserService.getSession(args.sessionId);
      if (!session) {
        return {
          content: [{
            type: 'text',
            text: `❌ Browser session not found: ${args.sessionId}. Use \`navigate\` first to create a session.`
          }],
          isError: true
        };
      }

      console.log(`🔄 [TabAction] Performing action "${args.action}" for session: ${args.sessionId}`);

      switch (args.action) {
        case 'list':
          return await this.listTabs(args.sessionId);

        case 'switch':
          return await this.switchTab(args.sessionId, args.tabIndex);

        case 'new':
          return await this.createNewTab(args.sessionId, args.url);

        case 'close':
          return await this.closeTab(args.sessionId, args.tabIndex);

        default:
          throw new Error(`Unknown action: ${args.action}`);
      }

    } catch (error) {
      console.error(`❌ [TabAction] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error managing tabs: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }

  private async listTabs(sessionId: string): Promise<CallToolResult> {
    try {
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
            sessionId,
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
- Use \`tab_action\` with action "switch" and tabIndex to switch to a different tab
- Use \`tab_action\` with action "new" to create a new tab
- Use \`tab_action\` with action "close" and tabIndex to close a specific tab

👉 = Currently active tab where actions like \`click\` and \`type\` will be performed`
        }],
        isError: false,
        _meta: {
          sessionId,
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

  private async switchTab(sessionId: string, tabIndex: number): Promise<CallToolResult> {
    try {
      const result = await this.browserService.switchToPage(sessionId, tabIndex);

      // Get updated tab list to show current state
      const tabs = await this.browserService.getAllPages(sessionId);

      // Capture screenshot after switching
      const screenshotPath = await this.browserService.captureScreenshot(sessionId);

      // Extract page overview
      const pageOverview = await this.browserService.extractPageOverview(sessionId);

      const overviewText = pageOverview ? `
**Current Page Overview**:
- **Title**: ${pageOverview.page.title}
- **URL**: ${pageOverview.page.url}
- **Headings**: ${pageOverview.structure.headings.length} found
- **Links**: ${pageOverview.structure.links.length} found
- **Forms**: ${pageOverview.structure.forms.length} found
- **Buttons**: ${pageOverview.structure.buttons.length} found` : '';

      const screenshotText = screenshotPath ? `\n**Screenshot**: ${screenshotPath.split('/').pop()} (captured after tab switch)` : '';

      return {
        content: [{
          type: 'text',
          text: `✅ **Tab Switch Successful**

**Switched to Tab ${tabIndex}**
- **Title**: ${result.title}
- **URL**: ${result.url}
- **Total Tabs**: ${tabs.length}${screenshotText}
${overviewText}

The tab is now active and ready for interaction. Use other browser tools to interact with the page content.`
        }],
        isError: false,
        _meta: {
          sessionId,
          action: 'switch',
          tabIndex,
          result,
          tabs,
          screenshotPath,
          pageOverview
        }
      };
    } catch (error) {
      throw new Error(`Failed to switch to tab ${tabIndex}: ${error instanceof Error ? error.message : error}`);
    }
  }

  private async createNewTab(sessionId: string, url?: string): Promise<CallToolResult> {
    try {
      const result = await this.browserService.createNewPage(sessionId, url);

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(sessionId);

      // Capture screenshot of the new tab
      const screenshotPath = await this.browserService.captureScreenshot(sessionId);

      const urlText = url ? ` and navigated to ${url}` : '';
      const screenshotText = screenshotPath ? `\n**Screenshot**: ${screenshotPath.split('/').pop()} (new tab content)` : '';

      return {
        content: [{
          type: 'text',
          text: `🆕 **New Tab Created**

**Tab Index**: ${result.pageIndex}
**Title**: ${result.title}
**URL**: ${result.url}
**Total Tabs**: ${tabs.length}${screenshotText}

New tab created${urlText} and is now the active tab. Use other browser tools to interact with the page.`
        }],
        isError: false,
        _meta: {
          sessionId,
          action: 'new',
          result,
          tabs,
          screenshotPath
        }
      };
    } catch (error) {
      throw new Error(`Failed to create new tab: ${error instanceof Error ? error.message : error}`);
    }
  }

  private async closeTab(sessionId: string, tabIndex: number): Promise<CallToolResult> {
    try {
      const result = await this.browserService.closePage(sessionId, tabIndex);

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(sessionId);

      return {
        content: [{
          type: 'text',
          text: `🗑️ **Tab Closed**

**Closed Tab**: ${tabIndex}
**Remaining Tabs**: ${result.remainingPages}

${result.remainingPages > 0 ? 'Browser session continues with remaining tabs.' : 'All tabs have been closed.'}

**Current Tabs**:
${tabs.map(tab => `${tab.index}: ${tab.isActive ? '👉 ' : '   '}${tab.title} - ${tab.url}`).join('\n')}`
        }],
        isError: false,
        _meta: {
          sessionId,
          action: 'close',
          closedTabIndex: tabIndex,
          result,
          tabs
        }
      };
    } catch (error) {
      throw new Error(`Failed to close tab ${tabIndex}: ${error instanceof Error ? error.message : error}`);
    }
  }
}

import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../../core/browser-service';

/**
 * Close Tab tool - closes a specific tab in a browser session
 */
@injectable()
export class CloseTabTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return '1p_browser_close_tab';
  }

  get name(): string {
    return '1p_browser_close_tab';
  }

  get description(): string {
    return 'Close a specific tab by its index in a browser session. Lists remaining tabs after closing.';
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

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tabIndex: {
          type: 'number',
          description: 'Tab index to close (0-based). Use list_tabs to see available tab indices.'
        }
      },
      required: ['tabIndex']
    };
  }

  validateArgs(args: any): void {
    if (typeof args.tabIndex !== 'number') {
      throw new Error('tabIndex parameter is required and must be a number');
    }

    if (args.tabIndex < 0 || !Number.isInteger(args.tabIndex)) {
      throw new Error('tabIndex must be a non-negative integer');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        return {
          content: [{
            type: 'text',
            text: 'Agent ID is required to close browser tabs. This should be provided automatically by the MCP server.'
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
            text: `❌ ${missingIdText} Use 'open_browser' or 'navigate' before closing tabs.`
          }],
          isError: true
        };
      }

      const sessionId = session.sessionId;

      const result = await this.browserService.closePage(sessionId, args.tabIndex);

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(sessionId);

      return {
        content: [{
          type: 'text',
          text: `🗑️ **Tab Closed**

**Closed Tab**: ${args.tabIndex}
**Remaining Tabs**: ${result.remainingPages}

${result.remainingPages > 0 ? 'Browser session continues with remaining tabs.' : 'All tabs have been closed.'}

**Current Tabs**:
${tabs.map(tab => `${tab.index}: ${tab.isActive ? '👉 ' : '   '}${tab.title} - ${tab.url}`).join('\n')}`
        }],
        isError: false,
        _meta: {
          sessionId,
          action: 'close',
          closedTabIndex: args.tabIndex,
          result,
          tabs
        }
      };
    } catch (error) {
      throw new Error(`Failed to close tab ${args.tabIndex}: ${error instanceof Error ? error.message : error}`);
    }
  }
}

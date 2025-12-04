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

  get displayName(): string {
    return 'Close Browser Tab';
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
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
        tabIndex: {
          type: 'number',
          description: 'Tab index to close (0-based). Use list_tabs to see available tab indices.',
        },
      },
      required: ['tabIndex'],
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

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const browserId = this.getBrowserId(args, context);
    let sessionId: string | undefined;

    try {
      const agentId = this.resolveAgentId(args, context);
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
              text: `❌ No active browser session found for browserId "${browserId}". Use 'navigate' to create one before closing tabs.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'close_tab',
            browserId,
            agentId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      const result = await this.browserService.closePage(sessionId, args.tabIndex);

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(sessionId);

      const summary: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🗑️ **Tab Closed**

**Closed Tab**: ${args.tabIndex}
**Remaining Tabs**: ${result.remainingPages}
**Browser ID**: ${browserId}

${result.remainingPages > 0 ? 'Browser session continues with remaining tabs.' : 'All tabs have been closed.'}

**Current Tabs**:
${tabs.map(tab => `${tab.index}: ${tab.isActive ? '👉 ' : '   '}${tab.title} - ${tab.url}`).join('\n')}`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          browserId,
          action: 'close',
          closedTabIndex: args.tabIndex,
          result,
          tabs,
        },
      };
      return {
        result: summary,
        sessionId,
        captureUrl: tabs.find(tab => tab.isActive)?.url ?? session?.page.url() ?? '',
      };
    } catch (error) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Failed to close tab ${args.tabIndex}: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'close_tab',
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
}

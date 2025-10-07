import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * Switch Tab tool - switches to a specific tab in a browser session
 */
@injectable()
export class SwitchTabTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService
  ) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_switch_tab';
  }

  get name(): string {
    return '1p_browser_switch_tab';
  }

  get description(): string {
    return 'Switch to a specific tab by its index in a browser session. The tab becomes active for subsequent browser actions.';
  }

  get shortDescription(): string {
    return 'Switch to different browser tabs';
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
        tabIndex: {
          type: 'number',
          description: 'Tab index to switch to (0-based). Use list_tabs to see available tab indices.'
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

  protected async executeWithBrowser(args: any, context?: ToolExecutionContext): Promise<BrowserToolRunResult> {
    let sessionId: string | undefined;

    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        throw new Error('Agent ID is required via MCP context to switch tabs.');
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      const session = this.browserService.getSessionForAgent(agentId, requestedSessionId);
      if (!session) {
        const missingIdText = requestedSessionId
          ? `Browser session not found: ${requestedSessionId}.`
          : 'No active browser session found for this agent.';
        throw new Error(`${missingIdText} Use 'open_browser' or 'navigate' before switching tabs.`);
      }

      sessionId = session.sessionId;

      const result = await this.browserService.switchToPage(sessionId, args.tabIndex);

      // Get updated tab list to show current state
      const tabs = await this.browserService.getAllPages(sessionId);

      const response: CallToolResult = {
        content: [{
          type: 'text',
          text: `✅ **Tab Switch Successful**

**Switched to Tab ${args.tabIndex}**
- **Title**: ${result.title}
- **URL**: ${result.url}
- **Total Tabs**: ${tabs.length}

The tab is now active and ready for interaction. Use other browser tools to interact with the page content.`
        }],
        isError: false,
        _meta: {
          sessionId,
          action: 'switch',
          tabIndex: args.tabIndex,
          result,
          tabs
        }
      };
      return {
        result: response,
        sessionId,
        captureUrl: result.url
      };
    } catch (error) {
      const result: CallToolResult = {
        content: [{
          type: 'text',
          text: `Failed to switch to tab ${args.tabIndex}: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true
      };
    }
  }
}

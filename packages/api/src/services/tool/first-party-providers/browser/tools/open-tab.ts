import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * Open Tab tool - creates a new tab in a browser session
 */
@injectable()
export class OpenTabTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService
  ) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_open_tab';
  }

  get name(): string {
    return '1p_browser_open_tab';
  }

  get description(): string {
    return 'Create a new tab in a browser session. Optionally navigate to a specific URL. The new tab becomes the active tab for subsequent actions.';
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

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        url: {
          type: 'string',
          description: 'URL to navigate to in the new tab (optional). If not provided, opens a blank tab.'
        }
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    // sessionId derived from MCP context
  }

  protected async executeWithBrowser(args: any, context?: ToolExecutionContext): Promise<BrowserToolRunResult> {
    let sessionId: string | undefined;

    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        throw new Error('Agent ID is required via MCP context to open a new tab.');
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      const session = this.browserService.getSessionForAgent(agentId, requestedSessionId);
      if (!session) {
        const missingIdText = requestedSessionId
          ? `Browser session not found: ${requestedSessionId}.`
          : 'No active browser session found for this agent.';
        throw new Error(`${missingIdText} Use 'open_browser' or 'navigate' before opening new tabs.`);
      }

      sessionId = session.sessionId;

      const result = await this.browserService.createNewPage(sessionId, args.url);

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(sessionId);

      const urlText = args.url ? ` and navigated to ${args.url}` : '';

      const response: CallToolResult = {
        content: [{
          type: 'text',
          text: `🆕 **New Tab Created**

**Tab Index**: ${result.pageIndex}
**Title**: ${result.title}
**URL**: ${result.url}
**Total Tabs**: ${tabs.length}

New tab created${urlText} and is now the active tab. Use other browser tools to interact with the page.`
        }],
        isError: false,
        _meta: {
          sessionId,
          action: 'new',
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
          text: `Failed to create new tab: ${error instanceof Error ? error.message : error}`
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

import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

/**
 * Open Tab tool - creates a new tab in a browser session
 */
@singleton()
export class OpenTabTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_open_tab';
  }

  get name(): string {
    return 'p1_browser_open_tab';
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

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const windowId = this.getBrowserTabOrWindowId(args, context);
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
        throw new Error(
          `No active browser session found for windowId "${windowId}". Run the navigate tool first to create one.`
        );
      }

      const result = await this.browserService.createNewPage(sessionId, args.url);

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(sessionId);

      const urlText = args.url ? ` and navigated to ${args.url}` : '';
      const tabIdLine = typeof result.tabId === 'number' ? `**Tab ID**: ${result.tabId}\n` : '';

      const response: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🆕 **New Tab Created**

**Tab Index**: ${result.pageIndex}
${tabIdLine}**Title**: ${result.title}
**URL**: ${result.url}
**Browser ID**: ${windowId}
**Total Tabs**: ${tabs.length}

New tab created${urlText} and is now the active tab. Use other browser tools to interact with the page.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          action: 'new',
          tabId: result.tabId,
          result,
          tabs,
        },
      };
      return {
        result: response,
        sessionId,
        captureUrl: result.url,
      };
    } catch (error) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Failed to create new tab for windowId "${windowId}": ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'new_tab',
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

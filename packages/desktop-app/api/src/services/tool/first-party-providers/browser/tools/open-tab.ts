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

  get displayName(): string {
    return 'Open Browser Tab';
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
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
        url: {
          type: 'string',
          description:
            'URL to navigate to in the new tab (optional). If not provided, opens a blank tab.',
        },
      },
      required: [],
    };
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
        throw new Error(
          `No active browser session found for browserId "${browserId}". Run the navigate tool first to create one.`
        );
      }

      const result = await this.browserService.createNewPage(sessionId, args.url);

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(sessionId);

      const urlText = args.url ? ` and navigated to ${args.url}` : '';

      const response: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🆕 **New Tab Created**

**Tab Index**: ${result.pageIndex}
**Title**: ${result.title}
**URL**: ${result.url}
**Browser ID**: ${browserId}
**Total Tabs**: ${tabs.length}

New tab created${urlText} and is now the active tab. Use other browser tools to interact with the page.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          browserId,
          action: 'new',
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
            text: `Failed to create new tab for browserId "${browserId}": ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'new_tab',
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

import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../services/core/browser-service';

/**
 * Open Tab tool - creates a new tab in a browser session
 */
@injectable()
export class OpenTabTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'open_tab';
  }

  get name(): string {
    return 'Open Tab';
  }

  get description(): string {
    return 'Create a new tab in a browser session. Optionally navigate to a specific URL. The new tab becomes the active tab for subsequent actions.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Browser session ID to create a new tab in'
        },
        url: {
          type: 'string',
          description: 'URL to navigate to in the new tab (optional). If not provided, opens a blank tab.'
        }
      },
      required: ['sessionId']
    };
  }

  validateArgs(args: any): void {
    if (!args.sessionId) {
      throw new Error('sessionId parameter is required');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const result = await this.browserService.createNewPage(args.sessionId, args.url);

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(args.sessionId);

      // Capture screenshot of the new tab
      const screenshotPath = await this.browserService.captureScreenshot(args.sessionId);

      const urlText = args.url ? ` and navigated to ${args.url}` : '';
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
          sessionId: args.sessionId,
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
}

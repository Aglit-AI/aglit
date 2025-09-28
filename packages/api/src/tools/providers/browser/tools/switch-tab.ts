import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../services/core/browser-service';

/**
 * Switch Tab tool - switches to a specific tab in a browser session
 */
@injectable()
export class SwitchTabTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'switch_tab';
  }

  get name(): string {
    return 'Switch Tab';
  }

  get description(): string {
    return 'Switch to a specific tab by its index in a browser session. The tab becomes active for subsequent browser actions. Provides page overview and captures a screenshot.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Browser session ID to switch tabs in'
        },
        tabIndex: {
          type: 'number',
          description: 'Tab index to switch to (0-based). Use list_tabs to see available tab indices.'
        }
      },
      required: ['sessionId', 'tabIndex']
    };
  }

  validateArgs(args: any): void {
    if (!args.sessionId) {
      throw new Error('sessionId parameter is required');
    }

    if (typeof args.tabIndex !== 'number') {
      throw new Error('tabIndex parameter is required and must be a number');
    }

    if (args.tabIndex < 0 || !Number.isInteger(args.tabIndex)) {
      throw new Error('tabIndex must be a non-negative integer');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const result = await this.browserService.switchToPage(args.sessionId, args.tabIndex);

      // Get updated tab list to show current state
      const tabs = await this.browserService.getAllPages(args.sessionId);

      // Capture screenshot after switching
      const screenshotPath = await this.browserService.captureScreenshot(args.sessionId);

      // Extract page overview
      const pageOverview = await this.browserService.extractPageOverview(args.sessionId);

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

**Switched to Tab ${args.tabIndex}**
- **Title**: ${result.title}
- **URL**: ${result.url}
- **Total Tabs**: ${tabs.length}${screenshotText}
${overviewText}

The tab is now active and ready for interaction. Use other browser tools to interact with the page content.`
        }],
        isError: false,
        _meta: {
          sessionId: args.sessionId,
          action: 'switch',
          tabIndex: args.tabIndex,
          result,
          tabs,
          screenshotPath,
          pageOverview
        }
      };
    } catch (error) {
      throw new Error(`Failed to switch to tab ${args.tabIndex}: ${error instanceof Error ? error.message : error}`);
    }
  }
}

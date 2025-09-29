import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../services/core/browser-service';

/**
 * Click tool - clicks on elements and provides page overview
 */
@injectable()
export class ClickTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'click';
  }

  get name(): string {
    return 'Click';
  }

  get description(): string {
    return 'Click at specific x,y coordinates on the page. Use browser_analyze to ask for x, y coordiantes of elements.';
  }

  get shortDescription(): string {
    return 'Click on page elements using selectors';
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
        sessionId: {
          type: 'string',
          description: 'Browser session ID to use for clicking'
        },
        x: {
          type: 'number',
          description: 'X coordinate (pixels from left edge) where to click'
        },
        y: {
          type: 'number',
          description: 'Y coordinate (pixels from top edge) where to click'
        },
        waitAfter: {
          type: 'number',
          description: 'Milliseconds to wait after clicking (for page changes)',
          default: 1000
        },
      },
      required: ['sessionId', 'x', 'y']
    };
  }

  validateArgs(args: any): void {
    if (!args.sessionId) {
      throw new Error('sessionId parameter is required');
    }

    if (typeof args.x !== 'number' || args.x < 0) {
      throw new Error('x coordinate must be a non-negative number');
    }

    if (typeof args.y !== 'number' || args.y < 0) {
      throw new Error('y coordinate must be a non-negative number');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const session = this.browserService.getSession(args.sessionId);
      if (!session) {
        return {
          content: [{
            type: 'text',
            text: `❌ Browser session not found: ${args.sessionId}. Use \`open_browser\` first to create a session.`
          }],
          isError: true
        };
      }

      console.log(`🖱️ [Click] Clicking at coordinates (${args.x}, ${args.y}) (session: ${args.sessionId})`);

      // Perform the coordinate-based click
      const clickResult = await this.browserService.clickAtCoordinates(
        args.sessionId,
        args.x,
        args.y
      );

      // Only wait if specified (default to 100ms for fast clicks)
      const waitTime = args.waitAfter || 100;
      await session.page.waitForTimeout(waitTime);

      console.log(`✅ [Click] Click completed at coordinates (${args.x}, ${args.y})`);

      // Fast mode - no screenshot capture, no heavy operations:
      // - Screenshots handled by analyze tool only
      // - No page overview extraction (expensive DOM parsing)
      // - No full page capture (saves tons of data)
      // - No session log saving (not needed for every click)
      // - No trace snapshot (can be done manually if needed)

      // Get basic page info for response
      const currentUrl = session.page.url();
      const title = await session.page.title();

      return {
        content: [{
          type: 'text',
          text: `🎯 Click completed successfully!

**Clicked at**: (${args.x}, ${args.y})
**Session**: ${args.sessionId}
**Current URL**: ${currentUrl}
**Page Title**: ${title}

Use \`browser_analyze\` if you need detailed page analysis.`
        }],
        isError: false,
        _meta: {
          sessionId: args.sessionId,
          clickCoordinates: { x: args.x, y: args.y },
          currentUrl,
          title
        }
      };

    } catch (error) {
      console.error(`❌ [Click] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error clicking element: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }

}

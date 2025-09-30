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

      // Only wait if specified (default to 1000ms to allow page changes)
      const waitTime = args.waitAfter || 1000;
      await session.page.waitForTimeout(waitTime);

      console.log(`✅ [Click] Click completed at coordinates (${args.x}, ${args.y})`);

      // Auto-capture after click to record state changes
      console.log(`📸 [Click] Capturing page state after click`);

      // Capture screenshot and page data
      const capturePath = await this.browserService.saveFullPageCapture(args.sessionId);
      const screenshotPath = `${capturePath}/screenshot.png`;

      // Take trace snapshot
      await this.browserService.takeTraceSnapshot(args.sessionId);

      // Get session stats
      const sessionStats = this.browserService.getSessionStats(args.sessionId);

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

**Page State Captured**:
- Screenshot saved
- Network requests logged (${sessionStats.networkRequests} total)
- Console logs recorded (${sessionStats.consoleLogs} total)
- Trace snapshot taken

**Capture Location**: \`${capturePath}\`

Use \`snapshot\` to capture a complete snapshot for recreating user flows.`
        }],
        isError: false,
        _meta: {
          sessionId: args.sessionId,
          clickCoordinates: { x: args.x, y: args.y },
          currentUrl,
          title,
          capturePath,
          screenshotPath,
          sessionStats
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

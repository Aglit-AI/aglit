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
    return 'Click at specific x,y coordinates on the page. Captures a screenshot after clicking to show the result. Use this tool with a screenshot to determine where to click.';
  }

  get suggestedTimeout(): number {
    return 15000; // 15 seconds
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

      // Wait for any page changes
      const waitTime = args.waitAfter || 1000;
      await session.page.waitForTimeout(waitTime);

      // Extract updated page overview
      console.log(`🔍 [Click] Extracting page overview after click`);
      const pageOverview = await this.browserService.extractPageOverview(args.sessionId);

      // Always capture full page data after click
      console.log(`📄 [Click] Capturing page data after click`);
      const capturePath = await this.browserService.saveFullPageCapture(args.sessionId);

      const sessionStats = this.browserService.getSessionStats(args.sessionId);

      console.log(`✅ [Click] Click completed at coordinates (${args.x}, ${args.y})`);

      // Save session logs to disk for analysis
      await this.saveSessionLogs(session, args.agentId);

      // Take trace snapshot after click
      await this.browserService.takeTraceSnapshot(args.sessionId);

      // Format results
      const clickedCoordinatesText = `**Clicked at Coordinates**: (${args.x}, ${args.y})`;
      const screenshotText = clickResult.screenshot ? `\n**Screenshot**: ${clickResult.screenshot} (captured after click)` : '';

      const overviewText = pageOverview ? `
**Current Page Overview**:
- **Title**: ${pageOverview.page.title}
- **URL**: ${pageOverview.page.url}
- **Headings**: ${pageOverview.structure.headings.length} found (${pageOverview.structure.headings.slice(0, 3).map((h: any) => `${h.tag}: "${h.text}"`).join(', ')})
- **Links**: ${pageOverview.structure.links.length} found (${pageOverview.structure.links.slice(0, 2).map((l: any) => `"${l.text}"`).join(', ')})
- **Forms**: ${pageOverview.structure.forms.length} found
- **Buttons**: ${pageOverview.structure.buttons.length} found (${pageOverview.structure.buttons.slice(0, 3).map((b: any) => `"${b.text}"`).join(', ')})
- **Body Text Preview**: "${pageOverview.structure.bodyText.substring(0, 200)}..."

**Recent Activity**:
- Network requests: ${pageOverview.activity.networkRequests.length} recent
- Console logs: ${pageOverview.activity.consoleLogs.length} recent` : '';

      return {
        content: [{
          type: 'text',
          text: `🎯 Coordinate click completed successfully!

${clickedCoordinatesText}${screenshotText}
**Session**: ${args.sessionId}
**Current URL**: ${clickResult.currentUrl}
${overviewText}

${args.captureAfter ? `**Page Data Captured**:
- HTML content saved
- Network requests: ${sessionStats?.networkRequests || 0}
- Console logs: ${sessionStats?.consoleLogs || 0}

**Capture Location**: \`${capturePath}\`` : ''}

The page has been updated after the click. Look at the screenshot to see the result, then use additional \`click\` or \`type\` tools to continue interacting.`
        }],
        isError: false,
        _meta: {
          sessionId: args.sessionId,
          clickResult,
          pageOverview,
          capturePath,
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

  /**
   * Save session logs to disk for analysis
   */
  private async saveSessionLogs(session: any, agentId: string): Promise<void> {
    try {
      if (!agentId) {
        console.warn(`⚠️ [Click] No agentId provided, skipping log save`);
        return;
      }

      // Get session folder path
      const { container } = require('tsyringe');
      const storageManager = container.resolve('StorageManager');
      const sessionPath = await storageManager.getBrowserSessionPath(session.sessionId, agentId);

      // Ensure directory exists
      await require('fs').promises.mkdir(sessionPath, { recursive: true });

      // Prepare file paths
      const networkLogsPath = require('path').join(sessionPath, 'network-logs.json');
      const consoleLogsPath = require('path').join(sessionPath, 'console-logs.json');
      const metadataPath = require('path').join(sessionPath, 'page-metadata.json');

      // Get page metadata
      const title = await session.page.title();
      const currentUrl = session.page.url();
      const metadata = {
        sessionId: session.sessionId,
        agentId: agentId,
        title,
        url: currentUrl,
        timestamp: new Date().toISOString(),
        networkRequestsCount: session.networkLogs.length,
        consoleLogsCount: session.consoleLogs.length
      };

      // Write all files in parallel
      await Promise.all([
        require('fs').promises.writeFile(
          networkLogsPath,
          JSON.stringify(session.networkLogs, null, 2),
          'utf-8'
        ),
        require('fs').promises.writeFile(
          consoleLogsPath,
          JSON.stringify(session.consoleLogs, null, 2),
          'utf-8'
        ),
        require('fs').promises.writeFile(
          metadataPath,
          JSON.stringify(metadata, null, 2),
          'utf-8'
        )
      ]);

      console.log(`📝 [Click] Saved session logs: ${session.networkLogs.length} network logs, ${session.consoleLogs.length} console logs to ${sessionPath}`);
    } catch (error) {
      console.warn(`⚠️ [Click] Failed to save session logs:`, error);
    }
  }
}
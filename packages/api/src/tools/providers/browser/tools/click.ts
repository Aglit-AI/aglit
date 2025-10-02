import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import * as path from 'path';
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
      required: ['x', 'y']
    };
  }

  validateArgs(args: any): void {
    if (typeof args.x !== 'number' || args.x < 0) {
      throw new Error('x coordinate must be a non-negative number');
    }

    if (typeof args.y !== 'number' || args.y < 0) {
      throw new Error('y coordinate must be a non-negative number');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        return {
          content: [{
            type: 'text',
            text: 'Agent ID is required to route browser clicks. This should be provided automatically by the MCP server.'
          }],
          isError: true
        };
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      const session = this.browserService.getSessionForAgent(agentId, requestedSessionId);
      if (!session) {
        const missingIdText = requestedSessionId
          ? `Browser session not found: ${requestedSessionId}.`
          : 'No active browser session found for this agent.';
        return {
          content: [{
            type: 'text',
            text: `❌ ${missingIdText} Use \`open_browser\` to start a session before clicking.`
          }],
          isError: true
        };
      }

      const sessionId = session.sessionId;

      console.log(`🖱️ [Click] Clicking at coordinates (${args.x}, ${args.y}) (session: ${sessionId})`);

      // Perform the coordinate-based click
      const clickResult = await this.browserService.clickAtCoordinates(
        sessionId,
        args.x,
        args.y
      );

      // Only wait if specified (default to 1000ms to allow page changes)
      const waitTime = args.waitAfter || 1000;
      await session.page.waitForTimeout(waitTime);

      console.log(`✅ [Click] Click completed at coordinates (${args.x}, ${args.y})`);

      // Get page state after click
      const title = await session.page.title();
      const currentUrl = session.page.url();

      console.log(`✅ [Click] Click successful at (${args.x}, ${args.y}). Triggering background capture...`);

      // Trigger background capture (fire-and-forget - don't wait for it)
      (async () => {
        try {
          console.log(`📄 [Click] Starting background capture after click`);
          const capturePath = await this.browserService.saveFullPageCapture(sessionId, currentUrl);
          await this.browserService.takeTraceSnapshot(sessionId);
          console.log(`✅ [Click] Background capture completed`);
        } catch (error) {
          console.warn(`⚠️ [Click] Background capture failed:`, error);
        }
      })();

      // Generate minimal metadata without waiting for full capture
      const { metadata, preview: metadataPreview } = await this.browserService.getMetadataWithPreview(sessionId);
      const stats = metadata.sessionStats;
      const consoleErrorCount = metadata.pageOverview?.activity?.consoleLogs?.filter((log: any) => log.type === 'error').length || 0;

      const baseText = `Click successful at coordinates (${args.x}, ${args.y})

Title: ${title}
URL: ${currentUrl}

Data captured:
- Screenshot: ${metadata.screenshotPath ? path.basename(metadata.screenshotPath) : 'screenshot.png'}
- Console logs: ${stats.consoleLogs} entries${consoleErrorCount > 0 ? ` (${consoleErrorCount} errors)` : ''}
- Network requests: captured via tracing

Session: ${metadata.sessionId}`;

      const contentText = metadataPreview ? `${baseText}\n\n${metadataPreview}` : baseText;

      return {
        content: [{
          type: 'text',
          text: contentText
        }],
        isError: false,
        metadata,
        _meta: {
          metadata,
          action: 'click',
          sessionId: metadata.sessionId,
          agentId: metadata.agentId,
          url: currentUrl,
          title,
          timestamp: metadata.timestamp,
          clickCoordinates: { x: args.x, y: args.y },
          clickResult,
          humanReadableContent: metadata.humanReadableContent,
          // Full page text for analysis tools
          pageText: metadata.pageOverview?.pageText,
          // Summary stats
          stats: {
            consoleLogs: stats.consoleLogs,
            consoleErrors: consoleErrorCount,
            networkRequests: 'captured_via_tracing',
            viewport: metadata.pageOverview?.page?.viewport
          },
          // Essential paths only
          paths: {
            sessionPath: metadata.paths.session.sessionPath,
            screenshotPath: metadata.screenshotPath,
            consoleLogsPath: metadata.consoleLogsPath,
            networkRequestsPath: metadata.networkRequestsPath,
            pageMetadataPath: metadata.paths.session.pageMetadataPath
          }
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

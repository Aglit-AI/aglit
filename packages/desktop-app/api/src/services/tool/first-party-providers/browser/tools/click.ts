import { CallToolResult } from '@aglit-ai/types';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * Click tool - clicks on elements and provides page overview
 */
@injectable()
export class ClickTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_click';
  }

  get name(): string {
    return '1p_browser_click';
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

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        x: {
          type: 'number',
          description: 'X coordinate (pixels from left edge) where to click',
        },
        y: {
          type: 'number',
          description: 'Y coordinate (pixels from top edge) where to click',
        },
        waitAfter: {
          type: 'number',
          description: 'Milliseconds to wait after clicking (for page changes)',
          default: 1000,
        },
      },
      required: ['x', 'y'],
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

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    let sessionId: string | undefined;

    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: 'Agent ID is required to route browser clicks. This should be provided automatically by the MCP server.',
            },
          ],
          isError: true,
        };
        return { result, skipAutomaticCapture: true };
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      const session = this.browserService.getSessionForAgent(agentId, requestedSessionId);
      if (!session) {
        const missingIdText = requestedSessionId
          ? `Browser session not found: ${requestedSessionId}.`
          : 'No active browser session found for this agent.';
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ ${missingIdText} Use \`open_browser\` to start a session before clicking.`,
            },
          ],
          isError: true,
        };
        return { result, skipAutomaticCapture: true };
      }

      sessionId = session.sessionId;

      console.log(
        `🖱️ [Click] Clicking at coordinates (${args.x}, ${args.y}) (session: ${sessionId})`
      );

      // Perform the coordinate-based click
      const clickResult = await this.browserService.clickAtCoordinates(sessionId, args.x, args.y);

      // Only wait if specified (default to 1000ms to allow page changes)
      const waitTime = args.waitAfter || 1000;
      await session.page.waitForTimeout(waitTime);

      console.log(`✅ [Click] Click completed at coordinates (${args.x}, ${args.y})`);

      // Get page state after click
      const title = await session.page.title();
      const currentUrl = session.page.url();

      console.log(`✅ [Click] Click completed at (${args.x}, ${args.y})`);

      // Background capture is automatically triggered by browser provider after tool execution

      // Generate minimal metadata without waiting for full capture
      const stats = this.browserService.getSessionStats(sessionId);
      const consoleErrorCount = session.consoleLogs.filter(log => log.type === 'error').length;
      const { metadata, preview: metadataPreview } =
        await this.browserService.getLightweightMetadata(sessionId, {
          url: currentUrl,
          title,
        });

      const baseText = `Click successful at coordinates (${args.x}, ${args.y})

Title: ${title}
URL: ${currentUrl}

Data captured:
- Screenshot: ${metadata.screenshotPath ? path.basename(metadata.screenshotPath) : 'screenshot.png'}
- Console logs: ${stats.consoleLogs} entries${consoleErrorCount > 0 ? ` (${consoleErrorCount} errors)` : ''}
- Network requests: captured via tracing

Session: ${metadata.sessionId}`;

      const contentText = metadataPreview ? `${baseText}\n\n${metadataPreview}` : baseText;

      const initiatedByUser = args?.initiatedBy === 'user';

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: contentText,
          },
        ],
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
            viewport: metadata.pageOverview?.page?.viewport,
          },
          // Essential paths only
          paths: {
            sessionPath: metadata.paths.session.sessionPath,
            screenshotPath: metadata.screenshotPath,
            consoleLogsPath: metadata.consoleLogsPath,
            networkRequestsPath: metadata.networkRequestsPath,
            pageMetadataPath: metadata.paths.session.pageMetadataPath,
          },
        },
      };

      if (initiatedByUser) {
        metadata.source = 'user';
        result.metadata = { ...metadata };
        const existingMeta = (result._meta ?? {}) as Record<string, unknown>;
        result._meta = {
          ...existingMeta,
          source: 'user',
          metadata: {
            ...(existingMeta.metadata as Record<string, unknown> | undefined),
            ...metadata,
            source: 'user',
          },
        };
      }

      return {
        result,
        sessionId,
        captureUrl: currentUrl,
      };
    } catch (error) {
      console.error(`❌ [Click] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error clicking element: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }
}

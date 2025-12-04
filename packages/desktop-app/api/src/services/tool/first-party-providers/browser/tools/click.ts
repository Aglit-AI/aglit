import { CallToolResult } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import { createClickAnnotationMetadata } from '../../../../../utils/click-annotation';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { deriveBrowserStreamId } from '../../../../provider/support/tool-event-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';

/**
 * Click tool - clicks on elements and provides page overview
 */
@singleton()
export class ClickTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_click';
  }

  get name(): string {
    return 'p1_browser_click';
  }

  get displayName(): string {
    return 'Click in Browser';
  }

  get description(): string {
    return 'Click at specific x,y coordinates on the page. Use execute_javascript to find element coordinates by running: document.querySelector("selector").getBoundingClientRect(). The click waits 300ms by default for page changes - increase waitAfter for slower sites.';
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
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
        reason: {
          type: 'string',
          description:
            'Brief explanation of why you are clicking here (e.g., "open menu", "submit form", "select option")',
        },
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
          default: 300,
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
      const agentId = this.resolveAgentId(args, context);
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

      const browserId = this.getBrowserId(args, context);
      const contextSessionId = context?.sessionId || 'default';

      // Check if this is an OSA session (no-sandbox on macOS)
      if (this.isOSASession(agentId, contextSessionId, browserId)) {
        return this.executeClickWithOSA(args, context, agentId, browserId, contextSessionId);
      }

      const session = this.getSessionForAgent(agentId, browserId, context);
      if (!session) {
        const missingIdText = `No active browser session found for this agent with browserId "${browserId}". Run the navigate tool first to create one.`;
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
        `🖱️ [Click] Clicking at coordinates (${args.x}, ${args.y}) (session: ${sessionId}, browserId: ${browserId})`
      );

      const waitTime = args.waitAfter !== undefined ? args.waitAfter : 300;
      // Perform the coordinate-based click
      const clickResult = await this.browserService.clickAtCoordinates(sessionId, args.x, args.y, {
        implicitWaitMs: Math.max(100, Math.min(waitTime, 600)),
      });

      // Only wait if specified (default to 300ms to allow page changes)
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
Browser ID: ${browserId}

Monitoring:
- Console logs: ${stats.consoleLogs} entries${consoleErrorCount > 0 ? ` (${consoleErrorCount} errors)` : ''}
- Network requests: captured via tracing


Session: ${metadata.sessionId}`;

      const contentText = metadataPreview ? `${baseText}\n\n${metadataPreview}` : baseText;
      const initiatedByUser = args?.initiatedBy === 'user';
      if (initiatedByUser) {
        metadata.source = 'user';
      } else if (!metadata.source) {
        metadata.source = 'automation';
      }
      const metadataRecord = metadata as unknown as Record<string, unknown>;
      metadataRecord.browserId = browserId;
      metadataRecord.x = args.x;
      metadataRecord.y = args.y;
      metadataRecord.clickCoordinates = { x: args.x, y: args.y };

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
          toolReason: extractReasonFromArgs(args, '') || `Click at (${args.x}, ${args.y})`,
          sessionId: metadata.sessionId,
          browserId,
          agentId: metadata.agentId,
          x: args.x,
          y: args.y,
          url: currentUrl,
          title,
          timestamp: metadata.timestamp,
          coordinates: { x: args.x, y: args.y },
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
            consoleLogsPath: metadata.consoleLogsPath,
            networkRequestsPath: metadata.networkRequestsPath,
            pageHtmlPath:
              metadata.paths.session.pageHtmlPath ?? metadata.paths.capture?.indexHtmlPath,
          },
          ...metadataRecord,
        },
      };
      const annotation = this.buildClickAnnotation(metadata, { x: args.x, y: args.y });
      const finalResult = (
        annotation
          ? {
              ...result,
              _meta: {
                ...(result._meta ?? {}),
                annotation,
              },
            }
          : result
      ) as CallToolResult;

      // Annotate the browser live stream with the click action
      const annotationAgentId = agentId ?? context?.agentId;
      const annotationSessionId = sessionId ?? context?.sessionId;
      if (annotationAgentId && annotationSessionId && browserId) {
        try {
          const streamControllerService = container.resolve(LiveStreamControllerService);
          const streamId = deriveBrowserStreamId(annotationSessionId, { browserId });
          await streamControllerService.annotateStreamAction({
            agentId: annotationAgentId,
            sessionId: annotationSessionId,
            streamId,
            streamType: 'browser',
            toolResult: finalResult,
          });
        } catch (error) {
          console.warn('⚠️  [BrowserClick] Failed to annotate live stream:', error);
        }
      }

      return {
        result: finalResult,
        sessionId,
        captureUrl: currentUrl,
      };
    } catch (error) {
      console.error(`❌ [Click] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error clicking element: ${error instanceof Error ? error.message : error}\nBrowser ID: ${this.getBrowserId(args, context)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'click',
          browserId: this.getBrowserId(args, context),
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

  private buildClickAnnotation(
    metadata: Record<string, any> | null | undefined,
    coordinates: { x: number; y: number }
  ) {
    const viewport = metadata?.pageOverview?.page?.viewport;
    if (!viewport || !Number.isFinite(viewport.width) || !Number.isFinite(viewport.height)) {
      return null;
    }

    const annotation = createClickAnnotationMetadata({
      frameWidth: viewport.width,
      frameHeight: viewport.height,
      pointX: coordinates.x,
      pointY: coordinates.y,
      label: 'Browser click',
      text: `Click at (${coordinates.x}, ${coordinates.y})`,
    });

    return annotation
      ? {
          annotationId: `browser-click-${Date.now()}`,
          ...annotation,
        }
      : null;
  }

  /**
   * Execute click using OSA (AppleScript) browser for no-sandbox sessions on macOS
   */
  private async executeClickWithOSA(
    args: any,
    context: ToolExecutionContext | undefined,
    agentId: string,
    browserId: string,
    sessionId: string
  ): Promise<BrowserToolRunResult> {
    console.log(
      `🍎 [Click] Using OSA browser for click at (${args.x}, ${args.y}) (session: ${sessionId})`
    );

    const clickResult = await this.browserService.clickWithOSA(sessionId, args.x, args.y, {
      clickType: 'left',
    });

    if (!clickResult.success) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `OSA click failed: ${clickResult.error || 'Unknown error'}`,
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    // Wait after click if specified
    const waitTime = args.waitAfter !== undefined ? args.waitAfter : 300;
    if (waitTime > 0) {
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }

    // Get page info after click
    const pageInfo = await this.browserService.getPageInfoWithOSA(sessionId);

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `Click successful at coordinates (${args.x}, ${args.y})

Title: ${pageInfo.title}
URL: ${pageInfo.url}
Browser ID: ${browserId}
Mode: OSA (AppleScript)

Session: ${sessionId}`,
        },
      ],
      isError: false,
      _meta: {
        action: 'click',
        browserId,
        agentId,
        x: args.x,
        y: args.y,
        url: pageInfo.url,
        title: pageInfo.title,
        mode: 'osa',
      },
    };

    return {
      result,
      sessionId,
      skipAutomaticCapture: true, // OSA doesn't have automatic capture
    };
  }
}

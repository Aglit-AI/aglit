import { CallToolResult } from '@aglit-ai/types';
import * as path from 'path';
import { container, inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';
import {
  buildClickResourceLink,
  ClickAnnotationInput,
  ClickPhase,
} from '../../../../../utils/click-annotation';
import { LiveStreamActionService } from '../../../../live-stream/live-stream-action-service';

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

      const browserId = this.getBrowserId(args, context);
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

      const beforeCapture = await this.captureBrowserClickScreenshot(sessionId);

      // Perform the coordinate-based click
      const clickResult = await this.browserService.clickAtCoordinates(sessionId, args.x, args.y);

      // Only wait if specified (default to 300ms to allow page changes)
      const waitTime = args.waitAfter !== undefined ? args.waitAfter : 300;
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

Data captured:
- Screenshot: ${metadata.screenshotPath ? path.basename(metadata.screenshotPath) : 'screenshot.png'}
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
          browserId,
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
          ...metadataRecord,
        },
      };

      const afterCapture = await this.captureBrowserClickScreenshot(sessionId);

      const viewportSize = this.resolveViewportSize(session, metadata);
      const screenshotEntries = this.buildBrowserScreenshotEntries({
        captures: [
          ...(beforeCapture ? [{ ...beforeCapture, phase: 'before' as ClickPhase }] : []),
          ...(afterCapture ? [{ ...afterCapture, phase: 'after' as ClickPhase }] : []),
        ],
        frameSize: viewportSize,
        coordinates: { x: args.x, y: args.y },
        browserId,
        url: currentUrl,
        title,
      });

      let finalResult = result;
      if (screenshotEntries.length > 0) {
        const mergedMeta = {
          ...(result._meta ?? {}),
          screenshotAnnotations: [
            ...((Array.isArray((result._meta as any)?.screenshotAnnotations)
              ? ((result._meta as any).screenshotAnnotations as any[])
              : []) ?? []),
            ...screenshotEntries.map(entry => entry._meta),
          ],
        };

        finalResult = {
          ...result,
          content: [...result.content, ...screenshotEntries],
          _meta: mergedMeta,
        };
      }

      // Annotate the browser live stream with the click action
      if (context?.agentId && context?.sessionId && browserId) {
        try {
          const liveStreamActionService = container.resolve(LiveStreamActionService);
          const streamId = `${context.sessionId}:browser:${browserId}`;
          await liveStreamActionService.annotateLiveStreamWithAction(
            context.agentId,
            context.sessionId,
            streamId,
            finalResult
          );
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

  private async captureBrowserClickScreenshot(
    sessionId: string
  ): Promise<{ uri: string; hostPath: string } | null> {
    try {
      const screenshotPath = await this.browserService.captureScreenshot(sessionId);
      if (!screenshotPath) {
        return null;
      }
      const sessionAssetUri =
        this.browserService.toSessionAssetUri(screenshotPath) ?? screenshotPath;
      return {
        uri: sessionAssetUri,
        hostPath: screenshotPath,
      };
    } catch (error) {
      console.warn('⚠️ [BrowserClick] Failed to capture screenshot for click annotation:', error);
      return null;
    }
  }

  private resolveViewportSize(
    session: any,
    metadata?: Record<string, any> | null
  ): { width: number; height: number } | null {
    const metadataViewport = metadata?.pageOverview?.page?.viewport;
    if (
      metadataViewport &&
      Number.isFinite(metadataViewport.width) &&
      Number.isFinite(metadataViewport.height)
    ) {
      return {
        width: metadataViewport.width,
        height: metadataViewport.height,
      };
    }

    const pageViewport =
      typeof session.page.viewport === 'function' ? session.page.viewport() : null;
    if (
      pageViewport &&
      Number.isFinite(pageViewport.width) &&
      Number.isFinite(pageViewport.height)
    ) {
      return {
        width: pageViewport.width,
        height: pageViewport.height,
      };
    }

    return null;
  }

  private buildBrowserScreenshotEntries(options: {
    captures: Array<{ uri: string; hostPath: string; phase: ClickPhase }>;
    frameSize: { width: number; height: number } | null;
    coordinates: { x: number; y: number };
    browserId: string;
    url?: string;
    title?: string;
  }): Array<{
    type: 'resource_link';
    name: string;
    description: string;
    uri: string;
    _meta: Record<string, unknown>;
  }> {
    if (!options.captures.length) {
      return [];
    }

    const annotationInput = this.deriveBrowserAnnotationInput(
      options.frameSize,
      options.coordinates
    );

    return options.captures.map(capture =>
      buildClickResourceLink({
        name: `${capture.phase === 'before' ? 'Before' : 'After'} browser click`,
        description: `${capture.phase === 'before' ? 'Captured before' : 'Captured after'} clicking at (${options.coordinates.x}, ${options.coordinates.y})`,
        uri: capture.uri,
        sessionAssetUri: capture.uri,
        screenshotPath: capture.uri,
        clickPhase: capture.phase,
        coordinateSystem: 'viewport',
        screenCoordinates: options.coordinates,
        annotationInput: annotationInput ?? undefined,
        annotationLabel: 'Browser click',
        annotationText: `Click at (${options.coordinates.x}, ${options.coordinates.y})`,
        annotationId: `${options.browserId}:${capture.phase}:${Date.now()}`,
        metadata: {
          browserId: options.browserId,
          url: options.url,
          pageTitle: options.title,
          hostPath: capture.hostPath,
          toolName: this.id,
        },
      })
    );
  }

  private deriveBrowserAnnotationInput(
    frameSize: { width: number; height: number } | null,
    coordinates: { x: number; y: number }
  ): ClickAnnotationInput | null {
    if (!frameSize || frameSize.width <= 0 || frameSize.height <= 0) {
      return null;
    }

    const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
    return {
      frameWidth: frameSize.width,
      frameHeight: frameSize.height,
      pointX: clamp(coordinates.x, 0, frameSize.width),
      pointY: clamp(coordinates.y, 0, frameSize.height),
    };
  }
}

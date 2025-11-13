import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import * as fs from 'fs/promises';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * View browser tool - captures browser screenshot with base64 encoding
 */
@injectable()
export class ViewBrowserTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_view';
  }

  get name(): string {
    return '1p_browser_view';
  }

  get description(): string {
    return 'Capture a screenshot of the current browser page and return it as a base64 encoded image. Use this to view the current state of the browser for verification or debugging. Screenshots are automatically converted to WebP format to reduce file size. ⚠️ This embeds large base64 payloads in the conversation and quickly burns tokens—only call it when absolutely necessary and prefer `1p_browser_execute_javascript` (or other DOM/JS tooling) whenever you just need page structure or text.';
  }

  get shortDescription(): string {
    return 'View browser screenshot';
  }

  get categories(): string[] {
    return ['Browser', 'Screenshot', 'View'];
  }

  get providerId(): string {
    return 'browser';
  }

  get autoExecute(): boolean {
    return true;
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
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    // browserId is optional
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
      if (!session) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ No active browser session found for browserId "${browserId}". Run the navigate tool first to create one before capturing screenshots.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'view_browser',
            agentId,
            browserId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      sessionId = session.sessionId;

      // Capture screenshot
      console.log(`📸 [ViewBrowser] Capturing screenshot for session: ${sessionId}`);
      const screenshotPath = await this.browserService.captureScreenshot(sessionId);

      if (!screenshotPath) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ Failed to capture browser screenshot for session ${sessionId}.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'view_browser',
            browserId,
            sessionId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      // Get current page info
      const title = await session.page.title();
      const currentUrl = session.page.url();

      // Read screenshot and convert to base64
      const buffer = await fs.readFile(screenshotPath);
      const base64 = buffer.toString('base64');
      const mimeType = 'image/webp';

      console.log(`✅ [ViewBrowser] Screenshot captured successfully`);

      const content: any[] = [
        {
          type: 'text',
          text: `📸 **Browser Screenshot Captured**

**Page Details**:
- **URL**: ${currentUrl}
- **Title**: ${title}
- **Browser ID**: ${browserId}
- **Session**: ${sessionId}

Screenshot attached below (WebP format for reduced file size).`,
        },
        // Add image content with base64 data (for Claude to see)
        {
          type: 'image',
          mimeType,
          data: base64,
          description: `${title} - ${currentUrl}`,
          _meta: {
            source: 'browser_view',
            screenshotPath,
            sessionId,
            browserId,
            url: currentUrl,
            title,
          },
        },
      ];

      // Add resource_link with data URI (for UI to render in tool dialog)
      const dataUri = `data:${mimeType};base64,${base64}`;
      content.push({
        type: 'resource_link',
        name: title || 'Browser Screenshot',
        description: `${title} - ${currentUrl}`,
        uri: dataUri,
        _meta: {
          'x-type-subtype': 'image',
          source: 'browser_view',
          screenshotPath,
          sessionId,
          browserId,
          url: currentUrl,
          title,
        },
      });

      const result: CallToolResult = {
        content,
        isError: false,
        _meta: {
          action: 'view_browser',
          browserId,
          sessionId,
          url: currentUrl,
          title,
          screenshotPath,
        },
      };

      return {
        result,
        sessionId,
        captureUrl: currentUrl,
        skipAutomaticCapture: true, // We already captured
      };
    } catch (error) {
      console.error(`❌ [ViewBrowser] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error capturing browser screenshot: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'view_browser',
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
